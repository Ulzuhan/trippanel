package domain

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"maps"
	"net/url"
	"slices"
	"strings"
	"sync"
	"time"
)

const (
	credentialLife      = 30 * 86400
	credentialPickup    = 600
	renewalPeriod       = 900
	credentialRevoked   = "La credencial ha caducado o se ha revocado."
	credentialSuspended = "Credencial suspendida. Vuelve a crearla desde TripPanel con Account."
	credentialRequired  = "Se requiere una credencial de asistente vigente."
	tooManyScopes       = "Los permisos solicitados exceden los de tu cuenta."
)

var roleScopes = map[string][]string{
	"viewer":      {"read"},
	"contributor": {"read", "contribute"},
	"reviewer":    {"read", "contribute", "review"},
}
var accountScopes = []string{"read", "contribute", "review", "manage", "delete"}

func intersectScopes(scopes, allowed []string) []string {
	effective := []string{}
	for _, s := range scopes {
		if slices.Contains(allowed, s) {
			effective = append(effective, s)
		}
	}
	return effective
}

func credentialScopes(row M) []string {
	var scopes []string
	if json.Unmarshal([]byte(str(row["scopes"])), &scopes) != nil || len(scopes) == 0 {
		fail(403, tooManyScopes)
	}
	return scopes
}

func requestedScopes(data M, allowed []string) (string, []string) {
	label := field(data, "label", 80, true)
	scopes := []string{}
	for _, v := range arr(data["scopes"]) {
		s, ok := v.(string)
		if !ok || !slices.Contains(allowed, s) {
			fail(403, tooManyScopes)
		}
		scopes = append(scopes, s)
	}
	if len(scopes) == 0 {
		fail(403, tooManyScopes)
	}
	slices.Sort(scopes)
	return label, slices.Compact(scopes)
}

func (q *Request) credentialDescription(row M) M {
	a := q.App.Auth
	scopes := credentialScopes(row)
	role := str(row["role"])
	allowed := roleScopes[role]
	if q.Trip != "" && truth(row["owner"]) && row["trip"] == nil {
		allowed = slices.Concat(allowed, []string{"manage", "delete"})
	}
	effective := scopes
	if row["trip"] != nil || q.Trip != "" {
		effective = intersectScopes(scopes, allowed)
	}
	item := M{"id": row["id"], "label": row["label"], "expires": row["expires"], "used": row["used"], "scopes": scopes, "kind": "manual"}
	if row["renewed"] != nil && a.Origin != "" {
		item["checked"] = row["renewed"]
	}
	if row["client"] != nil {
		item["kind"] = "oauth"
		item["clientId"] = row["client"]
	}
	if row["trip"] != nil && role == "" {
		item["recovery"] = "membership"
	} else if row["client"] != nil && !q.activeRegistration(row, q.Session) {
		item["recovery"] = "registration"
	}
	switch {
	case truth(row["expired"]):
		item["status"] = "expired"
		effective = []string{}
	case truth(row["suspended"]) || row["binding"] != a.Binding || item["recovery"] != nil:
		item["status"] = "suspended"
		effective = []string{}
	case !slices.Equal(scopes, effective):
		item["status"] = "limited"
	default:
		item["status"] = "active"
	}
	item["effectiveScopes"] = effective
	return item
}

func (q *Request) credentialList() M {
	var trip any
	if q.Trip != "" {
		trip = q.Trip
	}
	rows := q.Rows(`SELECT c.id,c.label,c.scopes,c.trip,c.used,c.expires,c.binding,c.suspended,c.renewed,
		c.expires<=unixepoch() AS expired, m.role,t.title,m.id=t.owner AS owner,g.client,g.redirect,g.resource
		FROM assistant_credentials c LEFT JOIN mcp_grants g ON g.credential=c.id
		LEFT JOIN members m ON m.trip=coalesce(c.trip,?) AND m.session=c.principal
		LEFT JOIN trips t ON t.id=m.trip
		WHERE c.principal=? AND c.secret IS NOT NULL AND g.code IS NULL
		AND (? IS NULL OR c.trip=? OR c.trip IS NULL) AND c.expires>unixepoch()-86400
		ORDER BY expired,c.trip IS NOT NULL,c.created DESC,c.rowid DESC`, trip, q.Session, trip, trip)
	items, wide := []M{}, []M{}
	for _, row := range rows {
		item := q.credentialDescription(row)
		if trip == nil {
			item["trip"] = row["trip"]
			item["tripTitle"] = row["title"]
		} else if row["trip"] == nil {
			item["accountWide"] = true
			wide = append(wide, item)
			continue
		}
		items = append(items, item)
	}
	out := M{"credentials": items}
	if q.App.Auth.Origin != "" {
		out["recheckMinutes"] = renewalPeriod / 60
	}
	if q.App.Auth.selfService {
		out["personalClients"] = q.personalClients()
	}
	if clients := q.App.Auth.clients; len(clients) > 0 {
		out["oauth"] = true
		out["clients"] = slices.Sorted(maps.Keys(clients))
	}
	if trip != nil {
		out["accountCredentials"] = wide
		out["tripTitle"] = q.One("SELECT title FROM trips WHERE id=?", trip)["title"]
		out["role"] = q.Member["role"]
	}
	return out
}

