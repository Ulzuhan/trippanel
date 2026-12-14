package main

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

// The test client never follows the redirect. All traffic stays on loopback.
func (l *lab) reader(cookie, trip string) string {
	const callback = "https://lector.example/retorno"
	verifier, state := rand.Text()+rand.Text(), rand.Text()
	hash := sha256.Sum256([]byte(verifier))
	query := url.Values{"client_id": {"lector"}, "redirect_uri": {callback}, "resource": {origin + "/mcp"}, "response_type": {"code"}, "scope": {"read"}, "state": {state}, "code_challenge_method": {"S256"}, "code_challenge": {base64.RawURLEncoding.EncodeToString(hash[:])}}
	path := "/oauth/authorize?" + query.Encode()
	proof := regexp.MustCompile(`data-confirm="([^"]+)"`).FindSubmatch(l.get(cookie, path))
	assert(len(proof) == 2, "Falta el consentimiento")
	body, err := json.Marshal(M{"allow": "yes", "scopes": []string{"read"}, "confirm": string(proof[1]), "trip": trip})
	check(err)
	req, err := http.NewRequest("POST", l.url+path, bytes.NewReader(body))
	check(err)
	req.Header.Set("Cookie", cookie)
	req.Header.Set("Origin", origin)
	req.Header.Set("Content-Type", "application/json")
	raw, _ := dispatch(req, 200)
	var answer struct{ URL string }
	check(json.Unmarshal(raw, &answer))
	u, err := url.Parse(answer.URL)
	check(err)
	assert(strings.HasPrefix(answer.URL, callback+"?") && u.Query().Get("state") == state && u.Query().Get("code") != "", "Retorno de OAuth no válido")
	form := url.Values{"client_id": {"lector"}, "redirect_uri": {callback}, "resource": {origin + "/mcp"}, "grant_type": {"authorization_code"}, "code": {u.Query().Get("code")}, "code_verifier": {verifier}}
	req, err = http.NewRequest("POST", l.url+"/oauth/token", strings.NewReader(form.Encode()))
	check(err)
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	raw, _ = dispatch(req, 200)
	var grant struct {
		Scope string
		Token string `json:"access_token"`
	}
	check(json.Unmarshal(raw, &grant))
	assert(grant.Token != "" && grant.Scope == "read", "Permisos incorrectos")
	l.itinerary(grant.Token, 200)
	return grant.Token
}

func (l *lab) itinerary(token string, status int) {
	req, err := http.NewRequest("POST", l.url+"/mcp", strings.NewReader(`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_itinerary","arguments":{}}}`))
	check(err)
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+token)
	req.Header.Set("Accept", "application/json, text/event-stream")
	raw, _ := dispatch(req, status)
	if status == 200 {
		var reply struct {
			Result struct {
				IsError           bool
				StructuredContent struct{ Title string }
			}
		}
		check(json.Unmarshal(raw, &reply))
		assert(!reply.Result.IsError && reply.Result.StructuredContent.Title == "Ensayo", "El acceso MCP no abre el viaje correcto")
	}
}

type connection struct {
	owner, trip, keyID, manual, previous, current string
	closed                                        map[string]M
}

func (l *lab) prepareConnection(owner string) *connection {
	c := &connection{owner: owner, closed: map[string]M{}}
	c.trip = l.post(owner, "/api/trips", M{"title": "Ensayo", "date": "2027-01-02", "name": "Ari", "timezone": "UTC"})["id"].(string)
	path := "/api/trips/" + c.trip
	var view struct{ Me string }
	check(json.Unmarshal(l.get(owner, path), &view))
	key := l.post(owner, path+"/credentials", M{"label": "Agenda", "scopes": []string{"read"}})
	c.manual, c.keyID = key["token"].(string), key["id"].(string)
	l.post(owner, path+"/bookings", M{"kind": "flight", "date": "2027-01-02", "from": "A", "to": "B", "flightNumber": "BC101", "depart": "12:00", "locator": "FICT-33", "travelers": []string{view.Me}})
	c.previous = l.reader(owner, c.trip)
	return c
}

func (c *connection) migrate(l *lab) {
	path := "/api/trips/" + c.trip
	l.itinerary(c.manual, 200)
	l.itinerary(c.previous, 200)
	l.post(c.owner, path+"/credentials/"+c.keyID+"/revoke", M{})
	var list struct{ Credentials []struct{ ID, Kind string } }
	check(json.Unmarshal(l.get(c.owner, "/api/credentials"), &list))
	assert(len(list.Credentials) == 1 && list.Credentials[0].Kind == "oauth", "La lista de accesos ha cambiado")
	c.current = l.reader(c.owner, c.trip)
	l.post(c.owner, "/api/credentials/"+list.Credentials[0].ID+"/revoke", M{})
	for _, tc := range [][2]string{{"BC999", "conflict"}, {"BC101", "proposal"}} {
		mail := "From: personal@example.invalid\r\nSubject: Confirmed schedule change\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nFICT-33\r\nPrevious flight: " + tc[0] + "\r\nNew departure: 13:30\r\n"
		data := M{"file": base64.StdEncoding.EncodeToString([]byte(mail))}
		result := l.post(c.owner, path+"/mail/import", data)
		assert(result["state"] == tc[1], "La entrada de correo no clasificó el cambio")
		change := result["change_id"].(string)
		assert(l.post(c.owner, path+"/changes/"+change+"/decline", M{})["status"] == "closed", "La incidencia sigue abierta")
		c.closed[change] = data
	}
	c.verify(l)
}

func (c *connection) verify(l *lab) {
	l.itinerary(c.manual, 401)
	l.itinerary(c.previous, 401)
	l.itinerary(c.current, 200)
	path := "/api/trips/" + c.trip
	for change, data := range c.closed {
		repeated := l.post(c.owner, path+"/mail/import", data)
		assert(repeated["change_id"] == change && repeated["state"] == "closed", "Una reentrega reabrió la incidencia")
	}
	var view struct {
		Bookings []struct{ Depart string }
		Changes  []M
		Notices  []M
	}
	check(json.Unmarshal(l.get(c.owner, path+"?drafts=first"), &view))
	assert(len(view.Bookings) == 1 && view.Bookings[0].Depart == "12:00" && len(view.Notices) == 0 && len(view.Changes) == 2, "Cambió la agenda o sus avisos")
	for _, change := range view.Changes {
		raw, err := json.Marshal(change)
		check(err)
		assert(c.closed[change["id"].(string)] != nil && change["status"] == "closed" && !bytes.Contains(raw, []byte("personal@example.invalid")), "Cierre incorrecto o datos del remitente visibles")
	}
}
