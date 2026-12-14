package domain

import (
	"fmt"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var noticeMonths = strings.Fields("enero febrero marzo abril mayo junio julio agosto septiembre octubre noviembre diciembre january february march april may june july august september october november december")
var noticeMonth = "(" + strings.Join(noticeMonths, "|") + ")"
var noticeDates = []*regexp.Regexp{
	regexp.MustCompile(`\b(20[0-9]{2}-[0-9]{2}-[0-9]{2})\b`),
	regexp.MustCompile(`(?i)\b([0-9]{1,2})\s+(?:de\s+)?` + noticeMonth + `\s+(?:de\s+)?(20[0-9]{2})\b`),
	regexp.MustCompile(`(?i)\b` + noticeMonth + `\s+([0-9]{1,2}),?\s+(20[0-9]{2})\b`),
}

func travelDate(s string, exact bool) string {
	for i, re := range noticeDates {
		m := re.FindStringSubmatch(s)
		if m == nil || exact && m[0] != s {
			continue
		}
		day := m[1]
		if i > 0 {
			if i == 2 {
				m[1], m[2] = m[2], m[1]
			}
			month := slices.Index(noticeMonths, strings.ToLower(m[2]))%12 + 1
			day = fmt.Sprintf("%s-%02d-%02d", m[3], month, num(m[1]))
		}
		if _, err := time.Parse(time.DateOnly, day); err == nil {
			return day
		}
		return ""
	}
	return ""
}

var noticeClock = regexp.MustCompile("(?i)([0-9]{1,2}):([0-9]{2})(?::([0-9]{2}))?(?:[ \t\u00a0]*([ap])\\.?[ \t\u00a0]*m\\.?)?")

type noticeTime struct {
	hour       string
	start, end int
}

func clocksIn(text string) []noticeTime {
	var clocks []noticeTime
	for _, span := range noticeClock.FindAllStringIndex(text, -1) {
		start, end := span[0], span[1]
		before, _ := utf8.DecodeLastRuneInString(text[:start])
		after, _ := utf8.DecodeRuneInString(text[end:])
		if unicode.IsLetter(before) || unicode.IsDigit(before) || before == '_' || unicode.IsLetter(after) || unicode.IsDigit(after) || after == '_' || after == ':' {
			continue
		}
		m := noticeClock.FindStringSubmatch(text[start:end])
		h, min := num(m[1]), num(m[2])
		clock := ""
		if h < 24 && min < 60 && (m[3] == "" || m[3] == "00") && (m[4] == "" || h > 0 && h <= 12) {
			if m[4] != "" {
				h %= 12
				if strings.EqualFold(m[4], "p") {
					h += 12
				}
			}
			clock = fmt.Sprintf("%02d:%02d", h, min)
		}
		clocks = append(clocks, noticeTime{clock, start, end})
	}
	return clocks
}
func timesIn(text string) []string {
	var out []string
	for _, t := range clocksIn(text) {
		out = append(out, t.hour)
	}
	return out
}

var noticeOptional = regexp.MustCompile(`(?i)\b(?:oferta|opcional|ofrecemos|os interesa|si aceptas|si quieres|podéis cambiar|optional|offer|would you like|if you accept|subject to your approval|si lo aceptas)\b`)
var noticeUncertain = regexp.MustCompile(`(?i)\b(?:pendiente|esperando|por confirmar|sin confirmar|no confirmad[oa]|no (?:se ha|ha sido) (?:re)?confirmad[oa]|no (?:se ha reprogramado|ha sido reprogramad[oa])|cancelad[oa]|cancelaci[oó]n|pending|awaiting|unconfirmed|not (?:yet |been |yet been )?(?:confirmed|rescheduled)|(?:hasn['’]t|isn['’]t) (?:been )?(?:confirmed|rescheduled)|cancel(?:l?ed|lation)|tentative|subject to confirmation)\b`)
var noticeConfirmed = regexp.MustCompile(`(?i)\b(?:reprogramaci[oó]n confirmada|cambio de horario confirmado|hemos trasladado|ha sido reprogramad[oa]|confirmed reschedule|confirmed schedule change|has been rescheduled)\b`)

const flightCodePattern = `(?:[A-Z]{2,3}|[0-9][A-Z]|[A-Z][0-9])[ \t]*[0-9]{1,4}[A-Z]?`

var noticeFlight = regexp.MustCompile("(?i)^" + flightCodePattern + "$")
var noticeNewFlight = regexp.MustCompile(`(?i)\b(?:nuevo vuelo|new flight)[ \t]*:[ \t]*([^\r\n]*)`)
var noticeMove = regexp.MustCompile(`(?i)\bal[ \t]+(` + flightCodePattern + `)\b`)
var noticeLeg = regexp.MustCompile(`(?i)^([1-9][0-9]{0,2})(?:(?:\s+(?:de|of)\s+|\s*/\s*)([1-9][0-9]{0,2}))?$`)
var noticeOriginalLabels = map[string]string{
	"date":       "fecha|date|fecha de salida anterior|previous departure date",
	"arriveDate": "fecha de llegada anterior|previous arrival date", "arrive": "llegada anterior|previous arrival",
	"flightNumber": "vuelo anterior|previous flight", "trainNumber": "número de tren|train number",
	"from": "origen|from", "to": "destino|to", "depart": "salida anterior|previous departure", "position": "tramo|leg",
}

func matchesOriginal(b M, body string) bool {
	for field, label := range noticeOriginalLabels {
		re := regexp.MustCompile(`(?im)^[ \t]*(?:` + label + `)[ \t]*:[ \t]*([^\r\n]*)`)
		for _, m := range re.FindAllStringSubmatch(body, -1) {
			value, actual := strings.TrimSpace(m[1]), str(b[field])
			switch field {
			case "position":
				leg := noticeLeg.FindStringSubmatch(value)
				group := obj(b["multiLeg"])
				if leg == nil || num(group["position"]) != num(leg[1]) || leg[2] != "" && num(group["count"]) != num(leg[2]) {
					return false
				}
				continue
			case "from", "to":
				if strings.Contains(value, "@") {
					continue
				}
			case "date", "arriveDate":
				value = travelDate(value, true)
				if value == "" {
					return false
				}
				if field == "arriveDate" && actual == "" && truth(b["arrive"]) {
					actual = str(b["date"])
				}
			case "depart", "arrive":
				clocks := clocksIn(value)
				if len(clocks) != 1 || clocks[0].start != 0 || clocks[0].end != len(value) || clocks[0].hour == "" {
					return false
				}
				value = clocks[0].hour
			case "flightNumber":
				if noticeFlight.MatchString(value) {
					value = bookingCompact(value)
				}
				if noticeFlight.MatchString(actual) {
					actual = bookingCompact(actual)
				}
			}
			if !strings.EqualFold(value, strings.TrimSpace(actual)) {
				return false
			}
		}
	}
	return true
}
func matchBookings(rows []M, body string) []M {
	candidates := []M{}
	var group string
	sameGroup := true
	for _, r := range rows {
		b := readBooking(r["data"])
		p := obj(b["private"])
		for _, k := range []string{"locator", "groupLocator"} {
			id := str(p[k])
			if id == "" {
				continue
			}
			if regexp.MustCompile(`(?i)(?:^|[^\pL\pN_-])` + regexp.QuoteMeta(id) + `(?:$|[^\pL\pN_-])`).MatchString(body) {
				g := str(obj(b["multiLeg"])["id"])
				if g == "" || group != "" && g != group {
					sameGroup = false
				}
				group = g
				candidates = append(candidates, r)
				break
			}
		}
	}
	if len(candidates) > 1 && sameGroup {
		var eligible []M
		for _, r := range candidates {
			if matchesOriginal(readBooking(r["data"]), body) {
				eligible = append(eligible, r)
			}
		}
		if len(eligible) == 1 {
			return eligible
		}
	}
	return candidates
}

var noticeNewLabels = regexp.MustCompile(`(?i)\b(?:(nueva fecha de llegada|fecha de la nueva llegada|new arrival date)|(nueva fecha de salida|fecha de la nueva salida|nueva fecha|new departure date|new date)|(nueva (?:hora de )?salida|new departure(?: time)?|salida es a las|now departs at)|(nueva (?:hora de )?llegada|new arrival(?: time)?|llegada es a las|now arrives at)|(cierre de equipaje(?: a las)?|bag(?:gage)? drop closes(?: at)?|equipaje cierra a las))\b[ \t]*:?[ \t]*`)
var noticeRelative = regexp.MustCompile(`(?i)\b(?:tomorrow|next day|following day|ma[ñn]ana|d[ií]a siguiente|UTC|GMT|PHT|CET|CEST|JST|(?-i:[A-Z]{1,4}[SD]T))\b|(?:^|[^0-9])[+-][0-9]{2}:?[0-9]{2}\b`)
var noticeDatePrefix = regexp.MustCompile(`(?i)^(?:on|el|del) `)
var noticeDateSuffix = regexp.MustCompile(`(?i),? (?:at|a las)$`)
var noticeDateNumeric = regexp.MustCompile(`\d[-/]\d`)
var noticeSlashDate = regexp.MustCompile(`\b\d{1,2}/\d{1,2}/\d{2,4}\b`)

func noticeFields(k, v string) M {
	if k == "date" || k == "arriveDate" {
		return M{k: travelDate(strings.TrimRight(v, " .;"), true)}
	}
	clocks := clocksIn(v)
	if len(clocks) != 1 {
		return nil
	}
	t := clocks[0]
	result := M{k: t.hour}
	before, after := strings.Trim(v[:t.start], " ,;"), strings.Trim(v[t.end:], " .,;")
	day := ""
	if before != "" {
		day = travelDate(noticeDateSuffix.ReplaceAllString(before, ""), true)
		if day == "" || after != "" {
			return nil
		}
	} else {
		day = travelDate(noticeDatePrefix.ReplaceAllString(after, ""), true)
		if day == "" && (noticeDateNumeric.MatchString(after) || travelDate(after, false) != "") {
			return nil
		}
	}
	if day != "" {
		result[map[string]string{"depart": "date", "arrive": "arriveDate", "bagDropCloses": "bagDropDate"}[k]] = day
	}
	return result
}
func noticeSchedule(evidence string) M {
	if noticeRelative.MatchString(evidence) {
		return nil
	}
	patch := M{}
	for _, line := range strings.Split(evidence, "\n") {
		labels := noticeNewLabels.FindAllStringSubmatchIndex(line, -1)
		for i, label := range labels {
			end := len(line)
			if i+1 < len(labels) {
				end = labels[i+1][0]
			}
			for n, k := range []string{"arriveDate", "date", "depart", "arrive", "bagDropCloses"} {
				if label[2+2*n] == -1 {
					continue
				}
				fields := noticeFields(k, strings.TrimSpace(line[label[1]:end]))
				if len(fields) == 0 {
					return nil
				}
				for k, v := range fields {
					if v == "" || bookingHas(patch, k) && patch[k] != v {
						return nil
					}
					patch[k] = v
				}
			}
		}
	}
	return patch
}

// An ambiguous notice is evidence for a human to review, never an instruction
// to apply a partial change. Validate the proposed schedule as a manual edit.
func (q *Request) ClassifyNotice(b M, subject, body string, same bool) (kind string, patch M) {
	defer func() {
		if v := recover(); v != nil {
			if p, ok := v.(Problem); ok && p.Status == 400 {
				kind = "conflict"
				patch = M{}
				return
			}
			panic(v)
		}
	}()
	evidence := subject + "\n" + body
	if noticeOptional.MatchString(evidence) {
		return "offer", M{}
	}
	if noticeUncertain.MatchString(evidence) || !matchesOriginal(b, evidence) {
		return "conflict", M{}
	}
	patch = noticeSchedule(evidence)
	if patch == nil {
		return "conflict", M{}
	}
	if !noticeConfirmed.MatchString(evidence) {
		if !same {
			return "conflict", M{}
		}
		for k, v := range patch {
			if b[k] != v {
				return "conflict", M{}
			}
		}
		for _, clock := range timesIn(evidence) {
			if clock == "" || clock != b["depart"] && clock != b["arrive"] && clock != b["checkIn"] && clock != b["bagDropCloses"] {
				return "conflict", M{}
			}
		}
		return "duplicate", M{}
	}
	if b["kind"] != "flight" || patch["depart"] == nil && patch["arrive"] == nil || patch["date"] != nil && patch["depart"] == nil || patch["arriveDate"] != nil && patch["arrive"] == nil {
		return "conflict", M{}
	}
	if patch["date"] != nil && patch["date"] != b["date"] && (truth(b["arrive"]) && (patch["arrive"] == nil || patch["arriveDate"] == nil) || truth(b["bagDropCloses"]) && patch["bagDropCloses"] == nil) {
		return "conflict", M{}
	}
	if truth(b["bagDropDate"]) && patch["bagDropCloses"] != nil && patch["bagDropDate"] == nil {
		return "conflict", M{}
	}
	known := map[string]bool{}
	for _, k := range []string{"date", "arriveDate", "bagDropDate"} {
		known[str(b[k])] = true
		known[str(patch[k])] = true
	}
	for _, re := range noticeDates {
		for _, value := range re.FindAllString(evidence, -1) {
			if day := travelDate(value, true); day == "" || !known[day] {
				return "conflict", M{}
			}
		}
	}
	if noticeSlashDate.MatchString(evidence) {
		return "conflict", M{}
	}
	numbers := append(noticeNewFlight.FindAllStringSubmatch(evidence, -1), noticeMove.FindAllStringSubmatch(evidence, -1)...)
	for _, m := range numbers {
		code := strings.TrimSpace(m[1])
		if !noticeFlight.MatchString(code) || patch["flightNumber"] != nil && patch["flightNumber"] != bookingCompact(code) {
			return "conflict", M{}
		}
		patch["flightNumber"] = bookingCompact(code)
	}
	effective := bookingMerged(b, patch)
	if patch["bagDropDate"] == effective["date"] {
		if truth(b["bagDropDate"]) {
			patch["bagDropDate"] = ""
		} else {
			delete(patch, "bagDropDate")
		}
	}
	if jsonText(bookingMerged(b, patch)) == jsonText(b) {
		return "duplicate", M{}
	}
	q.schedulePatch(b, bookingMerged(patch, M{"time": effective["depart"]}))
	return "proposal", patch
}
