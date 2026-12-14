package domain

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf8"
)

// Historical import fingerprints use a space after separators in arrays.
func importIdentity(values []any) string {
	parts := make([]string, len(values))
	for i, v := range values {
		if row, ok := v.([]any); ok {
			parts[i] = importIdentity(row)
		} else {
			parts[i] = bookingASCII(v)
		}
	}
	return "[" + strings.Join(parts, ", ") + "]"
}

const draftMissing = "Importación no disponible."

// Long-running parsers release the writer lock. The membership and the
// authenticated principal must both survive before a result can be saved.
func (q *Request) recheckImport() {
	if q.App.Auth != nil && q.AuthSession(false) != q.Session {
		fail(401, "Abre TripPanel para iniciar una sesión local.")
	}
	member := q.Member["id"]
	q.SelectTrip(q.Trip)
	if q.Member["id"] != member {
		fail(404, draftMissing)
	}
	q.Writer()
}

func captureDraft(row M) M {
	return M{"id": row["id"], "booking": row["booking"], "format": row["ext"], "fields": decode(row["fields"]), "text": row["evidence"]}
}
func (q *Request) documentPreview(ext string, raw []byte) M {
	sha := digest(string(raw))
	lookup := func() M {
		return q.One(`SELECT id,booking,ext,fields,evidence FROM imports WHERE trip=? AND member=? AND sha=? AND (booking IS NOT NULL OR created>=unixepoch()-86400)`, q.Trip, q.Member["id"], sha)
	}
	if row := lookup(); row != nil {
		return captureDraft(row)
	}
	var evidence string
	var fields M
	q.Reopen(func() { evidence = q.extractDocument(ext, raw); fields = suggestDocument(evidence) })
	q.recheckImport()
	q.Exec("DELETE FROM imports WHERE booking IS NULL AND created<unixepoch()-86400")
	q.Exec(`INSERT INTO imports(id,trip,member,sha,ext,content,evidence,fields) VALUES(?,?,?,?,?,?,?,?)
 ON CONFLICT(trip,member,sha) DO NOTHING`, key(), q.Trip, q.Member["id"], sha, ext, raw, evidence, jsonText(fields))
	return captureDraft(lookup())
}
func (q *Request) importDocument() any {
	a := q.Action
	if len(a) == 1 && q.Write {
		return q.documentPreview(decodeDocument(q.Data["file"]))
	}
	if len(a) < 2 || len(a) > 3 {
		fail(404, draftMissing)
	}
	row := q.One("SELECT * FROM imports WHERE trip=? AND member=? AND id=? AND (booking IS NOT NULL OR created>=unixepoch()-86400)", q.Trip, q.Member["id"], a[1])
	if row == nil {
		fail(404, draftMissing)
	}
	if len(a) == 2 && !q.Write {
		return captureDraft(row)
	}
	if len(a) == 3 {
		ext := str(row["ext"])
		switch {
		case a[2] == "document" && !q.Write:
			if truth(row["booking"]) {
				fail(404, "El original ya está en la reserva.")
			}
			return q.File(row["content"].([]byte), documentTypes[ext], "original."+ext)
		case a[2] == "confirm" && q.Write:
			if truth(row["booking"]) {
				return M{"id": row["booking"]}
			}
			source := "image"
			if ext == "pdf" {
				source = "pdf"
			}
			booking := q.NewBooking(q.Data, source, row["content"].([]byte))
			q.Exec("UPDATE imports SET booking=?,content=NULL,evidence='',fields='{}' WHERE id=?", booking, row["id"])
			return M{"id": booking}
		case a[2] == "discard" && q.Write && !truth(row["booking"]):
			q.Exec("DELETE FROM imports WHERE id=?", row["id"])
			return M{}
		}
	}
	fail(404, draftMissing)
	return nil
}

var pastedURL = regexp.MustCompile(`(?i)^https?://\S+$`)
var pastedLinkLine = regexp.MustCompile(`(?i)^https?://`)

