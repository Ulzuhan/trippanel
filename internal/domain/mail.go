package domain

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"slices"
	"strings"
)

const classifiedMail = "Este correo ya está clasificado."

func mailDomain() string {
	value := strings.ToLower(strings.TrimSpace(os.Getenv("TRIPPANEL_MAIL_DOMAIN")))
	if len(value) <= 180 && mailAddress.MatchString("viajes@"+value) {
		return value
	}
	return ""
}

func (q *Request) activePrincipal(principal string) bool {
	a := q.App.Auth
	return principal != "" && (a.Origin == "" || q.One("SELECT 1 FROM account_sessions WHERE principal=? AND binding=? AND expires>unixepoch() LIMIT 1", principal, a.Binding) != nil)
}

func (q *Request) mailbox() M {
	domain := mailDomain()
	var address any
	if row := q.One("SELECT address FROM mail_aliases WHERE trip=? AND member=?", q.Trip, q.Member["id"]); row != nil && strings.HasSuffix(str(row["address"]), "@"+domain) {
		address = row["address"]
	}
	return M{"available": domain != "", "address": address}
}

func (q *Request) mailRule(id string) M {
	b := readBooking(q.bookingRow(id)["data"])
	if q.Member["role"] != "reviewer" || !canRead(b, str(q.Member["id"])) {
		fail(403, "Necesitas permiso de revisión sobre esta reserva.")
	}
	if b["kind"] != "flight" {
		fail(400, "Las reglas de reprogramación se aplican a vuelos.")
	}
	if q.Write {
		sender := strings.ToLower(field(q.Data, "sender", 254, false))
		if sender != "" && !mailAddress.MatchString(sender) {
			fail(400, "Indica una dirección de proveedor válida.")
		}
		q.Exec("DELETE FROM mail_rules WHERE trip=? AND member=? AND booking=?", q.Trip, q.Member["id"], id)
		if sender != "" {
			q.Exec("INSERT INTO mail_rules VALUES(?,?,?,?)", q.Trip, q.Member["id"], id, sender)
		}
	}
	return M{"sender": str(q.One("SELECT sender FROM mail_rules WHERE trip=? AND member=? AND booking=?", q.Trip, q.Member["id"], id)["sender"])}
}

// Automatic application is limited to a complete, verified, exact before/after
// flight notice. Ambiguity or any other content leaves the decision to a reviewer.
func automaticMail(m incomingMail, b, patch M) bool {
	locator := str(obj(b["private"])["locator"])
	if !truth(patch["depart"]) || !truth(b["depart"]) || locator == "" || m.forwarded || !m.complete || !m.plainOnly || len(m.files) != 0 || !strings.EqualFold(m.subject, "Reprogramación confirmada") {
		return false
	}
	expected := map[string]string{"localizador": locator, "fecha": str(b["date"]), "vuelo anterior": str(b["flightNumber"]), "salida anterior": str(b["depart"]), "nueva salida": str(patch["depart"])}
	for k, v := range patch {
		switch k {
		case "depart":
		case "flightNumber":
			expected["nuevo vuelo"] = str(v)
		case "bagDropCloses":
			expected["cierre de equipaje"] = str(v)
		default:
			return false
		}
	}
	entries := map[string]string{}
	for line := range strings.SplitSeq(m.body, "\n") {
		if strings.TrimSpace(line) == "" {
			continue
		}
		k, v, ok := strings.Cut(line, ":")
		k = strings.ToLower(strings.TrimSpace(k))
		if _, exists := entries[k]; !ok || exists {
			return false
		}
		entries[k] = strings.TrimSpace(v)
	}
	return maps.Equal(entries, expected)
}

func (q *Request) receipt(id string) M {
	row := q.One("SELECT m.*,"+receiptStatus+relatedSourceCount+receiptJoins+" AND m.id=?", q.Trip, q.Member["id"], id)
	if row == nil {
		fail(404, "Correo no disponible.")
	}
	return row
}

