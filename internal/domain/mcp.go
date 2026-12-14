package domain

import (
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"maps"
	"slices"
	"strconv"
	"strings"
	"time"
)

const mcpProtocol = "2025-11-25"

func supportedMCP(version string) bool {
	return version == mcpProtocol || version == "2025-06-18" || version == "2025-03-26"
}

func (q *Request) mcpRoute() any {
	defer func() {
		if v := recover(); v != nil {
			if p, ok := v.(Problem); ok {
				switch p.Status {
				case 401:
					challenge := `Bearer realm="TripPanel"`
					if len(q.App.Auth.clients) > 0 {
						challenge += `, resource_metadata="` + q.mcpOrigin() + mcpResource + `", scope="read"`
					}
					q.W.Header().Set("WWW-Authenticate", challenge)
				case 405:
					q.W.Header().Set("Allow", "POST")
				}
			}
			panic(v)
		}
	}()
	q.checkOrigin()
	// Discovery probes may have neither a JSON body nor a Content-Type.
	// Keep all RPC validations for callers presenting credentials.
	if len(q.R.Header.Values("Authorization")) == 0 {
		fail(401, credentialRequired)
	}
	var body M
	if q.Write {
		body = q.ReadJSON()
	}
	grant := q.authenticateAssistant()
	if !q.Write {
		fail(405, "Este servicio MCP recibe solicitudes por POST.")
	}
	if versions := q.R.Header.Values("MCP-Protocol-Version"); len(versions) > 0 && (len(versions) != 1 || !supportedMCP(versions[0])) {
		fail(400, "Versión de protocolo no admitida.")
	}
	if accept := q.R.Header.Get("Accept"); !strings.Contains(accept, "application/json") || !strings.Contains(accept, "text/event-stream") {
		fail(406, "El cliente debe aceptar JSON y eventos de servidor.")
	}
	response := q.rpc(grant, body)
	if result, ok := obj(response)["result"].(M); ok && result["isError"] != true {
		q.Exec("UPDATE assistant_credentials SET used=unixepoch() WHERE id=?", grant.row["id"])
	}
	if len(grant.closing) > 0 {
		q.Reopen(func() { q.App.Auth.CloseGrants(grant.closing) })
	}
	return response
}

func (q *Request) rpc(g *assistantGrant, body M) any {
	id, hasID := body["id"]
	rpcError := func(code int, message string) M {
		return M{"jsonrpc": "2.0", "id": id, "error": M{"code": code, "message": message}}
	}
	method, ok := body["method"].(string)
	_, stringID := id.(string)
	n, numericID := id.(float64)
	if body["jsonrpc"] != "2.0" || !ok || hasID && !(stringID || numericID && n == float64(num(n))) {
		return rpcError(-32600, "Solicitud JSON-RPC no válida.")
	}
	if !hasID {
		q.Status = 202
		return nil
	}
	params, ok := body["params"].(M)
	if _, present := body["params"]; present && !ok {
		return rpcError(-32602, "Los parámetros deben ser un objeto.")
	}
	var result M
	switch method {
	case "initialize":
		version := str(params["protocolVersion"])
		if !supportedMCP(version) {
			version = mcpProtocol
		}
		result = M{"protocolVersion": version, "capabilities": M{"tools": M{}}, "serverInfo": M{"name": "TripPanel", "version": "0.2.0"},
			"instructions": "Usa list_trips para conocer tus viajes y su identificador. Antes de borrar un viaje, enseña a la persona el resumen de delete_trip."}
	case "ping":
		result = M{}
	case "tools/list":
		tools := []M{}
		for _, t := range mcpTools {
			if slices.Contains(g.visible, t.scope) {
				tools = append(tools, t.spec(q.Trip == ""))
			}
		}
		result = M{"tools": tools}
	case "tools/call":
		idx := slices.IndexFunc(mcpTools, func(t mcpTool) bool { return params["name"] == t.name })
		if idx < 0 {
			return rpcError(-32602, "Herramienta desconocida.")
		}
		args, present := params["arguments"]
		if !present {
			args = M{}
		}
		result = q.toolRequest(g, mcpTools[idx], args)
	default:
		return rpcError(-32601, "Método desconocido.")
	}
	return M{"jsonrpc": "2.0", "id": id, "result": result}
}

func toolResult(item M) M {
	return M{"content": []M{{"type": "text", "text": jsonText(item)}}, "structuredContent": item}
}

