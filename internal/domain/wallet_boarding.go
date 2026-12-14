package domain

import (
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"
	"unicode/utf8"
)

var passTimes = []string{"originalDepartureDate", "currentDepartureDate", "originalArrivalDate", "currentArrivalDate", "originalBoardingDate", "currentBoardingDate"}
var passText = []string{"flightCode", "airlineCode", "departureAirportCode", "destinationAirportCode", "departureGate", "destinationGate", "departureTerminal", "destinationTerminal", "transitStatus", "transitStatusReason"}
var airportLabel = regexp.MustCompile(`^([A-Z]{3})$|\(([A-Z]{3})\)$|\[([A-Z]{3})\]$`)
var airportPattern = regexp.MustCompile(`^[A-Z]{3}$`)

func boardingTags(info, boarding M) (M, map[string]bool) {
	groups := []M{obj(info["semantics"])}
	for _, k := range []string{"headerFields", "primaryFields", "secondaryFields", "auxiliaryFields", "backFields"} {
		for _, f := range arr(boarding[k]) {
			groups = append(groups, obj(obj(f)["semantics"]))
		}
	}
	tags := M{}
	conflicts, refs := map[string]bool{}, map[string]bool{}
	for _, group := range groups {
		for k, v := range group {
			text, ok := v.(string)
			if k == "confirmationNumber" && ok && utf8.RuneCountInString(text) <= 160 {
				if ref := strings.ToUpper(strings.TrimSpace(text)); ref != "" {
					refs[ref] = true
				}
				continue
			}
			if k == "flightNumber" && bookingInteger(v) && num(v) > 0 && num(v) <= 9999 {
				text = str(num(v))
				ok = true
			} else if !slices.Contains(passText, k) && !slices.Contains(passTimes, k) {
				continue
			}
			if !ok || utf8.RuneCountInString(text) > 160 || strings.IndexFunc(text, func(r rune) bool { return !unicode.IsPrint(r) }) >= 0 {
				continue
			}
			text = strings.TrimSpace(text)
			if text == "" {
				continue
			}
			if tags[k] != nil && tags[k] != text {
				conflicts[k] = true
			}
			tags[k] = text
		}
	}
	if conflicts["flightCode"] || conflicts["airlineCode"] || conflicts["flightNumber"] {
		for _, k := range []string{"flightCode", "airlineCode", "flightNumber"} {
			delete(tags, k)
		}
	}
	for k := range conflicts {
		delete(tags, k)
	}
	return tags, refs
}
func sameFlight(a, b string) bool {
	return len(a) >= 3 && len(b) >= 3 && a[:2] == b[:2] && num(a[2:]) == num(b[2:])
}
func boardingMatch(b, fields M, original time.Time, zone string, passRefs, bookingRefs map[string]bool) string {
	code, number := str(fields["flightCode"]), publicFlightNumber(b)
	both := true
	for place, k := range map[string]string{"from": "departureAirportCode", "to": "destinationAirportCode"} {
		m := airportLabel.FindStringSubmatch(strings.ToUpper(strings.TrimSpace(str(b[place]))))
		if m == nil || !truth(fields[k]) {
			both = false
			continue
		}
		if strings.Join(m[1:], "") != fields[k] {
			return "different"
		}
	}
	if !original.IsZero() && !strings.HasPrefix(str(fields["originalDepartureDate"]), str(b["date"])) {
		return "different"
	}
	if number != "" && code != "" && !sameFlight(code, number) {
		return "different"
	}
	if code == "" || original.IsZero() {
		return "unknown"
	}
	if number != "" {
		return "numberAndDate"
	}
	p := obj(b["private"])
	if itineraryNumber(str(b["flightNumber"]), str(p["locator"]), str(p["groupLocator"])) != "" || !truth(b["depart"]) {
		return "unknown"
	}
	if t := localInstant(str(b["date"]), str(b["depart"]), zone); t == nil || !t.Equal(original.Truncate(time.Minute)) {
		return "unknown"
	}
	if len(passRefs) > 0 && len(bookingRefs) > 0 {
		for ref := range passRefs {
			if !bookingRefs[ref] {
				return "unknown"
			}
		}
		return "reservationAndDeparture"
	}
	if both {
		return "routeAndDeparture"
	}
	return "unknown"
}
func boardingDetails(info, b M, zone string) M {
	if info["voided"] == true {
		return M{"state": "voided"}
	}
	boarding := obj(info["boardingPass"])
	loc := bookingZone(zone)
	if boarding["transitType"] != "PKTransitTypeAir" || loc == nil {
		return M{"state": "unavailable"}
	}
	fields, refs := boardingTags(info, boarding)
	code := publicFlightNumber(M{"flightNumber": fields["flightCode"]})
	if truth(fields["airlineCode"]) && truth(fields["flightNumber"]) {
		split := publicFlightNumber(M{"flightNumber": str(fields["airlineCode"]) + str(fields["flightNumber"])})
		if code == "" {
			code = split
		} else if split != "" && !sameFlight(code, split) {
			code = ""
		}
	}
	for _, k := range []string{"flightCode", "airlineCode", "flightNumber"} {
		delete(fields, k)
	}
	bookingRefs := map[string]bool{}
	for _, k := range []string{"locator", "groupLocator"} {
		if ref := strings.ToUpper(strings.TrimSpace(str(obj(b["private"])[k]))); ref != "" {
			bookingRefs[ref] = true
		}
	}
	for _, set := range []map[string]bool{refs, bookingRefs} {
		for ref := range set {
			if sameFlight(code, publicFlightNumber(M{"flightNumber": bookingCompact(ref)})) {
				code = ""
			}
		}
	}
	if code != "" {
		fields["flightCode"] = code
	}
	for _, k := range []string{"departureAirportCode", "destinationAirportCode"} {
		airport := strings.ToUpper(str(fields[k]))
		if airportPattern.MatchString(airport) {
			fields[k] = airport
		} else {
			delete(fields, k)
		}
	}
	moments := map[string]time.Time{}
	for _, k := range passTimes {
		stamp := str(fields[k])
		delete(fields, k)
		if stamp == "" {
			continue
		}
		for _, layout := range []string{time.RFC3339, "2006-01-02T15:04Z07:00", "2006-01-02T15:04:05Z0700", "2006-01-02T15:04Z0700"} {
			if value, err := time.Parse(layout, stamp); err == nil && value.In(loc).Year() > 0 && value.In(loc).Year() < 10000 {
				moments[k] = value.UTC()
				fields[k] = value.In(loc).Format("2006-01-02T15:04-07:00")
				break
			}
		}
	}
	if len(fields) == 0 {
		return M{"state": "unavailable"}
	}
	original := moments["originalDepartureDate"]
	match := boardingMatch(b, fields, original, zone, refs, bookingRefs)
	result := M{"state": "available", "match": match, "timezone": zone, "fields": fields}
	if match != "unknown" && match != "different" {
		if origin := bookingZone(str(b["departureTimezone"])); origin != nil {
			result["originDay"] = original.In(origin).Format(time.DateOnly)
		}
	}
	if current, ok := moments["currentDepartureDate"]; ok && !original.IsZero() {
		result["departureChangeMinutes"] = (current.Unix() - original.Unix()) / 60
	}
	return result
}