func (q *Request) receiptView(row M) M {
	v := M{}
	for _, k := range []string{"id", "sender", "subject", "body", "received", "state", "booking", "change_id", "verified", "origin", "repeats", "lastReceived", "lastOrigin", "historical", "related"} {
		v[k] = row[k]
	}
	v["state"] = row["stage"]
	v["historical"] = truth(row["historical"])
	v["files"] = q.Rows("SELECT idx,ext,name FROM mail_files WHERE receipt=? ORDER BY idx", row["id"])
	return v
}

func (q *Request) classifyMail(m incomingMail, row M, sha, received string, verified, exact, conflict bool) (string, string) {
	id := str(row["id"])
	change := "mail-" + digest(sha+"|"+id)
	existing := q.One("SELECT id,kind,status FROM changes WHERE trip=? AND id IN (?,?) ORDER BY id DESC LIMIT 1", q.Trip, change, change+"-revised")
	if existing != nil {
		state := str(existing["kind"])
		if existing["status"] == "applied" || existing["status"] == "closed" {
			state = str(existing["status"])
		}
		return state, str(existing["id"])
	}
	booking := readBooking(row["data"])
	kind, patch := q.ClassifyNotice(booking, m.subject, m.body, exact)
	if conflict {
		kind = "conflict"
		patch = M{}
	}
	// Independent private sources may support the same review. Never
	// combine distinct patches, an offer, or a conflicting message. A copy
	// also cannot upgrade the trust level of an earlier proposal.
	if kind == "proposal" {
		if pending := q.sameMailProposal(row, booking, patch); pending != "" {
			return kind, pending
		}
	}
	titles := map[string]string{"proposal": "Reprogramación recibida", "duplicate": "Copia del billete recibida", "offer": "Oferta de cambio recibida", "conflict": "Horario por contrastar"}
	hours := []string{}
	for _, hour := range timesIn(m.subject + " " + m.body) {
		if hour != "" && !slices.Contains(hours, hour) {
			hours = append(hours, hour)
		}
	}
	evidence := "La fuente no indica una hora inequívoca."
	if len(hours) > 0 {
		evidence = "Horas que figuran en el correo: " + strings.Join(hours, ", ") + "."
	}
	source := "Correo · sin verificar"
	if verified {
		source = "Correo · verificado"
	}
	q.SaveChange(change, row, kind, titles[kind], evidence, source, received, patch)
	if kind == "proposal" && verified && q.Member["role"] == "reviewer" && automaticMail(m, booking, patch) &&
		q.One("SELECT 1 FROM mail_rules WHERE trip=? AND member=? AND booking=? AND sender=?", q.Trip, q.Member["id"], id, m.sender) != nil {
		q.Approve(change, "")
		kind = "automatic"
	}
	return kind, change
}

