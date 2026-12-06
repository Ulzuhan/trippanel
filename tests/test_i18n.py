"""Idioma de la interfaz: elección en el servidor, diccionarios y cobertura de traducciones."""

import ast
import http.client
import json
import re
import sys
import tempfile
import threading
import unittest
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch

import i18n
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


def server_keys():
    """Mensajes de store.Problem e i18n.tr del servidor; aparte, los que no son literales."""
    keys, dynamic = set(), []
    for path in sorted(ROOT.glob("*.py")):
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            name = func.attr if isinstance(func, ast.Attribute) else getattr(func, "id", "")
            owner = getattr(func.value, "id", "") if isinstance(func, ast.Attribute) else ""
            if name == "Problem" or (name == "tr" and owner == "i18n"):
                message = node.args[1] if len(node.args) > 1 else None
                if isinstance(message, ast.Constant) and isinstance(message.value, str):
                    keys.add(message.value)
                else:
                    dynamic.append(f"{path.name}:{node.lineno}")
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
        if STRICT:
            self.assertEqual(missing_web, [])
            self.assertEqual(missing_server, [])
            self.assertEqual(dynamic, [])


if __name__ == "__main__":
    unittest.main()
