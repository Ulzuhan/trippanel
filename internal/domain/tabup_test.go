package domain

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func TestTabUpConfiguration(t *testing.T) {
	t.Setenv("TRIPPANEL_TABUP_ORIGIN", "")
	t.Setenv("TRIPPANEL_TABUP_SECRET_FILE", "")
	t.Setenv("TRIPPANEL_TABUP_SECRET", "")
	a := &Auth{Origin: "https://trips.example"}
	if c, err := configureTabUp(a); err != nil || c.origin != "" {
		t.Fatal("must be opt-in")
	}
	file := filepath.Join(t.TempDir(), "integration.key")
	if err := os.WriteFile(file, []byte(authRandom()), 0600); err != nil {
		t.Fatal(err)
	}
	t.Setenv("TRIPPANEL_TABUP_SECRET_FILE", file)
	for _, raw := range []string{"", "http://expenses.example", "https://trips.example", "https://expenses.example/abc", "https://expenses.example#x", "https://expenses.example?x"} {
		t.Setenv("TRIPPANEL_TABUP_ORIGIN", raw)
		if _, err := configureTabUp(a); err == nil {
			t.Fatalf("accepted %q", raw)
		}
	}
	t.Setenv("TRIPPANEL_TABUP_ORIGIN", "https://expenses.example/")
	if cfg, err := configureTabUp(a); err != nil || cfg.origin != "https://expenses.example" {
		t.Fatal(err)
	}
	if _, err := configureTabUp(&Auth{}); err == nil {
		t.Fatal("account required")
	}
}

func TestTabUpSecretSources(t *testing.T) {
	a := &Auth{Origin: "https://trips.example"}
	t.Setenv("TRIPPANEL_TABUP_ORIGIN", "https://expenses.example")
	t.Setenv("TRIPPANEL_TABUP_SECRET_FILE", "")
	for _, n := range []int{0, 31, 32, 256, 257} {
		s := strings.Repeat("z", n)
		t.Setenv("TRIPPANEL_TABUP_SECRET", " "+s+" ")
		c, err := configureTabUp(a)
		if (err == nil) != (n >= 32 && n <= 256) || (err == nil && string(c.secret) != s) {
			t.Fatalf("incorrect key validation at %d bytes", n)
		}
	}
	t.Setenv("TRIPPANEL_TABUP_SECRET", authRandom())
	t.Setenv("TRIPPANEL_TABUP_SECRET_FILE", filepath.Join(t.TempDir(), "missing"))
	if _, err := configureTabUp(a); err == nil || !strings.Contains(err.Error(), "exactly one") {
		t.Fatal("ambiguous configuration")
	}
	t.Setenv("TRIPPANEL_TABUP_SECRET_FILE", "")
	t.Setenv("TRIPPANEL_TABUP_ORIGIN", "")
	if _, err := configureTabUp(a); err == nil {
		t.Fatal("missing origin")
	}
}

func TestTabUpPrivateProjection(t *testing.T) {
	t.Setenv("TRIPPANEL_TABUP_SECRET", "")
	const from, to, issuer = "http://127.0.0.1:8765", "https://expenses.example", "https://login.example"
	const trip, member, cost = "123456789abcdef0", "alex", "fedcba0987654321"
	const principal, subject = "account:abc", "subject-42"
	secret := authRandom()
	file := filepath.Join(t.TempDir(), "integration.key")
	if err := os.WriteFile(file, []byte(secret), 0600); err != nil {
		t.Fatal(err)
	}
	for k, v := range map[string]string{
		"AUTH_MODE": "account", "OIDC_ISSUER": issuer, "OIDC_CLIENT_ID": "trippanel", "OIDC_CLIENT_SECRET": authRandom(),
		"OIDC_REQUIRED_GROUP": "trippanel", "OIDC_REDIRECT_URI": from + "/api/auth/callback",
		"TABUP_ORIGIN": to, "TABUP_SECRET_FILE": file,
	} {
		t.Setenv("TRIPPANEL_"+k, v)
	}
	app, err := NewApp(filepath.Join(t.TempDir(), "trips.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer app.DB.Close()
	token := key()
	lab := assistantTest{app: app, cookie: &http.Cookie{Name: app.Auth.cookieName("account"), Value: token}}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := app.DB.Exec(sql, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec("INSERT INTO sessions VALUES(?)", principal)
	exec("INSERT INTO account_identities VALUES(?,?,?)", issuer, subject, principal)
	exec("INSERT INTO account_sessions VALUES(?,?,?,?,unixepoch(),unixepoch()+120)", digest(token), principal, app.Auth.Binding, key())
	exec("INSERT INTO trips VALUES(?,'Private trip','2027-02-06','Asia/Manila',0,?,NULL)", trip, member)
	exec("INSERT INTO members VALUES(?,?,'Alex','reviewer',?,NULL)", trip, member, principal)
	exec("INSERT INTO costs(trip,id,owner,name,day,currency,units,digits,shared,version) VALUES(?,?,?,'My booking reference','2027-02-06','PHP',31500000,2,1,1)", trip, cost, member)
	path := "/api/trips/" + trip + "/tabup/" + cost
	check := lab.call(t, path, M{"op": "check"}, 200)
	if len(decode([]byte(str(check["payload"])))) != 3 {
		t.Fatal("check must contain only key, op and issued")
	}
	draft := M{"op": "quote", "payer": "cafecafe", "people": []string{"cafecafe", "aabbccdd"}, "group": "12345678", "amount": "31,50", "kind": "ferry", "currency": "EUR", "version": 1, "notes": "private note"}
	out := lab.call(t, path, draft, 200)
	payload := str(out["payload"])
	for _, bad := range []string{principal, subject, trip, cost, "Private trip", "My booking", "Alex", "private note", "PHP"} {
		if strings.Contains(payload, bad) {
			t.Fatalf("unexpected %q in payload", bad)
		}
	}
	data := decode([]byte(payload))
	if num(data["cents"]) != 3150 || data["day"] != "2027-02-06" || data["currency"] != "EUR" {
		t.Fatal("invalid projection")
	}
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte(jsonText([]string{"trippanel-tabup-v1", from, to, issuer, subject, payload})))
	if str(out["proof"]) != hex.EncodeToString(mac.Sum(nil)) {
		t.Fatal("missing subject binding")
	}
	draft["version"] = 2
	lab.call(t, path, draft, 409)
	draft["version"] = 1
	draft["people"] = []string{"cafecafe", "cafecafe"}
	lab.call(t, path, draft, 400)
	exec("UPDATE costs SET shared=0")
	lab.call(t, path, M{"op": "list"}, 404)
	exec("UPDATE costs SET shared=1, units=0")
	lab.call(t, path, M{"op": "list"}, 404)
	exec("UPDATE costs SET units=31500000")
	exec("UPDATE members SET role='viewer'")
	lab.call(t, path, M{"op": "list"}, 403)
}