func (q *Request) reconcileMail(m incomingMail, sha, received string, verified bool) (string, any, any) {
	conflict := !m.complete || m.messageID != "" && q.One("SELECT 1 FROM mail_receipts WHERE trip=? AND member=? AND message_id=? AND sha<>?", q.Trip, q.Member["id"], m.messageID, sha) != nil
	unidentified := "review"
	if conflict {
		unidentified = "ambiguous"
	}
	rows := q.Rows("SELECT * FROM bookings WHERE trip=?", q.Trip)
	evidence := m.subject + "\n" + m.body
	candidates := map[string]M{}
	for _, row := range matchBookings(rows, evidence) {
		candidates[str(row["id"])] = row
	}
	files := map[string]bool{}
	for _, f := range m.files {
		files[f.sha] = true
	}
	exact := map[string]bool{}
	me := str(q.Member["id"])
	if len(files) > 0 {
		originals := map[string]string{}
		matches := map[string]bool{}
		for _, row := range rows {
			b := readBooking(row["data"])
			source := str(obj(obj(b["private"])["sharedTicket"])["id"])
			id := str(row["id"])
			if source == "" {
				source = id
			}
			originals[id] = source
			if _, checked := matches[source]; !checked && canRead(b, me) {
				doc := q.One("SELECT content FROM documents WHERE trip=? AND booking=?", q.Trip, source)
				matches[source] = doc != nil && files[digest(str(doc["content"]))]
			}
		}
		for _, r := range rows {
			id := str(r["id"])
			if matches[originals[id]] {
				candidates[id] = r
				exact[id] = true
			}
		}
	}
	if len(candidates) > 1 {
		group := ""
		var chosen M
		for _, r := range candidates {
			b := readBooking(r["data"])
			g := str(obj(b["multiLeg"])["id"])
			if g == "" || group != "" && g != group {
				chosen = nil
				break
			}
			group = g
			if matchesOriginal(b, evidence) {
				if chosen != nil {
					chosen = nil
					break
				}
				chosen = r
			}
		}
		if chosen != nil {
			candidates = map[string]M{str(chosen["id"]): chosen}
		}
	}
	for _, r := range candidates {
		// Never disclose the existence of an inaccessible reservation.
		if !canRead(readBooking(r["data"]), me) {
			return unidentified, nil, nil
		}
	}
	if len(candidates) > 1 {
		return "ambiguous", nil, nil
	}
	for id, row := range candidates {
		state, change := q.classifyMail(m, row, sha, received, verified, exact[id], conflict)
		return state, id, change
	}
	return unidentified, nil, nil
}

func (q *Request) receiveMail(raw []byte, verifiedSender string, alert any) M {
	origin := "eml"
	if q.MCP {
		origin = "mcp"
	}
	return q.receiveDelivery(raw, verifiedSender, alert, origin)
}

func (q *Request) receiveDelivery(raw []byte, verifiedSender string, alert any, origin string) M {
	q.Writer()
	if alert != nil && alert != "price-alert" && alert != "seat-alert" {
		fail(400, "Elige una alerta de precio o de asiento.")
	}
	m := parseMail(raw)
	sha := m.fingerprint()
	state := m.alert
	if alert != nil {
		state = str(alert)
	}
	lf, crlf := m, m
	lf.fullHash, crlf.fullHash = m.lfHash, m.crlfHash
	old := q.One(`SELECT id,state FROM mail_receipts
		WHERE trip=? AND member=? AND sha IN (?,?,?)
		ORDER BY sha=? DESC,rowid LIMIT 1`, q.Trip, q.Member["id"], sha, lf.fingerprint(), crlf.fingerprint(), sha)
	if old != nil {
		if state != "" && (old["state"] == "review" || old["state"] == "ambiguous") {
			q.Exec("UPDATE mail_receipts SET state=? WHERE id=?", state, old["id"])
		} else if alert != nil && old["state"] != alert && old["state"] != "discarded" {
			fail(409, "El correo ya se guardó con otra clasificación.")
		}
		if old["state"] != "discarded" {
			q.Exec(`INSERT INTO mail_activity(receipt,repeats,last_received,last_origin) VALUES(?,1,?,?)
				ON CONFLICT(receipt) DO UPDATE SET repeats=repeats+1,last_received=excluded.last_received,last_origin=excluded.last_origin`, old["id"], now(), origin)
		}
		view := q.receiptView(q.receipt(str(old["id"])))
		view["repeated"] = true
		return view
	}
	id, received := key(), now()
	verified := verifiedSender != "" && !m.forwarded && strings.EqualFold(verifiedSender, m.sender)
	var booking, change any
	if state == "" {
		state, booking, change = q.reconcileMail(m, sha, received, verified)
	}
	q.Exec("INSERT INTO mail_receipts VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", id, q.Trip, q.Member["id"], sha, m.messageID, m.sender, m.subject, m.body, verified, received, state, booking, change)
	q.Exec("INSERT INTO mail_activity(receipt,origin) VALUES(?,?)", id, origin)
	for i, f := range m.files {
		q.Exec("INSERT INTO mail_files VALUES(?,?,?,?,?,?)", id, i, f.ext, f.name, f.sha, f.content)
	}
	return q.receiptView(q.receipt(id))
}

