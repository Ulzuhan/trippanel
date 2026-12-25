package domain

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"maps"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var bookingPointNames = map[string][]string{"flight": {"departureTerminal", "arrivalTerminal"}, "ferry": {"departurePier", "arrivalPier"}}
var bookingKinds = []string{"flight", "ferry", "train", "cruise", "transfer", "car", "stay", "restaurant", "activity"}
var bookingRequestID = regexp.MustCompile("^[a-zA-Z0-9_.:-]{1,120}$")
var trackingPattern = regexp.MustCompile(`^([A-Z][A-Z0-9]|[0-9][A-Z])[\s-]*([0-9]{1,4})$`)

func bookingVisit(k string) bool    { return k == "restaurant" || k == "activity" }
func bookingHas(m M, k string) bool { _, ok := m[k]; return ok }
func pickBooking(b M, names ...string) string {
	for _, name := range names {
		if v := str(b[name]); v != "" {
			return v
		}
	}
	return ""
}
func bookingMerged(a, b M) M { out := maps.Clone(a); maps.Copy(out, b); return out }
func bookingSubset(a M, keys ...string) M {
	out := M{}
	for _, k := range keys {
		if v, ok := a[k]; ok {
			out[k] = v
		}
	}
	return out
}
func bookingIncludes(list any, person string) bool {
	if person == "" {
		return false
	}
	if ids, ok := list.([]string); ok {
		return slices.Contains(ids, person)
	}
	for _, id := range arr(list) {
		if id == person {
			return true
		}
	}
	return false
}
func bookingInteger(v any) bool {
	switch x := v.(type) {
	case int, int64:
		return true
	case float64:
		return x == float64(int(x))
	case json.Number:
		_, err := x.Int64()
		return err == nil
	}
	return false
}
func version(d M) int {
	if !bookingInteger(d["version"]) || num(d["version"]) < 0 {
		fail(400, "Falta la versión que estás editando.")
	}
	return num(d["version"])
}
func canRead(b M, person string) bool {
	if p, ok := b["private"]; ok {
		return bookingIncludes(obj(p)["allowedMembers"], person)
	}
	return person != "" && (person == b["contributor"] || bookingIncludes(b["travelers"], person))
}
func bookingCompact(s string) string {
	return strings.ReplaceAll(strings.ToUpper(strings.Join(strings.Fields(s), "")), "-", "")
}
func itineraryNumber(number, locator, group string) string {
	code := bookingCompact(number)
	if code == bookingCompact(locator) || code == bookingCompact(group) {
		return ""
	}
	return number
}
func separateFlightNumber(b M) {
	if number := str(b["flightNumber"]); number != "" {
		p := obj(b["private"])
		b["flightNumber"] = itineraryNumber(number, str(p["locator"]), str(p["groupLocator"]))
	}
}
func publicFlightNumber(b M) string {
	p := obj(b["private"])
	code := itineraryNumber(str(b["flightNumber"]), str(p["locator"]), str(p["groupLocator"]))
	match := trackingPattern.FindStringSubmatch(strings.ToUpper(strings.TrimSpace(code)))
	if match == nil {
		return ""
	}
	return match[1] + match[2]
}
func airportDepartureDay(b M, zone string) string {
	if l := bookingZone(str(b["departureTimezone"])); l != nil {
		if t := localInstant(str(b["date"]), str(b["depart"]), zone); t != nil {
			if day := t.In(l); day.Year() > 0 && day.Year() < 10000 {
				return day.Format(time.DateOnly)
			}
		}
	}
	return ""
}

