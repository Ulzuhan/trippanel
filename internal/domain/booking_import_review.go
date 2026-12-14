package domain

import (
	"strings"
)

func (q *Request) migrationSource(hash string) M {
	return q.One(`SELECT p.id,p.booking,m.fingerprint FROM pasted_sources p JOIN migration_fields m ON m.source=p.id WHERE trip=? AND member=? AND sha=?`, q.Trip, q.Member["id"], hash)
}
func (q *Request) knownCheckout(hash string) M {
	return q.One(`SELECT p.id,p.booking,s.checkout_hash AS fingerprint FROM tripit_stay_sources s JOIN pasted_sources p ON p.id=s.source WHERE trip=? AND member=? AND checkout_sha=?`, q.Trip, q.Member["id"], hash)
}
func migrationURL(value any) (url, problem string) {
	defer func() {
		if v := recover(); v != nil {
			p, ok := v.(Problem)
			if !ok {
				panic(v)
			}
			problem = p.Message
		}
	}()
	if value == nil {
		return "", ""
	}
	return bookingURL(value), ""
}
func (q *Request) reviewFile(d M) []M {
	q.Writer()
	format := str(d["format"])
	text, ok := d["text"].(string)
	if format != "csv" && format != "ics" || !ok || strings.TrimSpace(text) == "" {
		fail(400, "Selecciona un archivo CSV o ICS en UTF-8.")
	}
	if len(text) > migrationLimit || strings.IndexFunc(text, func(r rune) bool { return r < 32 && r != '\n' && r != '\r' && r != '\t' }) >= 0 {
		fail(400, "El archivo debe ser texto UTF-8 de hasta 512 KiB.")
	}
	zone := bookingZone(q.tripZone())
	text = strings.TrimPrefix(text, "\ufeff")
	entries := []*migrationEntry{}
	q.Reopen(func() {
		if format == "csv" {
			entries = q.csvEntries(text, zone)
		} else {
			for i, raw := range eventBlocks(text) {
				entries = append(entries, q.calendarEntry(raw, zone, i+1))
			}
			pairTripitStays(entries)
		}
		if len(entries) == 0 {
			fail(400, "El archivo no contiene reservas.")
		}
	})
	q.recheckImport()
	if zone == nil || zone.String() != q.tripZone() {
		fail(409, "La zona horaria ha cambiado. Vuelve a importar el archivo.")
	}
	q.Exec("DELETE FROM pasted_sources WHERE booking IS NULL AND created<unixepoch()-86400")
	receipt := []M{}
	for _, entry := range entries {
		if entry.removed {
			continue
		}
		item := M{"label": entry.label}
		receipt = append(receipt, item)
		if entry.problem != "" {
			item["error"] = q.t(entry.problem)
			continue
		}
		fields := entry.fields
		detail := pickBooking(fields, "summary", "location")
		if detail == "" {
			detail = joinNonempty(" → ", str(fields["from"]), str(fields["to"]))
		}
		delete(fields, "summary")
		item["label"] = joinNonempty(" · ", entry.label, captureLimit(str(fields["date"]), 10), captureLimit(detail, 100))
		link, problem := migrationURL(fields["url"])
		if problem != "" {
			item["error"] = q.t(problem)
			continue
		}
		if format == "ics" && strings.HasPrefix(entry.uid, q.Trip+".") && strings.HasSuffix(entry.uid, "@trippanel") {
			booking := strings.TrimSuffix(strings.TrimPrefix(entry.uid, q.Trip+"."), "@trippanel")
			record := q.One("SELECT data,cancelled FROM booking_records WHERE trip=? AND id=?", q.Trip, booking)
			if record != nil {
				item["state"] = "existing"
				if !truth(record["cancelled"]) {
					item["booking"] = booking
				} else if canRead(readBooking(record["data"]), str(q.Member["id"])) {
					item["state"], item["booking"] = "cancelled", booking
				}
				continue
			}
		}
		sha := digest(format + "\x00" + entry.uid)
		row := q.migrationSource(sha)
		if entry.checkoutOnly {
			known := row
			if !truth(row["booking"]) {
				known = q.knownCheckout(sha)
			}
			if known == nil {
				item["error"] = q.t("Es una salida de hotel. Revisa la fecha en la entrada de la estancia.")
				continue
			}
			item["id"], item["booking"], item["state"] = known["id"], known["booking"], draftStatus(known["booking"])
			if known["fingerprint"] != entry.fingerprint {
				item["state"] = "changed"
			}
			continue
		}
		var checkout M
		var checkoutSHA string
		if entry.checkoutUID != "" {
			checkoutSHA = digest("ics\x00" + entry.checkoutUID)
			if linked := q.knownCheckout(checkoutSHA); linked != nil && linked["id"] != row["id"] {
				item["id"], item["booking"], item["state"] = linked["id"], linked["booking"], "changed"
				continue
			}
			checkout = q.migrationSource(checkoutSHA)
			if checkout != nil && (truth(checkout["booking"]) || checkout["fingerprint"] != entry.checkoutHash) {
				item["id"], item["booking"], item["state"] = checkout["id"], checkout["booking"], "changed"
				if truth(checkout["booking"]) {
					item["error"] = q.t("La salida ya está guardada como reserva. Revisa sus fechas en el viaje.")
					if truth(row["booking"]) {
						receipt = append(receipt, M{"label": detail, "id": row["id"], "booking": row["booking"], "state": "saved"})
					}
				}
				continue
			}
			if row != nil && !truth(row["booking"]) && row["fingerprint"] == entry.arrivalHash {
				q.Exec("UPDATE pasted_sources SET original=? WHERE id=?", entry.original, row["id"])
				q.Exec("UPDATE migration_fields SET fingerprint=? WHERE source=?", entry.fingerprint, row["id"])
				row["fingerprint"] = entry.fingerprint
			}
		}
		if row != nil {
			item["id"], item["booking"], item["state"] = row["id"], row["booking"], draftStatus(row["booking"])
			if row["fingerprint"] != entry.fingerprint {
				if q.One("SELECT 1 FROM tripit_stay_sources WHERE source=? AND arrival_hash=?", row["id"], entry.fingerprint) == nil {
					item["state"] = "changed"
				}
				continue
			}
			if !truth(row["booking"]) && (format == "ics" || strings.HasPrefix(entry.uid, "row:")) {
				suggestions := jsonText(fields)
				q.Exec("UPDATE migration_fields SET fields=?,label=? WHERE source=? AND fields<>?", suggestions, item["label"], row["id"], suggestions)
			}
		} else {
			id := key()
			q.Exec("INSERT INTO pasted_sources(id,trip,member,sha,original,url) VALUES(?,?,?,?,?,?)", id, q.Trip, q.Member["id"], sha, entry.original, link)
			q.Exec("INSERT INTO migration_fields(source,format,label,fields,fingerprint) VALUES(?,?,?,?,?)", id, format, item["label"], jsonText(fields), entry.fingerprint)
			item["id"], item["state"] = id, "new"
		}
		if entry.checkoutUID != "" {
			q.Exec("INSERT INTO tripit_stay_sources VALUES(?,?,?,?) ON CONFLICT(source) DO NOTHING", item["id"], checkoutSHA, entry.arrivalHash, entry.checkoutHash)
			if checkout != nil {
				q.Exec("INSERT INTO migration_draft_aliases VALUES(?,?)", checkout["id"], item["id"])
				q.Exec("DELETE FROM pasted_sources WHERE id=? AND booking IS NULL", checkout["id"])
			}
		}
	}
	return receipt
}
