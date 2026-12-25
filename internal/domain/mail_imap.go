package domain

import (
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"regexp"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/emersion/go-imap/v2"
	"github.com/emersion/go-imap/v2/imapclient"
	"github.com/emersion/go-sasl"
)

type imapConfig struct {
	host, port, binding string
	seal                cipher.AEAD
	tls                 *tls.Config
	slot                chan struct{}
}

const imapConnectionFailed = "No se pudo completar la conexión IMAP segura."
const imapReadFailed = "El servidor de correo no completó la lectura."

func loadIMAP(binding string) (*imapConfig, error) {
	host := strings.ToLower(strings.TrimSpace(os.Getenv("TRIPPANEL_IMAP_HOST")))
	port, secret := os.Getenv("TRIPPANEL_IMAP_PORT"), os.Getenv("TRIPPANEL_IMAP_KEY")
	if port == "" {
		port = "993"
	}
	if host == "" && secret == "" && port == "993" {
		return nil, nil
	}
	n, err := strconv.Atoi(port)
	key, decodeErr := base64.StdEncoding.DecodeString(strings.NewReplacer("-", "+", "_", "/").Replace(secret))
	if err != nil || n < 1 || n > 65535 || decodeErr != nil || len(key) != 32 || !regexp.MustCompile(`^[a-z0-9.-]{1,253}$`).MatchString(host) {
		return nil, errors.New("Configura el host, el puerto TLS y una clave IMAP de 32 bytes en base64.")
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, err
	}
	seal, err := cipher.NewGCMWithRandomNonce(block)
	if err != nil {
		return nil, err
	}
	tlsConfig := &tls.Config{ServerName: host, MinVersion: tls.VersionTLS12}
	if file := os.Getenv("SSL_CERT_FILE"); file != "" {
		data, err := os.ReadFile(file)
		if err != nil {
			return nil, err
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(data) {
			return nil, errors.New("Certificado IMAP no válido.")
		}
		tlsConfig.RootCAs = pool
	}
	scope := digest("[" + canonicalASCII(host) + ", " + strconv.Itoa(n) + ", " + canonicalASCII(binding) + "]")
	return &imapConfig{host: host, port: port, binding: scope, seal: seal, tls: tlsConfig, slot: make(chan struct{}, 1)}, nil
}

func imapAAD(row M) []byte {
	fields := []string{}
	for _, k := range []string{"id", "trip", "member", "principal", "binding", "username", "folder"} {
		fields = append(fields, str(row[k]))
	}
	return []byte(identityContext(fields...))
}

func (cfg *imapConfig) credential(row M) string {
	sealed, _ := row["sealed"].([]byte)
	value, err := cfg.seal.Open(nil, nil, sealed, imapAAD(row))
	if err != nil || !utf8.Valid(value) {
		fail(409, "La clave de la instalación ha cambiado. Desconecta y vuelve a enlazar la carpeta.")
	}
	return string(value)
}

func (cfg *imapConfig) open(ctx context.Context, row M, password string, process func(*imapclient.Client, int, int)) {
	address := net.JoinHostPort(cfg.host, cfg.port)
	dialer := tls.Dialer{NetDialer: &net.Dialer{Timeout: 10 * time.Second}, Config: cfg.tls}
	conn, err := dialer.DialContext(ctx, "tcp", address)
	if err != nil {
		fail(503, imapConnectionFailed)
	}
	defer conn.Close()
	timeout := time.AfterFunc(40*time.Second, func() { conn.Close() })
	defer timeout.Stop()
	stop := context.AfterFunc(ctx, func() { conn.Close() })
	defer stop()
	client := imapclient.New(conn, nil)
	defer client.Close()
	if err = client.WaitGreeting(); err != nil {
		fail(503, imapConnectionFailed)
	}
	user := str(row["username"])
	if client.Caps().Has(imap.AuthCap("PLAIN")) {
		err = client.Authenticate(sasl.NewPlainClient("", user, password))
	} else {
		err = client.Login(user, password).Wait()
	}
	if err != nil {
		var reply *imap.Error
		if errors.As(err, &reply) {
			fail(422, "El proveedor rechazó el acceso. Comprueba el usuario y la contraseña de aplicación.")
		}
		fail(503, imapConnectionFailed)
	}
	info, err := client.Select(str(row["folder"]), &imap.SelectOptions{ReadOnly: true}).Wait()
	if err != nil {
		fail(422, "El proveedor no permite abrir esa carpeta en modo de lectura.")
	}
	if info.UIDValidity == 0 {
		fail(503, "El proveedor no identifica la edición de esta carpeta.")
	}
	upper := 0
	if info.UIDNext > 0 {
		upper = int(info.UIDNext) - 1
	} else if info.NumMessages > 0 {
		found, err := client.Fetch(imap.SeqSetNum(info.NumMessages), &imap.FetchOptions{UID: true}).Collect()
		if err != nil || len(found) != 1 || found[0].UID == 0 {
			fail(503, "No se pudo localizar el último correo de la carpeta.")
		}
		upper = int(found[0].UID)
	}
	process(client, int(info.UIDValidity), upper)
}

func imapMessage(c *imapclient.Client, uid imap.UID) ([]byte, string) {
	meta, err := c.Fetch(imap.UIDSetNum(uid), &imap.FetchOptions{UID: true, RFC822Size: true}).Collect()
	if err != nil {
		fail(503, imapReadFailed)
	}
	if len(meta) == 0 {
		return nil, ""
	}
	if len(meta) != 1 || meta[0].UID != uid {
		fail(503, "La respuesta del proveedor no identifica el correo solicitado.")
	}
	size := meta[0].RFC822Size
	if size > maxMail {
		return nil, "Supera los 4 MiB."
	}
	// Fetch by sequence so servers may put the UID *after* a literal. Verify
	// that UID before retaining the body, since another client may expunge.
	cmd := c.Fetch(imap.SeqSetNum(meta[0].SeqNum), &imap.FetchOptions{UID: true, BodySection: []*imap.FetchItemBodySection{{Peek: true, Partial: &imap.SectionPartial{Size: maxMail + 1}}}})
	var body []byte
	var seen imap.UID
	count := 0
	for msg := cmd.Next(); msg != nil; msg = cmd.Next() {
		count++
		for item := msg.Next(); item != nil; item = msg.Next() {
			switch x := item.(type) {
			case imapclient.FetchItemDataUID:
				seen = x.UID
			case imapclient.FetchItemDataBodySection:
				if x.Literal == nil || x.Literal.Size() > maxMail+1 {
					fail(503, "El servidor de correo devolvió un bloque demasiado grande.")
				}
				body, err = io.ReadAll(io.LimitReader(x.Literal, maxMail+1))
				if err != nil {
					fail(503, imapReadFailed)
				}
			}
		}
	}
	if err := cmd.Close(); err != nil {
		fail(503, imapReadFailed)
	}
	if count == 0 {
		return nil, ""
	}
	if count != 1 || seen != uid || body == nil || int64(len(body)) != size {
		fail(503, "El proveedor no entregó el correo completo.")
	}
	return body, ""
}

func (q *Request) imapSettings() M {
	cfg := q.App.mailConfig().imap
	host := ""
	if cfg != nil {
		host = cfg.host
	}
	row := q.One(`SELECT id,binding,username,folder,automatic,checked,processed,skipped,issue,status FROM imap_sources
		WHERE trip=? AND member=? AND principal=?`, q.Trip, q.Member["id"], q.Session)
	if row != nil {
		row["available"] = cfg != nil && row["binding"] == cfg.binding
		delete(row, "binding")
	}
	return M{"host": host, "source": row}
}

func (q *Request) checkMailboxAccess(row M, manual bool) {
	q.Session = str(row["principal"])
	q.SelectTrip(str(row["trip"]))
	q.Writer()
	if q.Member["id"] != row["member"] || manual && q.currentPrincipal() != q.Session || !q.activePrincipal(q.Session) {
		fail(401, "Vuelve a entrar en TripPanel para leer la carpeta.")
	}
}

func (q *Request) connectMailbox(cfg *imapConfig) {
	user := field(q.Data, "username", 254, true)
	folder := field(q.Data, "folder", 255, true)
	password, _ := q.Data["password"].(string)
	automatic, ok := q.Data["automatic"].(bool)
	if !ok || password == "" || utf8.RuneCountInString(password) > 1024 || strings.IndexFunc(user+folder+password, func(c rune) bool { return c < 32 || c == 127 }) >= 0 {
		fail(400, "Revisa la carpeta, el usuario y la contraseña de aplicación.")
	}
	row := M{"id": key(), "trip": q.Trip, "member": q.Member["id"], "principal": q.Session, "binding": cfg.binding, "username": user, "folder": folder}
	var epoch int
	q.Reopen(func() {
		cfg.open(q.R.Context(), row, password, func(_ *imapclient.Client, validity, _ int) { epoch = validity })
	})
	q.checkMailboxAccess(row, true)
	sealed := cfg.seal.Seal(nil, nil, []byte(password), imapAAD(row))
	inserted := q.One(`INSERT OR IGNORE INTO imap_sources(id,trip,member,principal,binding,username,folder,sealed,automatic,epoch)
		VALUES(?,?,?,?,?,?,?,?,?,?) RETURNING id`, row["id"], q.Trip, q.Member["id"], q.Session, cfg.binding, user, folder, sealed, automatic, epoch)
	if inserted == nil {
		fail(409, "Ya hay una carpeta conectada a este viaje y perfil.")
	}
}

func (q *Request) receiveIMAP(raw []byte) (issue string) {
	q.Exec("SAVEPOINT imap_message")
	defer func() {
		if v := recover(); v != nil {
			p, ok := v.(Problem)
			if !ok || !(p.Status == 400 || p.Status == 413 || p.Status == 415 || p.Status == 422) {
				panic(v)
			}
			q.Exec("ROLLBACK TO imap_message")
			issue = "Formato de correo o adjunto incompatible."
		}
		q.Exec("RELEASE imap_message")
	}()
	q.receiveDelivery(raw, "", nil, "imap")
	return ""
}

func (q *Request) syncMailbox(cfg *imapConfig, source M, manual bool) {
	claim := key()
	if q.One(`UPDATE imap_sources SET claim=?,lease=unixepoch()+120 WHERE id=? AND lease<=unixepoch()
		AND (? OR (automatic=1 AND due<=unixepoch())) RETURNING id`, claim, source["id"], manual) == nil {
		fail(409, "La carpeta ya se está leyendo.")
	}
	app, ctx := q.App, q.R.Context()
	defer func() {
		if v := recover(); v != nil {
			if q.Tx != nil {
				q.Tx.Rollback()
				q.Tx = nil
			}
			status := "Lectura interrumpida."
			if p, ok := v.(Problem); ok {
				status = p.Message
			}
			_, _ = app.DB.Exec("UPDATE imap_sources SET status=?,due=unixepoch()+900,lease=0,claim=NULL WHERE id=? AND claim=?", status, source["id"], claim)
			panic(v)
		}
	}()
	authorized := func(fn func(*Request)) {
		app.mailTx(ctx, func(tx *Request) {
			tx.R = q.R
			if tx.One("UPDATE imap_sources SET lease=unixepoch()+120 WHERE id=? AND claim=? AND (? OR automatic=1) RETURNING id", source["id"], claim, manual) == nil {
				fail(409, "La conexión se ha interrumpido.")
			}
			tx.checkMailboxAccess(source, manual)
			if fn != nil {
				fn(tx)
			}
		})
	}
	checkpoint := func(uid int, raw []byte, issue string) {
		authorized(func(tx *Request) {
			if raw != nil {
				issue = tx.receiveIMAP(raw)
			}
			tx.Exec(`UPDATE imap_sources SET cursor=?,checked=unixepoch(),processed=processed+?,skipped=skipped+?,
				issue=CASE WHEN ?='' THEN issue ELSE ? END WHERE id=?`, uid, raw != nil && issue == "", issue != "", issue, fmt.Sprintf("UID %d · %s", uid, issue), source["id"])
		})
	}
	q.Reopen(func() {
		authorized(nil)
		cfg.open(ctx, source, cfg.credential(source), func(client *imapclient.Client, epoch, upper int) {
			cursor := num(source["cursor"])
			if epoch != num(source["epoch"]) {
				authorized(func(tx *Request) { tx.Exec("UPDATE imap_sources SET epoch=?,cursor=0 WHERE id=?", epoch, source["id"]) })
				cursor = 0
			}
			budget := 12
			deadline := time.Now().Add(25 * time.Second)
		scan:
			for i := 0; i < 8 && cursor < upper && budget > 0 && time.Now().Before(deadline); i++ {
				end := min(cursor+512, upper)
				set := imap.UIDSet{}
				set.AddRange(imap.UID(cursor+1), imap.UID(end))
				found, err := client.UIDSearch(&imap.SearchCriteria{UID: []imap.UIDSet{set}}, nil).Wait()
				if err != nil {
					fail(503, "El proveedor no pudo enumerar los correos.")
				}
				ranges, ok := found.All.(imap.UIDSet)
				if !ok || len(ranges) > 512 {
					fail(503, "El proveedor devolvió una lista de correos incoherente.")
				}
				for _, part := range ranges {
					if int(part.Start) <= cursor || int(part.Stop) > end || part.Stop < part.Start {
						fail(503, "El proveedor devolvió una lista de correos incoherente.")
					}
					for uid := int(part.Start); uid <= int(part.Stop); uid++ {
						if budget == 0 || time.Now().After(deadline) {
							break scan
						}
						authorized(nil)
						raw, issue := imapMessage(client, imap.UID(uid))
						checkpoint(uid, raw, issue)
						cursor = uid
						budget--
					}
				}
				if cursor < end {
					checkpoint(end, nil, "")
					cursor = end
				}
			}
			status, interval := "ok", 900
			if cursor < upper {
				status = "more"
				interval = 60
			}
			authorized(func(tx *Request) {
				tx.Exec("UPDATE imap_sources SET status=?,checked=unixepoch(),due=unixepoch()+?,lease=0,claim=NULL WHERE id=? AND claim=?", status, interval, source["id"], claim)
			})
		})
	})
}

func (q *Request) imapRoute() M {
	if !q.Write {
		return q.imapSettings()
	}
	cfg := q.App.mailConfig().imap
	d := q.Data
	source := q.One("SELECT * FROM imap_sources WHERE trip=? AND member=? AND principal=?", q.Trip, q.Member["id"], q.Session)
	if d["action"] != "connect" && (source == nil || d["id"] != source["id"]) {
		fail(409, "La conexión ha cambiado. Vuelve a abrir la bandeja.")
	}
	if d["action"] == "disconnect" {
		q.Exec("DELETE FROM imap_sources WHERE id=?", source["id"])
		return q.imapSettings()
	}
	if cfg == nil || source != nil && source["binding"] != cfg.binding {
		fail(409, "El proveedor IMAP no está disponible para esta conexión.")
	}
	switch d["action"] {
	case "automatic":
		enabled, ok := d["enabled"].(bool)
		if !ok {
			fail(400, "Acción de carpeta desconocida.")
		}
		q.Exec("UPDATE imap_sources SET automatic=? WHERE id=?", enabled, source["id"])
	case "connect", "sync":
		if d["action"] == "connect" && source != nil {
			fail(409, "Desconecta primero la carpeta actual.")
		}
		select {
		case cfg.slot <- struct{}{}:
			defer func() { <-cfg.slot }()
		default:
			fail(429, "Hay otra carpeta en lectura. Inténtalo en un momento.")
		}
		if d["action"] == "connect" {
			q.connectMailbox(cfg)
		} else {
			q.syncMailbox(cfg, source, true)
		}
	default:
		fail(400, "Acción de carpeta desconocida.")
	}
	return q.imapSettings()
}

func (a *App) tickIMAP(ctx context.Context) {
	cfg := a.Mail.imap
	select {
	case cfg.slot <- struct{}{}:
		defer func() { <-cfg.slot }()
	default:
		return
	}
	a.mailTx(ctx, func(q *Request) {
		row := q.One("SELECT * FROM imap_sources WHERE automatic=1 AND binding=? AND due<=unixepoch() AND lease<=unixepoch() ORDER BY due,rowid LIMIT 1", cfg.binding)
		if row != nil {
			q.syncMailbox(cfg, row, false)
		}
	})
}
