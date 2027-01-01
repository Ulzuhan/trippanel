package sessioncheck

import (
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// Keep a session on a second device. Losing Account, replacing its socket
// and restarting the tool must never revalidate the first device's cookie.
func TestAccountRestartAndReturn(t *testing.T) {
	const second = "44444444-4444-4444-a444-444444444444"
	dir, err := os.MkdirTemp("/tmp", "session-")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	socket := filepath.Join(dir, "check.sock")
	t.Setenv("LAB_ACCOUNT_SESSION_SOCKET", socket)
	t.Setenv("LAB_OIDC_CLIENT_ID", cli)
	t.Setenv("LAB_OIDC_ISSUER", "https://id.example.invalid/auth/v1")
	start := func(firstActive bool) *http.Server {
		t.Helper()
		ln, err := net.Listen("unix", socket)
		if err != nil {
			t.Fatal(err)
		}
		server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			var b struct{ Client, Subject, Session string }
			if json.NewDecoder(r.Body).Decode(&b) != nil || b.Client != cli || b.Subject != usr {
				http.Error(w, "invalid binding", http.StatusBadRequest)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			w.Header().Set("Cache-Control", "no-store")
			fmt.Fprintf(w, `{"active":%t}`, b.Session == second || (b.Session == sid && firstActive))
		})}
		go server.Serve(ln)
		t.Cleanup(func() { server.Close() })
		return server
	}
	connect := func() *Client {
		t.Helper()
		c, err := FromEnv("LAB")
		if err != nil || c == nil {
			t.Fatalf("no Account client: %v", err)
		}
		t.Cleanup(c.http.CloseIdleConnections)
		return c
	}
	expect := func(c *Client, session string, active bool, failure error) {
		t.Helper()
		if ok, err := c.Check(t.Context(), usr, session); ok != active || err != failure {
			t.Fatalf("active=%t err=%v, expected %t %v", ok, err, active, failure)
		}
	}
	account := start(true)
	candidate := connect()
	expect(candidate, sid, true, nil)
	expect(candidate, second, true, nil)
	if err := account.Close(); err != nil {
		t.Fatal(err)
	}
	expect(candidate, sid, false, ErrUnavailable)
	previous := connect()
	expect(previous, second, false, ErrUnavailable)
	start(false)
	for _, c := range []*Client{candidate, previous, connect()} {
		expect(c, sid, false, nil)
		expect(c, second, true, nil)
		expect(c, sid, false, nil)
	}
}
