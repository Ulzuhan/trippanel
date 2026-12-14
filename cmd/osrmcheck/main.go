// Command osrmcheck verifies routing against a real local OSRM container and
// a synthetic road network. All temporary data is isolated from the live app.
package main

import (
	"bytes"
	"crypto/rand"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"github.com/Ulzuhan/trippanel/internal/domain"
	"github.com/Ulzuhan/trippanel/internal/web"
)

type response = domain.M
type browser struct {
	base   string
	client *http.Client
}

func newBrowser(base string) *browser {
	jar, err := cookiejar.New(nil)
	must(err)
	b := &browser{base, &http.Client{Jar: jar, Timeout: 8 * time.Second}}
	b.request("/api/session", response{}, 200)
	return b
}
func must(err error) {
	if err != nil {
		panic(err)
	}
}
func (b *browser) request(path string, d response, expected int) response {
	var r *http.Response
	var err error
	if d == nil {
		r, err = b.client.Get(b.base + path)
	} else {
		data, e := json.Marshal(d)
		must(e)
		r, err = b.client.Post(b.base+path, "application/json", bytes.NewReader(data))
	}
	must(err)
	defer r.Body.Close()
	var out response
	must(json.NewDecoder(r.Body).Decode(&out))
	if r.StatusCode != expected {
		panic(fmt.Errorf("%s: se esperaba %d, respuesta %d %v", path, expected, r.StatusCode, out))
	}
	return out
}

