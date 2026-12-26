package domain

import (
	"strconv"
	"strings"
	"sync"
	"unicode"

	"golang.org/x/text/unicode/norm"
)

// Derived suggestions are never written to booking_places. Any explicit row,
// including an intentional removal (null, null), takes precedence.
type catalogPoint struct {
	kind, name, country string
	lat, lon            float64
}

func placeKey(name string) string {
	var b strings.Builder
	space := false
	for _, c := range norm.NFKD.String(strings.ToLower(name)) {
		if unicode.Is(unicode.Mn, c) {
			continue
		}
		if !unicode.IsLetter(c) && !unicode.IsNumber(c) {
			space = b.Len() > 0
			continue
		}
		if space {
			b.WriteByte(' ')
			space = false
		}
		b.WriteRune(c)
	}
	return b.String()
}

type locationIndex map[string][]*catalogPoint

var placeIndex = sync.OnceValue(func() locationIndex {
	index := locationIndex{}
	for row := range strings.SplitSeq(strings.TrimSpace(string(resource("web/places.tsv"))), "\n") {
		cols := strings.Split(row, "\t")
		if len(cols) != 8 {
			continue
		}
		lat, e1 := strconv.ParseFloat(cols[3], 64)
		lon, e2 := strconv.ParseFloat(cols[4], 64)
		if e1 != nil || e2 != nil || lat < -90 || lat > 90 || lon < -180 || lon > 180 {
			continue
		}
		point := &catalogPoint{cols[0], cols[1], cols[2], lat, lon}
		if cols[5] != "" {
			key := "iata " + placeKey(cols[5])
			index[key] = append(index[key], point)
		}
		names := map[string]bool{}
		for _, alias := range append(strings.Split(cols[6], "|"), cols[1]) {
			key := placeKey(alias)
			if key == "" || names[key] {
				continue
			}
			names[key] = true
			key = point.kind + " " + key
			index[key] = append(index[key], point)
		}
	}
	return index
})

func suggestedPlace(kind, name string) M {
	index := placeIndex()
	shortName, country, qualified := strings.Cut(name, ",")
	country = strings.TrimSpace(country)
	if !qualified || len(country) != 2 {
		shortName, country = name, ""
	}
	key := placeKey(shortName)
	if key == "" {
		return nil
	}
	target := "city"
	if kind == "flight" {
		target = "airport"
	}
	if kind == "ferry" || kind == "cruise" {
		target = "port"
	}
	lookup := func(k string) []*catalogPoint {
		matches := index[k]
		if country == "" {
			return matches
		}
		var selected []*catalogPoint
		for _, p := range matches {
			if strings.EqualFold(p.country, country) {
				selected = append(selected, p)
			}
		}
		return selected
	}
	// Preserve names which already contain "Port" or "Airport".
	if entries := lookup(target + " " + key); len(entries) > 0 && (target != "airport" || len(key) != 3) {
		return uniquePlace(entries)
	}
	for _, p := range [][2]string{
		{"airport", "aeropuerto de "}, {"airport", "aeropuerto "}, {"airport", "airport "},
		{"airport", "aeroport de "}, {"airport", "aeroport "}, {"airport", "flughafen "},
		{"port", "puerto de "}, {"port", "muelle de "}, {"port", "port of "},
		{"port", "port de "}, {"port", "hafen "},
	} {
		if strings.HasPrefix(key, p[1]) {
			target = p[0]
			key = strings.TrimPrefix(key, p[1])
			break
		}
	}
	for _, p := range [][2]string{
		{"airport", " airport"}, {"airport", " flughafen"},
		{"port", " port"}, {"port", " pier"}, {"port", " harbour"},
	} {
		if strings.HasSuffix(key, p[1]) {
			target = p[0]
			key = strings.TrimSuffix(key, p[1])
			break
		}
	}
	if target == "airport" {
		// A code by itself or an explicit “Madrid (MAD)” identifies the airport.
		if _, code, ok := strings.Cut(strings.TrimSpace(shortName), "("); ok && strings.HasSuffix(code, ")") && len(code) == 4 {
			key = placeKey(code[:3])
		}
		if entries := lookup("iata " + key); len(entries) > 0 {
			return uniquePlace(entries)
		}
	}
	return uniquePlace(lookup(target + " " + key))
}

func uniquePlace(points []*catalogPoint) M {
	if len(points) != 1 {
		return nil
	}
	p := points[0]
	return M{"lat": p.lat, "lon": p.lon, "version": 0, "suggested": p.name, "category": p.kind}
}