func (q *Request) UploadEmail(eml string) M {
	if len(eml) > base64.StdEncoding.EncodedLen(maxMail) {
		fail(400, "Selecciona un correo EML de hasta 4 MiB.")
	}
	raw, err := base64.StdEncoding.DecodeString(eml)
	if err != nil || strings.ContainsAny(eml, "\r\n") {
		fail(400, "Archivo EML no válido.")
	}
	return q.receiveMail(raw, "", q.Data["alert"])
}

func (q *Request) mailFile(row M, index any) M {
	if index == nil || index == "" {
		return nil
	}
	s := str(index)
	if len(s) != 1 || s[0] < '0' || s[0] > '9' {
		fail(400, "Adjunto no válido.")
	}
	f := q.One("SELECT * FROM mail_files WHERE receipt=? AND idx=?", row["id"], num(index))
	if f == nil {
		fail(404, "Adjunto no disponible.")
	}
	return f
}

func (q *Request) MailRoute() any {
	q.Writer()
	a, d := q.Action, q.Data
	if len(a) == 2 && a[0] == "mail-rule" {
		return q.mailRule(a[1])
	}
	if len(a) == 1 && !q.Write {
		result := q.mailbox()
		result["receipts"] = q.mailHeaders()
		result["imap"] = q.imapSettings()
		return result
	}
	if len(a) == 2 && a[1] == "imap" {
		return q.imapRoute()
	}
	if len(a) == 2 && q.Write {
		switch a[1] {
		case "import":
			file, ok := d["file"].(string)
			if !ok {
				fail(400, "Selecciona un correo EML de hasta 4 MiB.")
			}
			return q.UploadEmail(file)
		case "address":
			enabled, ok := d["enabled"].(bool)
			if !ok {
				fail(400, "Indica si quieres activar la dirección.")
			}
			q.Exec("DELETE FROM mail_aliases WHERE trip=? AND member=?", q.Trip, q.Member["id"])
			if enabled {
				if mailDomain() == "" {
					fail(409, "El administrador aún debe configurar el dominio de recepción.")
				}
				var b [20]byte
				rand.Read(b[:])
				q.Exec("INSERT INTO mail_aliases VALUES(?,?,?)", q.Trip, q.Member["id"], "tp-"+hex.EncodeToString(b[:])+"@"+mailDomain())
			}
			return q.mailbox()
		}
	}
	if len(a) < 2 {
		fail(404, "Ruta desconocida.")
	}
	row := q.receipt(a[1])
	pending := row["state"] == "review" || row["state"] == "ambiguous"
	if !q.Write {
		if len(a) == 2 {
			return q.receiptView(row)
		}
		if len(a) == 4 && a[2] == "files" {
			f := q.mailFile(row, a[3])
			if f == nil {
				fail(404, "Adjunto no disponible.")
			}
			ext := str(f["ext"])
			return q.File(f["content"].([]byte), documentTypes[ext], "billete."+ext)
		}
		if len(a) == 3 && a[2] == "draft" {
			if !pending {
				fail(409, classifiedMail)
			}
			index := q.R.URL.Query().Get("file")
			f := q.mailFile(row, index)
			text := str(row["subject"]) + "\n" + str(row["body"])
			if f != nil {
				q.Reopen(func() { text += "\n\n" + q.extractDocument(str(f["ext"]), f["content"].([]byte)) })
				q.recheckImport()
				if state := q.receipt(a[1])["state"]; state != "review" && state != "ambiguous" {
					fail(409, classifiedMail)
				}
			}
			return M{"id": row["id"], "channel": "mail", "fileIndex": index, "text": text, "fields": suggestDocument(text)}
		}
	} else if len(a) == 3 {
		switch a[2] {
		case "discard":
			if row["state"] == "discarded" {
				return M{}
			}
			if !pending && row["state"] != "price-alert" && row["state"] != "seat-alert" {
				fail(409, classifiedMail)
			}
			q.Exec("DELETE FROM mail_activity WHERE receipt=?", row["id"])
			q.Exec("DELETE FROM mail_files WHERE receipt=?", row["id"])
			q.Exec("UPDATE mail_receipts SET state='discarded',body='',subject='',sender='',message_id='' WHERE id=?", row["id"])
			return M{}
		case "link":
			booking := field(d, "booking", 160, true)
			if !pending {
				if row["booking"] == booking && row["change_id"] != nil {
					return q.receiptView(row)
				}
				fail(409, classifiedMail)
			}
			b := q.bookingRow(booking)
			if !canRead(readBooking(b["data"]), str(q.Member["id"])) {
				fail(404, "Reserva no disponible.")
			}
			m := incomingMail{subject: str(row["subject"]), body: str(row["body"])}
			state, change := q.classifyMail(m, b, str(row["sha"]), str(row["received"]), truth(row["verified"]), false, row["state"] == "ambiguous")
			q.Exec("UPDATE mail_receipts SET booking=?,change_id=?,state=? WHERE id=?", booking, change, state, row["id"])
			return q.receiptView(q.receipt(a[1]))
		case "confirm":
			if row["state"] == "booked" {
				return M{"id": row["booking"]}
			}
			if !pending {
				fail(409, classifiedMail)
			}
			f := q.mailFile(row, d["fileIndex"])
			content, _ := f["content"].([]byte)
			delete(d, "pdf")
			id := q.NewBooking(d, "email", content)
			q.Exec("UPDATE mail_receipts SET state='booked',booking=? WHERE id=?", id, row["id"])
			return M{"id": id}
		}
	}
	fail(404, "Ruta desconocida.")
	return nil
}

