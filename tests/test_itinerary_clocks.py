"""Reservas sin hora, plazos del día anterior y sus distintos consumidores."""

from datetime import datetime
import json
import unittest

import booking_changes
import capture
import i18n
import itinerary
import migration
import notifications
import planning
import server
import store


class ItineraryClocks(unittest.TestCase):
    def setUp(self):
        self.db = store.connect(":memory:")
        self.addCleanup(self.db.close)
        store.initialize(self.db)
        self.db.execute("INSERT INTO sessions VALUES('s')")
        self.zone = "Europe/Madrid"
        self.trip = store.create_trip(self.db, "s", {
            "title": "Viaje de prueba", "name": "Sam", "date": "2027-02-06", "timezone": self.zone,
        })
        self.member = store.get_member(self.db, self.trip, "s")
        self.me = self.member["id"]
        self.flight = {"kind": "flight", "flightNumber": "TP123", "from": "Madrid", "to": "Roma",
                       "date": "2027-02-07", "depart": "00:15", "bagDropCloses": "23:25",
                       "bagDropDate": "2027-02-06", "travelers": [self.me]}

    def book(self, data):
        return store.new_booking(self.db, self.trip, self.member, data)

    def view(self):
        return store.trip_view(self.db, self.trip, self.member)

    def propose(self, data):
        cid = store.propose(self.db, self.trip, self.member, {**data, "reason": "Confirmación del operador"})
        store.approve(self.db, self.trip, self.member, cid)
        return self.view()["bookings"][0]

    def test_unknown_stay_checkin_is_not_midnight_and_can_be_confirmed_or_cleared(self):
        bid = self.book({"kind": "stay", "location": "Casa", "date": "2027-02-06",
                         "checkOutDate": "2027-02-09", "travelers": [self.me]})
        view = self.view()
        stay, = view["bookings"]
        self.assertEqual(stay["checkIn"], "")
        self.assertEqual(store.booking_instants([stay], self.me, self.zone)[bid], {})
        self.assertEqual(list(notifications.reminders(stay, self.zone)), [])
        self.assertIn("Hora pendiente · Casa", "".join(server.iter_itinerary_html(view)))
        self.assertIn("Hora pendiente", itinerary.print_html(view, "mine", False, []))
        calendar = server.calendar(view).decode()
        self.assertIn("DTSTART;VALUE=DATE:20270206", calendar)
        self.assertIn("DTEND;VALUE=DATE:20270209", calendar)
        self.assertNotIn("DTSTART:", calendar)
        other = store.create_trip(self.db, "s", {
            "title": "Copia", "name": "Sam", "date": "2027-02-06", "timezone": "Asia/Manila",
        })
        member = store.get_member(self.db, other, "s")
        entry, = migration.review_file(self.db, other, member, {"format": "ics", "text": calendar})["entries"]
        row = capture.pasted_draft(self.db, other, member, entry["id"])
        draft = migration.review_draft(self.db, other, row)["fields"]
        self.assertEqual(draft["location"], "Casa")
        self.assertFalse(draft.get("checkIn"))
        self.assertEqual(draft["checkOutDate"], "2027-02-09")
        midnight = self.propose({"booking": bid, "time": "00:00"})
        self.assertEqual(midnight["checkIn"], "00:00")
        self.assertIn(b"DTSTART:20270205T230000Z", server.calendar(self.view()))
        self.assertTrue(list(notifications.reminders(midnight, self.zone)))
        pending = self.propose({"booking": bid, "time": ""})
        self.assertEqual(list(notifications.reminders(pending, self.zone)), [])
        self.assertEqual(pending["revision"], 2)

    def test_cutoff_and_negative_transfer_use_earlier_date_in_all_views(self):
        self.book({"kind": "ferry", "date": "2027-02-06", "depart": "21:00", "arrive": "23:40",
                   "from": "A", "to": "B", "travelers": [self.me]})
        bid = self.book(self.flight)
        view = self.view()
        flight = view["bookings"][1]
        self.assertNotIn("previousDayBagDrop", flight)
        expected = int(datetime.fromisoformat("2027-02-06T22:25+00:00").timestamp())
        self.assertEqual(store.booking_instants([flight], self.me, self.zone)[bid]["bagDropCloses"], expected)
        reminder, = notifications.reminders(flight, self.zone)
        self.assertEqual(reminder[1], expected)
        self.assertIn("23:25 del 2027-02-06", reminder[2])
        link, = planning.connections(self.db, view, self.member)
        self.assertEqual((link["day"], link["gross"]), ("2027-02-06", -15))
        self.assertIn("Llegas 15 min después del cierre", link["impact"])
        self.assertIn("15 min after bag drop", i18n.server_texts("en", link)["impact"])
        html = "".join(server.iter_itinerary_html(view, connections=[link]))
        self.assertIn("Cierre de equipaje 2027-02-06 23:25", html)
        self.assertIn(link["impact"], html)
        pdf = itinerary.print_html(view, "mine", False, [link])
        self.assertIn("Cierre de equipaje 06/02/2027 · 23:25", pdf)
        self.assertIn(link["impact"], pdf)
        calendar = server.calendar(view).decode().replace("\r\n ", "")
        self.assertIn("Fin de facturación: 2027-02-06 23:25+01:00", calendar)
        self.assertNotIn("previousDayBagDrop", calendar)
        self.assertNotIn("Revisa tus alternativas", calendar)

    def test_previous_day_survives_time_conversion_and_requires_unambiguous_time(self):
        def convert(data):
            return store.convert_ticket_times(self.db, self.trip, data)
        data = {"date": "2027-02-07", "depart": "07:15", "departureTimezone": "Asia/Manila",
                "bagDropCloses": "06:25"}
        preview = convert(data)
        self.assertEqual((preview["date"], preview["depart"]), ("2027-02-07", "00:15"))
        self.assertEqual((preview["bagDropDate"], preview["bagDropCloses"]), ("2027-02-06", "23:25"))
        previous = convert({**self.flight, "departureTimezone": self.zone})
        self.assertEqual(previous["bagDropDate"], "2027-02-06")
        for case in (
            {"bagDropDate": "2027-02-05"}, {"bagDropDate": "2027-02-08"},
            {"bagDropDate": "2027-02-07"}, {"bagDropCloses": ""},
            {"date": "2027-03-29", "bagDropDate": "2027-03-28", "bagDropCloses": "02:10"},
            {"date": "2027-11-01", "bagDropDate": "2027-10-31", "bagDropCloses": "02:10"},
        ):
            with self.subTest(case=case):
                with self.assertRaises(store.Problem):
                    self.book({**self.flight, **case})
                with self.assertRaises(store.Problem):
                    convert({**self.flight, "departureTimezone": self.zone, **case})
        self.assertEqual(self.view()["bookings"], [])

    def test_offline_deadline_uses_atomic_date_and_clock_and_original_retries(self):
        bid = self.book(self.flight)
        before = self.view()["bookings"][0]
        raw = json.loads(store.booking_row(self.db, self.trip, bid)["data"])
        self.assertFalse(raw["bagDropCloses"])  # v0.8 must never notify a day too late.
        self.assertEqual(booking_changes.snapshot(before)["bagDrop"], ["2027-02-06", "23:25"])
        patch = {"format": "trippanel-schedule-v1", "trip": self.trip, "member": self.me, "booking": bid,
                 "version": 0, "base": {"bagDrop": ["2027-02-06", "23:25"]},
                 "edits": {"bagDrop": ["", "00:05"]}, "reason": "Cambio de mostrador"}
        args = {"patch": patch, "reviewVersion": 0}
        submit = booking_changes.reconcile(self.db, self.trip, self.member, args, submit=True)
        self.assertEqual(self.view()["bookings"][0], before)
        store.approve(self.db, self.trip, self.member, submit["proposal"])
        applied = self.view()["bookings"][0]
        self.assertEqual((applied["bagDropDate"], applied["bagDropCloses"]), ("", "00:05"))
        self.assertEqual(booking_changes.reconcile(self.db, self.trip, self.member, args, submit=True)["status"], "applied")
        new = self.propose({"booking": bid, "time": "00:15", "bagDropDate": "2027-02-06", "bagDropCloses": "23:40"})
        self.assertEqual((new["bagDropDate"], new["bagDropCloses"]), ("2027-02-06", "23:40"))
        later = self.propose({"booking": bid, "time": "00:15", "bagDropCloses": "23:50"})
        self.assertEqual((later["bagDropDate"], later["bagDropCloses"]), ("2027-02-06", "23:50"))
        removed = self.propose({"booking": bid, "time": "00:15", "bagDropCloses": ""})
        self.assertFalse(removed.get("bagDropDate"))
        self.assertEqual(removed["bagDropCloses"], "")

    def test_previous_offline_file_keeps_its_proposal_after_upgrade(self):
        bid = self.book({**self.flight, "bagDropDate": "", "bagDropCloses": "00:02"})
        patch = {"format": "trippanel-schedule-v1", "trip": self.trip, "member": self.me, "booking": bid,
                 "version": 0, "base": {"bagDrop": "00:02"}, "edits": {"bagDrop": "00:05"}, "reason": "Cambio"}
        legacy_id = "offline-" + store.digest(json.dumps(patch, sort_keys=True, separators=(",", ":"))) + "-0"
        args = {"patch": patch, "reviewVersion": 0}
        result = booking_changes.reconcile(self.db, self.trip, self.member, args, submit=True)
        self.assertEqual(result, {"proposal": legacy_id, "status": "pending"})
        store.approve(self.db, self.trip, self.member, result["proposal"])
        patch.update(base={"bagDrop": ["", "00:02"]}, edits={"bagDrop": ["", "00:05"]})
        result = booking_changes.reconcile(self.db, self.trip, self.member, args, submit=True)
        self.assertEqual(result, {"proposal": legacy_id, "status": "applied"})

    def test_unambiguous_deadline_in_a_reschedule_notice(self):
        original = "Vuelo TP123\nCierre de equipaje: 2027-02-06 23:25\nSalida: 2027-02-07 00:15"
        fields = capture.suggest(original)
        self.assertEqual((fields["date"], fields["bagDropDate"], fields["bagDropCloses"]),
                         ("2027-02-07", "2027-02-06", "23:25"))
        self.assertNotIn("date", capture.suggest(original.split("Salida:")[0]))
        body = "New departure: 00:30\nBag drop closes: 2027-02-06 23:45"
        kind, patch = store.classify_notice(self.db, self.trip, self.flight, "Confirmed reschedule", body)
        self.assertEqual(kind, "proposal")
        self.assertEqual((patch["bagDropDate"], patch["bagDropCloses"]), ("2027-02-06", "23:45"))
        for value in ("", "2027-02-08 ", "2027-02-05 "):
            state, _ = store.classify_notice(self.db, self.trip, self.flight, "Confirmed reschedule",
                                             body.replace("2027-02-06 ", value))
            self.assertEqual(state, "conflict")

    def test_route_to_earlier_deadline_uses_departure_coordinates(self):
        bid = self.book(self.flight)
        self.db.execute("INSERT INTO booking_places VALUES(?,?,?,40,-3,1)", (self.trip, bid, "from"))
        idea = "parada-de-prueba"
        planning.save_idea(self.db, self.trip, self.member, idea, {
            "name": "Parada", "day": "2027-02-06", "note": "", "shared": False, "lat": 41, "lon": -3, "version": 0,
        })
        route = {"day": "2027-02-06", "stops": [
            {"key": "idea/" + idea, "lat": 41, "lon": -3},
            {"key": bid + "/bagDrop", "lat": 40, "lon": -3, "revision": 0},
        ]}
        self.assertEqual(planning.route_points(self.db, self.trip, self.member, route)[1], {"lat": 40, "lon": -3})
        route["stops"][1]["key"] = bid + "/from"
        with self.assertRaises(store.Problem):
            planning.route_points(self.db, self.trip, self.member, route)

    def test_proposed_margin_uses_elapsed_time_through_the_clock_change(self):
        bid = self.book({**self.flight, "date": "2027-03-28", "depart": "04:00",
                         "bagDropDate": "", "bagDropCloses": "01:30"})
        proposal = store.propose(self.db, self.trip, self.member, {
            "booking": bid, "time": "04:00", "bagDropCloses": "03:30", "reason": "Horario de verano",
        })
        view = self.view()
        original = store.booking_instants(view["bookings"], self.me, self.zone)[bid]
        proposed = store.proposal_instants(view)[proposal]
        self.assertEqual(proposed["bagDropCloses"] - original["bagDropCloses"], 3600)
        self.assertEqual(store.proposal_instants({**view, "me": "other"}), {})
        store.approve(self.db, self.trip, self.member, proposal)
        self.assertEqual(store.proposal_instants(self.view()), {})

    def test_connection_impact_separates_unknown_from_risk_and_confirmed_overlap(self):
        self.assertEqual(planning.connection_impact(25, None, None, False), "")
        self.assertEqual(planning.connection_impact(25, 5, 20, False), "")
        self.assertIn("podría", planning.connection_impact(25, 20, 35, False))
        self.assertIn("más rápido", planning.connection_impact(10, 20, 35, False))
        self.assertIn("Sin margen", planning.connection_impact(0, None, None, True))
        self.assertIn("después de la salida", planning.connection_impact(-10, None, None, False))