func (q *Request) toolRequest(g *assistantGrant, t mcpTool, raw any) (result M) {
	q.Exec("SAVEPOINT mcp_call")
	defer func() {
		if v := recover(); v != nil {
			p, ok := v.(Problem)
			if !ok {
				panic(v)
			}
			q.Exec("ROLLBACK TO mcp_call")
			g.closing = nil
			if t.name == "add_booking" && p.Review != nil && q.MCPRead {
				item := maps.Clone(p.Review)
				item["status"] = "review"
				result = toolResult(item)
			} else {
				result = M{"isError": true, "content": []M{{"type": "text", "text": p.Message}}}
			}
		}
		q.Exec("RELEASE mcp_call")
	}()
	if !slices.Contains(g.visible, t.scope) {
		fail(403, "La credencial carece de permiso para esta herramienta.")
	}
	args := validateToolArgs(t.schema(q.Trip == ""), raw)
	return toolResult(q.callTool(g, t, args))
}

func (q *Request) callTool(g *assistantGrant, t mcpTool, args M) M {
	switch t.name {
	case "list_trips":
		rows := q.Rows(`SELECT t.id,t.title,t.day AS date,t.zone AS timezone,m.role,t.owner=m.id AS owner,t.demo FROM trips t
			JOIN members m ON m.trip=t.id WHERE m.session=? AND (? IS NULL OR t.id=?) ORDER BY t.rowid DESC`, q.Session, g.row["trip"], g.row["trip"])
		for _, r := range rows {
			r["owner"] = truth(r["owner"])
			r["demo"] = truth(r["demo"])
		}
		return M{"trips": rows}
	case "create_trip":
		return q.assistantCreate(g, args)
	}
	trip, provided := args["trip"].(string)
	if q.Trip == "" {
		q.SelectTrip(trip)
	} else if provided && q.Trip != trip {
		fail(404, "Viaje no disponible.")
	}
	delete(args, "trip")
	if t.scope != "manage" && t.scope != "delete" && !slices.Contains(roleScopes[str(q.Member["role"])], t.scope) {
		fail(403, "Tu papel en este viaje no permite esta herramienta.")
	}
	switch t.name {
	case "update_trip":
		q.Data = args
		result := q.settings()
		result["id"] = q.Trip
		return result
	case "delete_trip":
		return q.assistantDelete(g, str(args["confirmation"]))
	case "get_itinerary":
		// Deliberately omit q.Member even when the token belongs to the owner.
		public := *q
		public.Member = nil
		public.PublicTravelers = true
		view := public.TripView()
		view["me"] = q.Member["id"]
		view["members"] = q.Rows("SELECT id,name FROM members WHERE trip=? ORDER BY rowid", q.Trip)
		return view
	case "list_own_documents":
		return q.OwnDocuments(str(args["booking"]))
	case "put_document":
		return q.PutDocument(args)
	case "get_changes":
		view := M{"owner": q.One("SELECT owner FROM trips WHERE id=?", q.Trip)["owner"] == q.Member["id"]}
		q.BookingView(view)
		changes := []M{}
		for _, c := range arr(view["changes"]) {
			item := M{}
			for _, k := range []string{"id", "booking", "kind", "status", "base", "previous", "patch"} {
				item[k] = obj(c)[k]
			}
			changes = append(changes, item)
		}
		return M{"changes": changes}
	case "approve_change":
		v := q.Approve(str(args["change"]), str(args["confirmBooking"]))
		if len(v) == 0 {
			return M{"id": args["change"], "status": "applied"}
		}
		return v
	default:
		return q.assistantWrite(t.name, args)
	}
}

func assistantFingerprint(args M) string { return digest(canonicalASCII(args)) }

func previousReceipt(row M, sha string) M {
	if row == nil {
		return nil
	}
	if row["sha"] != sha {
		fail(409, "El requestId ya corresponde a otros datos.")
	}
	return decode(row["result"])
}

func (q *Request) assistantCreate(g *assistantGrant, args M) M {
	sha := assistantFingerprint(args)
	row := q.One("SELECT sha,result FROM assistant_account_requests WHERE credential=? AND tool='create_trip' AND request=?", g.row["id"], args["requestId"])
	if old := previousReceipt(row, sha); old != nil {
		return old
	}
	if str(args["name"]) == "" {
		args["name"] = q.One("SELECT m.name FROM members m JOIN trips t ON t.id=m.trip WHERE m.session=? AND t.demo=0 ORDER BY t.rowid DESC LIMIT 1", q.Session)["name"]
		if str(args["name"]) == "" {
			fail(400, "Indica tu nombre dentro del viaje en name.")
		}
	}
	result := M{"id": q.CreateTrip(args, false), "status": "created"}
	q.Exec("INSERT INTO assistant_account_requests VALUES(?,'create_trip',?,?,?)", g.row["id"], args["requestId"], sha, jsonText(result))
	return result
}

