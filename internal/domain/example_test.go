package domain

import (
	"fmt"
	"strings"
	"testing"
)

func TestExampleLanguageAndScope(t *testing.T) {
	app, _, _ := localDomain(t)
	for _, lang := range []string{"es", "en", "fr", "de"} {
		for step := 0; step < 5; step++ {
			rec := requestDomain(app, nil, "GET", fmt.Sprintf("/demo?paso=%d&lang=%s", step, lang), "")
			page := rec.Body.String()
			margin := "3 h 05"
			if step >= 3 {
				margin = "25 min"
			}
			for _, word := range []string{`lang="` + lang + `"`, Translate(lang, "Viaje ficticio de Filipinas"), Translate(lang, "Hasta el cierre de equipaje"), "<strong>" + margin + "</strong>", `aria-current="step"`, `href="/demo/billete-ferry.pdf"`} {
				if rec.Code != 200 || !strings.Contains(page, word) {
					t.Fatalf("%s step %d: missing %q, HTTP %d", lang, step, word, rec.Code)
				}
			}
			for _, private := range []string{"FICT-A7", "NOTA-LILA", "/api/trips/", "@aerolinea.example", "/offline.js"} {
				if strings.Contains(page, private) {
					t.Fatalf("public example includes %q", private)
				}
			}
			cookies := rec.Result().Cookies()
			if len(cookies) != 1 || cookies[0].Name != "tp_lang" || cookies[0].Value != lang {
				t.Fatal("unexpected example cookies")
			}
		}
	}
}
