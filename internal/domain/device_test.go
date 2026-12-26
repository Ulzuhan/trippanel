package domain

import (
	"net/http/httptest"
	"strings"
	"testing"
)

func TestDevicePlaceCatalog(t *testing.T) {
	for _, test := range []struct{ kind, name, want string }{
		{"flight", "Osaka", ""},
		{"flight", "London", ""},
		{"flight", "Bangkok, TH", ""},
		{"flight", "KIX", "Kansai International Airport"},
		{"flight", "Osaka (ITM)", "Osaka Itami International Airport"},
		{"flight", "Seoul (ICN)", "Incheon International Airport"},
		{"flight", "KIX, US", ""},
		{"flight", "KIX, JP", "Kansai International Airport"},
		{"flight", "Aeropuerto de Osaka", ""},
		{"ferry", "Puerto de Barcelona", "Barcelona"},
	} {
		got := str(suggestedPlace(test.kind, test.name)["suggested"])
		if got != test.want {
			t.Errorf("%s/%q: got %q, want %q", test.kind, test.name, got, test.want)
		}
	}
}

func TestDeviceScopeAndPlaceFreshness(t *testing.T) {
	q := bookingTestRequest(t)
	q.App.Auth = &Auth{Binding: "local"}
	q.R = httptest.NewRequest("GET", "/api/session?device=1", nil)
	actor := q.SessionInfo()
	scope := str(actor["deviceProfile"])
	state := func() M { return obj(q.TripView()["offlineCopy"]) }
	before := state()
	owner := str(before["owner"])
	if len(scope) != 64 || len(owner) != 64 || owner == scope || len(obj(actor["deviceTrips"])) != 1 || !bookingHas(obj(actor["deviceTrips"]), owner) {
		t.Fatal("missing or invalid device binding")
	}
	for _, v := range []string{q.Trip, q.Session, "alex", "FICT-", "@", "/documents/"} {
		if strings.Contains(jsonText(actor), v) {
			t.Fatal("session response exposed trip data")
		}
	}
	if state()["version"] != before["version"] {
		t.Fatal("unstable copy version")
	}
	points := func() M { return obj(obj(obj(q.TripView()["places"])["flight-a"])["from"]) }
	slot := points()
	edit := M{"slot": "from", "version": num(slot["version"]), "revision": 0, "lat": 0.0, "lon": -179.75}
	q.savePlace("flight-a", edit)
	edited := state()
	if edited["version"] == before["version"] || edited["owner"] != owner {
		t.Fatal("moving a point must update the copy version only")
	}
	q.savePlace("flight-a", edit)
	if state()["version"] != edited["version"] {
		t.Fatal("a retry moved the point again")
	}
	edit["lat"] = 30.0
	bookingProblem(t, 409, func() { q.savePlace("flight-a", edit) })
	edit["version"] = num(points()["version"])
	edit["revision"] = 1
	bookingProblem(t, 409, func() { q.savePlace("flight-a", edit) })
	if state()["version"] != edited["version"] {
		t.Fatal("stale update modified an itinerary")
	}
	delete(edit, "revision") // previous clients still send only the pin revision
	edit["lat"], edit["lon"] = nil, nil
	q.savePlace("flight-a", edit)
	if points()["lat"] != nil || points()["lon"] != nil || num(points()["version"]) < 2 {
		t.Fatal("cleared a pin but the suggested place returned")
	}
	bookingPerson(q, "sam")
	other := q.SessionInfo()
	if other["deviceProfile"] == scope || bookingHas(obj(other["deviceTrips"]), owner) || state()["owner"] == owner {
		t.Fatal("another traveller received the same binding")
	}
	bookingPerson(q, "alex")
	q.notifyDocumentAccess([]string{"alex"}, nil)
	if num(obj(q.SessionInfo()["deviceTrips"])[owner]) <= num(obj(actor["deviceTrips"])[owner]) {
		t.Fatal("access edit did not invalidate device grants")
	}
	if q.SessionInfo()["deviceProfile"] != scope {
		t.Fatal("identity changed on a document edit")
	}
	q.Exec("UPDATE members SET session=NULL WHERE trip=? AND id='alex'", q.Trip)
	if bookingHas(obj(q.SessionInfo()["deviceTrips"]), owner) {
		t.Fatal("withdrawn trip still eligible")
	}
	q.Session = ""
	if s := q.SessionInfo(); s["deviceProfile"] != nil || s["deviceTrips"] != nil {
		t.Fatal("anonymous viewer received device binding")
	}
}
