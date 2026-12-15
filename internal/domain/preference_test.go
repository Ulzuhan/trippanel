package domain

import (
	"net/http/httptest"
	"testing"
)

func TestPreferredLanguage(t *testing.T) {
	for _, c := range []struct{ host, cookie, want string }{
		{"trippanel.kaicorplabs.com", "tp_lang=es; kc_ui_lang=fr", "fr"},
		{"trippanel.kaicorplabs.com", "tp_lang=de; kc_ui_lang=no", "de"},
		{"trippanel.kaicorplabs.com", "kc_ui_lang=fr; kc_ui_lang=en", "es"},
		{"trips.example.org", "tp_lang=en; kc_ui_lang=de", "en"},
	} {
		r := httptest.NewRequest("GET", "https://"+c.host+"/", nil)
		r.Header.Set("Cookie", c.cookie)
		if got := PreferredLanguage(r); got != c.want {
			t.Errorf("%v: %s", c, got)
		}
	}
}