// Persist the original wire representation to allow rolling upgrades against
// existing databases, including dated baggage deadlines and grouped legs.
func storedCutoff(data M) M {
	b := maps.Clone(data)
	if str(b["bagDropDate"]) != "" && str(b["bagDropCloses"]) != "" {
		b["previousDayBagDrop"], b["bagDropCloses"] = b["bagDropCloses"], ""
	} else if bookingHas(b, "bagDropDate") {
		b["previousDayBagDrop"] = ""
	}
	return b
}
func unpackCutoff(b M) M {
	clock := str(b["previousDayBagDrop"])
	delete(b, "previousDayBagDrop")
	if clock != "" {
		if str(b["bagDropCloses"]) != "" {
			delete(b, "bagDropDate")
		} else if str(b["bagDropDate"]) != "" {
			b["bagDropCloses"] = clock
		}
	}
	return b
}
func storedBooking(data M) M {
	b := storedCutoff(data)
	separateFlightNumber(b)
	switch b["kind"] {
	case "train":
		b["kind"], b["transportMode"] = "transfer", "rail"
	case "car":
		b["kind"], b["transportMode"] = "transfer", "rental"
	case "cruise":
		b["kind"], b["transportMode"] = "ferry", "cruise"
	case "restaurant", "activity":
		b["visitKind"], b["kind"], b["from"], b["to"] = b["kind"], "transfer", b["location"], b["location"]
	}
	return b
}
func readBooking(data any) M {
	b := unpackCutoff(decode(data))
	if day := str(b["bagDropDate"]); day != "" && day != bookingAddDay(str(b["date"]), -1) {
		delete(b, "bagDropDate")
		b["bagDropCloses"] = ""
	}
	separateFlightNumber(b)
	if b["kind"] == "transfer" {
		switch b["transportMode"] {
		case "rail":
			b["kind"] = "train"
			delete(b, "transportMode")
		case "rental":
			b["kind"] = "car"
			delete(b, "transportMode")
		default:
			if bookingVisit(str(b["visitKind"])) {
				b["kind"] = b["visitKind"]
				delete(b, "visitKind")
				delete(b, "from")
				delete(b, "to")
			}
		}
	} else if b["kind"] == "ferry" && b["transportMode"] == "cruise" {
		b["kind"] = "cruise"
		delete(b, "transportMode")
	}
	return b
}
func (q *Request) InsertBooking(b M, day string, content []byte) {
	record := storedBooking(b)
	record["date"] = day
	q.Exec("INSERT INTO booking_records(trip,id,data,updated) VALUES(?,?,?,?)", q.Trip, b["id"], jsonText(record), now())
	if content != nil {
		q.Exec("INSERT INTO documents VALUES(?,?,?,?)", q.Trip, b["id"], obj(b["private"])["attachment"], content)
	}
}
func (q *Request) bookingRow(id string) M {
	row := q.One("SELECT * FROM bookings WHERE trip=? AND id=?", q.Trip, id)
	if row == nil {
		fail(404, "Reserva no disponible.")
	}
	return row
}
func (q *Request) LegIDs(first string) []string {
	ids := []string{}
	for _, row := range q.Rows("SELECT id FROM booking_records WHERE trip=? AND json_extract(data,'$.multiLeg.id')=? ORDER BY json_extract(data,'$.multiLeg.position')", q.Trip, first) {
		ids = append(ids, str(row["id"]))
	}
	return ids
}

var bookingLinkKinds = []string{"booking", "checkin", "directions", "source"}

