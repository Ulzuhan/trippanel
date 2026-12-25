package domain

import (
	"strings"
)

// Historical receipts can include the sender alongside the verification
// marker. Only the marker can be repeated on a reopened proposal.
func visibleChangeSource(id, source string) string {
	if !strings.HasPrefix(id, "mail-") {
		return source
	}
	for _, suffix := range []string{" · verificado", " · sin verificar"} {
		if strings.HasSuffix(source, suffix) {
			return "Correo" + suffix
		}
	}
	return "Correo"
}

func addPortCalls(bookings []M) {
	type index struct {
		group    string
		position int
	}
	stages := map[index]M{}
	for _, b := range bookings {
		if leg := obj(b["multiLeg"]); b["kind"] == "cruise" && len(leg) > 0 {
			stages[index{str(leg["id"]), num(leg["position"])}] = b
		}
	}
	for ref, b := range stages {
		next := stages[index{ref.group, ref.position + 1}]
		if next == nil || !strings.EqualFold(str(b["to"]), str(next["from"])) {
			continue
		}
		if str(b["ship"]) != "" && str(next["ship"]) != "" && !strings.EqualFold(str(b["ship"]), str(next["ship"])) {
			continue
		}
		overlap := str(b["arrive"]) != "" && str(next["date"])+str(next["depart"]) < bookingWhen(b, "arrive")+str(b["arrive"])
		b["portCall"] = M{"next": next["id"], "date": next["date"], "depart": next["depart"], "overlap": overlap}
	}
}
func (q *Request) BookingView(view M) {
	person, zone := str(q.Member["id"]), str(view["timezone"])
	bookings, cancelled := []M{}, []M{}
	visible := map[string]M{}
	changedTickets := map[string]bool{}
	undo := q.scheduleReversals()
	for _, row := range q.Rows("SELECT * FROM booking_records WHERE trip=? ORDER BY rowid", q.Trip) {
		b := readBooking(row["data"])
		id, p := str(b["id"]), obj(b["private"])
		shared := obj(p["sharedTicket"])
		b["revision"], b["updated"] = row["revision"], row["updated"]
		if q.Member != nil && !undo.matches(id, num(row["revision"]), 0) {
			if len(shared) > 0 {
				changedTickets[str(shared["id"])] = true
			} else if str(p["attachment"]) != "" {
				changedTickets[id] = true
			}
		}
		allowed := q.Member != nil && canRead(b, person)
		if allowed {
			visible[id] = b
		}
		if num(row["cancelled"]) != 0 {
			if allowed {
				delete(b, "private")
				b["cancelled"] = true
				cancelled = append(cancelled, b)
			}
			continue
		}
		if allowed {
			if b["kind"] == "flight" {
				if number := publicFlightNumber(b); number != "" {
					b["trackingNumber"] = number
					if day := airportDepartureDay(b, zone); day != "" {
						b["trackingDate"] = day
					}
				}
			}
			b["canPropose"] = q.Member["role"] != "viewer"
			if len(shared) > 0 {
				delete(p, "sharedTicket")
				p["attachment"], p["documentId"] = shared["name"], shared["id"]
			}
			visibleLinks(b, person)
		} else {
			delete(b, "private")
		}
		if q.Member == nil {
			for _, k := range []string{"contributor", "source", "provider"} {
				delete(b, k)
			}
			if !q.PublicTravelers {
				delete(b, "travelers")
			}
		}
		bookings = append(bookings, b)
	}
	addPortCalls(bookings)
	view["bookings"] = bookings
	if q.Member == nil {
		return
	}
	if len(visible) > 0 {
		q.addVisibleDocuments(visible, undo)
	}
	for _, b := range bookings {
		p := obj(b["private"])
		id := str(p["documentId"])
		if id == "" {
			id = str(b["id"])
		}
		if str(p["attachment"]) != "" && (changedTickets[id] || num(b["revision"]) > 0) {
			b["ticketChanged"] = changedTickets[id]
		}
	}
	originals := map[string]any{}
	if q.R != nil && q.R.URL != nil && q.R.URL.Query().Get("drafts") == "first" && q.Member["role"] != "viewer" {
		for _, r := range q.Rows("SELECT id,change_id FROM mail_receipts WHERE trip=? AND member=? AND change_id IS NOT NULL ORDER BY rowid", q.Trip, person) {
			originals[str(r["change_id"])] = r["id"]
		}
	}
	changes, proposed := []M{}, []M{}
	for _, r := range q.Rows(`SELECT c.*,EXISTS(SELECT 1 FROM mail_receipts m WHERE m.trip=c.trip AND m.change_id=c.id AND m.state='automatic') AS automatic FROM changes c WHERE c.trip=? ORDER BY c.rowid DESC`, q.Trip) {
		b := visible[str(r["booking"])]
		if b == nil && !(r["booking"] == nil && truth(view["owner"])) {
			continue
		}
		c := bookingSubset(r, "id", "booking", "subject", "body", "received", "base", "status", "actor", "kind", "source")
		if c["kind"] == "revision" {
			c["kind"] = "proposal"
		}
		id := str(c["id"])
		c["source"] = visibleChangeSource(id, str(r["source"]))
		if original := originals[id]; original != nil {
			c["receipt"] = original
		}
		patch := unpackCutoff(decode(r["patch"]))
		c["automatic"], c["patch"], c["previous"] = num(r["automatic"]) != 0, patch, decode(r["previous"])
		if c["kind"] == "proposal" && c["status"] == "pending" && b != nil && b["cancelled"] != true && patch["cancelled"] != true && num(b["revision"]) == num(c["base"]) {
			projected := bookingMerged(b, patch)
			projected["id"] = id
			proposed = append(proposed, projected)
		}
		changes = append(changes, c)
	}
	notices := []string{}
	for _, r := range q.Rows("SELECT change_id FROM notices WHERE trip=? AND member=?", q.Trip, person) {
		notices = append(notices, str(r["change_id"]))
	}
	view["cancelled"], view["changes"], view["notices"] = cancelled, changes, notices
	view["bookingInstants"], view["proposalInstants"] = bookingInstants(bookings, person, zone), bookingInstants(proposed, person, zone)
	view["gaps"] = itineraryGaps(bookings)
	view["connections"] = q.bookingConnections(bookings, zone)
	view["places"] = q.memberPlaces(visible, truth(view["demo"]))
}
