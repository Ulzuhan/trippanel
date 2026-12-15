package domain

import "testing"

func TestKnownLocation(t *testing.T) {
	for _, tc := range []struct {
		kind, name, category string
		lat                  float64
	}{
		{"flight", "Madrid (MAD)", "airport", 40.49}, {"flight", "MNL", "airport", 14.5},
		{"flight", "Cebú", "airport", 10.3}, {"ferry", "Muelle de Cebú", "port", 10.3},
		{"cruise", "Puerto de Barcelona", "port", 41.35}, {"stay", "Madrid, ES", "city", 40.42},
		{"train", "Tokio", "city", 35.69},
		{"flight", "Aéroport de Madrid", "airport", 40.49},
		{"flight", "Frankfurt Main Airport", "airport", 50.03},
		{"flight", "Barcelona, ES", "airport", 41.30},
		{"ferry", "Port of Barcelona, ES", "port", 41.35},
	} {
		p := suggestedPlace(tc.kind, tc.name)
		if p == nil || p["category"] != tc.category || p["lat"].(float64) > tc.lat+0.06 || p["lat"].(float64) < tc.lat-0.06 {
			t.Errorf("%s %s: %v", tc.kind, tc.name, p)
		}
	}
	for _, x := range [][2]string{{"stay", "Barcelona"}, {"flight", "London"}, {"ferry", "Victoria"}, {"activity", "Hotel Victoria"}, {"stay", ""}} {
		if p := suggestedPlace(x[0], x[1]); p != nil {
			t.Errorf("ambiguous %s: %v", x[1], p)
		}
	}
}
