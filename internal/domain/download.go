package domain

import (
	"archive/zip"
	"bufio"
	"encoding/json"
	"fmt"
	"io"
	"maps"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"time"
)

type downloadOptions struct {
	notes, ideas, costs                           string
	places, schedule, guide, instructions, folder bool
	selected                                      []string
	paths                                         map[string]string
}

func (q *Request) option(name, allowed, msg string) string {
	fields := strings.Fields(allowed)
	values, ok := q.R.URL.Query()[name]
	if !ok {
		return fields[0]
	}
	if len(values) != 1 || !slices.Contains(fields, values[0]) {
		fail(400, msg)
	}
	return values[0]
}
func (q *Request) Download(path string) any {
	v := q.TripView()
	if path == "itinerary.pdf" {
		const msg = "Selección de itinerario no válida."
		return q.pdf(v, q.option("scope", "group mine", msg) == "mine", q.option("private", "0 1", msg) == "1")
	}
	params := q.R.URL.Query()
	const scopes = "none personal shared all"
	options := downloadOptions{
		selected: params["doc"], places: slices.Equal(params["map"], []string{"1"}), folder: path == "offline.zip",
		notes:        q.option("notes", scopes, "Selecciona las notas que quieres incluir."),
		costs:        q.option("costs", scopes, "Selecciona los costes que quieres incluir."),
		instructions: slices.Equal(params["instructions"], []string{"1"}),
	}
	if path != "export.zip" {
		options.ideas = q.option("ideas", scopes, "Selecciona las ideas que quieres incluir.")
		options.schedule = q.option("schedule", "0 1", "Selección de horarios no válida.") == "1"
		options.guide = q.option("guide", "0 1", "Selección de guía no válida.") == "1"
	}
	if options.costs != "none" {
		v["costs"] = q.costs(options.costs)
	}
	if options.notes != "none" {
		v["notes"] = q.visible("id,owner,title,body,day,shared,version", "trip_notes", options.notes, "seq DESC")
	}
	// Unlink immediately. A failed export or disconnected client leaves no private file behind.
	f, err := os.CreateTemp(filepath.Dir(q.App.Path), ".download-")
	check(err)
	q.temporary = f
	check(os.Remove(f.Name()))
	out := bufio.NewWriter(f)
	var archive *zip.Writer
	var dst io.Writer = out
	filename, mime := q.t("viaje.html"), "text/html; charset=utf-8"
	if path != "offline" {
		archive = zip.NewWriter(out)
		files := q.zipDocuments(archive, v, &options, path == "export.zip")
		mime = "application/zip"
		if path == "export.zip" {
			filename = q.t("viaje.zip")
			q.exportJSON(archive, v, files, options)
		} else {
			dst, err = archive.CreateHeader(&zip.FileHeader{Name: filename, Method: zip.Deflate, Modified: time.Now()})
			check(err)
			filename = q.t("viaje-sin-conexion.zip")
		}
	}
	if path != "export.zip" {
		q.writeAgenda(dst, v, options, "")
		if receipt := params.Get("receipt"); regexp.MustCompile(`^[a-f0-9]{32}$`).MatchString(receipt) {
			t := time.Now().UTC()
			if options.folder {
				filename = strings.TrimSuffix(filename, ".zip") + t.Format("-20060102-150405Z.zip")
			}
			http.SetCookie(q.W, &http.Cookie{Name: "tp_copy", Value: fmt.Sprintf("%s.%d.%s", receipt, t.UnixMilli(), obj(v["offlineCopy"])["version"]), Path: "/", SameSite: http.SameSiteStrictMode, MaxAge: 60, Secure: strings.HasPrefix(q.App.Auth.Origin, "https://")})
		}
	}
	if archive != nil {
		check(archive.Close())
	}
	check(out.Flush())
	_, err = f.Seek(0, io.SeekStart)
	check(err)
	q.File(nil, mime, filename)
	return f
}
func availableTickets(b M) []M {
	docs := []M{}
	p := obj(b["private"])
	if truth(p["attachment"]) {
		original := str(p["documentId"])
		if original == "" {
			original = str(b["id"])
		}
		docs = append(docs, M{"id": b["id"], "original": original, "previous": truth(b["ticketChanged"]) || !bookingHas(b, "ticketChanged") && truth(b["revision"])})
	}
	for _, x := range arr(p["documents"]) {
		d := maps.Clone(obj(x))
		d["original"] = d["id"]
		docs = append(docs, d)
	}
	rank := func(d M) int {
		n := num(d["previous"]) * 4
		switch {
		case d["name"] == nil:
			return n + 2
		case d["travelers"] == nil:
			return n + 1
		case len(arr(d["travelers"])) > 0:
			return n + 3
		}
		return n
	}
	slices.SortStableFunc(docs, func(a, b M) int { return rank(a) - rank(b) })
	return docs
}
func (q *Request) zipDocuments(z *zip.Writer, v M, o *downloadOptions, metadata bool) []M {
	choices := map[string]M{}
	for _, b := range arr(v["bookings"]) {
		for _, ticket := range availableTickets(obj(b)) {
			choices[str(ticket["id"])] = M{"booking": obj(b)["id"], "original": ticket["original"]}
		}
	}
	files := []M{}
	written := map[string]M{}
	o.paths = map[string]string{}
	for _, id := range o.selected {
		if o.paths[id] != "" {
			continue
		}
		item := choices[id]
		if item == nil {
			fail(404, "Billete no disponible.")
		}
		original := str(item["original"])
		entry := written[original]
		if entry == nil {
			row := q.Document(id)
			content := row["content"].([]byte)
			ext := strings.TrimPrefix(filepath.Ext(str(row["name"])), ".")
			if documentTypes[ext] == "" {
				fail(404, "Billete no disponible.")
			}
			path := fmt.Sprintf("adjuntos/%04d.%s", len(written)+1, ext)
			w, err := z.CreateHeader(&zip.FileHeader{Name: path, Method: zip.Store, Modified: time.Now()})
			check(err)
			_, err = w.Write(content)
			check(err)
			entry = M{"path": path}
			if item["booking"] != id {
				entry["documentId"] = id
			}
			if metadata {
				entry["name"], entry["mediaType"], entry["bytes"], entry["sha256"] = row["name"], documentTypes[ext], len(content), digest(string(content))
			}
			written[original] = entry
		}
		o.paths[id] = str(entry["path"])
		files = append(files, bookingMerged(entry, M{"bookingId": item["booking"]}))
	}
	return files
}
func (q *Request) exportJSON(z *zip.Writer, v M, files []M, o downloadOptions) {
	entries := func(name string, value any) {
		w, e := z.CreateHeader(&zip.FileHeader{Name: name, Method: zip.Deflate, Modified: time.Now()})
		check(e)
		enc := json.NewEncoder(w)
		enc.SetIndent("", "  ")
		check(enc.Encode(value))
	}
	m := bookingSubset(v, "planned", "connections", "ideas", "checklist")
	m["schemaVersion"], m["exportedAt"], m["memberId"], m["attachments"] = 1, now(), v["me"], files
	m["trip"] = bookingSubset(v, "id", "title", "date", "timezone")
	members, legs, changes := []M{}, []M{}, []M{}
	for _, x := range arr(v["members"]) {
		members = append(members, bookingSubset(obj(x), "id", "name", "role"))
	}
	for _, x := range arr(v["bookings"]) {
		b := maps.Clone(obj(x))
		delete(b, "canPropose")
		if b["private"] != nil {
			p := maps.Clone(obj(b["private"]))
			for _, k := range []string{"allowedMembers", "attachment", "documentId", "documents"} {
				delete(p, k)
			}
			b["private"] = p
		}
		legs = append(legs, b)
	}
	cancelled := map[string]bool{}
	for _, x := range arr(v["cancelled"]) {
		cancelled[str(obj(x)["id"])] = true
	}
	for _, x := range arr(v["changes"]) {
		c := obj(x)
		if !cancelled[str(c["booking"])] {
			delete(c, "receipt")
			changes = append(changes, c)
		}
	}
	m["members"], m["bookings"], m["changes"] = members, legs, changes
	if o.places {
		m["places"] = v["places"]
	} else {
		for _, x := range arr(m["ideas"]) {
			delete(obj(x), "lat")
			delete(obj(x), "lon")
		}
	}
	if o.costs != "none" {
		m["costs"] = v["costs"]
	}
	if o.notes != "none" {
		m["notesFile"] = "notas.json"
		entries("notas.json", v["notes"])
	}
	entries("viaje.json", m)
}
