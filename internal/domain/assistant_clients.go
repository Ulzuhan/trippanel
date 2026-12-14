package domain

import (
	"errors"
	"net/url"
	"os"
	"path"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"
)

// The colon can't occur in an operator-supplied client ID. A removed or
// disabled registration can never fall back to a public client.
const personalPrefix = "personal:"

var guidedClients = map[string]string{
	"codex":       "http://127.0.0.1:48191/callback",
	"claude-code": "http://localhost:48193/callback",
}

func (a *Auth) configureSelfService() error {
	switch os.Getenv("TRIPPANEL_MCP_SELF_SERVICE") {
	case "", "0":
		return nil
	case "1":
		a.selfService = true
	default:
		return errors.New("TRIPPANEL_MCP_SELF_SERVICE debe ser 0 o 1.")
	}
	for id, redirect := range guidedClients {
		for existing, uri := range a.clients {
			if (existing == id) != (uri == redirect) {
				return errors.New("Conflicto entre TRIPPANEL_MCP_CLIENTS y los clientes de la guía OAuth.")
			}
		}
		a.clients[id] = redirect
	}
	return nil
}

type oauthRegistration struct {
	redirect, owner, label string
}

// Public registration only sees Auth.clients. Personal clients are registered
// from an authenticated session and are looked up by opaque ID, never by URI.
func (q *Request) registration(id string) (oauthRegistration, bool) {
	a := q.App.Auth
	if uri, ok := a.clients[id]; ok {
		return oauthRegistration{redirect: uri, label: id}, true
	}
	if a.selfService && strings.HasPrefix(id, personalPrefix) {
		row := q.One("SELECT principal,redirect,label FROM mcp_clients WHERE id=? AND binding=?", id, a.Binding)
		if row != nil {
			return oauthRegistration{str(row["redirect"]), str(row["principal"]), str(row["label"])}, true
		}
	}
	return oauthRegistration{}, false
}

var (
	callbackDomain = regexp.MustCompile(`^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,61}[a-z0-9]$`)
	callbackPath   = regexp.MustCompile(`^/[a-zA-Z0-9_./~-]*$`)
)

// Accept the exact URI the user reviewed. No discovery or outgoing requests.
func (q *Request) validCallback(raw string) bool {
	u, err := authURL(raw, false)
	if err != nil || len(raw) > 1024 || u.String() != raw || !callbackPath.MatchString(u.Path) ||
		path.Clean(u.Path) != strings.TrimSuffix(u.Path, "/") || strings.Contains(raw, "*") {
		return false
	}
	host := strings.ToLower(u.Hostname())
	local := slices.Contains([]string{"localhost", "127.0.0.1", "::1"}, host)
	if (!local && (!callbackDomain.MatchString(host) || len(host) > 253)) || strings.HasSuffix(u.Host, ":") {
		return false
	}
	if local || u.Port() != "" {
		port, err := strconv.Atoi(u.Port())
		if err != nil || port < 1 || port > 65535 || strconv.Itoa(port) != u.Port() {
			return false
		}
	}
	origin, err := url.Parse(q.mcpOrigin())
	if err != nil || strings.EqualFold(origin.Hostname(), host) && (!local || origin.Port() == u.Port()) {
		return false
	}
	for _, uri := range q.App.Auth.clients {
		if raw == uri {
			return false
		}
	}
	return true
}

func (q *Request) personalClients() []M {
	return q.Rows("SELECT id,label,redirect FROM mcp_clients WHERE principal=? AND binding=? ORDER BY rowid DESC", q.Session, q.App.Auth.Binding)
}

func (q *Request) manageClient() M {
	a := q.App.Auth
	if q.Data["confirmed"] != true {
		fail(400, "Confirma la operación para continuar.")
	}
	if len(q.Action) == 2 {
		label := field(q.Data, "label", 48, true)
		if strings.IndexFunc(label, func(r rune) bool { return unicode.Is(unicode.Cf, r) }) >= 0 {
			fail(400, "Campo no válido.")
		}
		redirect, _ := q.Data["redirect"].(string)
		if !q.validCallback(redirect) {
			fail(400, "Revisa el retorno. Usa HTTPS con una ruta o una dirección local con puerto, sin parámetros ni fragmentos.")
		}
		clients := q.personalClients()
		for _, client := range clients {
			if client["redirect"] == redirect {
				if client["label"] == label {
					return client
				}
				fail(409, "Ya tienes un asistente con ese retorno. Ábrelo en la lista.")
			}
		}
		if len(clients) >= 10 {
			fail(409, "Ya tienes diez asistentes. Elimina uno antes de añadir otro.")
		}
		id := personalPrefix + key()
		q.Exec("INSERT INTO mcp_clients(id,principal,binding,label,redirect) VALUES(?,?,?,?,?)", id, q.Session, a.Binding, label, redirect)
		return M{"id": id, "label": label, "redirect": redirect}
	}
	if len(q.Action) == 4 && q.Action[3] == "remove" {
		id, err := url.PathUnescape(q.Action[2])
		if err != nil || !strings.HasPrefix(id, personalPrefix) {
			fail(404, "Asistente no disponible.")
		}
		if q.One("DELETE FROM mcp_clients WHERE id=? AND principal=? AND binding=? RETURNING id", id, q.Session, a.Binding) == nil {
			fail(404, "Asistente no disponible.")
		}
		// Delete outstanding codes and live credentials in the same transaction.
		grants := q.Rows(`DELETE FROM assistant_credentials WHERE principal=? AND binding=?
			AND id IN (SELECT credential FROM mcp_grants WHERE client=?) RETURNING *`, q.Session, a.Binding, id)
		if len(grants) > 0 {
			q.Reopen(func() { a.CloseGrants(grants) })
		}
		return M{}
	}
	fail(404, "Ruta desconocida.")
	return nil
}
