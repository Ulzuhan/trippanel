package domain

import (
	"context"
	"testing"
	"time"
)

func TestBookingCalendarTimeConsistency(t *testing.T) {
	for _, value := range []string{"20270328T021500", "20271031T021500", "20271031T071500Z"} {
		if _, _, ok := eventMoment(eventProperty{zone: "Europe/Madrid", value: value}, time.UTC); ok {
			t.Fatalf("accepted ambiguous or contradictory time: %s", value)
		}
	}
	if _, _, ok := eventMoment(eventProperty{zone: "Europe/Madrid", value: "20271031T071500"}, time.UTC); !ok {
		t.Fatal("valid local event rejected")
	}
}

func TestBookingTripItDraftUpgradeAndReplay(t *testing.T) {
	q := bookingTestRequest(t)
	// Older versions kept separate import drafts for the arrival and departure.
	calendar := "BEGIN:VCALENDAR\r\n"
	for _, p := range []struct{ id, date string }{{"in", "20270206"}, {"out", "20270209"}} {
		uid := p.id + "@tripit.com"
		raw := "BEGIN:VEVENT\r\nUID:" + uid + "\r\nSUMMARY:Check-" + p.id + ": Casa Sol\r\nDTSTART:" + p.date + "T100000Z\r\nDESCRIPTION:http://www.tripit.com/trip/show?id=42\\n[Lodging] Conf #Prueba-123\r\nEND:VEVENT"
		q.Exec("INSERT INTO pasted_sources(id,trip,member,sha,original,url) VALUES(?,?,?,?,?,'')", p.id, q.Trip, q.Member["id"], digest("ics\x00"+uid), raw)
		q.Exec("INSERT INTO migration_fields(source,format,label,fields,fingerprint) VALUES(?,'ics','Hotel','{}',?)", p.id, digest(raw))
		calendar += raw + "\r\n"
	}
	for i := 0; i < 2; i++ {
		receipt := q.reviewFile(M{"format": "ics", "text": calendar + "END:VCALENDAR"})
		if len(receipt) != 1 || receipt[0]["id"] != "in" || receipt[0]["state"] == "changed" {
			t.Fatalf("unexpected review on attempt %d: %#v", i, receipt)
		}
		draft := q.pasteView(q.pastedDraft("out"))
		if draft["id"] != "in" || obj(draft["fields"])["checkOutDate"] != "2027-02-09" {
			t.Fatalf("lost legacy link or checkout: %#v", draft)
		}
	}
	bookingPerson(q, "sam")
	bookingProblem(t, 404, func() { q.pastedDraft("out") })
}

func TestBookingDocumentQueueCancellation(t *testing.T) {
	release := waitForDocument(context.Background(), 429)
	defer release()
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	bookingProblem(t, 422, func() { waitForDocument(ctx, 429) })
	bookingProblem(t, 503, func() { waitForDocument(ctx, 503) })
	if len(documentQueue) != 1 || len(documentWorker) != 1 {
		t.Fatal("aborted conversion leaked a queue slot")
	}
}