func confirmationCode(secret, trip string, expires int64) string {
	t := strconv.FormatInt(expires, 10)
	mac := hmac.New(sha256.New, []byte(secret))
	mac.Write([]byte("delete_trip:" + trip + ":" + t))
	return t + "." + hex.EncodeToString(mac.Sum(nil)[:16])
}

func (q *Request) assistantDelete(g *assistantGrant, confirmation string) M {
	q.Owner()
	title := q.One("SELECT title FROM trips WHERE id=?", q.Trip)["title"]
	now := time.Now().Unix()
	secret := str(g.row["secret"])
	if confirmation == "" {
		names := []string{}
		for _, m := range q.Rows("SELECT name FROM members WHERE trip=? AND id<>? AND session IS NOT NULL ORDER BY rowid", q.Trip, q.Member["id"]) {
			names = append(names, str(m["name"]))
		}
		return M{"id": q.Trip, "status": "confirmation_required", "title": title, "bookings": q.One("SELECT count(*) AS n FROM bookings WHERE trip=?", q.Trip)["n"],
			"losesAccess": names, "confirmation": confirmationCode(secret, q.Trip, now+600), "expires": now + 600}
	}
	stamp, _, _ := strings.Cut(confirmation, ".")
	expires, err := strconv.ParseInt(stamp, 10, 64)
	if err != nil || expires < now || expires > now+600 || !hmac.Equal([]byte(confirmation), []byte(confirmationCode(secret, q.Trip, expires))) {
		fail(409, "El código de confirmación no es válido o ha caducado. Pide uno nuevo.")
	}
	grants := q.Rows("SELECT * FROM assistant_credentials WHERE trip=? AND sealed IS NOT NULL", q.Trip)
	q.Data = M{"title": title}
	q.deleteTrip()
	g.closing = grants
	return M{"id": q.Trip, "status": "deleted"}
}

func (q *Request) SourceLinkCount(ids []string) int {
	return num(q.One(`SELECT count(*) AS n FROM bookings b, json_each(b.data,'$.private.links') l
		WHERE b.trip=? AND b.id IN (SELECT value FROM json_each(?)) AND json_extract(l.value,'$.kind')='source'`, q.Trip, jsonText(ids))["n"])
}

func (q *Request) assistantWrite(name string, args M) M {
	sha := assistantFingerprint(args)
	me := q.Member["id"]
	old := q.One("SELECT sha,result FROM assistant_requests WHERE trip=? AND member=? AND tool=? AND request=?", q.Trip, me, name, args["requestId"])
	if result := previousReceipt(old, sha); result != nil {
		if (name == "propose_time" || name == "propose_booking_change") && q.MCPRead {
			change := q.One("SELECT c.status,b.data FROM changes c JOIN booking_records b ON b.trip=c.trip AND b.id=c.booking WHERE c.trip=? AND c.id=?", q.Trip, result["id"])
			if change != nil && canRead(readBooking(change["data"]), str(me)) {
				result["status"] = change["status"]
			}
		}
		return result
	}
	var result M
	switch name {
	case "add_booking":
		id := q.NewBooking(args, "assistant", nil)
		result = M{"id": id, "status": "created", "source": "assistant"}
		ids := []string{id}
		if truth(args["additionalLegs"]) {
			ids = q.LegIDs(id)
			result["legIds"] = ids
		}
		if n := q.SourceLinkCount(ids); n > 0 {
			result["sourceLinks"] = n
		}
	case "propose_booking_change":
		result = q.ProposeBookingChange(args)
	case "import_email":
		result = M{"id": q.UploadEmail(str(args["eml"]))["id"], "status": "received"}
	case "propose_time":
		result = M{"id": q.ProposeTime(args), "status": "pending"}
	default:
		fail(400, "Herramienta desconocida.")
	}
	q.Exec("INSERT INTO assistant_requests VALUES(?,?,?,?,?,?)", q.Trip, me, name, args["requestId"], sha, jsonText(result))
	return result
}
