package domain

import (
	"bufio"
	"bytes"
	"context"
	"crypto/ecdh"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/textproto"
	"strings"
	"testing"
	"time"
)

func fakeSMTP(listener net.Listener, received chan<- string) {
	defer close(received)
	c, err := listener.Accept()
	if err != nil {
		return
	}
	defer c.Close()
	c.SetDeadline(time.Now().Add(10 * time.Second))
	_, _ = fmt.Fprint(c, "220 localhost SMTP\r\n")
	reader := textproto.NewReader(bufio.NewReader(c))
	for {
		line, err := reader.ReadLine()
		if err != nil {
			return
		}
		switch {
		case strings.HasPrefix(line, "EHLO "), strings.HasPrefix(line, "HELO "), strings.HasPrefix(line, "MAIL FROM:"), strings.HasPrefix(line, "RCPT TO:"):
			_, _ = fmt.Fprint(c, "250 OK\r\n")
		case line == "DATA":
			_, _ = fmt.Fprint(c, "354 ready\r\n")
			body, err := reader.ReadDotBytes()
			if err != nil {
				return
			}
			received <- string(body)
			_, _ = fmt.Fprint(c, "250 accepted\r\n")
			return
		default:
			_, _ = fmt.Fprint(c, "500 unexpected\r\n")
		}
	}
}

func TestSMTPConsentAndDelivery(t *testing.T) {
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	_, port, _ := net.SplitHostPort(listener.Addr().String())
	t.Setenv("TRIPPANEL_SMTP_HOST", "public.invalid")
	t.Setenv("TRIPPANEL_SMTP_FROM", "sender@example.invalid")
	t.Setenv("TRIPPANEL_SMTP_MODE", "local")
	t.Setenv("TRIPPANEL_SMTP_PORT", port)
	if _, err := loadSMTP(); err == nil {
		t.Fatal("clear SMTP outside loopback")
	}
	t.Setenv("TRIPPANEL_SMTP_HOST", "127.0.0.1")
	cfg, err := loadSMTP()
	if err != nil {
		t.Fatal(err)
	}
	lab := assistantLab(t)
	lab.app.Mail = &MailConfig{smtp: cfg}
	id := str(lab.call(t, "/api/demo", M{}, 200)["id"])
	path := "/api/trips/" + id + "/notifications"
	subscribe := M{"action": "subscribe", "lead": 60, "changes": true, "kinds": []string{"flight"}, "address": "alice@example.invalid"}
	pref := lab.call(t, path, subscribe, 200)
	if pref["state"] != "pending" || pref["proof"] != nil {
		t.Fatal("confirmation state incorrect")
	}
	lab.call(t, path, subscribe, 429)
	lab.call(t, path, M{"action": "confirm", "code": "invalid"}, 400)
	var code string
	if err := lab.app.DB.QueryRow("SELECT content FROM email_outbox").Scan(&code); err != nil {
		t.Fatal(err)
	}
	received := make(chan string, 1)
	go fakeSMTP(listener, received)
	if !lab.app.dispatchNotice(t.Context(), false, time.Now().Unix()) {
		t.Fatal("confirmation was not sent")
	}
	body := <-received
	if !strings.Contains(body, code) || !strings.Contains(body, "To: alice@example.invalid") || strings.Contains(body, "FICT-") {
		t.Fatal("invalid verification email")
	}
	active := lab.call(t, path, M{"action": "confirm", "code": code}, 200)
	if active["state"] != "active" {
		t.Fatal(active)
	}
	stamp := localInstant("2027-02-06", "14:00", "Asia/Manila").Unix()
	lab.app.mailTx(t.Context(), func(q *Request) {
		q.scheduleNotices(false, stamp)
		q.scheduleNotices(false, stamp)
		if len(q.Rows("SELECT * FROM email_outbox")) != 1 {
			t.Fatal("reminder missing or duplicated")
		}
		row, text := q.nextNotice(false, nil, stamp)
		if row["booking"] != "flight-a" || !strings.Contains(text, "14:55") || strings.Contains(text, "FICT-A7") {
			t.Fatal("reminder scope incorrect")
		}
		q.Exec("UPDATE email_subscriptions SET kinds='[]'")
		if _, text = q.nextNotice(false, row, stamp); text != "" {
			t.Fatal("queued reminder survived opt-out")
		}
	})
	lab.call(t, path, M{"action": "disable"}, 200)
	lab.call(t, path, subscribe, 429)
}

