package domain

import (
	"context"
	"crypto/hmac"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"log"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
)

type MailConfig struct {
	smtp *smtpConfig
	push *pushConfig
	imap *imapConfig
}

func (a *App) mailConfig() MailConfig {
	if a.Mail != nil {
		return *a.Mail
	}
	return MailConfig{}
}

func (q *Request) Channels() M {
	cfg := q.App.mailConfig()
	return M{"email": cfg.smtp != nil, "push": cfg.push != nil, "imap": cfg.imap != nil, "forwarding": mailDomain() != ""}
}

func configuredMail(prefix string) bool {
	for _, k := range os.Environ() {
		if strings.HasPrefix(k, prefix) {
			return true
		}
	}
	return false
}

func (a *App) Workers(ctx context.Context) error {
	smtp, err := loadSMTP()
	if err != nil {
		return err
	}
	push, err := loadPush()
	if err != nil {
		return err
	}
	imap, err := loadIMAP(a.Auth.Binding)
	if err != nil {
		return err
	}
	a.Mail = &MailConfig{smtp: smtp, push: push, imap: imap}
	if smtp != nil {
		go mailWorker(ctx, "SMTP", func() { a.tickNotifications(ctx, false) })
	}
	if push != nil {
		go mailWorker(ctx, "Web Push", func() { a.tickNotifications(ctx, true) })
	}
	if imap != nil {
		go mailWorker(ctx, "IMAP", func() { a.tickIMAP(ctx) })
	}
	return nil
}

func mailWorker(ctx context.Context, name string, tick func()) {
	for ctx.Err() == nil {
		func() {
			defer func() {
				if v := recover(); v != nil && ctx.Err() == nil {
					log.Printf("TripPanel: %s interrumpido (%T).", name, v)
				}
			}()
			tick()
		}()
		select {
		case <-ctx.Done():
			return
		case <-time.After(30 * time.Second):
		}
	}
}

var noticeKinds = map[string]string{"flight": "vuelo", "ferry": "ferry", "cruise": "crucero", "train": "tren", "car": "coche de alquiler",
	"transfer": "traslado", "stay": "alojamiento", "restaurant": "restaurante", "activity": "actividad"}

func noticePrefs(d M) (int, bool, string) {
	const invalid = "Comprueba la antelación y las categorías de aviso."
	lead, ok := d["lead"].(float64)
	if !ok || lead != 30 && lead != 60 && lead != 120 && lead != 1440 {
		fail(400, invalid)
	}
	changes, ok := d["changes"].(bool)
	if !ok {
		fail(400, invalid)
	}
	raw, ok := d["kinds"].([]any)
	if !ok {
		fail(400, invalid)
	}
	kinds := []string{}
	for _, v := range raw {
		k, ok := v.(string)
		if !ok || noticeKinds[k] == "" {
			fail(400, invalid)
		}
		kinds = append(kinds, k)
	}
	slices.Sort(kinds)
	return int(lead), changes, jsonText(slices.Compact(kinds))
}

func noticeCategories(row M) []string {
	kinds := []string{}
	_ = json.Unmarshal([]byte(str(row["kinds"])), &kinds)
	return kinds
}

func (q *Request) rememberNotificationLanguage(kind string, subscription any) {
	q.Exec("INSERT INTO notification_languages VALUES(?,?,?) ON CONFLICT(kind,subscription) DO UPDATE SET lang=excluded.lang", kind, subscription, q.Lang)
}

func (q *Request) emailPreferences() M {
	return q.One("SELECT * FROM email_subscriptions WHERE trip=? AND member=? AND binding=? AND principal=?", q.Trip, q.Member["id"], q.App.Auth.Binding, q.Session)
}

func (q *Request) NotifyRoute() any {
	if len(q.Action) != 1 {
		fail(404, "Ruta desconocida.")
	}
	if q.Action[0] == "device-push" {
		if !q.Write {
			fail(404, "Ruta desconocida.")
		}
		return q.pushSettings()
	}
	if q.Write {
		q.updateEmail()
	}
	result := M{"available": q.App.mailConfig().smtp != nil, "state": "off"}
	if pref := q.emailPreferences(); pref != nil {
		result["state"] = "pending"
		if truth(pref["verified"]) {
			result["state"] = "active"
		}
		result["address"] = pref["address"]
		result["lead"] = pref["lead"]
		result["changes"] = truth(pref["changes"])
		result["kinds"] = noticeCategories(pref)
		result["delivery"] = str(q.One("SELECT state FROM email_outbox WHERE subscription=? ORDER BY rowid DESC LIMIT 1", pref["id"])["state"])
	}
	return result
}

