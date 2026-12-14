package mcpsdk

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"maps"
	"os"
	"reflect"
	"slices"
	"testing"
)

func (a agent) submit(data M) M {
	a.t.Helper()
	first := a.call("add_booking", data)
	second := a.call("add_booking", data)
	if first["status"] != "created" || !reflect.DeepEqual(first, second) {
		a.t.Fatalf("request %v not idempotent: %v", data["requestId"], first["status"])
	}
	return first
}

func (a agent) itinerary() []any {
	a.t.Helper()
	r := a.call("get_itinerary", M{})
	encoded, err := json.Marshal(r)
	if err != nil || bytes.Contains(encoded, []byte("PRIVADO")) || bytes.Contains(encoded, []byte(`"private"`)) {
		a.t.Fatal("itinerary leaked private fields")
	}
	return r["bookings"].([]any)
}

func (a agent) booking(id any) M {
	a.t.Helper()
	for _, item := range a.itinerary() {
		if item.(M)["id"] == id {
			return item.(M)
		}
	}
	a.t.Fatal("missing booking")
	return nil
}

func TestOfficialSDKReview(t *testing.T) {
	l := server(t)
	alex, sam := l.login(t), l.login(t)
	path := "/api/trips/" + alex.api("/api/demo", M{})["id"].(string)
	sam.api("/api/join", alex.api(path+"/invite", M{"member": "sam"}))
	author := l.manual(t, alex, path, "read", "contribute")
	reviewer := l.manual(t, sam, path, "read", "review")
	tools := author.tools()
	if tools["add_booking"] == nil || tools["import_email"] == nil || tools["approve_change"] != nil {
		t.Fatal("wrong contribution role")
	}

	pair := []string{"alex", "sam"}
	flight := M{"requestId": "flight", "kind": "flight", "date": "2027-02-06", "from": "Manila", "to": "Coron", "depart": "12:00", "flightNumber": "SIM301", "departureTerminal": "Norte", "arrivalTerminal": "Sur", "baggageAllowance": "BULTO-PRIVADO", "travelers": pair}
	dinner := M{"requestId": "table", "kind": "restaurant", "date": "2027-02-08", "location": "Casa Lila", "depart": "19:30", "arrive": "21:00", "partySize": 4, "address": "PRIVADO", "travelers": pair}
	rental := M{"requestId": "car", "kind": "car", "date": "2027-02-08", "depart": "09:30", "arrive": "16:30", "arriveDate": "2027-02-10", "from": "Centro", "to": "Puerto", "returnInstructions": "PRIVADO", "travelers": pair}
	for _, step := range []struct{ booking, patch, want M }{
		{flight, M{"time": "13:00"}, M{"depart": "13:00", "departureTerminal": "Norte", "arrivalTerminal": "Sur"}},
		{dinner, M{"time": "19:30", "arrive": "21:30"}, M{"location": "Casa Lila", "arrive": "21:30"}},
		{rental, M{"time": "09:30", "arrive": "17:00"}, M{"to": "Puerto", "arrive": "17:00"}},
	} {
		id := author.submit(step.booking)["id"]
		patch := step.patch
		patch["booking"], patch["reason"], patch["requestId"] = id, "Horario revisado", "change-"+step.booking["requestId"].(string)
		change := author.call("propose_time", patch)["id"]
		items := reviewer.call("get_changes", M{})["changes"].([]any)
		if !slices.ContainsFunc(items, func(x any) bool { return x.(M)["id"] == change }) {
			t.Fatal("missing change")
		}
		reviewer.call("approve_change", M{"change": change})
		item := author.booking(id)
		if item["kind"] != step.booking["kind"] || item["revision"] != float64(1) {
			t.Fatal("wrong kind or revision")
		}
		for key, value := range step.want {
			if item[key] != value {
				t.Fatalf("change not applied: %s", key)
			}
		}
	}
	train := M{"requestId": "train", "kind": "train", "date": "2027-02-08", "from": "Norte", "to": "Puerto", "depart": "16:15", "trainNumber": "R82", "platform": "3", "seat": "PRIVADO", "travelers": []string{"alex"}}
	rail := reviewer.booking(author.submit(train)["id"])
	if rail["trainNumber"] != "R82" || rail["platform"] != "3" {
		t.Fatal("train fields lost")
	}
	count := len(reviewer.itinerary())

	cruise := M{"kind": "cruise", "date": "2027-02-08", "from": "Cebú", "to": "Coron", "depart": "17:30", "arrive": "08:00", "arriveDate": "2027-02-09", "ship": "Aurora", "travelers": []string{"sam"}}
	next := maps.Clone(cruise)
	next["date"], next["arriveDate"], next["from"], next["to"] = "2027-02-09", "2027-02-10", "Coron", "Manila"
	cruise["requestId"], cruise["cabin"], cruise["additionalLegs"] = "cruise", "PRIVADO", []M{next}
	saved := author.submit(cruise)
	first := reviewer.booking(saved["id"])
	if len(reviewer.itinerary()) != count+2 || first["ship"] != "Aurora" || first["portCall"].(M)["next"] != saved["legIds"].([]any)[1] {
		t.Fatal("cruise leg mismatch")
	}

	transfer := maps.Clone(flight)
	additional := M{"kind": "train", "date": "2027-02-07", "depart": "09:30", "from": "Norte", "to": "Sur", "travelers": []string{"sam"}, "seat": "PRIVADO"}
	transfer["requestId"] = "group"
	transfer["additionalLegs"] = []M{additional, {"date": "incorrecta", "kind": "train", "travelers": pair}}
	author.reject("add_booking", transfer)
	if len(reviewer.itinerary()) != count+2 {
		t.Fatal("partial insert after invalid leg")
	}
	transfer["additionalLegs"] = []M{additional}
	group := author.submit(transfer)
	if len(reviewer.itinerary()) != count+4 {
		t.Fatal("lost or duplicated group")
	}
	for i, id := range group["legIds"].([]any) {
		leg := reviewer.booking(id)
		if leg["multiLeg"].(M)["id"] != group["id"] || !reflect.DeepEqual(leg["travelers"], [][]any{{"alex", "sam"}, {"sam"}}[i]) {
			t.Fatal("group or traveler mismatch")
		}
	}
	checkEmail(t, author, reviewer, alex, sam, path)
}

