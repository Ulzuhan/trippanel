"""Idioma de la interfaz: elección en el servidor, diccionarios y cobertura de traducciones."""

import ast
import html
import http.client
import importlib.util
import inspect
import json
import re
import sys
import tempfile
import threading
import unittest
from contextlib import closing
from datetime import datetime, timezone
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import capture
import checklist
import i18n
import idea_changes
import identity
import migration
import notes
import notifications
import server
import store

ROOT = Path(__file__).resolve().parent.parent
WEB = ROOT / "web"
INDEX = (WEB / "index.html").read_bytes()
MARKS = re.compile(r"\{(\w+)\}")
JS_STRING = r'"((?:[^"\\\n]|\\.)*)"'
# Hasta que todo esté traducido (fase 6 del plan), la cobertura solo informa.
STRICT = False


def english_words():
    text = (WEB / "i18n-en.js").read_text(encoding="utf-8")
    match = re.search(r"const TripPanelEnglish = (\{.*?\n\});", text, re.S)
    assert match, "web/i18n-en.js debe definir const TripPanelEnglish = {…};"
    return json.loads(match.group(1))


def js_literal(raw):
    return json.loads('"' + raw.replace("\\'", "'") + '"')


def web_keys():
    """Textos de tr("…") y trn(n, "…", "…") en los scripts de la interfaz."""
    keys = set()
    for path in sorted(WEB.glob("*.js")):
        if path.name.startswith("i18n"):
            continue
        source = path.read_text(encoding="utf-8")
        keys.update(js_literal(m) for m in re.findall(r"\btr\(\s*" + JS_STRING, source))
        for one, many in re.findall(r"\btrn\([^,()]+,\s*" + JS_STRING + r"\s*,\s*" + JS_STRING, source):
            keys.update((js_literal(one), js_literal(many)))
    return keys


def assigned(scope):
    """Nombres a los que una función (o el módulo) asigna valores, sin entrar en funciones anidadas."""
    names, pending = {}, list(ast.iter_child_nodes(scope))
    while pending:
        node = pending.pop()
        if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef, ast.Lambda)):
            continue
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            names.setdefault(node.targets[0].id, []).append(node.value)
        pending.extend(ast.iter_child_nodes(node))
    return names


class ServerMessages(ast.NodeVisitor):
    """Mensajes de store.Problem, i18n.tr, i18n.mark e i18n.t de un módulo.

    Un nombre cuenta como literal si su función, o si no el módulo, le asigna un único texto.
    """

    def __init__(self, path):
        self.path, self.keys, self.dynamic = path, set(), []
        tree = ast.parse(path.read_text(encoding="utf-8"))
        self.scopes = [assigned(tree)]
        self.visit(tree)

    def visit_FunctionDef(self, node):
        self.scopes.append(assigned(node))
        self.generic_visit(node)
        self.scopes.pop()

    visit_AsyncFunctionDef = visit_FunctionDef

    def visit_Call(self, node):
        func = node.func
        name = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", "")
        owner = getattr(func.value, "id", "") if isinstance(func, ast.Attribute) else ""
        position = 1 if name == "Problem" or (name == "tr" and owner == "i18n") else 0 if (name, owner) in (("mark", "i18n"), ("t", "i18n")) else None
        if position is not None:
            message = node.args[position] if len(node.args) > position else None
            if isinstance(message, ast.Name):
                values = next((scope[message.id] for scope in reversed(self.scopes) if message.id in scope), [])
                message = values[0] if len(values) == 1 else message
            if isinstance(message, ast.Constant) and isinstance(message.value, str):
                self.keys.add(message.value)
            else:
                self.dynamic.append(f"{self.path.name}:{node.lineno}")
        self.generic_visit(node)


def server_keys():
    """Mensajes del servidor con traducción; aparte, los que no son literales."""
    keys, dynamic = set(), []
    for path in sorted(ROOT.glob("*.py")):
        found = ServerMessages(path)
        keys |= found.keys
        dynamic += found.dynamic
    return keys, dynamic


