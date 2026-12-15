package domain

import (
	"bufio"
	"context"
	"crypto/ecdh"
	"crypto/tls"
	"encoding/base64"
	"errors"
	"net"
	"net/http"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"

	webpush "github.com/SherClockHolmes/webpush-go"
)

type pushConfig struct {
	public, private, contact string
	dialTLS                  func(context.Context, string, string) (net.Conn, error)
}

func pushBase64(key string, n int) []byte {
	if len(key) != base64.RawURLEncoding.EncodedLen(n) {
		return nil
	}
	buf, err := base64.RawURLEncoding.Strict().DecodeString(key)
	if err != nil || len(buf) != n {
		return nil
	}
	return buf
}

func loadPush() (*pushConfig, error) {
	if !configuredMail("TRIPPANEL_PUSH_") {
		return nil, nil
	}
	raw := os.Getenv("TRIPPANEL_PUSH_PRIVATE_KEY")
	private, err := ecdh.P256().NewPrivateKey(pushBase64(raw, 32))
	if err != nil {
		return nil, errors.New("Clave de longitud o formato incorrectos.")
	}
	contact, ok := strings.CutPrefix(os.Getenv("TRIPPANEL_PUSH_CONTACT"), "mailto:")
	if !ok || !validEmail(contact) {
		return nil, errors.New("TRIPPANEL_PUSH_CONTACT requiere mailto: seguido de una dirección de contacto.")
	}
	dialer := tls.Dialer{NetDialer: &net.Dialer{Timeout: 5 * time.Second}, Config: &tls.Config{MinVersion: tls.VersionTLS12}}
	return &pushConfig{public: base64.RawURLEncoding.EncodeToString(private.PublicKey().Bytes()), private: raw, contact: contact, dialTLS: dialer.DialContext}, nil
}

var pushDevice = regexp.MustCompile(`^[A-Za-z0-9_-]{24,80}$`)
var pushEndpoint = regexp.MustCompile(`^https://(?:fcm\.googleapis\.com/(?:fcm/send|wp)/[\w:=-]+|updates\.push\.services\.mozilla\.com/wpush/(?:v\d+/)?[\w=-]+|(?:[a-z0-9-]+\.)+push\.apple\.com/[\w/-]+)$`)

func (q *Request) pushSettings() M {
	cfg := q.App.mailConfig().push
	a := q.App.Auth
	d := q.Data
	device, ok := d["device"].(string)
	if !ok || !pushDevice.MatchString(device) {
		fail(400, "Identificador de dispositivo no válido.")
	}
	var grant any
	if a.Origin != "" {
		grant = digest(q.authCookie(a.cookieName("account")))
	}
	member := q.Member["id"]
	pref := q.One("SELECT * FROM push_subscriptions WHERE trip=? AND member=? AND device=? AND principal=? AND binding=? AND grant_token IS ?", q.Trip, member, device, q.Session, a.Binding, grant)
	switch d["action"] {
	case "disable":
		q.Exec("DELETE FROM push_subscriptions WHERE id=?", pref["id"])
		pref = nil
	case "save":
		if cfg == nil {
			fail(409, "El administrador debe configurar Web Push.")
		}
		if d["vapid"] != cfg.public {
			fail(409, "Vuelve a abrir los avisos para renovar la clave del dispositivo.")
		}
		lead, changes, kinds := noticePrefs(d)
		endpoint, _ := d["endpoint"].(string)
		if len(endpoint) > 2048 || !pushEndpoint.MatchString(endpoint) {
			fail(400, "El servicio push de este navegador no está admitido.")
		}
		public := pushBase64(str(d["p256dh"]), 65)
		auth := pushBase64(str(d["auth"]), 16)
		if _, err := ecdh.P256().NewPublicKey(public); err != nil || auth == nil {
			fail(400, "Las claves del dispositivo no son válidas.")
		}
		if q.One("SELECT 1 FROM push_subscriptions WHERE endpoint=? AND (principal!=? OR binding!=? OR device!=?) LIMIT 1", endpoint, q.Session, a.Binding, device) != nil {
			fail(409, "El navegador ya tiene otro perfil asociado a estos avisos.")
		}
		if pref == nil {
			q.Exec("DELETE FROM push_subscriptions WHERE trip=? AND member=? AND device=?", q.Trip, member, device)
			if num(q.One("SELECT count(*) AS n FROM push_subscriptions WHERE trip=? AND member=?", q.Trip, member)["n"]) >= 8 {
				fail(409, "Este viaje ya tiene ocho dispositivos para este viajero.")
			}
		} else if pref["endpoint"] != endpoint || pref["vapid"] != cfg.public {
			q.Exec("DELETE FROM push_subscriptions WHERE id=?", pref["id"])
			pref = nil
		}
		id := str(pref["id"])
		if id == "" {
			id = key()
		}
		q.Exec(`INSERT INTO push_subscriptions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT(trip,member,device) DO UPDATE SET public_key=excluded.public_key,auth_secret=excluded.auth_secret,
			lead=excluded.lead,changes=excluded.changes,kinds=excluded.kinds`,
			id, q.Trip, member, q.Session, device, a.Binding, grant, endpoint, public, auth, cfg.public, lead, changes, kinds)
		q.rememberNotificationLanguage("push", id)
		if !changes {
			q.Exec("DELETE FROM push_outbox WHERE kind='change' AND state='queued' AND subscription=?", id)
		}
		return M{"state": "active"}
	case "status":
	default:
		fail(400, "Operación de avisos desconocida.")
	}
	result := M{"key": "", "state": "off"}
	if cfg != nil {
		result["key"] = cfg.public
	}
	if pref != nil {
		result["state"] = "renew"
		if cfg != nil && pref["vapid"] == cfg.public && pref["endpoint"] == d["endpoint"] {
			result["state"] = "active"
		}
		result["lead"] = pref["lead"]
		result["changes"] = truth(pref["changes"])
		result["kinds"] = noticeCategories(pref)
	}
	return result
}

