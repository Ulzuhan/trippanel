package domain

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"os"
	"regexp"
	"strings"
	"time"
)

// The browser must hold both independent sessions. This is not an account
// token. The proof binds one short-lived operation to both origins and the
// subject the receiving app already knows. Never put it in a URL or a draft.
type tabUpConfig struct {
	origin string
	secret []byte
}

func configureTabUp(a *Auth) (tabUpConfig, error) {
	origin := strings.TrimRight(strings.TrimSpace(os.Getenv("TRIPPANEL_TABUP_ORIGIN")), "/")
	file := strings.TrimSpace(os.Getenv("TRIPPANEL_TABUP_SECRET_FILE"))
	secret := strings.TrimSpace(os.Getenv("TRIPPANEL_TABUP_SECRET"))
	if origin == "" && file == "" && secret == "" {
		return tabUpConfig{}, nil
	}
	u, err := authURL(origin, false)
	if err != nil || u.Path != "" || a.Origin == "" || origin == a.Origin ||
		!tabUpHost.MatchString(u.Host) || origin != u.Scheme+"://"+u.Host {
		return tabUpConfig{}, errors.New("TabUp requires a separate origin and account authentication")
	}
	if (file == "") == (secret == "") {
		return tabUpConfig{}, errors.New("configure exactly one TabUp secret source")
	}
	if file != "" {
		b, err := os.ReadFile(file)
		if err != nil {
			return tabUpConfig{}, errors.New("cannot read TRIPPANEL_TABUP_SECRET_FILE")
		}
		secret = strings.TrimSpace(string(b))
	}
	if len(secret) < 32 || len(secret) > 256 {
		return tabUpConfig{}, errors.New("invalid TabUp secret length")
	}
	return tabUpConfig{origin, []byte(secret)}, nil
}

func (a *App) TabUpOrigin() string { return a.tabUp.origin }

var tabUpHost = regexp.MustCompile(`^(?:[a-z0-9][a-z0-9.-]*|\[::1\])(?::[0-9]{1,5})?$`)
var tabUpID = regexp.MustCompile(`^[a-f0-9]{8,32}$`)
var tabUpReceipt = regexp.MustCompile(`^[a-f0-9]{64}$`)
var tabUpKinds = map[string]bool{"ferry": true, "flight": true, "stay": true, "food": true, "transport": true, "activity": true, "other": true}

func (q *Request) tabUpTransfer(id string) M {
	cfg := q.App.tabUp
	if q.MCP || cfg.origin == "" || !itemID.MatchString(id) || q.R.ContentLength > 16384 {
		fail(404, "Ruta desconocida.")
	}
	q.Writer()
	// Do not use the trip's title or even the cost's name for the description.
	cost := q.One(`SELECT c.day,c.version FROM costs c JOIN trips t ON t.id=c.trip
   WHERE c.trip=? AND c.id=? AND c.owner=? AND c.deleted=0 AND c.shared=1 AND c.units>0 AND t.demo=0`, q.Trip, id, q.Member["id"])
	a := q.App.Auth
	subject := str(q.One("SELECT subject FROM account_identities WHERE principal=? AND issuer=?", q.Session, a.issuer)["subject"])
	if cost == nil || subject == "" {
		fail(404, "Coste no disponible.")
	}
	d := q.Data
	op := str(d["op"])
	// Stable across retries, edits, group changes and secret rotation.
	key := digest(jsonText([]string{"tabup/v1", q.Session, q.Trip, id}))
	body := M{"key": key, "op": op, "issued": time.Now().Unix()}
	var local []string
	if op == "check" && d["badges"] == true {
		var others []string
		for _, row := range q.Rows("SELECT id FROM costs WHERE trip=? AND id<>? AND owner=? AND deleted=0 AND shared=1 AND units>0 ORDER BY day DESC,rowid LIMIT 100", q.Trip, id, q.Member["id"]) {
			oid := str(row["id"])
			local = append(local, oid)
			others = append(others, digest(jsonText([]string{"tabup/v1", q.Session, q.Trip, oid})))
		}
		if len(others) > 0 {
			body["others"] = others
		}
	}
	switch op {
	case "list", "check":
		// No booking data or amount is required to check a receipt or list groups.
	case "quote", "confirm":
		if version(d) != num(cost["version"]) {
			fail(409, "El coste ha cambiado. Revisa la versión actual.")
		}
		kind, group, payer, code := str(d["kind"]), str(d["group"]), str(d["payer"]), str(d["currency"])
		people := arr(d["people"])
		digits, supported := currencyDigits[code]
		if !tabUpKinds[kind] || !tabUpID.MatchString(group) || !tabUpID.MatchString(payer) ||
			len(people) < 1 || len(people) > 256 || !supported || len(code) != 3 {
			fail(400, "JSON no válido.")
		}
		seen := map[string]bool{}
		for _, raw := range people {
			person, ok := raw.(string)
			if !ok || !tabUpID.MatchString(person) || seen[person] {
				fail(400, "JSON no válido.")
			}
			seen[person] = true
		}
		units := q.parseAmount(d["amount"], min(num(digits), 2))
		if units <= 0 || units > 1000000000*10000 {
			fail(400, "JSON no válido.")
		}
		body["kind"], body["group"], body["payer"], body["people"] = kind, group, payer, people
		body["currency"], body["cents"], body["day"] = code, units/100, cost["day"]
		body["version"], body["lang"] = cost["version"], q.Lang
		if op == "confirm" {
			stamp := str(d["stamp"])
			if !tabUpReceipt.MatchString(stamp) {
				fail(400, "JSON no válido.")
			}
			body["stamp"] = stamp
		}
	default:
		fail(400, "JSON no válido.")
	}
	payload := jsonText(body)
	mac := hmac.New(sha256.New, cfg.secret)
	mac.Write([]byte(jsonText([]string{"trippanel-tabup-v1", a.Origin, cfg.origin, a.issuer, subject, payload})))
	result := M{"payload": payload, "proof": hex.EncodeToString(mac.Sum(nil))}
	if len(local) > 0 {
		result["local"] = local
	}
	return result
}
