package domain

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"image"
	_ "image/jpeg"
	_ "image/png"
	"net/url"
	"path"
	"slices"
	"strings"
	"unicode"
)

const documentLimit = 4 << 20

var documentTypes = map[string]string{"pdf": "application/pdf", "png": "image/png", "jpg": "image/jpeg"}

func documentFormat(raw []byte) string {
	if len(raw) > documentLimit {
		fail(413, "El documento supera los 4 MiB.")
	}
	if bytes.HasPrefix(raw, []byte("%PDF-")) {
		return "pdf"
	}
	config, format, err := image.DecodeConfig(bytes.NewReader(raw))
	if format == "jpeg" {
		format = "jpg"
	}
	if format != "png" && format != "jpg" {
		fail(415, "Selecciona un PDF, PNG o JPEG.")
	}
	if err != nil || config.Width <= 0 || config.Height <= 0 || config.Width > 24000000/config.Height {
		fail(400, "La captura debe tener como máximo 24 megapíxeles.")
	}
	return format
}
func decodeDocument(v any) (string, []byte) {
	s, ok := v.(string)
	if !ok || s == "" || len(s) > base64.StdEncoding.EncodedLen(documentLimit) {
		fail(400, "Selecciona un PDF, PNG o JPEG de hasta 4 MiB.")
	}
	raw, e := base64.StdEncoding.DecodeString(s)
	if e != nil || strings.ContainsAny(s, "\r\n") {
		fail(400, "No se pudo leer el archivo.")
	}
	return documentFormat(raw), raw
}
func (q *Request) accessibleBooking(id string) (M, int) {
	row := q.bookingRow(id)
	b := readBooking(row["data"])
	if !canRead(b, str(q.Member["id"])) {
		fail(404, "Reserva no disponible.")
	}
	return b, num(row["revision"])
}
func documentReaders(row M) []string {
	var readers []string
	check(json.Unmarshal([]byte(str(row["readers"])), &readers))
	return readers
}
func (q *Request) addVisibleDocuments(visible map[string]M, undo reversals) {
	person := str(q.Member["id"])
	for _, r := range q.Rows("SELECT booking,id,owner,name,readers,version,revision,length(content) AS bytes FROM booking_documents WHERE trip=? ORDER BY rowid", q.Trip) {
		b := visible[str(r["booking"])]
		if b == nil || b["cancelled"] == true {
			continue
		}
		readers := documentReaders(r)
		if person != r["owner"] && !bookingIncludes(readers, person) {
			continue
		}
		info := bookingSubset(r, "id", "name", "bytes", "version")
		info["mediaType"] = documentTypes[strings.TrimPrefix(path.Ext(str(r["name"])), ".")]
		info["previous"] = !undo.matches(str(b["id"]), num(b["revision"]), num(r["revision"]))
		info["issuedRevision"] = num(r["revision"])
		info["canReplace"] = person == r["owner"] && q.Member["role"] != "viewer"
		if info["canReplace"] == true {
			assigned := []string{}
			for _, p := range readers {
				if bookingIncludes(b["travelers"], p) {
					assigned = append(assigned, p)
				}
			}
			info["travelers"] = assigned
		}
		private := obj(b["private"])
		b["private"] = private
		private["documents"] = append(arr(private["documents"]), info)
	}
}
func (q *Request) OwnDocuments(id string) M {
	id = field(M{"booking": id}, "booking", 160, true)
	b, _ := q.accessibleBooking(id)
	docs := []M{}
	if b["contributor"] == q.Member["id"] && !truth(b["multiLeg"]) && truth(obj(b["private"])["attachment"]) {
		docs = append(docs, M{"id": id, "version": 1})
	}
	docs = append(docs, q.Rows("SELECT id,version FROM booking_documents WHERE trip=? AND booking=? AND owner=? ORDER BY rowid", q.Trip, id, q.Member["id"])...)
	return M{"documents": docs}
}
func (q *Request) Document(id string) M {
	const unavailable = "Billete no disponible."
	person := str(q.Member["id"])
	var result M
	if strings.HasPrefix(id, "doc.") {
		r := q.One("SELECT booking,owner,readers FROM booking_documents WHERE trip=? AND id=?", q.Trip, id)
		if r == nil || (person != r["owner"] && !bookingIncludes(documentReaders(r), person)) {
			fail(404, unavailable)
		}
		q.accessibleBooking(str(r["booking"]))
		result = q.One("SELECT name,content FROM booking_documents WHERE trip=? AND id=?", q.Trip, id)
	} else {
		b := readBooking(q.bookingRow(id)["data"])
		if !canRead(b, person) {
			fail(404, unavailable)
		}
		if original := str(obj(obj(b["private"])["sharedTicket"])["id"]); original != "" {
			id = original
		}
		result = q.One("SELECT name,content FROM documents WHERE trip=? AND booking=?", q.Trip, id)
	}
	if result == nil {
		fail(404, unavailable)
	}
	return result
}
func (q *Request) downloadDocument(id string) any {
	r := q.Document(id)
	ext := strings.TrimPrefix(path.Ext(str(r["name"])), ".")
	mode := "attachment"
	if q.R.URL.RawQuery == "open=1" {
		mode = "inline"
	}
	disposition := mode + `; filename="billete.` + ext + `"`
	if strings.HasPrefix(id, "doc.") {
		disposition += "; filename*=UTF-8''" + strings.ReplaceAll(url.QueryEscape(str(r["name"])), "+", "%20")
	}
	q.W.Header().Set("Content-Disposition", disposition)
	return q.File(r["content"].([]byte), documentTypes[ext], "")
}

