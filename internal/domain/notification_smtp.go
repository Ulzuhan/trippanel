package domain

import (
	"bytes"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/smtp"
	"net/textproto"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

type smtpConfig struct {
	host, port, mode, sender, user, password string
}

var validDestination = regexp.MustCompile(`^[A-Za-z0-9_'%+.-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$`)

func validEmail(s string) bool { return len(s) <= 254 && validDestination.MatchString(s) }

func loadSMTP() (*smtpConfig, error) {
	if !configuredMail("TRIPPANEL_SMTP_") {
		return nil, nil
	}
	get := func(k string) string { return os.Getenv("TRIPPANEL_SMTP_" + k) }
	cfg := &smtpConfig{host: get("HOST"), port: get("PORT"), mode: get("MODE"), sender: get("FROM"), user: get("USER"), password: get("PASSWORD")}
	if _, set := os.LookupEnv("TRIPPANEL_SMTP_MODE"); !set {
		cfg.mode = "starttls"
	}
	if _, set := os.LookupEnv("TRIPPANEL_SMTP_PORT"); !set {
		cfg.port = "587"
		if cfg.mode == "tls" {
			cfg.port = "465"
		}
	}
	port, err := strconv.Atoi(cfg.port)
	if err != nil || port < 1 || port > 65535 || cfg.host == "" || !validEmail(cfg.sender) ||
		!slices.Contains([]string{"tls", "starttls", "local"}, cfg.mode) || (cfg.user == "") != (cfg.password == "") ||
		cfg.mode == "local" && (cfg.user != "" || !slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, cfg.host)) {
		return nil, errors.New("Comprueba la configuración TRIPPANEL_SMTP.")
	}
	return cfg, nil
}

func (cfg *smtpConfig) message(row M, text string) []byte {
	subject := map[string]string{"verify": "Verifica tu correo en TripPanel", "change": "Cambio confirmado en TripPanel", "reminder": "Recordatorio de TripPanel"}[str(row["kind"])]
	subject = mime.QEncoding.Encode("UTF-8", Translate(str(row["lang"]), subject))
	_, domain, _ := strings.Cut(cfg.sender, "@")
	var b bytes.Buffer
	fmt.Fprintf(&b, "From: %s\r\nTo: %s\r\nMessage-ID: <%s@%s>\r\nDate: %s\r\nSubject: %s\r\n", cfg.sender, row["address"], row["id"], domain, time.Now().UTC().Format(time.RFC1123Z), subject)
	b.WriteString("MIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\n")
	writer := quotedprintable.NewWriter(&b)
	_, err := writer.Write([]byte(text + "\r\n"))
	check(err)
	check(writer.Close())
	return b.Bytes()
}

func smtpOutcome(err error, submitting bool) string {
	if err == nil {
		return "accepted"
	}
	var status *textproto.Error
	if errors.As(err, &status) {
		if status.Code >= 400 && status.Code < 500 {
			return "queued"
		}
		return "failed"
	}
	if submitting {
		return "uncertain"
	}
	return "queued"
}

type smtpLogin struct {
	username, password string
	step               int
}

func (auth *smtpLogin) Start(server *smtp.ServerInfo) (string, []byte, error) {
	if !server.TLS {
		return "", nil, errors.New("SMTP requiere TLS.")
	}
	return "LOGIN", nil, nil
}
func (auth *smtpLogin) Next(_ []byte, more bool) ([]byte, error) {
	if !more {
		return nil, nil
	}
	auth.step++
	switch auth.step {
	case 1:
		return []byte(auth.username), nil
	case 2:
		return []byte(auth.password), nil
	}
	return nil, errors.New("Respuesta SMTP no válida.")
}

func (cfg *smtpConfig) send(ctx context.Context, to string, handoff func() []byte) string {
	if !validEmail(to) {
		return "failed"
	}
	transport := &tls.Config{ServerName: cfg.host, MinVersion: tls.VersionTLS12}
	dialer := &net.Dialer{Timeout: 8 * time.Second}
	conn, err := dialer.DialContext(ctx, "tcp", net.JoinHostPort(cfg.host, cfg.port))
	if err != nil {
		return "queued"
	}
	defer conn.Close()
	_ = conn.SetDeadline(time.Now().Add(12 * time.Second))
	if cfg.mode == "tls" {
		conn = tls.Client(conn, transport)
	}
	client, err := smtp.NewClient(conn, cfg.host)
	if err != nil {
		return smtpOutcome(err, false)
	}
	defer client.Close()
	if cfg.mode == "starttls" {
		if err := client.StartTLS(transport); err != nil {
			return smtpOutcome(err, false)
		}
	}
	if cfg.user != "" {
		auth := smtp.PlainAuth("", cfg.user, cfg.password, cfg.host)
		if _, methods := client.Extension("AUTH"); !strings.Contains(methods, "PLAIN") && strings.Contains(methods, "LOGIN") {
			auth = &smtpLogin{username: cfg.user, password: cfg.password}
		}
		if err := client.Auth(auth); err != nil {
			return smtpOutcome(err, false)
		}
	}
	if err := client.Mail(cfg.sender); err != nil {
		return smtpOutcome(err, false)
	}
	if err := client.Rcpt(to); err != nil {
		return smtpOutcome(err, false)
	}
	raw := handoff()
	if raw == nil {
		return ""
	}
	writer, err := client.Data()
	if err != nil {
		return smtpOutcome(err, true)
	}
	if _, err = writer.Write(raw); err != nil {
		return smtpOutcome(err, true)
	}
	return smtpOutcome(writer.Close(), true)
}
