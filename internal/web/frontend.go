package web

import (
	"embed"
	"encoding/json"
	"fmt"
	"github.com/Ulzuhan/trippanel/internal/domain"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

//go:embed *.html assets.json
var content embed.FS

func streetMap(raw string) (domain.M, error) {
	s := strings.TrimSpace(raw)
	if s == "" {
		return nil, nil
	}
	u, err := url.Parse(s)
	if err == nil && u.Scheme == "https" && u.Hostname() != "" && u.User == nil && regexp.MustCompile(`^[A-Za-z0-9.-]+(:[0-9]+)?$`).MatchString(u.Host) && !strings.ContainsAny(s, "?#") &&
		strings.Count(s, "{x}") == 1 && strings.Count(s, "{y}") == 1 && strings.Count(s, "{z}") == 1 &&
		regexp.MustCompile(`^[A-Za-z0-9/_.~%-]+$`).MatchString(regexp.MustCompile(`\{[xyz]\}`).ReplaceAllString(u.Path, "0")) {
		port, e := strconv.ParseUint(u.Port(), 10, 16)
		if u.Port() == "" || e == nil && port > 0 {
			return domain.M{"tiles": s, "origin": "https://" + u.Host, "host": u.Hostname()}, nil
		}
	}
	return nil, fmt.Errorf("TRIPPANEL_STREET_TILES requiere una URL HTTPS con {z}, {x} e {y} en la ruta")
}
func Frontend(app *domain.App, dir string) (http.Handler, error) {
	pages := map[string]string{}
	cfg := Config{Handler: app, Origin: app.Auth.Origin, TabUp: app.TabUpOrigin(), Pages: pages}
	manifest, err := content.ReadFile("assets.json")
	if err != nil {
		return nil, err
	}
	if err = json.Unmarshal(manifest, &cfg.Assets); err != nil {
		return nil, err
	}
	app.Tiles, err = streetMap(os.Getenv("TRIPPANEL_STREET_TILES"))
	if err != nil {
		return nil, err
	}
	if app.Tiles != nil {
		cfg.Tiles = app.Tiles["origin"].(string)
	}
	html, err := os.ReadFile(filepath.Join(dir, "index.html"))
	if err != nil {
		return nil, err
	}
	account, _ := url.Parse(app.Auth.AccountURL)
	house := account != nil && account.Hostname() == "account.kaicorplabs.com"
	switch strings.ToLower(strings.TrimSpace(os.Getenv("KAICORP_FOOTER_LINKS"))) {
	case "":
	case "0", "false", "off", "no":
		house = false
	default:
		house = true
	}
	app.House = house
	for _, lang := range []string{"es", "en", "fr", "de"} {
		page := strings.Replace(string(html), `<html lang="es"`, `<html lang="`+lang+`"`, 1)
		for _, word := range []string{"TripPanel · Agenda de viaje", "Cargando el viaje…", "Viajes sin conexión", "Hecho por"} {
			page = strings.Replace(page, word, domain.Translate(lang, word), 1)
		}
		if house {
			part, err := content.ReadFile("footer-" + lang + ".html")
			if err != nil {
				return nil, err
			}
			page = strings.Replace(page, `<html lang=`, `<html data-house="on" lang=`, 1)
			page = strings.Replace(page, "<!-- house-footer -->", string(part), 1)
		}
		pages[lang] = page
	}
	return New(cfg, dir)
}
