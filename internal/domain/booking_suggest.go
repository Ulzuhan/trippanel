package domain

import (
	"maps"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

var legMarker = regexp.MustCompile(`(?im)^[ \t]*(?:tramo|leg|segmento?|etapa|stage)[ \t]+([0-9]{1,3})(?:[ \t]+(?:de|of)[ \t]+([0-9]{1,3}))?(?:[ \t]*[:–-][ \t]*|[ \t]*\r?$)`)

func suggestDocument(text string) M { return suggestWithKind(text, "") }
func suggestWithKind(text, hint string) M {
	markers := legMarker.FindAllStringSubmatchIndex(text, 201)
	if len(markers) > 200 {
		return M{}
	}
	for i, m := range markers {
		if num(text[m[2]:m[3]]) != i+1 || m[4] >= 0 && num(text[m[4]:m[5]]) != len(markers) {
			return M{}
		}
	}
	if len(markers) < 2 {
		return suggestLeg(text, hint)
	}
	common := suggestLeg(text[:markers[0][0]], "")
	legs := []any{}
	for i, m := range markers {
		end := len(text)
		if i+1 < len(markers) {
			end = markers[i+1][0]
		}
		body := text[m[1]:end]
		leg := suggestLeg(body, hint)
		if common["kind"] == "cruise" && !truth(leg["kind"]) {
			leg = suggestLeg(body, "cruise")
		}
		if leg["kind"] == "cruise" && truth(common["ship"]) && !truth(leg["ship"]) {
			leg["ship"] = common["ship"]
		}
		legs = append(legs, leg)
	}
	first := obj(legs[0])
	if truth(common["locator"]) && truth(first["locator"]) && first["locator"] != common["locator"] {
		first["commonLocator"] = common["locator"]
	}
	for _, k := range []string{"provider", "locator"} {
		if truth(common[k]) && !truth(first[k]) {
			first[k] = common[k]
		}
	}
	first["additionalLegs"] = legs[1:]
	return first
}
func capturePatterns(patterns map[string]string) map[string]*regexp.Regexp {
	result := map[string]*regexp.Regexp{}
	for k, p := range patterns {
		result[k] = regexp.MustCompile("(?im)" + p)
	}
	return result
}

var captureBoarding = map[string]string{
	"terminal de salida": "departureTerminal", "departure terminal": "departureTerminal", "terminal de llegada": "arrivalTerminal", "arrival terminal": "arrivalTerminal",
	"muelle de salida": "departurePier", "departure pier": "departurePier", "muelle de llegada": "arrivalPier", "arrival pier": "arrivalPier",
	"equipaje incluido": "baggageAllowance", "franquicia de equipaje": "baggageAllowance", "baggage allowance": "baggageAllowance",
}
var captureKinds = capturePatterns(map[string]string{
	"flight": `\b(vuelo|flight|boarding pass)\b`, "cruise": `\b(crucero|cruise)\b`, "ferry": `\b(ferry|ferri)\b`,
	"train": `\b(tren|train|rail ticket)\b`, "stay": `\b(hotel|alojamiento|estancia)\b`, "transfer": `\b(traslado|transfer)\b`,
	"restaurant": `\b(restaurant reservation|table reservation|reserva de restaurante)\b`, "activity": `\b(activity booking|guided tour|reserva de actividad)\b`,
	"car": `\b(coche de alquiler|alquiler de (?:coche|veh[ií]culo)|car rental|rental car|car hire)\b`,
})
var captureVisit = regexp.MustCompile(`(?i)^(?:reserva de |reserva en |confirmed )?(restaurant(?:e)?|table reservation|actividad|activity|guided tour)\b`)
var captureTicket = regexp.MustCompile(`(?i)^(?:billete de (?:vuelo|ferry|tren)|(?:flight|ferry|train|rail) ticket)$`)
var capturePair = regexp.MustCompile(`^([\pL\pM_ .’'()-]+?)\s+(?:→|/|->|–)\s+([\pL\pM_ .’'()-]+)$`)
var captureLabels = capturePatterns(map[string]string{
	"flightNumber": `\b(?:vuelo|flight)(?:\s*(?:number|n[º°]))?\s*[:#]?\s*([A-Z0-9]{2,3}\s?\d{1,4}[A-Z]?)\b`,
	"locator":      `\b(?:localizador|PNR|booking (?:ref(?:erence)?|code)|confirmation code)\s*[:#]?\s*([\w-]{3,24})\b`,
	"provider":     `^(?:proveedor|provider|operador|carrier)[ \t]*:[ \t]*([^\n]+)`,
	"location":     `^(?:hotel|alojamiento|property|location)[ \t]*:[ \t]*([^\n]+)`,
	"from":         `^(?:origen|from)[ \t]*:[ \t]*([^\n]+)`, "to": `^(?:destino|to)[ \t]*:[ \t]*([^\n]+)`,
})
var captureTimes = capturePatterns(map[string]string{
	"bagDropCloses": `cierre de equipaje|bag(?:gage)? drop closes`, "checkIn": `check[ -]?in|hora de entrada`,
	"depart": `\bsalida\b|\bdeparture\b`, "arrive": `\bllegada\b|\barrival\b`,
})
var captureCarTimes = capturePatterns(map[string]string{
	"depart": `^(?:hora de recogida|recogida|pick[- ]?up(?: time)?)\s*:`,
	"arrive": `^(?:hora de devoluci[oó]n|devoluci[oó]n|return(?: time)?|drop[- ]?off(?: time)?)\s*:`,
})
var captureVisitTimes = capturePatterns(map[string]string{
	"depart": `\b(?:inicio|start(?: time)?|hora de (?:inicio|la reserva)|reservation time)\b`, "arrive": `\b(?:fin|end(?: time)?)\b`,
})
var captureDateDrop = regexp.MustCompile(`(?i)^(?:cierre de equipaje|bag(?:gage)? drop closes)\s*:\s*`)
var captureTrainNumber = regexp.MustCompile(`\b(?i:tren|train)[ \t]+((?:[A-Z]{1,5}[- ]?)?\d{1,6}[A-Z]?)\b`)
var captureRentalEnd = regexp.MustCompile(`(?i)^(?:fecha de devoluci[oó]n|devoluci[oó]n|return(?: date)?|drop[- ]?off(?: date)?)\s*:`)
var captureCarFields = capturePatterns(map[string]string{
	"from": `^(?:oficina de recogida|pickup location|pick-up location)$`, "to": `^(?:oficina de devoluci[oó]n|return location|drop[- ]?off location)$`,
	"pickupInstructions": `^(?:instrucciones de recogida|pick[- ]?up instructions)$`, "returnInstructions": `^(?:instrucciones de devoluci[oó]n|return instructions|drop[- ]?off instructions)$`,
})
var captureVisitFields = capturePatterns(map[string]string{
	"location":   `^(?:restaurant(?:e)?|actividad|activity|guided tour|nombre|name)$`,
	"address":    `^(?:dirección|direccion|address|meeting point|punto de encuentro|location)$`,
	"partySize":  `^(?:comensales|plazas|party size|guests|participants)$`,
	"arriveDate": `^(?:fecha de fin|end date)$`,
})
var captureTrainFields = capturePatterns(map[string]string{
	"trainNumber": `^(?:n[uú]mero de tren|train number|tren|train)$`, "platform": `^(?:and[eé]n(?: de salida)?|(?:departure )?platform)$`,
	"seat": `^(?:asiento|coche y asiento|seat|coach and seat)$`,
})
var captureCruiseFields = capturePatterns(map[string]string{
	"ship": `^(?:barco|ship)$`, "cabin": `^(?:camarote|cabin)$`, "from": `^(?:puerto de salida|departure port)$`,
	"to": `^(?:puerto de llegada|arrival port)$`, "arriveDate": `^(?:fecha de llegada|arrival date)$`,
})

func suggestLeg(text, hint string) M {
	fields := M{}
	boarding := map[string]string{}
	lines := []string{}
	for _, raw := range strings.Split(strings.ReplaceAll(text, "\r", "\n"), "\n") {
		line := strings.TrimSpace(raw)
		if line == "" {
			continue
		}
		label, v, has := strings.Cut(line, ":")
		k := captureBoarding[bookingFold(label)]
		if !has || k == "" {
			lines = append(lines, line)
			continue
		}
		v = strings.TrimSpace(v)
		if current, ok := boarding[k]; ok && v != current {
			boarding[k] = ""
		} else {
			boarding[k] = v
		}
	}
	text = strings.Join(lines, "\n")
	kind := hint
	if kind == "" && len(lines) > 0 {
		if match := captureVisit.FindStringSubmatch(lines[0]); match != nil {
			kind = "activity"
			if first := strings.ToLower(match[1]); strings.HasPrefix(first, "restaurant") || strings.HasPrefix(first, "table") {
				kind = "restaurant"
			}
		} else if captureKinds["car"].MatchString(lines[0]) {
			kind = "car"
		}
	}
	if kind == "" {
		for _, k := range []string{"flight", "cruise", "ferry", "train", "stay", "transfer", "restaurant", "activity", "car"} {
			if captureKinds[k].MatchString(text) {
				kind = k
				break
			}
		}
	}
	if kind != "" {
		fields["kind"] = kind
	}
	if points := bookingPointNames[kind]; len(points) > 0 {
		for k, v := range boarding {
			if v != "" && utf8.RuneCountInString(v) <= 160 && (k == "baggageAllowance" || slices.Contains(points, k)) {
				fields[k] = v
			}
		}
	}
	for k, re := range captureLabels {
		if m := re.FindStringSubmatch(text); m != nil {
			fields[k] = captureLimit(strings.TrimSpace(m[1]), 160)
		}
	}
	timeLabels := captureTimes
	var labels map[string]*regexp.Regexp
	switch kind {
	case "car":
		labels = captureCarFields
		timeLabels = captureCarTimes
	case "cruise":
		labels = captureCruiseFields
	case "restaurant", "activity":
		labels = captureVisitFields
		timeLabels = captureVisitTimes
		delete(fields, "location")
	case "train":
		labels = captureTrainFields
	}
	var deadlines []M
	var schedule, dated []string
	for _, line := range lines {
		if kind == "flight" && captureDateDrop.MatchString(line) && travelDate(line, false) != "" {
			value := captureDateDrop.ReplaceAllString(line, "")
			var deadline M
			if !noticeRelative.MatchString(value) {
				deadline = noticeFields("bagDropCloses", value)
			}
			deadlines = append(deadlines, deadline)
			continue
		}
		heading, value, has := strings.Cut(line, ":")
		handled := ""
		if has {
			for k, re := range labels {
				if !re.MatchString(strings.TrimSpace(heading)) {
					continue
				}
				handled = k
				value = strings.TrimSpace(value)
				limit := 160
				if strings.HasSuffix(k, "Instructions") {
					limit = 500
				}
				switch {
				case k == "partySize":
					if historyPage.MatchString(value) {
						fields[k] = num(value)
					}
				case k == "arriveDate" && kind == "cruise":
					if travelDate(value, true) == value {
						fields[k] = value
					}
				default:
					if value != "" {
						fields[k] = captureLimit(value, limit)
					}
				}
				break
			}
		}
		if handled != "" && (kind == "cruise" || kind == "car" || bookingVisit(kind) && (handled == "address" || handled == "arriveDate")) {
			continue
		}
		schedule = append(schedule, line)
		if kind == "car" && captureRentalEnd.MatchString(line) {
			if date := noticeDates[0].FindString(line); date != "" {
				fields["arriveDate"] = date
			}
		} else {
			dated = append(dated, line)
		}
	}
	if len(deadlines) == 1 && truth(deadlines[0]["bagDropDate"]) && truth(deadlines[0]["bagDropCloses"]) {
		maps.Copy(fields, deadlines[0])
	}
	if kind == "train" && !truth(fields["trainNumber"]) {
		if m := captureTrainNumber.FindStringSubmatch(text); m != nil {
			fields["trainNumber"] = m[1]
		}
	}
	for i, line := range schedule {
		if captureTicket.MatchString(line) && i+1 < len(schedule) && !strings.Contains(schedule[i+1], ":") && !truth(fields["provider"]) {
			fields["provider"] = captureLimit(schedule[i+1], 160)
		}
		if i > 0 && strings.IndexFunc(line, unicode.IsDigit) < 0 && utf8.RuneCountInString(line) < 130 {
			if m := capturePair.FindStringSubmatch(line); m != nil {
				if !truth(fields["from"]) {
					fields["from"] = strings.TrimSpace(m[1])
				}
				if !truth(fields["to"]) {
					fields["to"] = strings.TrimSpace(m[2])
				}
			}
		}
		type position struct {
			index int
			name  string
		}
		var found []position
		for k, re := range timeLabels {
			if span := re.FindStringIndex(line); span != nil {
				found = append(found, position{span[0], k})
			}
		}
		if len(found) == 0 {
			continue
		}
		slices.SortFunc(found, func(a, b position) int { return a.index - b.index })
		times := timesIn(line)
		if len(times) == 0 && i+1 < len(schedule) {
			next := schedule[i+1]
			hasLabel := false
			for _, re := range timeLabels {
				if re.MatchString(next) {
					hasLabel = true
					break
				}
			}
			if !hasLabel {
				times = timesIn(next)
			}
		}
		if len(times) == len(found) {
			for j, pos := range found {
				if times[j] != "" && !truth(fields[pos.name]) {
					fields[pos.name] = times[j]
				}
			}
		}
	}
	if day := travelDate(strings.Join(dated, "\n"), false); day != "" {
		fields["date"] = day
	}
	return fields
}
