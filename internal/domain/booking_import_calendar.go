package domain

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode/utf8"
)

const bagReview = "Comprueba la zona y la fecha del cierre de equipaje en la fuente antes de introducirlo."

var ICSUnfold = regexp.MustCompile("\r\n[ \t]")
var eventDuration = regexp.MustCompile(`^\+?P(?:(\d{1,7})W|(\d{1,7})D)?(?:T(?:(\d{1,7})H)?(?:(\d{1,7})M)?(?:(\d{1,7})S)?)?$`)
var tripitFlightLabel = regexp.MustCompile(`(?im)^[ \t]*\[flight\]`)
var tripitFlightLine = regexp.MustCompile(`^([A-Z0-9]{2,3} ?[0-9]{1,4}[A-Z]?) ([A-Z]{3}) to ([A-Z]{3})$`)
var tripitRoute = regexp.MustCompile(`(?m)^[ \t]*\[(?i:Flight)\][ \t]+([A-Z]{3}) to ([A-Z]{3})[ \t\r]*$`)
var tripitHotelLabel = regexp.MustCompile(`(?im)^[ \t]*\[lodging\]`)
var tripitHotel = regexp.MustCompile(`(?i)^Check-(in|out):\s*(\S.*)$`)
var tripitRef = regexp.MustCompile(`(?i)\bconf\s*#\s*([A-Z0-9-]{3,24})\b`)
var tripitTrip = regexp.MustCompile(`https?://www\.tripit\.com/trip/show(?:/id/|\?id=)([0-9]+)\b`)
var visitHeading = regexp.MustCompile(`(?i)^(?:restaurante?|actividad|activity)\s*:\s*`)
var originalTripPanel = regexp.MustCompile(`(?m)^UID:[^\r\n]+@trippanel\r?$`)
var calendarUnescape = strings.NewReplacer(`\\`, `\`, `\n`, "\n", `\N`, "\n", `\,`, ",", `\;`, ";")

func eventBlocks(text string) []string {
	stack, lines, events := []string{}, []string{}, []string{}
	method := ""
	complete := false
	for _, line := range strings.Split(strings.NewReplacer("\r\n", "\n", "\r", "\n").Replace(text), "\n") {
		if line == "" {
			continue
		}
		upper := strings.ToUpper(line)
		if strings.HasPrefix(upper, "BEGIN:") {
			component := upper[6:]
			if len(stack) == 0 && (component != "VCALENDAR" || complete) {
				fail(400, "Selecciona un archivo con un calendario VCALENDAR.")
			}
			stack = append(stack, component)
			if len(stack) > 16 {
				fail(400, "El calendario contiene demasiados componentes anidados.")
			}
			if len(stack) == 2 && stack[1] == "VEVENT" {
				lines = nil
			}
		}
		if len(stack) >= 2 && stack[1] == "VEVENT" {
			lines = append(lines, line)
		}
		if strings.HasPrefix(upper, "END:") {
			if len(stack) == 0 || stack[len(stack)-1] != upper[4:] {
				fail(400, "El calendario contiene un componente incompleto.")
			}
			if len(stack) == 2 && stack[1] == "VEVENT" {
				if len(events) >= 200 {
					fail(400, migrationTooMany)
				}
				events = append(events, strings.Join(lines, "\r\n"))
			}
			stack = stack[:len(stack)-1]
			complete = len(stack) == 0
		} else if len(stack) == 1 && strings.HasPrefix(upper, "METHOD:") {
			method = strings.TrimSpace(upper[7:])
		} else if len(stack) == 0 {
			fail(400, "Hay contenido fuera del calendario.")
		}
	}
	if len(stack) != 0 || !complete {
		fail(400, "Falta el final del calendario.")
	}
	if method != "" && method != "PUBLISH" && method != "REQUEST" {
		fail(400, "Solo se pueden revisar eventos publicados o invitaciones.")
	}
	return events
}

type eventProperty struct{ value, zone, kind string }

func eventProperties(raw string) (map[string]eventProperty, string) {
	props := map[string]eventProperty{}
	depth := 0
	for _, line := range strings.Split(ICSUnfold.ReplaceAllString(raw, ""), "\r\n") {
		label, value, ok := strings.Cut(line, ":")
		if !ok {
			return nil, ""
		}
		parts := strings.Split(label, ";")
		name := strings.ToUpper(parts[0])
		if name == "BEGIN" {
			depth++
			continue
		}
		if name == "END" {
			depth--
			continue
		}
		if depth != 1 {
			continue
		}
		switch name {
		case "RRULE", "RDATE", "EXDATE", "RECURRENCE-ID", "EXRULE":
			return nil, "Serie recurrente. Exporta la cita individual."
		case "STATUS":
			if strings.EqualFold(value, "CANCELLED") {
				return nil, "Evento cancelado."
			}
		case "UID", "DTSTART", "DTEND", "DURATION":
			if _, exists := props[name]; exists {
				return nil, ""
			}
		case "CATEGORIES":
			if prev := props[name].value; prev != "" {
				value = prev + "," + value
			}
		}
		prop := eventProperty{value: calendarUnescape.Replace(value)}
		for _, parameter := range parts[1:] {
			k, v, _ := strings.Cut(parameter, "=")
			switch strings.ToUpper(k) {
			case "TZID":
				prop.zone = strings.Trim(v, "\"")
			case "VALUE":
				prop.kind = strings.ToUpper(v)
			}
		}
		props[name] = prop
	}
	return props, ""
}
func eventMoment(prop eventProperty, zone *time.Location) (time.Time, bool, bool) {
	s := strings.TrimSpace(prop.value)
	day := len(s) == 8
	if day {
		value, e := time.ParseInLocation("20060102", s, zone)
		return value, true, e == nil && prop.kind != "DATE-TIME" && value.Year() > 0
	}
	if prop.kind == "DATE" {
		return time.Time{}, false, false
	}
	if prop.zone != "" {
		zone = bookingZone(prop.zone)
	}
	if zone == nil {
		return time.Time{}, false, false
	}
	if strings.HasSuffix(s, "Z") {
		s = strings.TrimSuffix(s, "Z")
		if prop.zone != "" {
			return time.Time{}, false, false
		}
		zone = time.UTC
	}
	for _, layout := range []string{"20060102T150405", "20060102T1504"} {
		if moment, e := time.ParseInLocation(layout, s, zone); e == nil && moment.Year() > 0 && moment.Format(layout) == s {
			if localInstant(moment.Format(time.DateOnly), moment.Format("15:04"), zone.String()) == nil {
				return time.Time{}, false, false
			}
			return moment, false, true
		}
	}
	return time.Time{}, false, false
}
func eventDurationEnd(start time.Time, allDay bool, raw string) (time.Time, bool) {
	m := eventDuration.FindStringSubmatch(strings.ToUpper(raw))
	if m == nil {
		return time.Time{}, false
	}
	days, seconds := num(m[1])*7+num(m[2]), num(m[3])*3600+num(m[4])*60+num(m[5])
	if days > 3652059 || seconds > 9_000_000_000 || allDay && seconds != 0 || days == 0 && seconds == 0 {
		return time.Time{}, false
	}
	// Calendar days preserve the civil clock across DST, hours are elapsed time.
	return start.AddDate(0, 0, days).Add(time.Duration(seconds) * time.Second), true
}
func calendarCutoff(fields M, description string, start time.Time, timed bool, zone *time.Location) {
	legacy := truth(fields["bagDropCloses"])
	delete(fields, "bagDropDate")
	delete(fields, "bagDropCloses")
	var values []string
	for _, line := range strings.Split(description, "\n") {
		for _, prefix := range []string{"Fin de facturación: ", "Check-in closes: "} {
			if strings.HasPrefix(line, prefix) {
				values = append(values, strings.TrimPrefix(line, prefix))
			}
		}
	}
	if !legacy && len(values) == 0 {
		return
	}
	warning := bagReview
	if timed && len(values) == 1 {
		for _, layout := range []string{time.RFC3339, "2006-01-02T15:04Z07:00", "2006-01-02 15:04Z07:00"} {
			cutoff, err := time.Parse(layout, values[0])
			if err != nil || cutoff.After(start) {
				continue
			}
			local := cutoff.In(zone)
			day, clock := local.Format(time.DateOnly), local.Format("15:04")
			instant := localInstant(day, clock, zone.String())
			if (day == start.Format(time.DateOnly) || day == start.AddDate(0, 0, -1).Format(time.DateOnly)) && instant != nil && instant.Equal(cutoff) {
				fields["bagDropCloses"] = clock
				if day != start.Format(time.DateOnly) {
					fields["bagDropDate"] = day
				}
				return
			}
			note := fmt.Sprintf("Cierre de equipaje el %s (%s).", local.Format("2006-01-02 15:04-07:00"), zone.String())
			fields["note"] = joinNonempty("\n", str(fields["note"]), note)
			warning = note + " La hora completa queda en la nota privada para evitar asignarle otro día o instante."
			break
		}
	}
	fields["bagDropReview"] = warning
}
func (q *Request) reviewImportedCutoff(draft M) {
	original := ICSUnfold.ReplaceAllString(str(draft["text"]), "")
	if !originalTripPanel.MatchString(original) {
		return
	}
	fields := obj(draft["fields"])
	if !strings.Contains(original, "Fin de facturación: ") && !strings.Contains(original, "Check-in closes: ") {
		if truth(fields["bagDropCloses"]) {
			delete(fields, "bagDropCloses")
			fields["bagDropReview"] = q.t(bagReview)
		}
		return
	}
	if truth(fields["bagDropCloses"]) {
		return
	}
	parsed := q.calendarEntry(original, bookingZone(q.tripZone()), 1)
	for _, k := range []string{"bagDropCloses", "bagDropDate", "bagDropReview", "note"} {
		if v, ok := parsed.fields[k]; ok {
			fields[k] = v
		}
	}
}
func (q *Request) calendarEntry(raw string, zone *time.Location, index int) *migrationEntry {
	entry := &migrationEntry{label: q.format("Evento {n}", "n", index), original: raw, problem: "Comprueba el UID, las fechas y la zona horaria IANA del evento."}
	if utf8.RuneCountInString(raw) > captureTextLimit {
		entry.problem = "El evento supera los 24.000 caracteres."
		return entry
	}
	props, problem := eventProperties(raw)
	if problem != "" {
		entry.problem = problem
		return entry
	}
	uid := strings.TrimSpace(props["UID"].value)
	if uid == "" || zone == nil {
		return entry
	}
	start, allDay, ok := eventMoment(props["DTSTART"], zone)
	if !ok {
		return entry
	}
	var end time.Time
	if prop, present := props["DTEND"]; present {
		var endDay bool
		end, endDay, ok = eventMoment(prop, zone)
		if !ok || allDay != endDay {
			return entry
		}
	}
	if prop, present := props["DURATION"]; present {
		if _, hasEnd := props["DTEND"]; hasEnd {
			return entry
		}
		end, ok = eventDurationEnd(start, allDay, prop.value)
		if !ok {
			return entry
		}
	}
	start = start.In(zone)
	if !end.IsZero() {
		end = end.In(zone)
		if !end.After(start) || end.Year() > 9999 {
			return entry
		}
	}
	if start.Year() <= 0 || start.Year() > 9999 {
		return entry
	}
	title, description, place := props["SUMMARY"].value, props["DESCRIPTION"].value, props["LOCATION"].value
	categories := map[string]bool{}
	for _, tag := range strings.Split(props["CATEGORIES"].value, ",") {
		if k := migrationKind(tag); k != "" {
			categories[k] = true
		}
	}
	hint := ""
	if len(categories) == 1 {
		for k := range categories {
			hint = k
		}
	}
	fields := suggestWithKind(title+"\n"+description, hint)
	tripit := strings.HasSuffix(strings.ToLower(uid), "@tripit.com")
	if tripit && fields["kind"] == "flight" && tripitFlightLabel.MatchString(description) {
		if route := tripitFlightLine.FindStringSubmatch(strings.TrimSpace(title)); route != nil {
			fields["flightNumber"] = route[1]
			same := true
			for _, m := range tripitRoute.FindAllStringSubmatch(description, -1) {
				if m[1] != route[2] || m[2] != route[3] {
					same = false
				}
			}
			if same {
				fields["from"], fields["to"] = route[2], route[3]
			}
		}
	}
	fields["summary"], fields["date"] = title, start.Format(time.DateOnly)
	if fields["kind"] == "flight" && strings.HasSuffix(uid, "@trippanel") {
		calendarCutoff(fields, description, start, !allDay, zone)
	}
	if allDay {
		for _, k := range []string{"depart", "checkIn", "arrive", "bagDropCloses"} {
			delete(fields, k)
		}
	} else {
		fields["depart"], fields["checkIn"] = start.Format("15:04"), start.Format("15:04")
	}
	if !end.IsZero() {
		if !allDay {
			fields["arrive"] = end.Format("15:04")
		}
		if day := end.Format(time.DateOnly); day != fields["date"] {
			fields["checkOutDate"] = day
			if !allDay {
				fields["arriveDate"] = day
			}
		}
	}
	kind := str(fields["kind"])
	switch kind {
	case "restaurant", "activity":
		if title != "" {
			fields["location"] = visitHeading.ReplaceAllString(title, "")
		}
		if place != "" && place != fields["location"] && !truth(fields["address"]) {
			fields["address"] = place
		}
	case "cruise":
		if place != "" && !truth(fields["from"]) {
			fields["from"] = place
		}
	case "car":
		if place != "" && place != fields["from"] && !truth(fields["pickupInstructions"]) {
			fields["pickupInstructions"] = place
		}
	case "stay":
		if place != "" {
			fields["location"] = place
		} else if !truth(fields["location"]) {
			fields["location"] = title
		}
		if end.IsZero() {
			for _, prefix := range []string{"Salida del alojamiento el ", "Check-out on "} {
				if day := strings.TrimPrefix(description, prefix); day != description && day > str(fields["date"]) {
					if _, err := time.Parse(time.DateOnly, day); err == nil {
						fields["checkOutDate"] = day
					}
				}
			}
		}
	default:
		if place != "" && !truth(fields["location"]) {
			fields["location"] = place
		}
	}
	if bookingVisit(kind) || kind == "car" || kind == "cruise" {
		delete(fields, "checkIn")
		delete(fields, "checkOutDate")
	}
	if link := props["URL"].value; link != "" {
		fields["url"] = link
	}
	entry.uid, entry.fingerprint, entry.fields, entry.problem = uid, digest(raw), fields, ""
	if tripit {
		entry.tripitLodging(title, description, place)
	}
	return entry
}
func (e *migrationEntry) tripitLodging(title, desc, place string) {
	match := tripitHotel.FindStringSubmatch(strings.TrimSpace(title))
	if match == nil || !tripitHotelLabel.MatchString(desc) {
		return
	}
	hotel := strings.TrimSpace(match[2])
	ids, refs := map[string]bool{}, map[string]bool{}
	for _, m := range tripitTrip.FindAllStringSubmatch(desc, -1) {
		ids[m[1]] = true
	}
	locator := str(e.fields["locator"])
	if locator != "" {
		refs[bookingFold(locator)] = true
	}
	for _, m := range tripitRef.FindAllStringSubmatch(desc, -1) {
		refs[bookingFold(m[1])] = true
		if locator == "" {
			locator = m[1]
		}
	}
	if len(refs) == 1 {
		e.fields["locator"] = locator
	}
	anchor := bookingFold(place)
	fieldName := "location"
	if anchor == "" {
		fieldName = "locator"
		anchor = bookingFold(locator)
		if slices.Contains([]string{"tbc", "tbd", "none", "pending", "unknown"}, anchor) {
			anchor = ""
		}
	}
	if len(ids) == 1 && anchor != "" && len(refs) <= 1 {
		for id := range ids {
			e.stayGroup = jsonText([]string{id, bookingFold(hotel), fieldName, anchor})
		}
	}
	e.direction = strings.ToLower(match[1])
	e.checkoutOnly = e.direction == "out"
	e.fields["kind"], e.fields["location"] = "stay", hotel
	for _, k := range []string{"depart", "arrive", "arriveDate", "checkOutDate"} {
		delete(e.fields, k)
	}
}
func pairTripitStays(entries []*migrationEntry) {
	counts := map[string]int{}
	groups := map[string]map[string][]*migrationEntry{}
	for _, e := range entries {
		counts[e.uid]++
		if e.stayGroup == "" {
			continue
		}
		if groups[e.stayGroup] == nil {
			groups[e.stayGroup] = map[string][]*migrationEntry{}
		}
		g := groups[e.stayGroup]
		g[e.direction] = append(g[e.direction], e)
	}
	for _, g := range groups {
		if len(g["in"]) != 1 || len(g["out"]) != 1 {
			continue
		}
		in, out := g["in"][0], g["out"][0]
		combined := in.original + "\r\n" + out.original
		a, b := str(in.fields["locator"]), str(out.fields["locator"])
		if counts[in.uid] != 1 || counts[out.uid] != 1 || str(out.fields["date"]) <= str(in.fields["date"]) || a != "" && b != "" && !strings.EqualFold(a, b) || utf8.RuneCountInString(combined) > captureTextLimit {
			continue
		}
		in.fields["checkOutDate"] = out.fields["date"]
		if a == "" && b != "" {
			in.fields["locator"] = b
		}
		in.checkoutUID, in.arrivalHash, in.checkoutHash = out.uid, in.fingerprint, out.fingerprint
		in.original, in.fingerprint = combined, digest(combined)
		out.removed = true
	}
}
