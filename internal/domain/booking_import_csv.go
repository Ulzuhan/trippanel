package domain

import (
	"cmp"
	"encoding/csv"
	"fmt"
	"golang.org/x/text/unicode/norm"
	"io"
	"maps"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

const migrationLimit = 512 << 10
const migrationTooMany = "Importa hasta 200 entradas por archivo."

type migrationEntry struct {
	label, uid, original, fingerprint, problem string
	fields                                     M
	direction, stayGroup                       string
	checkoutOnly, removed                      bool
	checkoutUID, arrivalHash, checkoutHash     string
}

var migrationColumns = map[string]string{
	"id": "uid", "kind": "tipo|type", "date": "fecha|fecha de recogida|pickup date",
	"from":         "origen|oficina de recogida|pickup location|puerto de salida|departure port",
	"to":           "destino|oficina de devolucion|return location|puerto de llegada|arrival port",
	"depart":       "salida|departure|inicio|start|hora de recogida|pickup time",
	"arrive":       "llegada|arrival|fin|end|hora de devolucion|return time",
	"arriveDate":   "fecha de llegada|fecha de fin|end date|fecha de devolucion|return date",
	"flightNumber": "numero de vuelo", "departureTimezone": "zona horaria del aeropuerto de salida",
	"pickupInstructions": "instrucciones de recogida|pickup instructions",
	"returnInstructions": "instrucciones de devolucion|return instructions",
	"trainNumber":        "numero de tren", "platform": "anden", "seat": "asiento", "ship": "barco", "cabin": "camarote",
	"address": "direccion|punto de encuentro|meeting point", "partySize": "plazas|comensales|party size",
	"bagDropCloses": "cierre de equipaje", "bagDropDate": "fecha de cierre de equipaje",
	"location": "lugar", "checkIn": "entrada", "checkOutDate": "fecha de salida del alojamiento",
	"provider": "proveedor", "url": "enlace", "locator": "localizador", "note": "nota", "summary": "resumen|titulo",
}
var migrationAliases = func() map[string]string {
	aliases := map[string]string{}
	for k, list := range migrationColumns {
		aliases[strings.ToLower(k)] = k
		for _, label := range strings.Split(list, "|") {
			aliases[label] = k
		}
	}
	for label, k := range captureBoarding {
		aliases[label] = k
		aliases[strings.ToLower(k)] = k
	}
	return aliases
}()
var migrationKinds = map[string]string{"vuelo": "flight", "ferry": "ferry", "crucero": "cruise", "estancia": "stay", "hotel": "stay", "traslado": "transfer", "tren": "train", "restaurante": "restaurant", "actividad": "activity", "coche": "car", "coche de alquiler": "car", "car rental": "car"}
var waffleTypes = map[string]string{"air": "flight", "lodging": "stay", "rail": "train", "car": "car", "ferry": "ferry", "cruise": "cruise", "transport": "transfer", "driving": "transfer", "restaurant": "restaurant", "event": "activity", "parking": "activity", "port_of_call": "activity"}
var tripsyTypes = map[string]string{"lodging": "stay", "subway": "train", "rental car": "car", "bus": "transfer", "taxi": "transfer", "dining": "restaurant"}

func migrationKind(label string) string {
	label = strings.ToLower(strings.TrimSpace(label))
	if slices.Contains(bookingKinds, label) {
		return label
	}
	return migrationKinds[label]
}
func foldedColumn(s string) string {
	return strings.Map(func(r rune) rune {
		if unicode.Is(unicode.Mn, r) {
			return -1
		}
		return r
	}, norm.NFKD.String(strings.ToLower(strings.TrimSpace(s))))
}

var tripsyNumeric = regexp.MustCompile(`^(\d{1,2})/(\d{1,2})/(\d{4})(?:,?\s+(.+))?$`)
var numericParty = regexp.MustCompile(`^[0-9]{1,16}$`)
var waffleFlight = regexp.MustCompile(`(?i)^([A-Z0-9]{2,3}) ?[0-9]{1,4}[A-Z]?$`)

func migrationExportTime(value, source string, zone *time.Location, tripsy bool) (string, string) {
	if value == "" {
		return "", ""
	}
	if numeric := tripsyNumeric.FindStringSubmatch(value); tripsy && numeric != nil {
		day := ""
		for _, pair := range [][2]int{{1, 2}, {2, 1}} {
			candidate := fmt.Sprintf("%s-%02d-%02d", numeric[3], num(numeric[pair[0]]), num(numeric[pair[1]]))
			if d, e := time.Parse(time.DateOnly, candidate); e == nil && d.Year() > 0 {
				if day != "" && day != candidate {
					return "", ""
				}
				day = candidate
			}
		}
		if day == "" {
			return "", ""
		}
		value = day
		if clock := strings.ToUpper(strings.Join(strings.Fields(numeric[4]), " ")); clock != "" {
			if strings.HasSuffix(clock, "AM") || strings.HasSuffix(clock, "PM") {
				t, e := time.Parse("3:04 PM", clock)
				if e != nil {
					return "", ""
				}
				clock = t.Format("15:04")
			}
			value += "T" + clock
		}
	}
	if len(value) == 10 {
		if d, e := time.Parse(time.DateOnly, value); e == nil && d.Year() > 0 {
			return value, ""
		}
		return "", ""
	}
	value = strings.Replace(value, " ", "T", 1)
	for _, layout := range []string{time.RFC3339, "2006-01-02T15:04Z07:00", "2006-01-02T15:04:05Z0700", "2006-01-02T15:04Z0700", "2006-01-02T15:04:05", "2006-01-02T15:04"} {
		moment, err := time.Parse(layout, value)
		if err != nil {
			continue
		}
		if !strings.Contains(layout, "Z") {
			utc := localInstant(moment.Format(time.DateOnly), moment.Format("15:04"), source)
			if utc == nil {
				return "", ""
			}
			moment = *utc
		}
		local := moment.In(zone)
		if local.Year() < 1 || local.Year() > 9999 {
			return "", ""
		}
		return local.Format(time.DateOnly), local.Format("15:04")
	}
	return "", ""
}
func migrationProviderFields(row M, zone *time.Location, tripsy bool) M {
	kind := waffleTypes[str(row["type"])]
	label, reference := str(row["title"]), str(row["confirmation"])
	first, last, origin, target := "start", "end", "start_tz", "end_tz"
	from, to, address := "location_start", "location_end", "location_start"
	if tripsy {
		raw := foldedColumn(str(row["activitytype"]))
		kind = migrationKind(raw)
		if kind == "" {
			kind = tripsyTypes[raw]
		}
		label, reference = str(row["activity"]), str(row["reservation"])
		first, last, origin, target = "starts", "ends", "timezone", "timezone"
		from, to, address = "departure", "arrival", "address"
	}
	day, start := migrationExportTime(str(row[first]), str(row[origin]), zone, tripsy)
	lastDay, end := migrationExportTime(str(row[last]), str(row[target]), zone, tripsy)
	fields := M{"kind": kind, "summary": label, "locator": reference, "date": day, "note": row["notes"]}
	if kind == "stay" {
		fields["location"], fields["checkIn"], fields["checkOutDate"] = label, start, lastDay
	} else {
		fields["depart"], fields["arrive"] = start, end
		if end != "" && day != lastDay {
			fields["arriveDate"] = lastDay
		}
		if bookingVisit(kind) || tripsy && kind == "" {
			fields["location"], fields["address"] = label, row[address]
		}
		if !bookingVisit(kind) && (kind != "" || tripsy) {
			fields["from"], fields["to"] = row[from], row[to]
		}
	}
	if tripsy {
		switch kind {
		case "flight":
			fields["flightNumber"] = row["transport number"]
		case "train":
			fields["trainNumber"] = row["transport number"]
		case "car":
			fields["returnInstructions"] = row["address"]
		}
	} else {
		switch kind {
		case "flight":
			if !truth(row["export_note"]) {
				if bookingZone(str(row["start_tz"])) != nil {
					fields["departureTimezone"] = row["start_tz"]
				}
				if m := waffleFlight.FindStringSubmatch(label); m != nil && strings.IndexFunc(m[1], unicode.IsLetter) >= 0 {
					fields["flightNumber"] = label
				}
			}
		case "train":
			fields["trainNumber"], fields["seat"] = row["vehicle_number"], row["seat"]
		case "cruise":
			fields["cabin"] = row["seat"]
		}
	}
	maps.DeleteFunc(fields, func(_ string, v any) bool { return !truth(v) })
	return fields
}
func migrationCSVFields(row M) M {
	fields := M{}
	if truth(row["summary"]) {
		fields = suggestDocument(str(row["summary"]))
	}
	maps.Copy(fields, row)
	if kind := migrationKind(str(fields["kind"])); kind != "" {
		fields["kind"] = kind
	} else {
		delete(fields, "kind")
	}
	if bookingVisit(str(fields["kind"])) {
		if !truth(fields["location"]) && truth(fields["summary"]) {
			fields["location"] = fields["summary"]
		}
		if numericParty.MatchString(str(fields["partySize"])) {
			fields["partySize"] = num(fields["partySize"])
		}
	}
	return fields
}
func migrationCSVFingerprint(pairs [][]any) string {
	slices.SortFunc(pairs, func(a, b []any) int {
		return cmp.Or(strings.Compare(str(a[0]), str(b[0])), strings.Compare(str(a[1]), str(b[1])))
	})
	rows := []any{}
	for _, pair := range pairs {
		rows = append(rows, pair)
	}
	return digest(importIdentity(rows))
}
func (q *Request) csvEntries(text string, zone *time.Location) []*migrationEntry {
	header, _, _ := strings.Cut(text, "\n")
	if utf8.RuneCountInString(header) > 4096 {
		fail(400, "La cabecera CSV supera los 4.096 caracteres.")
	}
	reader := csv.NewReader(strings.NewReader(text))
	reader.FieldsPerRecord = -1
	for _, sep := range []rune{';', '\t'} {
		if strings.Count(header, string(sep)) > strings.Count(header, string(reader.Comma)) {
			reader.Comma = sep
		}
	}
	const malformed = "No se pudo leer el CSV. Revisa las comillas y el separador."
	headers, e := reader.Read()
	if e != nil {
		fail(400, malformed)
	}
	normalized := make([]string, len(headers))
	for i, h := range headers {
		normalized[i] = foldedColumn(h)
	}
	all := func(list []string, expected ...string) bool {
		for _, k := range expected {
			if !slices.Contains(list, k) {
				return false
			}
		}
		return true
	}
	waffle := all(headers, "tripit_trip_id", "trip_name", "type", "title", "start", "end", "start_tz", "end_tz", "location_start", "location_end", "confirmation", "export_note")
	tripsy := all(normalized, "starts", "ends", "timezone", "activitytype", "activity")
	if !tripsy && !waffle && all(normalized, "activitytype", "activity", "date", "currency", "price", "conversion", "convertedprice") {
		fail(400, "Has seleccionado gastos de Tripsy. Exporta el CSV desde el itinerario del viaje.")
	}
	const badHeader = "Comprueba las cabeceras del CSV. Debe haber columnas de reserva sin repetir."
	keys := make([]string, len(headers))
	known := map[string]bool{}
	for i, h := range normalized {
		k := migrationAliases[h]
		if tripsy {
			k = h
		} else if waffle {
			k = headers[i]
		}
		keys[i] = k
		if k != "" {
			if known[k] {
				fail(400, badHeader)
			}
			known[k] = true
		}
	}
	if len(known) == 0 || len(known) == 1 && known["id"] {
		fail(400, badHeader)
	}
	entries := []*migrationEntry{}
	for {
		values, err := reader.Read()
		if err == io.EOF {
			break
		}
		if err != nil {
			fail(400, malformed)
		}
		if !slices.ContainsFunc(values, func(v string) bool { return strings.TrimSpace(v) != "" }) {
			continue
		}
		if len(entries) == 200 {
			fail(400, migrationTooMany)
		}
		line, _ := reader.FieldPos(len(values) - 1)
		line += strings.Count(values[len(values)-1], "\n")
		entry := &migrationEntry{label: q.format("Fila {n}", "n", line)}
		entries = append(entries, entry)
		if len(values) != len(headers) {
			entry.problem = "La fila tiene un número distinto de columnas."
			continue
		}
		row := M{}
		var original []string
		var pairs [][]any
		for i, v := range values {
			if v != "" {
				original = append(original, headers[i]+": "+v)
			}
			if keys[i] != "" && strings.TrimSpace(v) != "" {
				row[keys[i]] = strings.TrimSpace(v)
			}
			pairs = append(pairs, []any{headers[i], v})
		}
		entry.original = strings.Join(original, "\n")
		if utf8.RuneCountInString(entry.original) > captureTextLimit || len(row) == 0 || len(row) == 1 && truth(row["id"]) {
			entry.problem = "Comprueba las columnas de reserva y el máximo de 24.000 caracteres por fila."
			continue
		}
		if waffle {
			if truth(row["trip_name"]) {
				entry.label += " · " + captureLimit(str(row["trip_name"]), 80)
			}
			if !truth(row["type"]) {
				entry.problem = "El exportador indica que este viaje no tiene reservas."
				continue
			}
			entry.fields = migrationProviderFields(row, zone, false)
			pairs = nil
			for k, v := range row {
				pairs = append(pairs, []any{k, v})
			}
			entry.fingerprint = migrationCSVFingerprint(pairs)
			entry.uid = "tripwaffle:" + entry.fingerprint
		} else {
			id := str(row["id"])
			delete(row, "id")
			if tripsy {
				entry.fields = migrationProviderFields(row, zone, true)
			} else {
				entry.fields = migrationCSVFields(row)
			}
			entry.fingerprint = migrationCSVFingerprint(pairs)
			entry.uid = "row:" + entry.fingerprint
			if id != "" {
				entry.uid = "id:" + id
			}
		}
	}
	return entries
}
