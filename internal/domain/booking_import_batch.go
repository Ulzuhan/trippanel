package domain

import (
	"cmp"
	"encoding/base64"
	"encoding/json"
	"path"
	"regexp"
	"slices"
	"strings"
	"unicode/utf8"
)

var batchSlot = regexp.MustCompile(`^[0-9]{1,2}$`)
var batchSHA = regexp.MustCompile(`^[a-f0-9]{64}$`)
var batchBadName = regexp.MustCompile(`[\\/\x00-\x1f\x7f]`)

const batchColumns = `slot,name,size,sha,entries,issues,error,retryable,
 CASE WHEN receipt IS NOT NULL THEN 'ready' WHEN error<>'' THEN 'error' ELSE 'waiting' END AS state`

func (q *Request) ownedBatch(id string) M {
	row := q.One("SELECT id,created FROM import_batches WHERE trip=? AND member=? AND id=? AND created>=unixepoch()-86400", q.Trip, q.Member["id"], id)
	if row == nil {
		fail(404, "Lote no disponible.")
	}
	return row
}
func (q *Request) batchManifest(b M) M {
	b["files"] = q.Rows("SELECT "+batchColumns+" FROM import_batch_files WHERE batch=? ORDER BY slot", b["id"])
	return b
}
func batchExtension(f M) string {
	return strings.ToLower(strings.TrimPrefix(path.Ext(str(f["name"])), "."))
}
func (q *Request) createBatch(files []any) M {
	if len(files) < 1 || len(files) > 50 {
		fail(400, "Selecciona entre uno y 50 archivos.")
	}
	records := [][]any{}
	for _, v := range files {
		f, ok := v.(M)
		if !ok {
			fail(400, "Archivo de lote no válido.")
		}
		name, size, sha := str(f["name"]), num(f["size"]), str(f["sha"])
		ext := batchExtension(f)
		if name == "" || utf8.RuneCountInString(name) > 255 || batchBadName.MatchString(name) || !slices.Contains([]string{"csv", "ics", "eml", "pdf", "png", "jpg", "jpeg"}, ext) || !batchSHA.MatchString(sha) {
			fail(400, "Comprueba el nombre, el formato y la huella del archivo.")
		}
		limit := documentLimit
		if ext == "csv" || ext == "ics" {
			limit = migrationLimit
		}
		if !bookingInteger(f["size"]) || size <= 0 || size > limit {
			fail(400, "Comprueba el tamaño de los archivos del lote.")
		}
		records = append(records, []any{name, size, sha})
	}
	sorted := slices.Clone(records)
	slices.SortFunc(sorted, func(a, b []any) int {
		return cmp.Or(strings.Compare(str(a[0]), str(b[0])), cmp.Compare(num(a[1]), num(b[1])), strings.Compare(str(a[2]), str(b[2])))
	})
	var items []any
	for _, row := range sorted {
		items = append(items, row)
	}
	hash := digest(importIdentity(items))
	q.Exec("DELETE FROM import_batches WHERE created<unixepoch()-86400")
	if existing := q.One("SELECT id,created FROM import_batches WHERE trip=? AND member=? AND digest=?", q.Trip, q.Member["id"], hash); existing != nil {
		return q.batchManifest(existing)
	}
	id := key()
	q.Exec("INSERT INTO import_batches(id,trip,member,digest) VALUES(?,?,?,?)", id, q.Trip, q.Member["id"], hash)
	for i, r := range records {
		q.Exec("INSERT INTO import_batch_files(batch,slot,name,size,sha) VALUES(?,?,?,?,?)", id, i, r[0], r[1], r[2])
	}
	return q.batchManifest(q.ownedBatch(id))
}
func (q *Request) batchItems(file M) []M {
	entries := []M{}
	if file["receipt"] != nil {
		check(json.Unmarshal([]byte(str(file["receipt"])), &entries))
	}
	ext := batchExtension(file)
	if len(entries) == 0 || ext == "eml" {
		return entries
	}
	ids := []string{}
	for _, e := range entries {
		if truth(e["id"]) {
			ids = append(ids, str(e["id"]))
		}
	}
	table := "imports"
	if ext == "ics" || ext == "csv" {
		table = "pasted_sources"
	}
	records := map[string]any{}
	for _, r := range q.Rows("SELECT id,booking FROM "+table+" WHERE trip=? AND member=? AND id IN (SELECT value FROM json_each(?)) AND (booking IS NOT NULL OR created>=unixepoch()-86400)", q.Trip, q.Member["id"], jsonText(ids)) {
		records[str(r["id"])] = r["booking"]
	}
	if ext == "ics" && len(records) < len(ids) {
		for _, r := range q.Rows(`SELECT a.id,p.booking FROM migration_draft_aliases a JOIN pasted_sources p ON p.id=a.source
   WHERE p.trip=? AND p.member=? AND a.id IN (SELECT value FROM json_each(?)) AND (p.booking IS NOT NULL OR p.created>=unixepoch()-86400)`, q.Trip, q.Member["id"], jsonText(ids)) {
			records[str(r["id"])] = r["booking"]
		}
	}
	for _, e := range entries {
		if !truth(e["id"]) {
			continue
		}
		booking, ok := records[str(e["id"])]
		e["booking"] = booking
		if !ok {
			e["state"] = "unavailable"
		} else if e["state"] != "changed" {
			e["state"] = draftStatus(booking)
		}
	}
	return entries
}
func draftStatus(booking any) string {
	if truth(booking) {
		return "saved"
	}
	return "pending"
}
func (q *Request) prepareBatch(ext string, raw []byte) []M {
	switch ext {
	case "csv", "ics":
		if !utf8.Valid(raw) {
			fail(400, "El calendario o tabla debe estar en UTF-8.")
		}
		return q.reviewFile(M{"format": ext, "text": string(raw)})
	case "eml":
		receipt := q.receiveMail(raw, "", nil)
		label := str(receipt["subject"])
		if label == "" {
			label = q.t("Correo sin asunto")
		}
		return []M{{"id": receipt["id"], "state": "mail", "label": label}}
	case "jpeg":
		ext = "jpg"
	}
	if documentFormat(raw) != ext {
		fail(415, "El contenido no coincide con la extensión del documento.")
	}
	draft := q.documentPreview(ext, raw)
	return []M{{"id": draft["id"], "state": draftStatus(draft["booking"]), "booking": draft["booking"], "label": q.format("Documento {format}", "format", strings.ToUpper(ext))}}
}
func (q *Request) batchUpload(id string, file M) {
	if file["state"] != "waiting" && !truth(file["retryable"]) {
		return
	}
	encoded, ok := q.Data["file"].(string)
	if !ok || len(encoded) != base64.StdEncoding.EncodedLen(num(file["size"])) {
		fail(409, "Selecciona el mismo archivo que figura en el lote.")
	}
	raw, err := base64.StdEncoding.DecodeString(encoded)
	if err != nil || strings.ContainsAny(encoded, "\r\n") {
		fail(400, "No se pudo leer el archivo.")
	}
	if len(raw) != num(file["size"]) || digest(string(raw)) != file["sha"] {
		fail(409, "El contenido ha cambiado. Crea un lote con el nuevo archivo.")
	}
	// A failed parser must leave no half-imported records; record an isolated
	// per-file error only after rechecking membership and batch ownership.
	defer func() {
		if v := recover(); v != nil {
			p, ok := v.(Problem)
			if !ok || !slices.Contains([]int{400, 413, 415, 422, 429, 503}, p.Status) {
				panic(v)
			}
			if q.Tx != nil {
				_ = q.Tx.Rollback()
				q.Tx = nil
			}
			q.Reopen()
			q.recheckImport()
			q.ownedBatch(id)
			q.Exec("UPDATE import_batch_files SET error=?,retryable=? WHERE batch=? AND slot=? AND receipt IS NULL", q.t(p.Message), p.Status == 429 || p.Status == 503, id, file["slot"])
		}
	}()
	entries := q.prepareBatch(batchExtension(file), raw)
	issues := 0
	for _, e := range entries {
		if bookingHas(e, "error") || e["state"] == "changed" {
			issues++
		}
	}
	q.ownedBatch(id)
	q.Exec("UPDATE import_batch_files SET receipt=?,entries=?,issues=?,error='',retryable=0 WHERE batch=? AND slot=? AND receipt IS NULL", jsonText(entries), len(entries), issues, id, file["slot"])
}
func (q *Request) importBatch() M {
	a := q.Action[1:]
	if len(a) == 0 {
		if q.Write {
			return q.createBatch(arr(q.Data["files"]))
		}
		entries := q.Rows(`SELECT b.id,b.created,count(*) AS files,count(f.receipt) AS ready,
   min(CASE WHEN f.slot=0 THEN f.name END) AS firstName FROM import_batches b
   JOIN import_batch_files f ON f.batch=b.id WHERE b.trip=? AND b.member=? AND b.created>=unixepoch()-86400
   GROUP BY b.id ORDER BY b.created DESC,b.rowid DESC LIMIT 26 OFFSET ?`, q.Trip, q.Member["id"], (q.pageNumber()-1)*25)
		return M{"batches": entries[:min(25, len(entries))], "more": len(entries) > 25}
	}
	b := q.ownedBatch(a[0])
	if len(a) == 1 && !q.Write {
		return q.batchManifest(b)
	}
	const missing = "Archivo del lote no disponible."
	if len(a) != 2 || !batchSlot.MatchString(a[1]) {
		fail(404, missing)
	}
	lookup := func() M {
		return q.One("SELECT "+batchColumns+",receipt FROM import_batch_files WHERE batch=? AND slot=?", a[0], num(a[1]))
	}
	file := lookup()
	if file == nil {
		fail(404, missing)
	}
	if q.Write {
		q.batchUpload(a[0], file)
		file = lookup()
	} else {
		file["items"] = q.batchItems(file)
	}
	delete(file, "receipt")
	return file
}