func (q *Request) pastedDraft(id string) M {
	row := q.One(`SELECT p.id,p.booking,coalesce(t.original,p.original) AS original,coalesce(t.url,p.url) AS url,
 m.format,m.fields AS suggestions FROM pasted_sources p
 LEFT JOIN multileg_paste_text t ON t.source=p.id LEFT JOIN migration_fields m ON m.source=p.id
 WHERE trip=? AND member=? AND p.id=coalesce((SELECT source FROM migration_draft_aliases WHERE id=?),?)
 AND (booking IS NOT NULL OR created>=unixepoch()-86400)`, q.Trip, q.Member["id"], id, id)
	if row == nil {
		fail(404, draftMissing)
	}
	return row
}
func (q *Request) pasteView(row M) M {
	fields := decode(row["suggestions"])
	if row["suggestions"] == nil {
		var lines []string
		for _, line := range strings.Split(strings.ReplaceAll(str(row["original"]), "\r", "\n"), "\n") {
			if !pastedLinkLine.MatchString(strings.TrimSpace(line)) {
				lines = append(lines, line)
			}
		}
		fields = suggestDocument(strings.Join(lines, "\n"))
	}
	if truth(row["url"]) {
		fields["url"] = row["url"]
	}
	format := str(row["format"])
	if format == "" {
		format = "paste"
	}
	draft := M{"id": row["id"], "channel": "paste", "format": format, "booking": row["booking"], "text": row["original"], "url": row["url"], "fields": fields}
	if !truth(row["booking"]) && format == "ics" && fields["kind"] == "flight" && !bookingHas(fields, "bagDropReview") {
		q.reviewImportedCutoff(draft)
	}
	return draft
}
func (q *Request) pasteText(d M) M {
	original, ok := d["text"].(string)
	if !ok && bookingHas(d, "text") || utf8.RuneCountInString(original) > captureTextLimit || strings.IndexFunc(original, func(r rune) bool { return unicode.IsControl(r) && r != '\r' && r != '\n' && r != '\t' }) >= 0 {
		fail(400, "Introduce un texto de hasta 24.000 caracteres.")
	}
	text := strings.TrimSpace(strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(original))
	link := ""
	if v, exists := d["url"]; exists {
		link = bookingURL(v)
	}
	if link == "" {
		urls := map[string]bool{}
		for _, line := range strings.Split(text, "\n") {
			line = strings.TrimSpace(line)
			if pastedURL.MatchString(line) {
				urls[line] = true
			}
		}
		if len(urls) == 1 {
			for s := range urls {
				link = bookingURL(s)
			}
		}
	}
	if text == link {
		text = ""
	}
	if text == "" {
		original = ""
		if link == "" {
			fail(400, "Pega el texto de la reserva o su enlace.")
		}
	}
	sha := digest(importIdentity([]any{text, link}))
	q.Exec("DELETE FROM pasted_sources WHERE booking IS NULL AND created<unixepoch()-86400")
	q.Exec("INSERT INTO pasted_sources(id,trip,member,sha,original,url) VALUES(?,?,?,?,?,?) ON CONFLICT(trip,member,sha) DO NOTHING", key(), q.Trip, q.Member["id"], sha, original, link)
	row := q.One("SELECT id FROM pasted_sources WHERE trip=? AND member=? AND sha=?", q.Trip, q.Member["id"], sha)
	return q.pasteView(q.pastedDraft(str(row["id"])))
}
func (q *Request) confirmPaste(row M) M {
	if truth(row["booking"]) {
		return M{"id": row["booking"]}
	}
	d := bookingMerged(M{"url": row["url"]}, q.Data)
	source := str(row["format"])
	if source == "" {
		source = "paste"
	}
	booking := q.NewBooking(d, source, nil)
	if truth(d["additionalLegs"]) {
		q.Exec("INSERT INTO multileg_paste_text VALUES(?,?,?)", row["id"], row["original"], row["url"])
		q.Exec("UPDATE pasted_sources SET original='',url='' WHERE id=?", row["id"])
	}
	q.Exec("UPDATE pasted_sources SET booking=? WHERE id=?", booking, row["id"])
	return M{"id": booking}
}
func (q *Request) sourceEvidence(id string) M {
	b := readBooking(q.bookingRow(id)["data"])
	person := str(q.Member["id"])
	if canRead(b, person) && (!truth(b["multiLeg"]) || b["contributor"] == person) {
		row := q.One(`SELECT coalesce(t.original,p.original) AS text,coalesce(t.url,p.url) AS url FROM pasted_sources p LEFT JOIN multileg_paste_text t ON t.source=p.id WHERE trip=? AND booking=?`, q.Trip, id)
		if row != nil {
			if person != b["contributor"] && accountLink(str(row["url"])) {
				fail(404, "Fuente no disponible.")
			}
			return row
		}
	}
	fail(404, "Fuente no disponible.")
	return nil
}
func (q *Request) ImportRoute() any {
	a := q.Action
	if len(a) == 3 && a[0] == "bookings" && a[2] == "source" && !q.Write {
		return q.sourceEvidence(a[1])
	}
	q.Writer()
	switch a[0] {
	case "imports":
		return q.importDocument()
	case "import-batches":
		return q.importBatch()
	case "migrations":
		if len(a) == 1 && q.Write {
			return M{"entries": q.reviewFile(q.Data)}
		}
	case "pastes":
		if len(a) == 1 && q.Write {
			return q.pasteText(q.Data)
		}
		if len(a) == 2 && !q.Write {
			return q.pasteView(q.pastedDraft(a[1]))
		}
		if len(a) == 3 && q.Write {
			row := q.pastedDraft(a[1])
			if a[2] == "confirm" {
				return q.confirmPaste(row)
			}
			if a[2] == "discard" && !truth(row["booking"]) {
				q.Exec("DELETE FROM pasted_sources WHERE id=?", row["id"])
				return M{}
			}
		}
	}
	fail(404, draftMissing)
	return nil
}