func bookingURL(v any) string {
	if v == "" {
		return ""
	}
	const bad = "Introduce un enlace completo http o https, sin espacios ni credenciales."
	s, ok := v.(string)
	if !ok || utf8.RuneCountInString(s) > 2048 || strings.ContainsRune(s, '\\') || strings.IndexFunc(s, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }) >= 0 {
		fail(400, bad)
	}
	u, e := url.Parse(s)
	if e != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil || u.Hostname() == "" {
		fail(400, bad)
	}
	if p := u.Port(); p != "" {
		if n, e := strconv.ParseUint(p, 10, 16); e != nil || n == 0 {
			fail(400, bad)
		}
	}
	return s
}
func accountLink(s string) bool {
	u, err := url.Parse(s)
	if err != nil {
		return true
	}
	host := strings.TrimSuffix(strings.ToLower(u.Hostname()), ".")
	if host == "icloud.com" || host == "www.icloud.com" {
		return u.Path == "/mail" || strings.HasPrefix(u.Path, "/mail/")
	}
	for _, domain := range []string{"mail.google.com", "outlook.live.com", "outlook.office.com", "outlook.office365.com", "mail.yahoo.com", "mail.proton.me", "tripit.com"} {
		if host == domain || strings.HasSuffix(host, "."+domain) {
			return true
		}
	}
	return false
}
func bookingLinks(d, p M) {
	const duplicate = "Indica como mucho un enlace de cada tipo: reserva, check-in, cómo llegar y fuente."
	links, ok := d["links"].([]any)
	if (!ok && d["links"] != nil) || len(links) > len(bookingLinkKinds) {
		fail(400, duplicate)
	}
	chosen := map[string]string{}
	if v, ok := d["url"]; ok {
		chosen["booking"] = bookingURL(v)
	}
	for _, v := range links {
		item := obj(v)
		k := str(item["kind"])
		if len(item) != 2 || !slices.Contains(bookingLinkKinds, k) || bookingURL(item["url"]) == "" {
			fail(400, "Cada enlace necesita un tipo conocido y una dirección.")
		}
		if chosen[k] != "" && chosen[k] != item["url"] {
			fail(400, duplicate)
		}
		chosen[k] = str(item["url"])
	}
	out := map[string]string{}
	for _, k := range bookingLinkKinds {
		v := chosen[k]
		if v == "" {
			continue
		}
		if accountLink(v) {
			k = "source"
		}
		if out[k] != "" && out[k] != v {
			fail(400, "Solo cabe un enlace a tu correo o a tu cuenta por reserva.")
		}
		out[k] = v
	}
	extras := []M{}
	for _, k := range bookingLinkKinds {
		if v := out[k]; v != "" {
			if k == "booking" {
				p["url"] = v
			} else {
				extras = append(extras, M{"kind": k, "url": v})
			}
		}
	}
	if len(extras) > 0 {
		p["links"] = extras
	}
}
func visibleLinks(b M, person string) {
	p := obj(b["private"])
	links := map[string]M{}
	if v := str(p["url"]); v != "" && accountLink(v) {
		delete(p, "url")
		links["source"] = M{"kind": "source", "url": v}
	}
	for _, raw := range arr(p["links"]) {
		l := obj(raw)
		links[str(l["kind"])] = l
	}
	delete(p, "links")
	if person != b["contributor"] {
		delete(links, "source")
	}
	items := []M{}
	for _, kind := range bookingLinkKinds {
		if link := links[kind]; link != nil {
			items = append(items, link)
		}
	}
	if len(items) > 0 {
		p["links"] = items
	}
}
func (q *Request) bookingFields(people map[string]bool, d M, source string, attachment []byte) (M, []byte) {
	kind := field(d, "kind", 160, false)
	if !slices.Contains(bookingKinds, kind) {
		fail(400, "Tipo de reserva desconocido.")
	}
	day := bookingDay(field(d, "date", 160, true), "Fecha no válida.")
	person := str(q.Member["id"])
	travelers, allowed := []any{}, []any{person}
	for _, v := range arr(d["travelers"]) {
		id, ok := v.(string)
		if !ok || !people[id] {
			fail(400, "Selecciona los viajeros de la reserva.")
		}
		if !bookingIncludes(travelers, id) {
			travelers = append(travelers, id)
		}
		if !bookingIncludes(allowed, id) {
			allowed = append(allowed, id)
		}
	}
	if len(travelers) == 0 {
		fail(400, "Selecciona los viajeros de la reserva.")
	}
	p := M{"allowedMembers": allowed, "locator": field(d, "locator", 160, false), "note": field(d, "note", 1000, false)}
	bookingLinks(d, p)
	b := M{"id": key(), "date": day, "kind": kind, "source": source, "contributor": person, "travelers": travelers, "private": p, "provider": field(d, "provider", 160, false)}
	if kind == "stay" || bookingVisit(kind) {
		b["location"] = field(d, "location", 160, true)
	} else {
		b["from"], b["to"] = field(d, "from", 160, true), field(d, "to", 160, true)
	}
	if kind == "stay" {
		b["checkIn"], b["checkOutDate"] = timeField(d, "checkIn", false), checkOutDate(d, day)
	} else {
		if bookingVisit(kind) {
			p["address"] = field(d, "address", 160, false)
			if size := d["partySize"]; size != nil {
				if !bookingInteger(size) || num(size) < 1 || num(size) >= 1<<53 {
					fail(400, "Las plazas reservadas deben ser un número entero positivo.")
				}
				p["partySize"] = size
			}
		}
		b["depart"], b["arrive"] = timeField(d, "depart", kind != "transfer" && !bookingVisit(kind)), timeField(d, "arrive", false)
		if arrival := field(d, "arriveDate", 160, false); arrival != "" {
			b["arriveDate"] = bookingDay(arrival, "Fecha de llegada no válida.")
			if b["arrive"] == "" {
				fail(400, "Indica la hora de llegada.")
			}
		}
		q.validateArrival(b)
	}
	if points, ok := bookingPointNames[kind]; ok {
		for _, k := range points {
			if v := field(d, k, 160, false); v != "" {
				b[k] = v
			}
		}
		if v := field(d, "baggageAllowance", 160, false); v != "" {
			p["baggageAllowance"] = v
		}
	}
	switch kind {
	case "flight":
		b["flightNumber"] = field(d, "flightNumber", 160, false)
		closes := timeField(d, "bagDropCloses", false)
		b["bagDropCloses"] = closes
		if cutoff := bagDropDate(d, day, str(b["depart"]), closes); cutoff != "" {
			b["bagDropDate"] = cutoff
		}
		if closes != "" && localInstant(bookingWhen(b, "bagDropCloses"), closes, q.tripZone()) == nil {
			fail(400, "La hora de cierre se repite o no existe en la zona del viaje. Comprueba el billete.")
		}
		if zone := departureZone(d); zone != "" {
			b["departureTimezone"] = zone
		}
		if zone := arrivalZone(d); zone != "" {
			b["arrivalTimezone"] = zone
		}
	case "cruise":
		b["ship"], p["cabin"] = field(d, "ship", 160, false), field(d, "cabin", 160, false)
	case "train":
		b["trainNumber"], b["platform"], p["seat"] = field(d, "trainNumber", 160, false), field(d, "platform", 160, false), field(d, "seat", 160, false)
	case "car":
		for _, k := range []string{"pickupInstructions", "returnInstructions"} {
			p[k] = field(d, k, 500, false)
		}
	}
	if attachment != nil {
		p["attachment"] = "billete." + documentFormat(attachment)
	} else if d["pdf"] != nil && d["pdf"] != "" {
		encoded, ok := d["pdf"].(string)
		if !ok || len(encoded) > 5600000 {
			fail(400, "El PDF debe ocupar como máximo 4 MiB.")
		}
		raw, e := base64.StdEncoding.DecodeString(encoded)
		if e != nil || strings.ContainsAny(encoded, "\r\n") {
			fail(400, "Archivo no válido.")
		}
		if !bytes.HasPrefix(raw, []byte("%PDF-")) || len(raw) > 4<<20 {
			fail(400, "Selecciona un PDF de hasta 4 MiB.")
		}
		p["attachment"], attachment = "billete.pdf", raw
	}
	return b, attachment
}