func (q *Request) issueLocal(trip any, label string, scopes []string) M {
	token, id := "tp_"+key(), key()
	q.Exec(`INSERT INTO assistant_credentials(id,principal,trip,label,secret,scopes,expires,binding)
		VALUES(?,?,?,?,?,?,unixepoch()+?,'local')`, id, q.Session, trip, label, digest(token), jsonText(scopes), credentialLife)
	return M{"id": id, "token": token}
}

func (q *Request) purgePending() {
	q.Exec("DELETE FROM assistant_credentials WHERE secret IS NULL AND created<=unixepoch()-?", credentialPickup)
}

// Re-check the client registration and current role after Account has
// completed the delegated flow. The user's browser keeps its original session.
func (q *Request) completeAssistant(request M, identity accountIdentity, continuation string) string {
	a := q.App.Auth
	allowed := accountScopes
	trip := str(request["trip"])
	if trip != "" {
		member := q.One("SELECT role FROM members WHERE trip=? AND session=?", trip, request["principal"])
		if member == nil {
			fail(404, "Viaje no disponible.")
		}
		allowed = roleScopes[str(member["role"])]
	}
	scopes := credentialScopes(request)
	if !slices.Equal(scopes, intersectScopes(scopes, allowed)) {
		fail(403, tooManyScopes)
	}
	q.purgePending()
	id := key()
	q.Exec(`INSERT INTO assistant_credentials(id,principal,trip,label,scopes,expires,binding,subject,sid,sealed,renewed)
		VALUES(?,?,?,?,?,unixepoch()+?,?,?,?,?,unixepoch())`, id, request["principal"], request["trip"], request["label"], request["scopes"], credentialLife,
		a.Binding, identity.sub, identity.sid, a.seal(id, identity.refresh))
	if strings.HasPrefix(continuation, consentPrefix) {
		var query map[string]string
		if json.Unmarshal([]byte(strings.TrimPrefix(continuation, consentPrefix)), &query) != nil || !q.validAuthorization(query, str(request["principal"])) ||
			trip == "" || !slices.Equal(scopes, intersectScopes(scopes, oauthScopes(query))) {
			fail(403, "Origen no permitido.")
		}
		return q.issueCode(query, id)
	}
	if trip != "" {
		return "/?viaje=" + url.QueryEscape(trip) + "&asistente=" + url.QueryEscape(id)
	}
	return "/?asistente=" + url.QueryEscape(id)
}

