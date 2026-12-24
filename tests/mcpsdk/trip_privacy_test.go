package mcpsdk

import (
	"bytes"
	"encoding/json"
	"testing"
)

// Private booking, check-in and direction links belong to the author and
// assigned travellers. A link to the original message is author-only. Neither
// class of link belongs in an assistant's itinerary or the shared schedule.
func TestOfficialSDKTripLinks(t *testing.T) {
	lab := server(t)
	owner, passenger, reader := lab.login(t), lab.login(t), lab.login(t)
	path := "/api/trips/" + owner.api("/api/demo", M{})["id"].(string)
	passenger.api("/api/join", owner.api(path+"/invite", M{"member": "sam"}))
	reader.api("/api/join", owner.api(path+"/invite", M{"member": "noa"}))
	writer := lab.manual(t, owner, path, "read", "contribute")
	readOnly := lab.manual(t, reader, path, "read")
	booking := M{
		"requestId": "private-links",
		"kind":      "flight", "from": "Cebú", "to": "Manila", "date": "2027-02-14", "depart": "08:20",
		"flightNumber": "SIM119", "travelers": []string{"alex", "sam"}, "locator": "PRIVADO-CODE",
		"url": "https://example.invalid/PRIVADO-BOOKING",
		"links": []M{
			{"kind": "checkin", "url": "https://example.invalid/PRIVADO-CHECKIN"},
			{"kind": "directions", "url": "https://example.invalid/PRIVADO-GATE"},
			{"kind": "source", "url": "https://example.invalid/PRIVADO-MAIL"},
		},
	}
	result := writer.submit(booking)
	if readOnly.booking(result["id"])["depart"] != "08:20" || writer.booking(result["id"])["depart"] != "08:20" {
		t.Fatal("confirmed time missing")
	}
	data, err := json.Marshal(result)
	if err != nil || bytes.Contains(data, []byte("PRIVADO")) {
		t.Fatal("private add_booking response")
	}
	readOnly.reject("add_booking", booking)
	share := "/s/" + owner.api(path+"/share", M{})["share"].(string)
	for _, test := range []struct {
		who             browser
		route           string
		canView, author bool
	}{
		{owner, path, true, true}, {passenger, path, true, false}, {reader, path, false, false},
		{reader, share, false, false}, {reader, share + "/calendar.ics", false, false},
	} {
		raw, err := test.who.request(t.Context(), test.route, nil, 200)
		if err != nil {
			t.Fatal(err)
		}
		for _, field := range []string{"BOOKING", "CHECKIN", "GATE", "MAIL", "CODE"} {
			want := test.canView && (field != "MAIL" || test.author)
			if bytes.Contains(raw, []byte("PRIVADO-"+field)) != want {
				t.Fatalf("unexpected visibility of %s", field)
			}
		}
	}
}