func (q *Request) NewBooking(data M, source string, attachment []byte) string {
	return q.CreateBooking(data, source, attachment, nil, source != "assistant" || q.MCPRead)
}
func (q *Request) CreateBooking(data M, source string, attachment []byte, planned M, checkExisting bool) string {
	q.Writer()
	extra, ok := data["additionalLegs"].([]any)
	if (!ok && bookingHas(data, "additionalLegs")) || len(extra) >= 200 {
		fail(400, "Indica hasta 200 tramos por reserva.")
	}
	if len(extra) > 0 && planned != nil {
		fail(400, "Confirma cada tramo del itinerario previsto por separado.")
	}
	people := map[string]bool{}
	for _, person := range q.Rows("SELECT id FROM members WHERE trip=?", q.Trip) {
		people[str(person["id"])] = true
	}
	first, content := q.bookingFields(people, data, source, attachment)
	firstID := str(first["id"])
	common, p := field(data, "commonLocator", 160, false), obj(first["private"])
	if common == "" {
		common = str(p["locator"])
	}
	if len(extra) > 0 && common != p["locator"] {
		if p["locator"] != "" {
			p["groupLocator"] = common
		} else {
			p["locator"] = common
		}
	}
	legs := []M{first}
	for _, v := range extra {
		leg, ok := v.(M)
		if !ok {
			fail(400, "Indica hasta 200 tramos por reserva.")
		}
		if bookingHas(leg, "pdf") || bookingHas(leg, "additionalLegs") {
			fail(400, "Adjunta el billete compartido una sola vez.")
		}
		fields := maps.Clone(leg)
		if field(leg, "provider", 160, false) == "" {
			fields["provider"] = first["provider"]
		}
		if field(leg, "locator", 160, false) == "" {
			fields["locator"] = common
		}
		b, _ := q.bookingFields(people, fields, source, nil)
		private := obj(b["private"])
		if common != "" && private["locator"] != common {
			private["groupLocator"] = common
		}
		prev := legs[len(legs)-1]
		start, prior := pickBooking(b, "depart", "checkIn"), pickBooking(prev, "depart", "checkIn")
		if str(b["date"]) < str(prev["date"]) || (b["date"] == prev["date"] && start != "" && prior != "" && start < prior) {
			fail(400, "Ordena los tramos por fecha de inicio.")
		}
		if b["kind"] == "cruise" && prev["kind"] == "cruise" && str(b["date"])+start < bookingWhen(prev, "arrive")+str(prev["arrive"]) {
			fail(400, "La siguiente etapa del crucero sale antes de llegar a puerto.")
		}
		legs = append(legs, b)
	}
	var request, sha string
	if source == "manual" {
		request = field(data, "requestId", 160, false)
	}
	if request != "" {
		if !bookingRequestID.MatchString(request) {
			fail(400, "Identificador de solicitud no válido.")
		}
		sha = bookingDigest(data)
		if saved := q.One("SELECT sha,booking FROM booking_submissions WHERE trip=? AND member=? AND request=?", q.Trip, q.Member["id"], request); saved != nil {
			if saved["sha"] != sha {
				fail(409, "La solicitud ya guardó otra reserva.")
			}
			return str(saved["booking"])
		}
	}
	if checkExisting && planned == nil {
		q.checkExisting(legs, str(data["confirmDistinct"]))
	}
	for i, b := range legs {
		private := obj(b["private"])
		if b["kind"] == "flight" && b["flightNumber"] == "" && private["locator"] == "" {
			fail(400, "Indica el número de vuelo o el localizador privado de la reserva.")
		}
		if len(extra) > 0 {
			b["multiLeg"] = M{"id": firstID, "position": i + 1, "count": len(legs)}
			if i > 0 && content != nil {
				private["sharedTicket"] = M{"id": firstID, "name": p["attachment"]}
			}
		} else if planned != nil {
			b["multiLeg"] = planned
		}
	}
	for i, b := range legs {
		if i > 0 {
			content = nil
		}
		q.InsertBooking(b, str(b["date"]), content)
	}
	if request != "" {
		q.Exec("INSERT INTO booking_submissions VALUES(?,?,?,?,?)", q.Trip, q.Member["id"], request, sha, firstID)
	}
	return firstID
}