func (q *Request) Credentials() any {
	a := q.App.Auth
	if a.selfService && q.Trip == "" && q.Write && len(q.Action) >= 2 && q.Action[1] == "clients" {
		return q.manageClient()
	}
	var trip any
	allowed := accountScopes
	if q.Trip != "" {
		trip = q.Trip
		allowed = roleScopes[str(q.Member["role"])]
	}
	if len(q.Action) == 1 {
		if !q.Write {
			return q.credentialList()
		}
		label, scopes := requestedScopes(q.Data, allowed)
		if a.Origin == "" {
			return q.issueLocal(trip, label, scopes)
		}
		next := "/"
		if q.Trip != "" {
			next += "?viaje=" + url.QueryEscape(q.Trip)
		}
		return M{"url": q.startAccount(next, M{"trip": trip, "label": label, "scopes": scopes})}
	}
	if q.Write && len(q.Action) == 3 {
		id := q.Action[1]
		switch q.Action[2] {
		case "token":
			q.purgePending()
			token := "tp_" + key()
			collected := q.One(`UPDATE assistant_credentials SET secret=? WHERE id=? AND principal=? AND secret IS NULL
				AND suspended IS NULL AND binding=? AND expires>unixepoch() AND (? IS NULL OR trip=?) RETURNING id`,
				digest(token), id, q.Session, a.Binding, trip, trip)
			if collected == nil {
				q.Reopen()
				fail(404, "La credencial ya se ha entregado o ha caducado. Crea otra.")
			}
			return M{"id": id, "token": token}
		case "reduce":
			return q.reduceCredential(id)
		case "revoke":
			row := q.One("DELETE FROM assistant_credentials WHERE id=? AND principal=? AND (? IS NULL OR trip=?) RETURNING *", id, q.Session, trip, trip)
			result := M{}
			if row != nil && a.Origin != "" {
				result["provider"] = "unconfirmed"
				q.Reopen(func() {
					if a.closeGrant(row) {
						result["provider"] = "closed"
					}
				})
			}
			return result
		}
	}
	fail(404, "Ruta desconocida.")
	return nil
}

// Reduce a collected grant in place, never mint a broader grant. Keep the
// original id, expiry and revision history. Older releases also enforce the
// narrower scope set, without relying on a separate table or a UI filter.
func (q *Request) reduceCredential(id string) M {
	if q.Trip == "" || q.Data["confirmed"] != true {
		fail(400, "Confirma la operación para continuar.")
	}
	row := q.One(`SELECT c.*,g.client,g.redirect,g.resource FROM assistant_credentials c
		LEFT JOIN mcp_grants g ON g.credential=c.id
		WHERE c.id=? AND c.trip=? AND c.principal=? AND c.binding=? AND c.suspended IS NULL
		  AND c.secret IS NOT NULL AND c.expires>unixepoch() AND g.code IS NULL`, id, q.Trip, q.Session, q.App.Auth.Binding)
	if row == nil || row["client"] != nil && !q.activeRegistration(row, q.Session) {
		fail(404, "Asistente no disponible.")
	}
	prior := credentialScopes(row)
	allowed := intersectScopes(prior, roleScopes[str(q.Member["role"])])
	_, scopes := requestedScopes(M{"label": row["label"], "scopes": q.Data["scopes"]}, allowed)
	if !slices.Equal(prior, scopes) {
		if jsonText(q.Data["previous"]) != jsonText(prior) {
			fail(409, "Los permisos han cambiado. Vuelve a abrir la lista de asistentes.")
		}
		q.Exec("UPDATE assistant_credentials SET scopes=? WHERE id=? AND principal=? AND trip=?", jsonText(scopes), id, q.Session, q.Trip)
	}
	return M{"scopes": scopes}
}

// CloseGrants is best effort and runs after the local revocation has committed.
func (a *Auth) CloseGrants(rows []M) {
	for _, row := range rows {
		a.closeGrant(row)
	}
}

// Never revoke the whole application's grant for a single assistant. Some
// providers do not support signing out an individual delegated session.
func (a *Auth) closeGrant(row M) bool {
	if a.Origin == "" || a.logoutUnsupported.Load() || row["binding"] != a.Binding {
		return false
	}
	sealed, _ := row["sealed"].([]byte)
	if refresh := a.unseal(str(row["id"]), sealed); refresh != "" {
		_, _, access := a.renew(str(row["subject"]), refresh)
		return a.logout(access)
	}
	return false
}

// A single-use refresh must not be exchanged twice when several MCP calls
// arrive together. Wait outside SQLite, then read the grant again.
var renewalLocks [64]sync.Mutex