func TestPushConsentAndDelivery(t *testing.T) {
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	encoded := base64.RawURLEncoding.EncodeToString
	t.Setenv("TRIPPANEL_PUSH_PRIVATE_KEY", encoded(key.Bytes()))
	t.Setenv("TRIPPANEL_PUSH_CONTACT", "mailto:test@example.invalid")
	cfg, err := loadPush()
	if err != nil {
		t.Fatal(err)
	}
	lab := assistantLab(t)
	lab.app.Mail = &MailConfig{push: cfg}
	id := str(lab.call(t, "/api/demo", M{}, 200)["id"])
	path := "/api/trips/" + id + "/device-push"
	pub, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	device := authRandom()
	payload := M{"action": "save", "device": device, "endpoint": "https://push.invalid/service", "vapid": cfg.public, "changes": true,
		"lead": 60, "kinds": []string{"flight"}, "auth": encoded([]byte(authRandom()[:16])), "p256dh": encoded(pub.PublicKey().Bytes())}
	lab.call(t, path, payload, 400)
	payload["endpoint"] = "https://fcm.googleapis.com/fcm/send/test"
	if out := lab.call(t, path, payload, 200); out["state"] != "active" {
		t.Fatal("push was not saved")
	}
	payload["action"] = "status"
	if out := lab.call(t, path, payload, 200); out["state"] != "active" || out["auth"] != nil || out["endpoint"] != nil {
		t.Fatal("push disclosed subscription data")
	}
	requests := make(chan *http.Request, 1)
	cfg.dialTLS = func(_ context.Context, network, target string) (net.Conn, error) {
		if network != "tcp" || target != "fcm.googleapis.com:443" {
			t.Fatal("wrong push destination")
		}
		client, server := net.Pipe()
		go func() {
			defer server.Close()
			defer close(requests)
			r, err := http.ReadRequest(bufio.NewReader(server))
			if err != nil {
				return
			}
			body, err := io.ReadAll(r.Body)
			if err != nil {
				return
			}
			r.Body = io.NopCloser(bytes.NewReader(body))
			requests <- r
			_, _ = io.WriteString(server, "HTTP/1.1 410 Gone\r\nContent-Length: 0\r\n\r\n")
		}()
		return client, nil
	}
	stamp := localInstant("2027-02-06", "14:00", "Asia/Manila").Unix()
	lab.app.mailTx(t.Context(), func(q *Request) { q.scheduleNotices(true, stamp) })
	if !lab.app.dispatchNotice(t.Context(), true, stamp) {
		t.Fatal("missing push notification")
	}
	select {
	case r := <-requests:
		if r == nil || r.Header.Get("Content-Encoding") != "aes128gcm" || !strings.HasPrefix(r.Header.Get("Authorization"), "vapid ") || r.Header.Get("TTL") == "" {
			t.Fatal("invalid encrypted push")
		}
		body, _ := io.ReadAll(r.Body)
		if len(body) == 0 || bytes.Contains(body, []byte(id)) || bytes.Contains(body, []byte("FICT-A7")) {
			t.Fatal("push content is not private")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no outbound push request")
	}
	if out := lab.call(t, path, payload, 200); out["state"] != "off" {
		t.Fatal("expired endpoint not removed")
	}
	if pushDelay("700", stamp, 1) != 700 || pushDelay("999999", stamp, 4) != 86400 {
		t.Fatal("bad provider backoff")
	}
}

func TestMailVerificationAndDeduplication(t *testing.T) {
	t.Setenv("TRIPPANEL_MAIL_DOMAIN", "inbound.test")
	lab := assistantLab(t)
	id := str(lab.call(t, "/api/demo", M{}, 200)["id"])
	base := "/api/trips/" + id
	alias := str(lab.call(t, base+"/mail/address", M{"enabled": true}, 200)["address"])
	const sender = "reservas@aerolinea.example"
	lab.call(t, base+"/mail-rule/flight-a", M{"sender": sender}, 200)
	const raw = "From: reservas@aerolinea.example\r\nSubject: Reprogramación confirmada\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nLocalizador: FICT-A7\r\nFecha: 2027-02-06\r\nVuelo anterior: TPF204\r\nSalida anterior: 15:40\r\nNueva salida: 13:00\r\nNuevo vuelo: TPF202\r\nCierre de equipaje: 12:15"
	upload := func(mail string) M {
		return lab.call(t, base+"/mail/import", M{"file": base64.StdEncoding.EncodeToString([]byte(mail))}, 200)
	}
	forged := upload("Authentication-Results: example; dkim=pass\r\n" + strings.ReplaceAll(raw, "13:00", "13:15"))
	if forged["state"] != "proposal" || truth(forged["verified"]) {
		t.Fatalf("unverified message auto-approved: %v", forged["state"])
	}
	alert := upload(strings.ReplaceAll(raw, "Reprogramación confirmada", "[TripPanel precio] Oferta"))
	if alert["state"] != "price-alert" || alert["booking"] != nil {
		t.Fatal("price alert was attached")
	}
	for range 2 {
		var diagnostics bytes.Buffer
		if status := DeliverMail(lab.app.Path, alias, sender, strings.NewReader(raw), &diagnostics); status != 0 {
			t.Fatalf("local delivery %d: %s", status, diagnostics.String())
		}
	}
	inbox := arr(lab.call(t, base+"/mail", nil, 200)["receipts"])
	if len(inbox) != 3 || obj(inbox[0])["state"] != "automatic" {
		t.Fatalf("wrong mail state %v", inbox)
	}
	lab.call(t, base+"/mail/address", M{"enabled": false}, 200)
	if code := DeliverMail(lab.app.Path, alias, sender, strings.NewReader(raw), io.Discard); code != 67 {
		t.Fatal("revoked alias still delivers")
	}
}