func checkEmail(t *testing.T, author, reviewer agent, alex, sam browser, path string) {
	t.Helper()
	pdf, err := os.ReadFile("../../fixtures/billete-ferry.pdf")
	if err != nil {
		t.Fatal(err)
	}
	encode := func(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }
	const sender = "billetes@example.invalid"
	raw := fmt.Sprintf("From: %s\r\nSubject: Bono personal\r\nMIME-Version: 1.0\r\nContent-Type: multipart/mixed; boundary=b\r\n\r\n--b\r\nContent-Type: text/plain\r\n\r\nPresente este bono en el muelle.\r\n--b\r\nContent-Type: application/pdf\r\nContent-Disposition: attachment; filename=bono.pdf\r\nContent-Transfer-Encoding: base64\r\n\r\n%s\r\n--b--\r\n", sender, base64.StdEncoding.EncodeToString(pdf))
	args := M{"requestId": "ferry", "eml": encode(raw)}
	reviewer.reject("import_email", args)
	author.reject("import_email", M{"requestId": "ferry", "eml": "invalido!"})
	result := author.call("import_email", args)
	if len(result) != 2 || result["status"] != "received" || !reflect.DeepEqual(result, author.call("import_email", args)) {
		t.Fatal("invalid receipt or lost idempotency")
	}
	args["eml"] = encode("Received: by reparto.example.invalid\r\n" + raw)
	author.reject("import_email", args)
	receipt := alex.api(path+"/mail/import", M{"file": args["eml"]})
	if receipt["id"] != result["id"] || receipt["verified"] != float64(0) || len(alex.api(path+"/mail", nil)["receipts"].([]any)) != 1 {
		t.Fatal("redelivery changed receipt")
	}
	file := path + "/mail/" + result["id"].(string) + "/files/0"
	if data, err := alex.request(t.Context(), file, nil, 200); err != nil || !bytes.Equal(data, pdf) {
		t.Fatal("missing PDF")
	}
	if _, err := sam.request(t.Context(), file, nil, 404); err != nil {
		t.Fatal(err)
	}

	alex.api(path+"/mail-rule/flight-a", M{"sender": sender})
	notice := "From: " + sender + "\r\nSubject: Reprogramación confirmada\r\nContent-Type: text/plain; charset=utf-8\r\n\r\nLocalizador: FICT-A7\r\nFecha: 2027-02-06\r\nVuelo anterior: TPF204\r\nSalida anterior: 15:40\r\nNueva salida: 13:00\r\nNuevo vuelo: TPF202\r\nCierre de equipaje: 12:15"
	received := author.call("import_email", M{"requestId": "change", "eml": encode(notice)})
	pending := alex.api(path+"/mail/"+received["id"].(string), nil)
	if pending["state"] != "proposal" || pending["verified"] != float64(0) || author.booking("flight-a")["depart"] != "15:40" {
		t.Fatal("unverified email modified a booking")
	}
}