func verify(origin string) {
	owner := newBrowser(origin)
	trip := "/api/trips/" + owner.request("/api/demo", response{}, 200)["id"].(string)
	endpoint := trip + "/connections/ferry-a/flight-a/driving"
	sample := owner.request(endpoint, nil, 200)
	minutes, metres := sample["minutes"].(float64), sample["metres"].(float64)
	if minutes <= 5 || minutes >= 40 || metres <= 7000 || metres >= 15000 {
		panic(fmt.Errorf("ruta inesperada: %v", sample))
	}
	stops := []response{{"key": "ferry-a/to", "revision": 0, "lat": 10.29, "lon": 123.91}}
	for i, lon := range []float64{123.95, 123.92} {
		id := "visita-del-puerto-" + strconv.Itoa(i)
		owner.request(trip+"/ideas/"+id, response{"name": "Visita " + strconv.Itoa(i), "day": "2027-02-06", "shared": false, "lat": 10.30, "lon": lon, "version": 0}, 200)
		stops = append(stops, response{"key": "idea/" + id, "lat": 10.30, "lon": lon})
	}
	stops = append(stops, response{"key": "flight-a/from", "revision": 0, "lat": 10.31, "lon": 123.98})
	table := owner.request(trip+"/day-route/driving", response{"day": "2027-02-06", "stops": stops}, 200)["seconds"].([]any)
	if len(table) != 4 {
		panic("tabla incompleta")
	}
	for _, row := range table {
		if len(row.([]any)) != 4 {
			panic("tabla incompleta")
		}
	}
	cost := func(a, b int) float64 { return table[a].([]any)[b].(float64) }
	if cost(0, 2)+cost(2, 1)+cost(1, 3) >= cost(0, 1)+cost(1, 2)+cost(2, 3) {
		panic("el orden calculado es incorrecto")
	}
	fmt.Println("Cuatro paradas consultadas en una tabla de OSRM con el límite de 128 MiB.")
	estimate := func() response { return owner.request(trip, nil, 200)["connections"].([]any)[0].(response) }
	if estimate()["minimum"] != nil {
		panic("se guardó una consulta sin confirmación")
	}
	owner.request(trip+"/connection-estimate", response{"arriving": "ferry-a", "departing": "flight-a", "version": 0, "source": "osrm", "minimum": minutes, "maximum": minutes}, 200)
	if data := estimate(); data["source"] != "osrm" || data["maximum"] != minutes {
		panic("estimación incorrecta")
	}
	viewer := newBrowser(origin)
	token := owner.request(trip+"/invite", response{"member": "noa"}, 200)["token"]
	viewer.request("/api/join", response{"token": token}, 200)
	viewer.request(endpoint, nil, 403)
	owner.request(trip+"/bookings/ferry-a/place", response{"slot": "to", "lat": 0, "lon": 0, "version": 0}, 200)
	owner.request(endpoint, nil, 422)
	fmt.Println("OSRM real, consulta voluntaria y ausencia de cobertura verificadas.", sample)
}
func checkApplication(router string, browserCommand []string) {
	for _, entry := range os.Environ() {
		name, _, _ := strings.Cut(entry, "=")
		if strings.HasPrefix(name, "TRIPPANEL_") && !strings.Contains(name, "BROWSER") {
			must(os.Unsetenv(name))
		}
	}
	must(os.Setenv("TRIPPANEL_OSRM_URL", router))
	must(os.Setenv("TRIPPANEL_OSRM_DATASET", "Red ficticia de prueba"))
	tmp, err := os.MkdirTemp("", "trippanel-osrm-")
	must(err)
	defer os.RemoveAll(tmp)
	app, err := domain.NewApp(filepath.Join(tmp, "trip.db"))
	must(err)
	defer app.DB.Close()
	handler, err := web.Frontend(app, "web")
	must(err)
	srv := httptest.NewServer(handler)
	defer srv.Close()
	verify(srv.URL)
	if len(browserCommand) > 0 {
		cmd := exec.Command(browserCommand[0], append(browserCommand[1:], srv.URL, tmp)...)
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		must(cmd.Run())
	}
}
func waitForRouter(origin string) {
	client := &http.Client{Timeout: time.Second}
	var diagnostic string
	for range 40 {
		resp, err := client.Get(origin + "/route/v1/driving/123.91,10.29;123.98,10.31?overview=false&steps=false&alternatives=false&skip_waypoints=true&generate_hints=false&radiuses=250;250")
		if err == nil {
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			resp.Body.Close()
			if resp.StatusCode == 200 {
				return
			}
			diagnostic = resp.Status + " " + string(body)
		} else {
			diagnostic = err.Error()
		}
		time.Sleep(250 * time.Millisecond)
	}
	panic("OSRM no responde tras el arranque: " + diagnostic)
}
func run(engine, connection, image string, browserCommand []string) {
	var seed [6]byte
	_, err := rand.Read(seed[:])
	must(err)
	name := fmt.Sprintf("trippanel-osrm-test-%x", seed)
	volume := name + "-data"
	cli := func(args ...string) *exec.Cmd {
		if connection != "" {
			args = append([]string{"--connection", connection}, args...)
		}
		cmd := exec.Command(engine, args...)
		cmd.Stderr = os.Stderr
		return cmd
	}
	execute := func(stdin io.Reader, args ...string) {
		cmd := cli(args...)
		cmd.Stdin, cmd.Stdout = stdin, os.Stdout
		must(cmd.Run())
	}
	clean := func(args ...string) {
		if e := cli(args...).Run(); e != nil {
			log.Printf("No se pudo retirar el recurso temporal %q: %v", args, e)
		}
	}
	if image == "" {
		image = "localhost/" + name + ":test"
		execute(nil, "build", "-t", image, "deploy/osrm")
		defer clean("image", "rm", image)
	}
	execute(nil, "volume", "create", volume)
	defer clean("volume", "rm", volume)
	data, err := os.ReadFile("fixtures/routing-network.osm")
	must(err)
	const prepare = `cat > /data/lab.osm
osrm-extract -t 1 -p /opt/car.lua /data/lab.osm
osrm-partition -t 1 /data/lab.osrm
osrm-customize -t 1 /data/lab.osrm`
	execute(bytes.NewReader(data), "run", "--rm", "-i", "--network=none", "-v", volume+":/data", "--entrypoint", "sh", image, "-ec", prepare)
	execute(nil, "run", "-d", "--name", name, "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--cpus", "1", "--memory", "128m", "--memory-swap", "128m", "-p", "127.0.0.1::5000", "-v", volume+":/data:ro", image, "osrm-routed", "/data/lab.osrm", "--algorithm", "mld", "--mmap=1", "-t", "1", "--disable-feature-dataset", "ROUTE_STEPS", "--disable-feature-dataset", "ROUTE_GEOMETRY", "--verbosity", "WARNING")
	defer clean("rm", "-f", name)
	output, err := cli("port", name, "5000/tcp").Output()
	must(err)
	_, port, err := net.SplitHostPort(strings.TrimSpace(string(output)))
	must(err)
	if _, err = strconv.ParseUint(port, 10, 16); err != nil {
		panic(err)
	}
	router := "http://127.0.0.1:" + port
	waitForRouter(router)
	checkApplication(router, browserCommand)
}
func main() {
	log.SetFlags(0)
	engine := flag.String("engine", "docker", "docker o podman")
	connection := flag.String("connection", "", "conexión del motor")
	image := flag.String("image", "", "imagen OSRM local ya construida")
	flag.Parse()
	if *engine != "docker" && *engine != "podman" {
		log.Fatal("Motor desconocido.")
	}
	defer func() {
		if e := recover(); e != nil {
			log.Fatal(e)
		}
	}()
	run(*engine, *connection, *image, flag.Args())
}
