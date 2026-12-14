// Command land produces the local coastlines from Natural Earth 50m v5.1.2.
package main

import (
	"crypto/sha256"
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"math"
	"os"
)

const sourceSHA = "e874b27a51d146452be360cafb3cc50c86001074a67d534113e6534682f9826b"

type polygon [][][2]float64

func project(parts []polygon) [][][]int {
	polygons := [][][]int{}
	for _, part := range parts {
		var rings [][]int
		for _, ring := range part {
			var coords []int
			for _, point := range ring {
				x, y := int(math.RoundToEven(point[0]*1000)), int(math.RoundToEven(point[1]*1000))
				n := len(coords)
				if n == 0 || coords[n-2] != x || coords[n-1] != y {
					coords = append(coords, x, y)
				}
			}
			if len(coords) >= 8 {
				rings = append(rings, coords)
			}
		}
		if len(rings) > 0 {
			polygons = append(polygons, rings)
		}
	}
	return polygons
}
func convert(source, output string) error {
	raw, err := os.ReadFile(source)
	if err != nil {
		return err
	}
	if fmt.Sprintf("%x", sha256.Sum256(raw)) != sourceSHA {
		return fmt.Errorf("la fuente no corresponde a la versión registrada")
	}
	var geo struct {
		Features []struct {
			Geometry struct {
				Type        string
				Coordinates json.RawMessage
			}
		}
	}
	if err = json.Unmarshal(raw, &geo); err != nil {
		return err
	}
	var parts []polygon
	for _, feature := range geo.Features {
		g := feature.Geometry
		switch g.Type {
		case "MultiPolygon":
			var group []polygon
			if err = json.Unmarshal(g.Coordinates, &group); err != nil {
				return err
			}
			parts = append(parts, group...)
		case "Polygon":
			var p polygon
			if err = json.Unmarshal(g.Coordinates, &p); err != nil {
				return err
			}
			parts = append(parts, p)
		default:
			return fmt.Errorf("geometría desconocida %q", g.Type)
		}
	}
	data, err := json.Marshal(project(parts))
	if err != nil {
		return err
	}
	return os.WriteFile(output, append(data, '\n'), 0644)
}
func main() {
	log.SetFlags(0)
	flag.Usage = func() { fmt.Fprintln(os.Stderr, "Uso: go run ./cmd/land ne_50m_land.geojson web/land.json") }
	flag.Parse()
	if flag.NArg() != 2 {
		flag.Usage()
		os.Exit(2)
	}
	if err := convert(flag.Arg(0), flag.Arg(1)); err != nil {
		log.Fatal(err)
	}
}
