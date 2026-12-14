package domain_test

import (
	"bufio"
	"bytes"
	"crypto/tls"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"flag"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/Ulzuhan/trippanel/internal/domain"
	"github.com/Ulzuhan/trippanel/internal/web"
)

func fakeMailbox(c net.Conn) {
	defer c.Close()
	_, _ = io.WriteString(c, "* OK test mailbox\r\n")
	opened, signedIn := false, false
	scan := bufio.NewScanner(c)
	for scan.Scan() {
		tag, cmd, ok := strings.Cut(scan.Text(), " ")
		if !ok {
			return
		}
		status := "OK done"
		const raw = "From: reservas@operador.example\r\nSubject: =?utf-8?q?Confirmaci=C3=B3n_de_ferry?=\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\nBillete de ferry para revisar\r\n"
		switch {
		case cmd == "CAPABILITY":
			_, _ = io.WriteString(c, "* CAPABILITY IMAP4rev1\r\n")
		case strings.HasPrefix(cmd, "LOGIN "):
			signedIn = strings.Contains(cmd, "viajero") && strings.Contains(cmd, "clave-de-prueba")
			if !signedIn {
				status = "NO invalid credentials"
			}
		case signedIn && strings.HasPrefix(cmd, "EXAMINE ") && strings.Contains(cmd, "Filipinas"):
			_, _ = io.WriteString(c, "* FLAGS (\\Seen)\r\n* 1 EXISTS\r\n* OK [UIDVALIDITY 17] test\r\n* OK [UIDNEXT 3] test\r\n")
			opened = true
		case opened && strings.HasPrefix(cmd, "UID SEARCH UID 1:2"):
			_, _ = io.WriteString(c, "* SEARCH 2\r\n")
		case opened && strings.HasPrefix(cmd, "UID FETCH 2 ") && strings.Contains(cmd, "RFC822.SIZE"):
			_, _ = fmt.Fprintf(c, "* 1 FETCH (UID 2 RFC822.SIZE %d)\r\n", len(raw))
		case opened && strings.HasPrefix(cmd, "FETCH 1 ") && strings.Contains(cmd, "BODY.PEEK[]<0.4194305>") && strings.Contains(cmd, "UID"):
			_, _ = fmt.Fprintf(c, "* 1 FETCH (BODY[]<0> {%d}\r\n%s UID 2)\r\n", len(raw), raw)
		default:
			status = "NO forbidden"
		}
		_, _ = fmt.Fprintf(c, "%s %s\r\n", tag, status)
	}
}

func imapLab(t *testing.T, browser bool) (*domain.App, string) {
	t.Helper()
	dir := t.TempDir()
	tlsFixture := httptest.NewTLSServer(http.NotFoundHandler())
	cert := tlsFixture.TLS.Certificates[0]
	tlsFixture.Close()
	ca := filepath.Join(dir, "trusted.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: cert.Certificate[0]}), 0600); err != nil {
		t.Fatal(err)
	}
	listener, err := tls.Listen("tcp4", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { listener.Close() })
	go func() {
		for {
			c, err := listener.Accept()
			if err != nil {
				return
			}
			go fakeMailbox(c)
		}
	}()
	host, port, _ := net.SplitHostPort(listener.Addr().String())
	t.Setenv("TRIPPANEL_AUTH_MODE", "local")
	t.Setenv("SSL_CERT_FILE", ca)
	t.Setenv("TRIPPANEL_IMAP_HOST", host)
	t.Setenv("TRIPPANEL_IMAP_PORT", port)
	t.Setenv("TRIPPANEL_IMAP_KEY", base64.StdEncoding.EncodeToString([]byte(fakeID()[:32])))
	app, err := domain.NewApp(filepath.Join(dir, "mail.sqlite"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { app.DB.Close() })
	if err := app.Workers(t.Context()); err != nil {
		t.Fatal(err)
	}
	var handler http.Handler = app
	if browser {
		handler, err = web.Frontend(app, "../../web")
		if err != nil {
			t.Fatal(err)
		}
	}
	server := httptest.NewServer(handler)
	t.Cleanup(server.Close)
	return app, server.URL
}

func TestImapBrowser(t *testing.T) {
	args := flag.Args()
	if len(args) == 0 {
		t.Skip("browser command not supplied")
	}
	_, base := imapLab(t, true)
	command := exec.CommandContext(t.Context(), args[0], append(args[1:], base)...)
	command.Dir = "../.."
	command.Stdout = os.Stdout
	command.Stderr = os.Stderr
	if err := command.Run(); err != nil {
		t.Fatal(err)
	}
}

func TestReadOnlyIMAP(t *testing.T) {
	app, base := imapLab(t, false)
	jar, _ := cookiejar.New(nil)
	client := &http.Client{Jar: jar}
	post := func(path string, payload data, status int) data {
		t.Helper()
		b, _ := json.Marshal(payload)
		resp, err := client.Post(base+path, "application/json", bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		body, _ := io.ReadAll(resp.Body)
		if resp.StatusCode != status || bytes.Contains(body, []byte("clave-de-prueba")) {
			t.Fatalf("%s %d %s", path, resp.StatusCode, body)
		}
		var out data
		if err = json.Unmarshal(body, &out); err != nil {
			t.Fatal(err)
		}
		return out
	}
	post("/api/session", data{}, 200)
	id := post("/api/trips", data{"title": "Lisboa", "date": "2027-01-01", "timezone": "Europe/Lisbon", "name": "Alex"}, 200)["id"].(string)
	path := "/api/trips/" + id + "/mail/imap"
	connect := data{"action": "connect", "username": "viajero", "password": "incorrecta", "folder": "Filipinas & Cebú", "automatic": false}
	post(path, connect, 422)
	connect["password"] = "clave-de-prueba"
	src := post(path, connect, 200)["source"].(data)
	post(path, connect, 409)
	for range 2 {
		result := post(path, data{"action": "sync", "id": src["id"]}, 200)["source"].(data)
		if result["processed"] != float64(1) || result["skipped"] != float64(0) {
			t.Fatal(result)
		}
	}
	var subject string
	if err := app.DB.QueryRow("SELECT subject FROM mail_receipts").Scan(&subject); err != nil || subject != "Confirmación de ferry" {
		t.Fatal(err, subject)
	}
	var sealed []byte
	if err := app.DB.QueryRow("SELECT sealed FROM imap_sources").Scan(&sealed); err != nil || bytes.Contains(sealed, []byte("clave-de-prueba")) {
		t.Fatal("invalid mailbox seal")
	}
	post(path, data{"action": "disconnect", "id": src["id"]}, 200)
	post(path, data{"action": "sync", "id": src["id"]}, 409)
}