class Language(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temp = tempfile.TemporaryDirectory()
        cls.addClassCleanup(cls.temp.cleanup)
        db_path = Path(cls.temp.name) / "trip.sqlite3"
        with closing(store.connect(db_path)) as db:
            store.initialize(db)
        cls.http = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.http.db_path = db_path
        cls.addClassCleanup(cls.http.server_close)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()
        cls.addClassCleanup(cls.http.shutdown)

    def get(self, path, headers=None):
        with closing(http.client.HTTPConnection("127.0.0.1", self.http.server_port, timeout=8)) as conn:
            conn.request("GET", path, headers=headers or {})
            response = conn.getresponse()
            return response.status, response.getheader("Set-Cookie"), response.read()

    def test_portada_en_espanol_por_defecto_sin_mirar_el_navegador(self):
        for headers in ({}, {"Accept-Language": "en-GB,en;q=0.9"}, {"Cookie": "tp_lang=fr"}):
            status, cookie, body = self.get("/", headers)
            self.assertEqual((status, cookie, body), (200, None, INDEX), headers)
        status, cookie, body = self.get("/?lang=fr")
        self.assertEqual((status, cookie, body), (200, None, INDEX))

    def test_lang_en_deja_la_cookie_y_sirve_el_diccionario(self):
        status, cookie, body = self.get("/?lang=en&viaje=abc")
        self.assertEqual(status, 200)
        self.assertEqual(cookie, "tp_lang=en; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000")
        page = body.decode()
        self.assertIn('<html lang="en">', page)
        self.assertNotIn('<html lang="es">', page)
        self.assertLess(page.index('src="/i18n-en.js"'), page.index('src="/i18n.js"'))
        for text in i18n.PAGE_TEXTS:
            self.assertNotIn(text, page)
            self.assertIn(i18n.EN[text], page)
        status, cookie, body = self.get("/", {"Cookie": "tp_lang=en"})
        self.assertEqual((status, cookie, body.decode()), (200, None, page))
        status, cookie, body = self.get("/?lang=es", {"Cookie": "tp_lang=en"})
        self.assertEqual((status, cookie, body), (200, "tp_lang=es; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000", INDEX))

    def test_lang_solo_se_atiende_en_la_portada(self):
        status, cookie, _ = self.get("/app.js?lang=en")
        self.assertEqual((status, cookie), (200, None))
        status, cookie, _ = self.get("/?lang=en&lang=es")
        self.assertEqual((status, cookie), (200, None))

    def test_scripts_de_idioma_servidos(self):
        for path in ("/i18n.js", "/i18n-en.js"):
            status, _, body = self.get(path)
            self.assertEqual(status, 200, path)
            self.assertEqual(body, (WEB / path[1:]).read_bytes())

    def test_errores_en_el_idioma_elegido(self):
        with patch.dict(i18n.EN, {"Página no disponible.": "Page not available."}):
            status, _, body = self.get("/no-existe", {"Cookie": "tp_lang=en"})
            self.assertEqual((status, json.loads(body)), (404, {"error": "Page not available."}))
            for headers in ({}, {"Accept-Language": "en"}):
                status, _, body = self.get("/no-existe", headers)
                self.assertEqual((status, json.loads(body)), (404, {"error": "Página no disponible."}))

    def test_pagina_de_acceso_en_el_idioma_elegido(self):
        status, _, body = self.get(identity.CALLBACK)
        self.assertEqual(status, 404)
        self.assertEqual(
            body.decode(),
            '<!doctype html><html lang="es"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'
            "<title>Acceso a TripPanel</title><main><h1>Acceso a TripPanel</h1><p>Account no está configurado.</p>"
            '<a href="/">Volver a TripPanel</a></main></html>',
        )
        status, _, body = self.get(identity.CALLBACK, {"Cookie": "tp_lang=en"})
        page = body.decode()
        self.assertEqual(status, 404)
        self.assertIn('<html lang="en">', page)
        for text in ("Acceso a TripPanel", "Account no está configurado.", "Volver a TripPanel"):
            self.assertNotIn(text, page)
            self.assertIn(html.escape(i18n.EN[text], quote=False), page)

    def test_resumen_compartido_y_su_calendario_en_el_idioma_de_quien_los_abre(self):
        with closing(store.connect(self.http.db_path)) as db:
            db.execute("INSERT OR IGNORE INTO sessions VALUES('resumen')")
            trip = store.create_trip(db, "resumen", {"title": "Bohol", "timezone": "Asia/Manila", "date": "2027-02-06", "name": "Ana"})
            db.execute("UPDATE trips SET share='enlace-resumen' WHERE id=?", (trip,))
            db.commit()
        status, cookie, body = self.get("/s/enlace-resumen")
        page = body.decode()
        self.assertEqual((status, cookie), (200, None))
        self.assertIn('<html lang="es">', page)
        self.assertIn('<p><a href="?lang=en" hreflang="en" lang="en">English</a></p><ul>', page)
        self.assertIn("Aún no hay reservas.", page)
        # El enlace guarda la elección, como la portada; la cookie sirve después sin parámetro.
        status, cookie, body = self.get("/s/enlace-resumen?lang=en")
        self.assertEqual(cookie, "tp_lang=en; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000")
        self.assertEqual(self.get("/s/enlace-resumen", {"Cookie": "tp_lang=en"})[2], body)
        page = body.decode()
        self.assertIn('<html lang="en">', page)
        self.assertIn('<p><a href="?lang=es" hreflang="es" lang="es">Español</a></p><ul>', page)
        self.assertIn(i18n.EN["Aún no hay reservas."], page)
        self.assertNotIn("TripPanelEnglish", page)
        # El calendario lo piden apps sin cookie: ?lang=en lo traduce y no deja cookie.
        status, cookie, _ = self.get("/s/enlace-resumen/calendar.ics?lang=en")
        self.assertEqual((status, cookie), (200, None))

    def test_error_interno_en_el_idioma_elegido(self):
        with patch.object(server.Handler, "route", side_effect=RuntimeError("prueba")), patch.object(server, "LOG"):
            status, _, body = self.get("/api/trips", {"Cookie": "tp_lang=en"})
            self.assertEqual((status, json.loads(body)), (500, {"error": "The operation could not be completed."}))
            status, _, body = self.get("/api/trips")
            self.assertEqual((status, json.loads(body)), (500, {"error": "No se pudo completar la operación."}))


class Messages(unittest.TestCase):
    def test_plantillas_de_problem(self):
        exc = store.Problem(403, "Solo quien creó el viaje puede {action}.", action="borrarlo")
        self.assertEqual(str(exc), "Solo quien creó el viaje puede borrarlo.")
        self.assertEqual(i18n.problem("es", exc), "Solo quien creó el viaje puede borrarlo.")
        self.assertEqual(i18n.problem("en", exc), "Solo quien creó el viaje puede borrarlo.")
        words = {"Solo quien creó el viaje puede {action}.": "Only the trip's creator can {action}."}
        with patch.dict(i18n.EN, words):
            self.assertEqual(i18n.problem("en", exc), "Only the trip's creator can borrarlo.")
            with patch.dict(i18n.EN, {"borrarlo": "delete it"}):
                self.assertEqual(i18n.problem("en", exc), "Only the trip's creator can delete it.")
        digits = store.Problem(400, "La moneda seleccionada admite {digits} decimales.", digits=2)
        self.assertEqual(str(digits), "La moneda seleccionada admite 2 decimales.")
        plain = store.Problem(400, "Usa {llaves} tal cual.")
        self.assertEqual((str(plain), plain.values), ("Usa {llaves} tal cual.", {}))

    def test_textos_guardados_en_espanol(self):
        EN = i18n.EN
        self.assertEqual(i18n.text("es", "Margen estimado de 25 a 40 min"), "Margen estimado de 25 a 40 min")
        self.assertEqual(i18n.text("en", "Margen estimado de 25 a 40 min"),
                         EN["Margen estimado de {low} a {high} min"].format(low="25", high="40"))
        self.assertEqual(i18n.text("en", "Margen estimado de 25 min"), EN["Margen estimado de {minutes} min"].format(minutes="25"))
        self.assertEqual(i18n.text("en", "Evento cancelado."), EN["Evento cancelado."])
        self.assertEqual(i18n.text("en", "La moneda seleccionada admite 2 decimales."),
                         EN["La moneda seleccionada admite {digits} decimales."].format(digits="2"))
        for value in ("Escrito por una persona", "", None):
            self.assertEqual(i18n.text("en", value), value)
        self.assertEqual(i18n.label("en", "Fila 3 · Hotel Sol · 2027-02-06"), EN["Fila {n}"].format(n=3) + " · Hotel Sol · 2027-02-06")
        self.assertEqual(i18n.label("en", "Documento PDF"), EN["Documento {format}"].format(format="PDF"))
        self.assertEqual(i18n.label("en", "Correo sin asunto"), EN["Correo sin asunto"])
        self.assertEqual(i18n.label("en", "Reserva del hotel · Fila 3"), "Reserva del hotel · Fila 3")
        payload = {"label": "Evento 1", "note": "Evento cancelado.", "fields": {"bagDropReview": migration.BAG_DROP_REVIEW}}
        self.assertIs(i18n.server_texts("es", payload), payload)
        self.assertEqual(i18n.server_texts("en", payload), {
            "label": EN["Evento {n}"].format(n=1), "note": "Evento cancelado.",
            "fields": {"bagDropReview": EN[migration.BAG_DROP_REVIEW]},
        })

    def test_recibo_de_importacion_en_ingles(self):
        with tempfile.TemporaryDirectory() as folder, closing(store.connect(Path(folder) / "trip.sqlite3")) as db:
            store.initialize(db)
            db.execute("INSERT INTO sessions VALUES('sesion')")
            trip = store.create_trip(db, "sesion", {"title": "Prueba", "timezone": "Europe/Madrid", "date": "2027-02-05", "name": "Ana"})
            db.commit()
            member = store.get_member(db, trip, "sesion")
            table = "tipo,resumen,fecha\nhotel,Hotel Sol,2027-02-06\nhotel,Hotel Luna\n"
            spanish = migration.review_file(db, trip, member, {"format": "csv", "text": table})
            labels = [entry["label"] for entry in spanish["entries"]]
            self.assertEqual(labels, ["Fila 2 · 2027-02-06 · Hotel Sol", "Fila 3"])
            self.assertEqual(spanish["entries"][1]["error"], "La fila tiene un número distinto de columnas.")
            english = i18n.server_texts("en", spanish)["entries"]
            self.assertEqual(english[0]["label"], i18n.EN["Fila {n}"].format(n=2) + " · 2027-02-06 · Hotel Sol")
            self.assertEqual(english[1]["label"], i18n.EN["Fila {n}"].format(n=3))
            self.assertEqual(english[1]["error"], i18n.EN["La fila tiene un número distinto de columnas."])

    @unittest.skipUnless(importlib.util.find_spec("icalendar"), "icalendar no está instalado")
    def test_calendario_de_tripanel_en_ingles_se_reimporta(self):
        # El calendario compartido sale en el idioma de quien lo pide; sus líneas propias
        # (cierre de equipaje, salida del alojamiento) se reconocen en los dos idiomas.
        with tempfile.TemporaryDirectory() as folder, closing(store.connect(Path(folder) / "trip.sqlite3")) as db:
            store.initialize(db)
            db.execute("INSERT INTO sessions VALUES('sesion')")
            trip = store.create_trip(db, "sesion", {"title": "Prueba", "timezone": "Asia/Manila", "date": "2027-02-05", "name": "Ana"})
            db.commit()
            member = store.get_member(db, trip, "sesion")
            for lang in i18n.LANGS:
                bag_drop = i18n.tr(lang, migration.BAG_DROP_LABEL) + "2027-02-06 14:55+08:00"
                checkout = i18n.tr(lang, migration.CHECKOUT_LINE).format(date="2027-02-09")
                text = "\r\n".join((
                    "BEGIN:VCALENDAR", "VERSION:2.0",
                    "BEGIN:VEVENT", f"UID:vuelo-{lang}@trippanel", "DTSTART:20270206T074000Z", "CATEGORIES:FLIGHT",
                    "SUMMARY:PR2680", "DESCRIPTION:" + bag_drop, "END:VEVENT",
                    "BEGIN:VEVENT", f"UID:casa-{lang}@trippanel", "DTSTART;VALUE=DATE:20270206", "CATEGORIES:STAY",
                    "SUMMARY:Casa Sol", "DESCRIPTION:" + checkout, "END:VEVENT",
                    "END:VCALENDAR"))
                entries = migration.review_file(db, trip, member, {"format": "ics", "text": text})["entries"]
                drafts = {}
                for entry in entries:
                    row = capture.pasted_draft(db, trip, member, entry["id"])
                    fields = migration.review_draft(db, trip, row)["fields"]
                    drafts[fields["kind"]] = fields
                self.assertEqual(drafts["flight"].get("bagDropCloses"), "14:55", lang)
                self.assertNotIn("bagDropReview", drafts["flight"], lang)
                self.assertEqual(drafts["stay"].get("checkOutDate"), "2027-02-09", lang)

    def test_avisos_en_el_idioma_de_quien_los_activo(self):
        EN = i18n.EN
        booking = json.dumps({"id": "b1", "kind": "flight", "from": "MNL", "to": "CEB", "date": "2027-02-06",
                              "depart": "15:40", "travelers": ["alex"]})
        base = {"id": "q1", "verified": 1, "member": "alex", "changes": 1, "kinds": '["flight"]',
                "zone": "Asia/Manila", "data": booking, "lead": 60, "content": "CODIGO",
                "address": "a@example.invalid"}
        change = {**base, "kind": "change"}
        # Sin fila de idioma (o desde una versión que no la lee), el aviso sale en español.
        self.assertEqual(notifications.language(change), "es")
        self.assertEqual(notifications.language({**change, "lang": None}), "es")
        self.assertEqual(notifications.language({**change, "lang": "en"}), "en")
        self.assertEqual(notifications.pending_text(change, 0), "Se ha confirmado un cambio en tu reserva de vuelo. "
                         "Abre Cambios en TripPanel para consultar el horario vigente.")
        self.assertEqual(notifications.pending_text({**change, "lang": "en"}, 0), EN[
            "Se ha confirmado un cambio en tu reserva de {type}. Abre Cambios en TripPanel para consultar el horario vigente."
        ].format(type=EN["vuelo"]))

        verify = {**base, "kind": "verify", "verified": 0}
        self.assertEqual(notifications.pending_text(verify, 0), "Introduce este código en el viaje desde el que "
                         "activaste los avisos de TripPanel. Caduca en 15 minutos.\n\nCODIGO")
        self.assertEqual(notifications.pending_text({**verify, "lang": "en"}, 0), EN[
            "Introduce este código en el viaje desde el que activaste los avisos de TripPanel. Caduca en 15 minutos."
        ] + "\n\nCODIGO")
        smtp = type("SMTP", (), {"sender": "avisos@trippanel.example"})()
        self.assertEqual(notifications.message(verify, "x", smtp)["Subject"], "Verifica tu correo en TripPanel")
        self.assertEqual(notifications.message({**verify, "lang": "en"}, "x", smtp)["Subject"],
                         EN["Verifica tu correo en TripPanel"])

        deadline = int(datetime(2027, 2, 6, 7, 40, tzinfo=timezone.utc).timestamp())
        reminder = {**base, "kind": "reminder", "ref": f"b1:{deadline}", "deadline": deadline}
        self.assertEqual(notifications.pending_text(reminder, deadline - 60),
                         "Salida a las 15:40 del 2027-02-06 (Asia/Manila). "
                         "Abre Hoy en TripPanel para consultar tu reserva de vuelo.")
        self.assertEqual(notifications.pending_text({**reminder, "lang": "en"}, deadline - 60), " ".join((
            EN["{label} a las {clock} del {day} ({zone})."].format(
                label=EN["Salida"], clock="15:40", day="2027-02-06", zone="Asia/Manila"),
            EN["Abre Hoy en TripPanel para consultar tu reserva de {type}."].format(type=EN["vuelo"]),
        )))

    def test_cookie_y_parametro(self):
        self.assertTrue(i18n.cookie("en", True).endswith("; Secure"))
        self.assertTrue(i18n.cookie("xx", False).startswith("tp_lang=es;"))
        self.assertEqual([i18n.requested(q) for q in ("lang=en", "lang=es", "lang=EN", "", "a=1&lang=en", "lang=en&lang=en")],
                         ["en", "es", None, None, "en", None])
        self.assertIsNone(i18n.requested("&".join(f"a{n}=1" for n in range(40)) + "&lang=en"))

    def test_portada_preparada_para_el_ingles(self):
        page = INDEX.decode()
        self.assertEqual(page.count(i18n.PAGE_LANG), 1)
        self.assertEqual(page.count(i18n.PAGE_SCRIPT), 1)
        scripts = re.findall(r'<script src="([^"]+)"', page)
        self.assertEqual(scripts[0], "/i18n.js")
        with self.assertRaises(ValueError):
            i18n.index(page.replace(i18n.PAGE_SCRIPT, ""), "en")
        with self.assertRaises(ValueError):
            i18n.index(page.replace("Cargando el viaje…", "Cargando…"), "en")

        self.assertIs(i18n.index(page, "es"), page)


class Dictionaries(unittest.TestCase):
    def check(self, words, origin):
        for key, value in words.items():
            self.assertTrue(isinstance(key, str) and key.strip(), (origin, key))
            self.assertTrue(isinstance(value, str) and value.strip(), (origin, key))
            self.assertEqual(set(MARKS.findall(key)), set(MARKS.findall(value)), (origin, key))

    def test_aviso_push_con_las_traducciones_de_la_interfaz(self):
        worker = (WEB / "push-worker.js").read_text(encoding="utf-8")
        block = re.search(r'message\.lang === "en" \? \{(.*?)\} : \{\}', worker, re.S).group(1)
        inline = dict(re.findall(r'"((?:[^"\\]|\\.)*)": "((?:[^"\\]|\\.)*)"', block))
        self.assertEqual(len(inline), 4)
        words = english_words()
        self.assertEqual(inline, {key: words[key] for key in inline})
        keys = {js_literal(m) for m in re.findall(r"\btr\(\s*" + JS_STRING, worker)}
        self.assertEqual(keys, set(inline))

    def test_copia_en_ingles_con_el_diccionario_de_sus_scripts(self):
        embedded = set()
        for module, name in ((server, "offline_map"), (server, "iter_itinerary_html"), (server, "write_trip_html"),
                             (checklist, "offline_html"), (notes, "offline_html"), (idea_changes, "offline_html")):
            embedded.update(re.findall(r'"([\w-]+\.js)"', inspect.getsource(getattr(module, name))))
        translated = {name for name in embedded if re.search(r"\btr\(", (WEB / name).read_text(encoding="utf-8"))}
        self.assertIn("schedule.js", translated)
        self.assertLessEqual(translated, set(server.OFFLINE_SCRIPTS))
        scripts = i18n.page_scripts(server.OFFLINE_SCRIPTS)
        words = json.loads(re.match(r"<script>const TripPanelEnglish = (\{.*?\});</script>", scripts, re.S).group(1))
        english = english_words()
        for name in server.OFFLINE_SCRIPTS:
            for raw in re.findall(r"\btr\(\s*" + JS_STRING, (WEB / name).read_text(encoding="utf-8")):
                self.assertEqual(words[js_literal(raw)], english[js_literal(raw)], (name, raw))
        self.assertTrue(scripts.endswith("<script>" + (WEB / "i18n.js").read_text(encoding="utf-8") + "</script>"))

    def test_diccionarios_bien_formados(self):
        self.check(english_words(), "web/i18n-en.js")
        self.check(i18n.EN, "i18n.EN")

    def test_cobertura(self):
        words = english_words()
        web = web_keys()
        messages, dynamic = server_keys()
        missing_web = sorted(web - words.keys())
        missing_server = sorted(messages - i18n.EN.keys())
        print(
            f"\nInglés · interfaz: {len(web) - len(missing_web)}/{len(web)} textos con tr() traducidos"
            f" · servidor: {len(messages) - len(missing_server)}/{len(messages)} mensajes"
            f" · {len(dynamic)} mensajes no literales ({', '.join(dynamic[:5])}{'…' if len(dynamic) > 5 else ''})",
            file=sys.stderr,
        )
        self.assertGreater(len(messages), 300)
        self.assertIn("No se pudo completar la operación.", web & words.keys())
        # Los mensajes del servidor están completos desde la fase 4.
        self.assertEqual(missing_server, [])
        self.assertEqual(dynamic, [])
        if STRICT:
            self.assertEqual(missing_web, [])
            self.assertEqual(missing_server, [])
            self.assertEqual(dynamic, [])


if __name__ == "__main__":
    unittest.main()