func TestOfficialSDKAccount(t *testing.T) {
	l := server(t)
	alex, sam := l.login(t), l.login(t)
	trip := alex.api("/api/demo", M{})["id"]
	other := sam.api("/api/trips", M{"title": "Viaje de Sam", "name": "Sam", "date": "2027-03-01", "timezone": "UTC"})["id"]
	a := l.manual(t, alex, "/api", "read", "contribute", "manage", "delete")
	tools := a.tools()
	if !tools["list_trips"].Annotations.ReadOnlyHint || !*tools["delete_trip"].Annotations.DestructiveHint || tools["approve_change"] != nil || tools["add_booking"] == nil {
		t.Fatal("wrong account tools")
	}
	if !slices.Contains(tools["get_itinerary"].InputSchema.(M)["required"].([]any), "trip") {
		t.Fatal("missing trip argument")
	}
	checkTrips := func(want int) {
		items := a.call("list_trips", M{})["trips"].([]any)
		if len(items) != want || !slices.ContainsFunc(items, func(v any) bool { return v.(M)["id"] == trip }) {
			t.Fatal("wrong trip list")
		}
	}
	checkTrips(1)
	data := M{"requestId": "sdk-viaje", "title": "Oporto", "date": "2027-07-01", "timezone": "Europe/Lisbon"}
	a.reject("create_trip", data)
	data["name"] = "Alex"
	created := a.call("create_trip", data)
	if !reflect.DeepEqual(created, a.call("create_trip", data)) {
		t.Fatal("duplicate creation")
	}
	id := created["id"]
	checkTrips(2)
	title := "Oporto y Braga"
	edited := a.call("update_trip", M{"trip": id, "title": title})
	if edited["id"] != id || edited["title"] != title {
		t.Fatal("failed to edit trip")
	}
	a.reject("approve_change", M{"trip": trip, "change": "x"})
	a.reject("get_itinerary", M{})
	a.reject("get_itinerary", M{"trip": other})
	summary := a.call("delete_trip", M{"trip": id})
	if summary["status"] != "confirmation_required" || summary["title"] != title {
		t.Fatal("invalid deletion summary")
	}
	a.reject("delete_trip", M{"trip": id, "confirmation": "0.x"})
	deleted := a.call("delete_trip", M{"trip": id, "confirmation": summary["confirmation"]})
	if deleted["id"] != id || deleted["status"] != "deleted" {
		t.Fatal("delete failed")
	}
	checkTrips(1)
	sam.api("/api/trips/"+other.(string), nil)
}