func (a *App) mailTx(ctx context.Context, action func(*Request)) {
	if a.opened != nil && !a.writable() {
		fail(503, "Base de datos no disponible.")
	}
	q := &Request{App: a, R: (&http.Request{}).WithContext(ctx), Lang: "es"}
	q.Reopen()
	defer func() {
		if q.Tx != nil {
			q.Tx.Rollback()
		}
	}()
	action(q)
	check(q.Tx.Commit())
}

// DeliverMail accepts an authenticated envelope only from the local MTA. No
// browser or MCP client can set verifiedSender. Return standard sysexits codes.
func DeliverMail(path, recipient, verifiedSender string, input io.Reader, diagnostics io.Writer) (status int) {
	defer func() {
		if v := recover(); v != nil {
			if p, ok := v.(Problem); ok {
				fmt.Fprintln(diagnostics, p.Message)
				switch p.Status {
				case 503:
					status = 75
				case 403, 404:
					status = 67
				default:
					status = 65
				}
			} else {
				fmt.Fprintln(diagnostics, "Almacén no disponible. Reintentar la entrega.")
				status = 75
			}
		}
	}()
	info, err := os.Stat(path)
	check(err)
	if !info.Mode().IsRegular() {
		fail(503, "Almacén no disponible. Reintentar la entrega.")
	}
	recipient = strings.ToLower(recipient)
	if mailDomain() == "" || !strings.HasSuffix(recipient, "@"+mailDomain()) {
		fail(404, "Destinatario no disponible.")
	}
	raw, err := io.ReadAll(io.LimitReader(input, maxMail+1))
	check(err)
	app, err := NewApp(path)
	check(err)
	defer app.DB.Close()
	app.mailTx(context.Background(), func(q *Request) {
		q.Member = q.One("SELECT m.* FROM mail_aliases a JOIN members m ON a.trip=m.trip AND a.member=m.id WHERE a.address=?", recipient)
		if q.Member == nil {
			fail(404, "Destinatario no disponible.")
		}
		q.Trip = str(q.Member["trip"])
		q.Session = str(q.Member["session"])
		if !q.activePrincipal(q.Session) {
			fail(503, "Entrega aplazada hasta renovar el acceso a TripPanel.")
		}
		q.receiveDelivery(raw, verifiedSender, nil, "forward")
	})
	return 0
}