func pushDelay(after string, now int64, attempts int) int64 {
	delay := min(int64(3600), int64(60)<<min(max(attempts, 0), 6))
	if seconds, err := strconv.ParseInt(after, 10, 64); err == nil {
		delay = max(delay, seconds)
	} else if t, err := http.ParseTime(after); err == nil {
		delay = max(delay, t.Unix()-now)
	}
	return min(86400, delay)
}

// The Web Push library supplies encryption and VAPID. Establish a verified TLS
// connection before claiming a delivery and never follow provider redirects.
type pushTransport struct {
	handoff          func() int64
	dialTLS          func(context.Context, string, string) (net.Conn, error)
	claimed, skipped bool
}

func (p *pushTransport) Do(r *http.Request) (*http.Response, error) {
	c, err := p.dialTLS(r.Context(), "tcp", net.JoinHostPort(r.URL.Hostname(), "443"))
	if err != nil {
		return nil, err
	}
	defer c.Close()
	ttl := p.handoff()
	if ttl <= 0 {
		p.skipped = true
		return nil, errors.New("Aviso caducado.")
	}
	p.claimed = true
	r.Header.Set("TTL", strconv.FormatInt(ttl, 10))
	_ = c.SetDeadline(time.Now().Add(5 * time.Second))
	if err := r.Write(c); err != nil {
		return nil, err
	}
	return http.ReadResponse(bufio.NewReader(c), r)
}

func (cfg *pushConfig) send(ctx context.Context, row M, handoff func() int64) (string, string) {
	endpoint := str(row["endpoint"])
	if len(endpoint) > 2048 || !pushEndpoint.MatchString(endpoint) {
		return "failed", ""
	}
	message := M{"kind": row["kind"], "trip": row["trip"], "id": row["id"]}
	if lang := str(row["lang"]); lang != "es" && SupportedLanguage(lang) {
		message["lang"] = lang
	}
	pub, _ := row["public_key"].([]byte)
	auth, _ := row["auth_secret"].([]byte)
	sub := &webpush.Subscription{Endpoint: endpoint, Keys: webpush.Keys{P256dh: base64.RawURLEncoding.EncodeToString(pub), Auth: base64.RawURLEncoding.EncodeToString(auth)}}
	transport := &pushTransport{handoff: handoff, dialTLS: cfg.dialTLS}
	resp, err := webpush.SendNotificationWithContext(ctx, []byte(jsonText(message)), sub, &webpush.Options{
		HTTPClient: transport, Subscriber: cfg.contact, VAPIDPublicKey: cfg.public, VAPIDPrivateKey: cfg.private, Topic: str(row["id"]), Urgency: webpush.UrgencyNormal,
	})
	if transport.skipped {
		return "", ""
	}
	if err != nil {
		if transport.claimed {
			return "uncertain", ""
		}
		return "queued", ""
	}
	defer resp.Body.Close()
	switch status := resp.StatusCode; {
	case status == 404 || status == 410:
		return "gone", ""
	case status == 429 || status >= 500 && status < 600:
		return "queued", resp.Header.Get("Retry-After")
	case status >= 200 && status < 300:
		return "accepted", ""
	default:
		return "failed", ""
	}
}