func (q *Request) updateEmail() {
	pref := q.emailPreferences()
	d := q.Data
	if d["action"] == "disable" {
		q.Exec("DELETE FROM email_subscriptions WHERE id=?", pref["id"])
		return
	}
	if q.App.mailConfig().smtp == nil {
		fail(409, "El administrador debe configurar el correo de salida.")
	}
	switch d["action"] {
	case "confirm":
		proof := field(d, "code", 128, true)
		if pref == nil || truth(pref["verified"]) || int64(num(pref["expires"])) <= time.Now().Unix() || !hmac.Equal([]byte(digest(proof)), []byte(str(pref["proof"]))) {
			fail(400, "El código no coincide o ha caducado.")
		}
		q.Exec("UPDATE email_subscriptions SET verified=1,proof='',expires=0 WHERE id=?", pref["id"])
		q.rememberNotificationLanguage("email", pref["id"])
		q.Exec("DELETE FROM email_outbox WHERE subscription=? AND kind='verify'", pref["id"])
	case "preferences":
		lead, changes, kinds := noticePrefs(d)
		if !truth(pref["verified"]) {
			fail(409, "Primero verifica tu dirección.")
		}
		q.Exec("UPDATE email_subscriptions SET lead=?,changes=?,kinds=? WHERE id=?", lead, changes, kinds, pref["id"])
		q.rememberNotificationLanguage("email", pref["id"])
		if !changes {
			q.Exec("DELETE FROM email_outbox WHERE subscription=? AND kind='change' AND state='queued'", pref["id"])
		}
	case "subscribe":
		lead, changes, kinds := noticePrefs(d)
		address, _ := d["address"].(string)
		if !validEmail(address) {
			fail(400, "Indica una dirección de correo válida.")
		}
		person, destination := digest(q.Session), digest(strings.ToLower(address))
		q.Exec("DELETE FROM email_requests WHERE created<=unixepoch()-3600")
		count := q.One("SELECT count(*) AS n,max(created) AS latest FROM email_requests WHERE principal=? OR recipient=?", person, destination)
		if num(count["n"]) >= 4 || int64(num(count["latest"])) > time.Now().Unix()-60 {
			fail(429, "Espera antes de solicitar otro código.")
		}
		q.Exec("INSERT INTO email_requests VALUES(?,?,unixepoch())", person, destination)
		q.Exec("DELETE FROM email_subscriptions WHERE trip=? AND member=?", q.Trip, q.Member["id"])
		var buf [12]byte
		rand.Read(buf[:])
		id, code := key(), base64.RawURLEncoding.EncodeToString(buf[:])
		q.Exec("INSERT INTO email_subscriptions VALUES(?,?,?,?,?,?,0,?,unixepoch()+900,?,?,?)", id, q.Trip, q.Member["id"], q.App.Auth.Binding, q.Session, address, digest(code), lead, changes, kinds)
		q.Exec("INSERT INTO email_outbox(subscription,kind,ref,content,deadline) VALUES(?,'verify','address',?,unixepoch()+900)", id, code)
		q.rememberNotificationLanguage("email", id)
	default:
		fail(400, "Operación de avisos desconocida.")
	}
}

type reminder struct {
	ref, text string
	deadline  int64
}

func noticeReminders(b M, zone, lang string) []reminder {
	events := []reminder{}
	add := func(k, suffix, label string) {
		day, clock := bookingWhen(b, k), str(b[k])
		if instant := localInstant(day, clock, zone); instant != nil {
			when := instant.Unix()
			text := strings.NewReplacer("{label}", Translate(lang, label), "{clock}", clock, "{day}", day, "{zone}", zone).Replace(Translate(lang, "{label} a las {clock} del {day} ({zone})."))
			events = append(events, reminder{str(b["id"]) + suffix + ":" + strconv.FormatInt(when, 10), text, when})
		}
	}
	if b["kind"] == "car" {
		add("depart", ":pickup", "Recogida")
		add("arrive", ":return", "Devolución")
	} else if truth(b["bagDropCloses"]) {
		add("bagDropCloses", "", "Cierre de equipaje")
	} else if truth(b["depart"]) {
		label := "Salida"
		if b["kind"] == "restaurant" || b["kind"] == "activity" {
			label = "Inicio"
		}
		add("depart", "", label)
	} else if truth(b["checkIn"]) {
		add("checkIn", "", "Entrada")
	}
	return events
}

