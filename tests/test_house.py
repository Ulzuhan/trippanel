"""Selector de aplicaciones y pie de KaiCorp Labs: con KaiCorp Account o con la variable del despliegue."""

import http.client
import os
import re
import tempfile
import threading
import unittest
from contextlib import closing
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import i18n
import server
import store

WEB = Path(__file__).resolve().parent.parent / "web"
INDEX = (WEB / "index.html").read_bytes()
APPS = ["TabUp", "QR-Forge", "DocDrop", "SecretDrop", "Pixelforge", "LinkUp", "TripPanel"]
SPANISH = ("Aplicaciones de KaiCorp Labs", "Gastos compartidos", "Códigos QR dinámicos", "Envíos de archivos cifrados",
           "Secretos de un solo uso", "Herramientas de imagen", "Enlaces cortos privados", "Itinerarios de grupo",
           "Actual", "Tu cuenta", "Servicios de KaiCorp Labs", "Cuenta", "Privacidad")


class House(unittest.TestCase):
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

    def get(self, path):
        with closing(http.client.HTTPConnection("127.0.0.1", self.http.server_port, timeout=8)) as conn:
            conn.request("GET", path)
            response = conn.getresponse()
            return response.status, response.getheader("Content-Type"), response.read()

    def linked(self, path):
        self.http.house_links = True
        self.addCleanup(setattr, self.http, "house_links", False)
        status, _, body = self.get(path)
        self.assertEqual(status, 200)
        return body.decode()

    def test_la_variable_del_despliegue(self):
        for value, expected in (("", False), ("  ", False), ("on", True), ("1", True), ("off", False), (" OFF ", False),
                                ("0", False), ("false", False), ("no", False)):
            with patch.dict(os.environ, {"KAICORP_FOOTER_LINKS": value}):
                self.assertIs(server.house_links_config(), expected, value)
        with patch.dict(os.environ):
            os.environ.pop("KAICORP_FOOTER_LINKS", None)
            self.assertIs(server.house_links_config(), False)

    def test_con_la_cuenta_de_kaicorp_no_hace_falta_la_variable(self):
        def account(url):
            return SimpleNamespace(account_url=url)

        house = account("https://account.kaicorplabs.com/cuenta/")
        with patch.dict(os.environ):
            os.environ.pop("KAICORP_FOOTER_LINKS", None)
            self.assertIs(server.house_links_config(house), True)
            self.assertIs(server.house_links_config(account("https://account.kaicorplabs.com")), True)
            for url in ("", "https://cuentas.example.org/", "https://account.kaicorplabs.com.example.org/",
                        "https://example.org/account.kaicorplabs.com", "https://kaicorplabs.com/"):
                self.assertIs(server.house_links_config(account(url)), False, url)
        # La variable manda sobre la cuenta, en los dos sentidos.
        with patch.dict(os.environ, {"KAICORP_FOOTER_LINKS": "off"}):
            self.assertIs(server.house_links_config(house), False)
        with patch.dict(os.environ, {"KAICORP_FOOTER_LINKS": "on"}):
            self.assertIs(server.house_links_config(account("")), True)

    def test_sin_la_variable_solo_queda_quien_lo_hace(self):
        status, _, body = self.get("/")
        self.assertEqual((status, body), (200, INDEX))
        page = body.decode()
        self.assertNotIn("kc-switcher", page)
        self.assertNotIn("house-services", page)
        self.assertNotIn("tabup.kaicorplabs.com", page)
        self.assertEqual(page.count('<footer class="house">'), 1)
        self.assertIn('href="https://kaicorplabs.com/"', page)
        self.assertIn("Hecho por <strong>KaiCorp Labs</strong>", page)
        status, mime, mark = self.get("/kaicorp-mark.png")
        self.assertEqual((status, mime), (200, "image/png"))
        self.assertEqual(mark, (WEB / "kaicorp-mark.png").read_bytes())

    def test_selector_y_pie_con_las_siete_herramientas(self):
        page = self.linked("/")
        panel = re.search(r'<nav id="kc-app-switcher" class="kc-switcher-panel" popover[^>]*>(.*?)</nav>', page, re.S).group(1)
        rows = re.findall(r'<a class="kc-switcher-link" href="([^"]+)"( aria-current="page")?><span class="kc-switcher-meta"><span>([^<]+)</span>', panel)
        self.assertEqual([name for _, _, name in rows], APPS)
        self.assertEqual([name for _, current, name in rows if current], ["TripPanel"])
        self.assertTrue(all(re.fullmatch(r"https://[a-z]+\.kaicorplabs\.com", url) for url, _, _ in rows))
        self.assertEqual(panel.count('<span class="kc-switcher-badge">Actual</span>'), 1)
        self.assertIn('href="https://account.kaicorplabs.com/">Tu cuenta</a>', panel)
        self.assertIn('href="https://kaicorplabs.com/">kaicorplabs.com</a>', panel)
        # El botón va antes de la marca y abre el panel sin script.
        button = page.index('<button type="button" class="kc-switcher-btn" popovertarget="kc-app-switcher"')
        self.assertLess(button, page.index('<a class="brand"'))
        self.assertEqual(page.count('aria-label="Aplicaciones de KaiCorp Labs"'), 2)

        services = re.search(r'<nav class="house-services" aria-label="Servicios de KaiCorp Labs">(.*?)</nav>', page, re.S).group(1)
        self.assertEqual(re.findall(r">([^<>·]+)</(?:a|span)>", services), APPS + ["Cuenta", "Privacidad"])
        self.assertIn('<span aria-current="page">TripPanel</span>', services)
        self.assertIn('href="https://kaicorplabs.com/privacy/"', services)
        self.assertLess(page.index("house-services"), page.index('<nav class="languages"'))
        self.assertLess(page.index('<nav class="languages"'), page.index("</footer>"))

    def test_en_ingles_con_los_textos_de_la_casa(self):
        page = self.linked("/?lang=en")
        for text in SPANISH + ("Hecho por",):
            self.assertNotIn(">" + text + "<", page, text)
            self.assertNotIn('"' + text + '"', page, text)
            self.assertIn(i18n.EN[text], page, text)
        for text in ("KaiCorp Labs apps", "Shared expenses", "Dynamic QR codes", "Encrypted file drops", "One-time secrets",
                     "Image tools", "Privacy short links", "Group travel itineraries", "Current", "Your account",
                     "Built by", "KaiCorp Labs services", ">Account<", ">Privacy<"):
            self.assertIn(text, page)

    def test_la_portada_debe_tener_donde_colgarlo(self):
        page = INDEX.decode()
        self.assertEqual((page.count(server.HOUSE_BRAND), page.count(server.HOUSE_LANGUAGES)), (1, 1))
        for anchor in (server.HOUSE_BRAND, server.HOUSE_LANGUAGES):
            with self.assertRaises(ValueError):
                server.house_links(page.replace(anchor, "<span"), "es")


if __name__ == "__main__":
    unittest.main()
