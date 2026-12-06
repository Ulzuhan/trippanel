"""Idioma de la interfaz: el español es el idioma de origen y el inglés, la traducción.

Cada texto en español es la clave de su traducción, así que lo que no está
traducido se muestra en español. El idioma lo elige la persona: `?lang=en` o
`?lang=es` en la portada deja la cookie `tp_lang`. El servidor no mira
`Accept-Language`, para que el idioma del navegador no cambie nada sin pedirlo.
"""

from urllib.parse import parse_qs

LANGS = ("es", "en")
DEFAULT = "es"
COOKIE = "tp_lang"
COOKIE_TTL = 365 * 24 * 3600
PAGE_LANG = '<html lang="es">'
PAGE_SCRIPT = '<script src="/i18n.js" defer></script>'

# Mensajes del servidor en inglés. Clave: el texto en español tal como lo escribe
# el código; si el mensaje lleva {variables}, la plantilla sin rellenar.
EN = {
    "No se pudo completar la operación.": "The operation could not be completed.",
    # Textos fijos de web/index.html, que se traducen en el servidor (PAGE_TEXTS).
    "TripPanel · Agenda de viaje": "TripPanel · Trip schedule",
    "TripPanel, inicio": "TripPanel, home",
    "Cargando el viaje…": "Loading the trip…",
}
PAGE_TEXTS = ("TripPanel · Agenda de viaje", "TripPanel, inicio", "Cargando el viaje…")


def pick(value):
    """Idioma válido a partir de un valor cualquiera (cookie, parámetro)."""
    return value if value in LANGS else DEFAULT


def requested(query):
    """Idioma pedido con ?lang= en la dirección, o None si no se pide uno válido."""
    try:
        values = parse_qs(query, max_num_fields=32).get("lang", [])
    except ValueError:
        return None
    return values[0] if len(values) == 1 and values[0] in LANGS else None


def cookie(lang, secure):
    return (
        f"{COOKIE}={pick(lang)}; Path=/; HttpOnly; SameSite=Lax; Max-Age={COOKIE_TTL}"
        + ("; Secure" if secure else "")
    )


def tr(lang, text):
    return EN.get(text, text) if lang == "en" else text


def problem(lang, exc):
    """Mensaje de un store.Problem en el idioma pedido.

    Con {variables}, se traduce la plantilla y también cada valor de texto que
    tenga traducción. Si la plantilla no está traducida, queda todo en español.
    """
    values = getattr(exc, "values", None)
    if lang != "en" or not values:
        return tr(lang, str(exc))
    if exc.template not in EN:
        return str(exc)
    return EN[exc.template].format(
        **{key: tr(lang, value) if isinstance(value, str) else value for key, value in values.items()}
    )


def index(page, lang):
    """Portada de la app en el idioma pedido: <html lang> y, en inglés, su diccionario."""
    if lang != "en":
        return page
    if page.count(PAGE_LANG) != 1 or page.count(PAGE_SCRIPT) != 1:
        raise ValueError("index.html debe declarar lang=\"es\" y cargar /i18n.js una sola vez.")
    if any(page.count(text) != 1 for text in PAGE_TEXTS):
        raise ValueError("index.html debe contener una vez cada texto de i18n.PAGE_TEXTS.")
    for text in PAGE_TEXTS:
        page = page.replace(text, EN[text])
    return page.replace(PAGE_LANG, '<html lang="en">').replace(
        PAGE_SCRIPT, '<script src="/i18n-en.js" defer></script>\n    ' + PAGE_SCRIPT
    )

