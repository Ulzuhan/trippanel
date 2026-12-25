package domain

import (
	"cmp"
	"slices"
	"strings"
)

func itineraryGaps(bookings []M) []M {
	byTraveler := map[string][]M{}
	people := []string{}
	for _, b := range bookings {
		for _, id := range arr(b["travelers"]) {
			person := str(id)
			if byTraveler[person] == nil {
				people = append(people, person)
			}
			byTraveler[person] = append(byTraveler[person], b)
		}
	}
	groups := map[string]M{}
	result := []M{}
	for _, person := range people {
		assigned := byTraveler[person]
		for _, gap := range append(lodgingGaps(assigned), transferGaps(assigned)...) {
			k := jsonText(gap)
			if groups[k] == nil {
				groups[k] = gap
				result = append(result, gap)
			}
			groups[k]["travelers"] = append(arr(groups[k]["travelers"]), person)
		}
	}
	slices.SortStableFunc(result, func(a, b M) int {
		return cmp.Or(strings.Compare(str(a["start"]), str(b["start"])), strings.Compare(str(a["kind"]), str(b["kind"])), strings.Compare(str(a["end"]), str(b["end"])))
	})
	return result
}

type bookingInterval struct{ start, end string }

func lodgingGaps(bookings []M) []M {
	first, last := str(bookings[0]["date"]), ""
	cruises := map[string]bool{}
	for _, b := range bookings {
		first = min(first, str(b["date"]))
		last = max(last, pickBooking(b, "checkOutDate", "arriveDate", "date"))
		if b["kind"] == "cruise" {
			cruises[str(b["id"])] = true
		}
	}
	var cover []bookingInterval
	for _, b := range bookings {
		if b["kind"] == "car" || bookingVisit(str(b["kind"])) {
			continue
		}
		day, end := str(b["date"]), str(b["arriveDate"])
		if b["kind"] == "stay" {
			end = str(b["checkOutDate"])
			if end == "" && day < last {
				end = bookingAddDay(day, 1)
			}
		}
		if call := obj(b["portCall"]); cruises[str(call["next"])] && !truth(call["overlap"]) {
			end = str(call["date"])
		}
		if end > day {
			cover = append(cover, bookingInterval{day, end})
		}
	}
	slices.SortFunc(cover, func(a, b bookingInterval) int { return strings.Compare(a.start, b.start) })
	gaps := []M{}
	cursor := first
	for _, stay := range cover {
		if stay.start > cursor {
			gaps = append(gaps, M{"kind": "lodging", "start": cursor, "end": stay.start})
		}
		cursor = max(cursor, stay.end)
	}
	if cursor < last {
		gaps = append(gaps, M{"kind": "lodging", "start": cursor, "end": last})
	}
	return gaps
}
func transferGaps(bookings []M) []M {
	var stops, transfers []M
	var rentals []bookingInterval
	for _, b := range bookings {
		switch b["kind"] {
		case "car":
			arrival := bookingWhen(b, "arrive")
			rentals = append(rentals, bookingInterval{str(b["date"]) + str(b["depart"]), arrival + str(b["arrive"])})
			stops = append(stops, M{"kind": "car", "date": b["date"], "depart": b["depart"], "location": b["from"], "id": b["id"]},
				M{"kind": "car", "date": arrival, "depart": b["arrive"], "location": b["to"], "id": b["id"]})
		case "activity", "restaurant":
			// A visit with no appointment has no position on the timeline.
			// It must not create a transfer before every timed departure.
			if truth(b["depart"]) {
				stops = append(stops, b)
			}
		case "transfer":
			transfers = append(transfers, b)
		default:
			stops = append(stops, b)
		}
	}
	slices.SortStableFunc(stops, bookingOrder)
	gaps := []M{}
	for i := 1; i < len(stops); i++ {
		a, b := stops[i-1], stops[i]
		start, end := bookingWhen(a, "arrive"), bookingWhen(b, "bagDropCloses")
		if a["kind"] == "stay" && truth(a["checkOutDate"]) {
			start = min(str(a["checkOutDate"]), end)
		}
		origin, destination := pickBooking(a, "to", "location"), pickBooking(b, "from", "location")
		if origin == "" || destination == "" || start > end || bookingFold(origin) == bookingFold(destination) {
			continue
		}
		earliest := start + pickBooking(a, "arrive", "depart")
		latest := end + pickBooking(b, "bagDropCloses", "depart", "checkIn")
		if latest == end {
			latest += "23:59"
		}
		if earliest > latest || slices.ContainsFunc(rentals, func(r bookingInterval) bool { return r.start <= earliest && latest <= r.end }) {
			continue
		}
		if transferConnects(transfers, origin, destination, earliest, latest) {
			continue
		}
		gaps = append(gaps, M{"kind": "transfer", "start": start, "end": end, "from": origin, "to": destination, "previous": a["id"], "next": b["id"]})
	}
	return gaps
}

// A transfer without a departure time can cover a dated route. Carry the
// earliest known arrival through the chain without inventing a duration.
func transferConnects(transfers []M, origin, destination, earliest, latest string) bool {
	reached := map[string]string{bookingFold(origin): earliest}
	for range transfers {
		changed := false
		for _, leg := range transfers {
			day := str(leg["date"])
			if len(earliest) < 10 || len(latest) < 10 || day < earliest[:10] || day > latest[:10] {
				continue
			}
			start, ok := reached[bookingFold(str(leg["from"]))]
			if !ok {
				continue
			}
			arrival := bookingWhen(leg, "arrive") + str(leg["arrive"])
			departure := day + str(leg["depart"])
			limit := departure
			if limit == day {
				limit += "23:59"
			}
			if truth(leg["arrive"]) && arrival < start || limit < start {
				continue
			}
			arrival = max(arrival, departure, start)
			place := bookingFold(str(leg["to"]))
			if arrival <= latest && (reached[place] == "" || arrival < reached[place]) {
				reached[place] = arrival
				changed = true
			}
		}
		if reached[bookingFold(destination)] != "" {
			return true
		}
		if !changed {
			break
		}
	}
	return false
}