func (q *Request) scheduleNotices(push bool, stamp int64) {
	channel, enabled := "email", "s.verified=1"
	args := []any{q.App.Auth.Binding}
	if push {
		channel, enabled = "push", "s.vapid=?"
		args = append(args, q.App.Mail.push.public)
		q.Exec("DELETE FROM push_outbox WHERE deadline<=?", stamp)
	} else {
		q.Exec("UPDATE email_outbox SET state='expired',content='' WHERE (state='queued' OR (kind='verify' AND content<>'')) AND deadline<=?", stamp)
	}
	for _, row := range q.Rows(`SELECT s.*,b.id AS booking,b.data,t.zone FROM `+channel+`_subscriptions s
		JOIN trips t ON t.id=s.trip JOIN bookings b ON b.trip=s.trip JOIN members m ON m.trip=s.trip AND m.id=s.member AND m.session=s.principal
		WHERE s.binding=? AND `+enabled, args...) {
		b := readBooking(row["data"])
		if !bookingIncludes(b["travelers"], str(row["member"])) || !slices.Contains(noticeCategories(row), str(b["kind"])) {
			continue
		}
		for _, event := range noticeReminders(b, str(row["zone"]), "es") {
			if event.deadline-int64(num(row["lead"]))*60 <= stamp && stamp < event.deadline {
				q.Exec("INSERT OR IGNORE INTO "+channel+"_outbox(subscription,kind,ref,booking,deadline) VALUES(?,'reminder',?,?,?)", row["id"], event.ref, row["booking"], event.deadline)
			}
		}
	}
}

func pendingNotice(row M, stamp int64) string {
	lang := str(row["lang"])
	t := func(s string) string { return Translate(lang, s) }
	if row["kind"] == "verify" {
		if truth(row["verified"]) {
			return ""
		}
		return t("Introduce este código en el viaje desde el que activaste los avisos de TripPanel. Caduca en 15 minutos.") + "\n\n" + str(row["content"])
	}
	if !truth(row["verified"]) || row["data"] == nil {
		return ""
	}
	b := readBooking(row["data"])
	if !bookingIncludes(b["travelers"], str(row["member"])) {
		return ""
	}
	kind := str(b["kind"])
	replaced := func(s string) string { return strings.ReplaceAll(t(s), "{type}", t(noticeKinds[kind])) }
	if row["kind"] == "change" {
		if !truth(row["changes"]) {
			return ""
		}
		if truth(row["cancelled"]) {
			return t("Una reserva se ha marcado como cancelada solo en TripPanel. Consulta Cambios para ver los detalles.")
		}
		return replaced("Se ha confirmado un cambio en tu reserva de {type}. Abre Cambios en TripPanel para consultar el horario vigente.")
	}
	if truth(row["cancelled"]) || !slices.Contains(noticeCategories(row), kind) {
		return ""
	}
	for _, event := range noticeReminders(b, str(row["zone"]), lang) {
		if row["ref"] == event.ref && int64(num(row["deadline"])) == event.deadline && stamp >= event.deadline-int64(num(row["lead"]))*60 {
			return event.text + " " + replaced("Abre Hoy en TripPanel para consultar tu reserva de {type}.")
		}
	}
	return ""
}

const emailQueue = `SELECT q.*,s.address,s.verified,s.member,s.changes,s.kinds,s.lead,m.session,t.zone,b.data,b.cancelled,l.lang
	FROM email_outbox q JOIN email_subscriptions s ON s.id=q.subscription
	JOIN trips t ON t.id=s.trip JOIN members m ON m.trip=s.trip AND m.id=s.member AND m.session=s.principal
	LEFT JOIN booking_records b ON b.trip=s.trip AND b.id=q.booking
	LEFT JOIN notification_languages l ON l.kind='email' AND l.subscription=s.id
	WHERE q.state='queued' AND q.available<=? AND q.deadline>? AND s.binding=?`

const pushQueue = `SELECT q.*,s.trip,s.member,s.endpoint,s.public_key,s.auth_secret,s.lead,s.changes,s.kinds,1 AS verified,b.data,b.cancelled,t.zone,l.lang
	FROM push_outbox q JOIN push_subscriptions s ON s.id=q.subscription
	LEFT JOIN notification_languages l ON l.kind='push' AND l.subscription=s.id
	JOIN trips t ON t.id=s.trip JOIN booking_records b ON b.trip=s.trip AND b.id=q.booking
	JOIN members m ON m.trip=s.trip AND m.id=s.member AND m.session=s.principal
	WHERE q.state='queued' AND q.available<=? AND q.deadline>? AND s.binding=? AND s.vapid=?
	AND (s.grant_token IS NULL OR EXISTS (SELECT 1 FROM account_sessions a WHERE a.token=s.grant_token
	AND a.principal=m.session AND a.binding=s.binding AND a.expires>unixepoch()))`