func (q *Request) PutDocument(d M) M {
	return q.saveDocument(d, false)
}

// Access changes reuse the same ownership, traveller, version and replay
// checks as replacement, but never accept new bytes or reset ticket freshness.
func (q *Request) saveDocument(d M, accessOnly bool) M {
	q.Writer()
	person := str(q.Member["id"])
	id := field(d, "booking", 160, true)
	b, revision := q.accessibleBooking(id)
	request := field(d, "requestId", 160, true)
	if !bookingRequestID.MatchString(request) {
		fail(400, "Identificador de solicitud no válido.")
	}
	sha := bookingDigest(d)
	if accessOnly {
		if bookingHas(d, "file") || bookingHas(d, "name") || field(d, "replace", 160, true) == "" {
			fail(400, "Petición no válida.")
		}
		sha = bookingDigest([]any{"document-access", d})
	}
	if saved := q.One("SELECT sha,document,version FROM booking_document_requests WHERE trip=? AND member=? AND request=?", q.Trip, person, request); saved != nil {
		if saved["sha"] != sha {
			fail(409, "El requestId ya corresponde a otros datos.")
		}
		return M{"id": saved["document"], "version": saved["version"]}
	}
	const invalidTravelers = "Solo puedes compartir el documento con viajeros de esta reserva."
	if _, ok := d["travelers"].([]any); !ok {
		if _, ok := d["travelers"].([]string); !ok {
			fail(400, invalidTravelers)
		}
	}
	readers := []string{}
	for _, p := range arr(d["travelers"]) {
		traveler, ok := p.(string)
		if !ok || !bookingIncludes(b["travelers"], traveler) || !canRead(b, traveler) {
			fail(400, invalidTravelers)
		}
		if traveler != person && !bookingIncludes(readers, traveler) {
			readers = append(readers, traveler)
		}
	}
	replace := field(d, "replace", 160, false)
	v := num(d["version"])
	if bookingHas(d, "version") && !bookingInteger(d["version"]) || v < 0 || v >= 1<<53 || (replace != "") != (v != 0) {
		fail(400, "Indica la versión del documento que quieres sustituir.")
	}
	var previous []string
	legacy := replace == id
	const changed = "El documento ha cambiado. Abre la reserva de nuevo."
	if legacy {
		if b["contributor"] != person || truth(b["multiLeg"]) {
			fail(404, "Billete no disponible.")
		}
		if v != 1 || !truth(obj(b["private"])["attachment"]) {
			fail(409, changed)
		}
		for _, id := range arr(obj(b["private"])["allowedMembers"]) {
			if str(id) != person {
				previous = append(previous, str(id))
			}
		}
	} else if replace != "" {
		current := q.One("SELECT version,readers FROM booking_documents WHERE trip=? AND booking=? AND owner=? AND id=?", q.Trip, id, person, replace)
		if current == nil {
			fail(404, "Billete no disponible.")
		}
		if num(current["version"]) != v {
			fail(409, changed)
		}
		previous = documentReaders(current)
	}
	if !accessOnly && (replace == "" || legacy) {
		count := q.One("SELECT count(*) AS n FROM booking_documents WHERE trip=? AND booking=? AND owner=?", q.Trip, id, person)
		if num(count["n"]) >= 10 {
			fail(409, "Ya has añadido 10 documentos a este tramo. Sustituye uno para continuar.")
		}
	}
	document := replace
	remember := func() M {
		q.Exec("INSERT INTO booking_document_requests VALUES(?,?,?,?,?,?)", q.Trip, person, request, sha, document, v)
		return M{"id": document, "version": v}
	}
	var raw []byte
	var name string
	if accessOnly {
		// Saving the same audience, in any order, must not invalidate an
		// existing URL, bump the revision or interrupt other readers.
		slices.Sort(previous)
		slices.Sort(readers)
		if slices.Equal(previous, readers) {
			if legacy {
				// The attachment still lives in documents. There is no
				// booking_documents row or mutation to journal yet.
				return M{"id": id, "version": v}
			}
			return remember()
		}
		if legacy {
			// Move the original single-leg ticket to the existing individual
			// storage format once. Older readers will enforce the same ACL.
			original := q.Document(id)
			name, raw = str(original["name"]), original["content"].([]byte)
			revision = 0
		} else {
			q.Exec("UPDATE booking_documents SET readers=?, version=version+1 WHERE trip=? AND id=?", jsonText(readers), q.Trip, document)
			v++
		}
	} else {
		var ext string
		ext, raw = decodeDocument(d["file"])
		name = field(d, "name", 120, true)
		suffix := path.Ext(name)
		stem := strings.TrimSuffix(name, suffix)
		suffix = strings.ToLower(strings.TrimPrefix(suffix, "."))
		if strings.Trim(stem, " .") == "" || strings.ContainsAny(name, "/\\") || strings.IndexFunc(name, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 || suffix != ext && !(ext == "jpg" && suffix == "jpeg") {
			fail(400, "Comprueba el nombre y la extensión del archivo PDF, PNG o JPEG.")
		}
		name = stem + "." + ext
	}
	if legacy {
		q.Exec("DELETE FROM documents WHERE trip=? AND booking=?", q.Trip, id)
		q.Exec("UPDATE booking_records SET data=json_remove(data,'$.private.attachment') WHERE trip=? AND id=?", q.Trip, id)
	}
	if document == "" || legacy {
		document = "doc." + key()
		v = 1
		q.Exec("INSERT INTO booking_documents VALUES(?,?,?,?,?,?,?,?,?)", q.Trip, id, document, person, name, raw, jsonText(readers), v, revision)
	} else if !accessOnly {
		q.Exec("UPDATE booking_documents SET content=?,name=?,readers=?,revision=?,version=version+1 WHERE trip=? AND id=?", raw, name, jsonText(readers), revision, q.Trip, document)
		v++
	}
	q.notifyDocumentAccess(previous, readers)
	return remember()
}

// A ticket can stop matching the itinerary while another traveler has it
// open. Reuse the document cache counter. Neither grants nor file versions
// change, and readers without access don't receive the file's identity.
func (q *Request) notifyTicketRevision(id string, booking M) {
	var readers []string
	private := obj(booking["private"])
	if truth(private["attachment"]) || truth(obj(private["sharedTicket"])["id"]) {
		for _, member := range arr(private["allowedMembers"]) {
			readers = append(readers, str(member))
		}
	}
	for _, document := range q.Rows("SELECT owner,readers FROM booking_documents WHERE trip=? AND booking=?", q.Trip, id) {
		for _, member := range append(documentReaders(document), str(document["owner"])) {
			if canRead(booking, member) {
				readers = append(readers, member)
			}
		}
	}
	if len(readers) > 0 {
		q.notifyDocumentAccess(readers, nil)
	}
}
