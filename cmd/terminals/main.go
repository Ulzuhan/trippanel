// Command terminals projects OpenStreetMap passenger buildings and amenities
// onto north-up diagrams. © OpenStreetMap contributors, ODbL 1.0.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math"
	"os"
	"regexp"
	"strings"
)

type point struct{ Lon, Lat float64 }
type element struct {
	point
	Type     string
	ID       int64
	Tags     map[string]string
	Geometry []point
}
type buildings map[string][]int64

var terminals = map[string]buildings{
	"CEB": {"T1": {336157549, 309031206}, "T2": {565082418}},
	"USU": {"T": {152008500}},
	"MNL": {"T1": {303140568}, "T2": {303149554, 303140565, 303140566}, "T3": {303142869}},
}
var validLevel = regexp.MustCompile(`^-?[0-9]+$`)

type outline struct {
	Anchor   [2]int   `json:"anchor"`
	Polygons []string `json:"polygons"`
}
type diagram struct {
	Terminals map[string]outline  `json:"terminals"`
	Metres    int                 `json:"metres"`
	Bar       int                 `json:"bar"`
	Levels    map[string][][3]any `json:"levels,omitempty"`
	Floors    map[string]*diagram `json:"floors,omitempty"`
}

func inside(p point, ring []point) bool {
	crossings := 0
	for i := 1; i < len(ring); i++ {
		a, b := ring[i-1], ring[i]
		if (a.Lat > p.Lat) != (b.Lat > p.Lat) && p.Lon < a.Lon+(b.Lon-a.Lon)*(p.Lat-a.Lat)/(b.Lat-a.Lat) {
			crossings++
		}
	}
	return crossings%2 == 1
}
func round(v float64) int { return int(math.RoundToEven(v)) }
func project(groups buildings, ways map[int64]element, services []element) (*diagram, error) {
	rings := map[int64][]point{}
	west, east, north, south := 180.0, -180.0, -90.0, 90.0
	for _, ids := range groups {
		for _, id := range ids {
			way := ways[id]
			ring := way.Geometry
			if way.Tags["aeroway"] != "terminal" || len(ring) < 4 || ring[0] != ring[len(ring)-1] {
				return nil, fmt.Errorf("revisa el edificio OSM %d antes de actualizar el plano", id)
			}
			rings[id] = ring
			for _, p := range ring {
				west = min(west, p.Lon)
				east = max(east, p.Lon)
				south = min(south, p.Lat)
				north = max(north, p.Lat)
			}
		}
	}
	metresLon := 111200 * math.Cos((south+north)*math.Pi/360)
	width, height := (east-west)*metresLon, (north-south)*111200
	if width <= 0 || height <= 0 {
		return nil, fmt.Errorf("geometría sin área")
	}
	scale := min(292/width, 170/height)
	pixel := func(p point) [2]int {
		return [2]int{round(180 + ((p.Lon-west)*metresLon-width/2)*scale), round(102 + ((north-p.Lat)*111200-height/2)*scale)}
	}
	result := &diagram{Terminals: map[string]outline{}, Levels: map[string][][3]any{}}
	for label, ids := range groups {
		shape := outline{}
		for i, id := range ids {
			ring := rings[id]
			var points []string
			var last [2]int
			minX, maxX, minY, maxY := 360, 0, 204, 0
			for _, p := range ring[:len(ring)-1] {
				pos := pixel(p)
				if len(points) == 0 || pos != last {
					points = append(points, fmt.Sprintf("%d,%d", pos[0], pos[1]))
					last = pos
				}
				minX, maxX, minY, maxY = min(minX, pos[0]), max(maxX, pos[0]), min(minY, pos[1]), max(maxY, pos[1])
			}
			shape.Polygons = append(shape.Polygons, strings.Join(points, " "))
			if i == 0 {
				shape.Anchor = [2]int{round(float64(minX+maxX) / 2), round(float64(minY+maxY) / 2)}
			}
		}
		result.Terminals[label] = shape
	}
	for _, metres := range []int{1, 5, 10, 20, 50, 100, 200, 500, 1000} {
		if float64(metres)*scale <= 62 {
			result.Metres = metres
		}
	}
	result.Bar = round(float64(result.Metres) * scale)
	for _, service := range services {
		found := false
		for _, ring := range rings {
			if inside(service.point, ring) {
				found = true
				break
			}
		}
		if !found {
			continue
		}
		tags := service.Tags
		var symbol string
		switch {
		case tags["amenity"] == "toilets":
			symbol = "WC"
			if tags["wheelchair"] == "yes" || tags["wheelchair"] == "designated" {
				symbol = "A"
			}
		case tags["information"] == "office":
			symbol = "i"
		default:
			continue
		}
		pos := pixel(service.point)
		floor := tags["level"]
		result.Levels[floor] = append(result.Levels[floor], [3]any{pos[0], pos[1], symbol})
	}
	return result, nil
}
func generate(raw []byte) ([]byte, error) {
	var extract struct {
		OSM3S struct {
			Timestamp string `json:"timestamp_osm_base"`
		}
		Elements []element
	}
	if err := json.Unmarshal(raw, &extract); err != nil {
		return nil, err
	}
	if len(extract.OSM3S.Timestamp) < 10 {
		return nil, fmt.Errorf("falta la fecha de la edición OSM")
	}
	ways := map[int64]element{}
	var services []element
	for _, item := range extract.Elements {
		if item.Type == "way" {
			ways[item.ID] = item
			continue
		}
		access := item.Tags["access"]
		if item.Type == "node" && validLevel.MatchString(item.Tags["level"]) && (access == "" || access == "yes" || access == "permissive") {
			services = append(services, item)
		}
	}
	maps := map[string]*diagram{}
	for code, groups := range terminals {
		airport, err := project(groups, ways, nil)
		if err != nil {
			return nil, err
		}
		airport.Floors = map[string]*diagram{}
		for label, ids := range groups {
			detail, err := project(buildings{label: ids}, ways, services)
			if err != nil {
				return nil, err
			}
			if len(detail.Levels) > 0 {
				airport.Floors[label] = detail
			}
		}
		maps[code] = airport
	}
	data := struct {
		Edition  string              `json:"edition"`
		Airports map[string]*diagram `json:"airports"`
	}{extract.OSM3S.Timestamp[:10], maps}
	b, err := json.MarshalIndent(data, "", "  ")
	return append(b, '\n'), err
}
func main() {
	log.SetFlags(0)
	flag.Usage = func() {
		fmt.Fprintln(os.Stderr, "Uso: go run ./cmd/terminals extracto.json web/terminal-geometry.json")
	}
	flag.Parse()
	if flag.NArg() != 2 {
		flag.Usage()
		os.Exit(2)
	}
	raw, err := os.ReadFile(flag.Arg(0))
	if err != nil {
		log.Fatal(err)
	}
	data, err := generate(raw)
	if err != nil {
		log.Fatal(err)
	}
	if err = os.WriteFile(flag.Arg(1), data, 0644); err != nil {
		log.Fatal(err)
	}
}