func (q *Request) nextNotice(push bool, prior M, stamp int64) (M, string) {
	channel, query := "email", emailQueue
	args := []any{stamp, stamp, q.App.Auth.Binding}
	if push {
		channel, query = "push", pushQueue
		args = append(args, q.App.Mail.push.public)
	}
	if prior != nil {
		query += " AND q.id=?"
		args = append(args, prior["id"])
		if push {
			query += " AND s.endpoint=? AND s.public_key=? AND s.auth_secret=?"
			args = append(args, prior["endpoint"], prior["public_key"], prior["auth_secret"])
		} else {
			query += " AND s.address=?"
			args = append(args, prior["address"])
		}
	}
	row := q.One(query+" ORDER BY q.rowid LIMIT 1", args...)
	if row == nil {
		return nil, ""
	}
	if !push && !q.activePrincipal(str(row["session"])) {
		q.Exec("UPDATE email_outbox SET available=? WHERE id=?", stamp+60, row["id"])
		return row, ""
	}
	// Keep the whole trail in notices but only deliver the last committed
	// revision. Check again at handoff: a traveler can undo a decision while
	// SMTP or the push transport is still connecting.
	text := pendingNotice(row, stamp)
	if row["kind"] == "change" && text != "" && q.One(`SELECT 1
		FROM `+channel+`_subscriptions s JOIN notices n ON n.trip=s.trip AND n.member=s.member
		JOIN changes c ON c.trip=n.trip AND c.id=n.change_id
		JOIN booking_records b ON b.trip=c.trip AND b.id=c.booking
		WHERE s.id=? AND c.id=? AND c.booking=? AND c.status='applied'
		  AND b.revision=c.base+1`, row["subscription"], row["ref"], row["booking"]) == nil {
		text = ""
	}
	if text == "" {
		q.Exec("DELETE FROM "+channel+"_outbox WHERE id=?", row["id"])
	} else if prior != nil {
		q.Exec("UPDATE "+channel+"_outbox SET state='uncertain' WHERE id=?", row["id"])
	}
	return row, text
}

// Preparing the transport can take seconds. Check current permissions again
// immediately before handoff and commit the uncertain state before sending.
func (a *App) dispatchNotice(ctx context.Context, push bool, stamp int64) bool {
	var row M
	var text string
	a.mailTx(ctx, func(q *Request) { row, text = q.nextNotice(push, nil, stamp) })
	if row == nil {
		return false
	}
	if text == "" {
		return true
	}
	start := time.Now()
	claimed := "queued"
	claim := func() (M, string, int64) {
		var current M
		var message string
		t := stamp + int64(time.Since(start)/time.Second)
		a.mailTx(ctx, func(q *Request) { current, message = q.nextNotice(push, row, t) })
		if message == "" {
			return nil, "", 0
		}
		claimed = "uncertain"
		return current, message, int64(num(current["deadline"])) - t
	}
	var state, after string
	if push {
		state, after = a.Mail.push.send(ctx, row, func() int64 { _, _, ttl := claim(); return ttl })
	} else {
		state = a.Mail.smtp.send(ctx, str(row["address"]), func() []byte {
			current, message, _ := claim()
			if current == nil {
				return nil
			}
			return a.Mail.smtp.message(current, message)
		})
	}
	if state == "" {
		return true
	}
	a.mailTx(ctx, func(q *Request) {
		if !push {
			q.Exec("UPDATE email_outbox SET state=?,available=?,content=CASE WHEN ?='queued' THEN content ELSE '' END WHERE id=? AND state=?", state, stamp+60, state, row["id"], claimed)
		} else if state == "gone" {
			q.Exec("DELETE FROM push_subscriptions WHERE endpoint=? AND vapid=?", row["endpoint"], a.Mail.push.public)
		} else {
			q.Exec("UPDATE push_outbox SET state=?,available=?,attempts=attempts+1 WHERE id=? AND state=?", state, stamp+pushDelay(after, stamp, num(row["attempts"])), row["id"], claimed)
		}
	})
	return true
}

func (a *App) tickNotifications(ctx context.Context, push bool) {
	a.mailTx(ctx, func(q *Request) { q.scheduleNotices(push, time.Now().Unix()) })
	limit := 100
	if push {
		limit = 24
	}
	for range limit {
		if ctx.Err() != nil || !a.dispatchNotice(ctx, push, time.Now().Unix()) {
			break
		}
	}
}