func (q *Request) renewCredential(row M) {
	a := q.App.Auth
	id := str(row["id"])
	index := sha256.Sum256([]byte(id))[0] % 64
	var lock *sync.Mutex
	defer func() {
		if lock != nil {
			lock.Unlock()
		}
	}()
	q.Reopen(func() {
		lock = &renewalLocks[index]
		lock.Lock()
	})
	row = q.One("SELECT * FROM assistant_credentials WHERE id=? AND expires>unixepoch()", id)
	if row == nil {
		fail(401, credentialRevoked)
	}
	if row["suspended"] != nil || row["binding"] != a.Binding {
		fail(401, credentialSuspended)
	}
	if int64(num(row["renewed"])) > time.Now().Unix()-renewalPeriod {
		return
	}
	sealed, _ := row["sealed"].([]byte)
	refresh := a.unseal(id, sealed)
	if refresh == "" {
		q.Exec("UPDATE assistant_credentials SET suspended='sello',sealed=NULL WHERE id=?", id)
		q.Reopen()
		fail(401, credentialSuspended)
	}
	// Once Account consumes the refresh token, a disconnected MCP client
	// must not make us lose its replacement. Only the rotation is detached.
	// Reopen still uses the original context for any subsequent tool call.
	q.Reopen(func() {
		verdict, rotated, access := a.renew(str(row["subject"]), refresh)
		ctx, cancel := context.WithTimeout(context.WithoutCancel(q.R.Context()), 12*time.Second)
		defer cancel()
		save := &Request{App: q.App, R: q.R.WithContext(ctx)}
		save.Reopen()
		defer save.Tx.Rollback()
		save.saveRotation(id, sealed, verdict, rotated, access)
	})
}

func (q *Request) saveRotation(id string, sealed []byte, verdict, rotated, access string) {
	a := q.App.Auth
	current := q.One("SELECT * FROM assistant_credentials WHERE id=?", id)
	if current == nil {
		check(q.Tx.Rollback())
		a.logout(access)
		fail(401, credentialRevoked)
	}
	const unavailable = "Account no responde. Vuelve a intentarlo en unos minutos."
	currentSeal, _ := current["sealed"].([]byte)
	if !bytes.Equal(currentSeal, sealed) {
		if truth(current["suspended"]) {
			fail(401, credentialSuspended)
		}
		if int64(num(current["renewed"])) > time.Now().Unix()-renewalPeriod {
			return
		}
		fail(503, unavailable)
	}
	switch verdict {
	case "ok":
		q.Exec("UPDATE assistant_credentials SET sealed=?,renewed=unixepoch() WHERE id=?", a.seal(id, rotated), id)
		check(q.Tx.Commit())
	case "denied":
		q.Exec("UPDATE assistant_credentials SET suspended='account',sealed=NULL WHERE id=?", id)
		check(q.Tx.Commit())
		a.logout(access)
		fail(401, credentialSuspended)
	default:
		if rotated != "" {
			q.Exec("UPDATE assistant_credentials SET sealed=? WHERE id=?", a.seal(id, rotated), id)
			check(q.Tx.Commit())
		}
		fail(503, unavailable)
	}
}

type assistantGrant struct {
	row     M
	visible []string
	closing []M
}

func (q *Request) authenticateAssistant() *assistantGrant {
	prefix, token, _ := strings.Cut(q.R.Header.Get("Authorization"), " ")
	if len(q.R.Header.Values("Authorization")) != 1 || !strings.EqualFold(prefix, "bearer") || len(token) > 100 || !(strings.HasPrefix(token, "tp_") || strings.HasPrefix(token, "tpo_")) {
		fail(401, credentialRequired)
	}
	a := q.App.Auth
	lookup := func() M {
		row := q.One("SELECT * FROM assistant_credentials WHERE secret=? AND expires>unixepoch()", digest(token))
		if row == nil {
			fail(401, credentialRevoked)
		}
		if row["suspended"] != nil || row["binding"] != a.Binding {
			fail(401, credentialSuspended)
		}
		if strings.HasPrefix(token, "tpo_") && !q.activeRegistration(q.One("SELECT * FROM mcp_grants WHERE credential=? AND code IS NULL", row["id"]), str(row["principal"])) {
			fail(401, credentialRequired)
		}
		return row
	}
	row := lookup()
	if a.Origin != "" && q.Write && int64(num(row["renewed"])) <= time.Now().Unix()-renewalPeriod {
		q.renewCredential(row)
		row = lookup()
	}
	q.Session = str(row["principal"])
	q.Trip = str(row["trip"])
	visible := credentialScopes(row)
	if q.Trip != "" {
		q.Member = q.One("SELECT * FROM members WHERE trip=? AND session=?", q.Trip, q.Session)
		if q.Member == nil {
			fail(401, credentialRevoked)
		}
		visible = intersectScopes(visible, roleScopes[str(q.Member["role"])])
	}
	q.MCP = true
	q.MCPRead = slices.Contains(visible, "read")
	return &assistantGrant{row: row, visible: visible}
}
