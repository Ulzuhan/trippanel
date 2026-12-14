// Command imagecheck exercises the candidate and its published predecessor on a
// fresh, randomly named local volume. No existing container or database is used.
package main

import (
	"archive/zip"
	"bytes"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"os/exec"
	"strings"
	"time"
)

type M = map[string]any

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func assert(ok bool, what string) {
	if !ok {
		panic(what)
	}
}

type lab struct {
	engine, connection, arch, candidate, previous, name, url string
	live                                                     bool
}

func (l *lab) cli(args ...string) string {
	if l.connection != "" {
		args = append([]string{"--connection", l.connection}, args...)
	}
	cmd := exec.Command(l.engine, args...)
	cmd.Stderr = os.Stderr
	data, err := cmd.Output()
	check(err)
	return strings.TrimSpace(string(data))
}
func (l *lab) stop() {
	if l.live {
		l.cli("rm", "-f", l.name)
		l.live = false
	}
}
func (l *lab) start(image string, existing bool, db string) {
	l.stop()
	args := []string{"run", "-d", "--name", l.name, "--pull=never", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=120", "--memory=384m", "--memory-swap=384m", "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=96m", "-v", l.name + "-data:/data", "-p", "127.0.0.1::8765"}
	args = append(args, "-e", `TRIPPANEL_MCP_CLIENTS={"lector":"https://lector.example/retorno"}`)
	if existing {
		args = append(args, "-e", "TRIPPANEL_REQUIRE_EXISTING_DB=1")
	}
	args = append(args, image)
	if db != "" {
		args = append(args, "trippanel", "--listen", "0.0.0.0", "--db", db)
	}
	l.cli(args...)
	l.live = true
	port := strings.Split(l.cli("port", l.name, "8765/tcp"), "\n")[0]
	l.url = "http://127.0.0.1:" + port[strings.LastIndex(port, ":")+1:]
	client := &http.Client{Timeout: time.Second}
	for range 120 {
		resp, err := client.Get(l.url + "/healthz")
		if err == nil {
			var result M
			err = json.NewDecoder(resp.Body).Decode(&result)
			resp.Body.Close()
			if err == nil && resp.StatusCode == 200 && result["status"] == "ok" {
				fmt.Println("Instancia lista", image)
				return
			}
		}
		time.Sleep(250 * time.Millisecond)
	}
	l.cli("logs", "--tail", "15", l.name)
	panic("No responde /healthz")
}
func (l *lab) request(cookie, path string, data M, status int) ([]byte, string) {
	method := "GET"
	var raw []byte
	if data != nil {
		method = "POST"
		var err error
		raw, err = json.Marshal(data)
		check(err)
	}
	req, err := http.NewRequest(method, l.url+path, bytes.NewReader(raw))
	check(err)
	req.Header.Set("Cookie", cookie)
	req.Header.Set("Content-Type", "application/json")
	return dispatch(req, status)
}

// Each temporary container has a random loopback port. Keep the public origin
// fixed across the whole sequence, as it is part of the OAuth resource binding.
const origin = "http://127.0.0.1:8765"

func dispatch(req *http.Request, status int) ([]byte, string) {
	req.Host = strings.TrimPrefix(origin, "http://")
	client := &http.Client{Timeout: 60 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	response, err := client.Do(req)
	check(err)
	defer response.Body.Close()
	payload, err := io.ReadAll(response.Body)
	check(err)
	assert(response.StatusCode == status, fmt.Sprintf("%s %s, código %d en lugar de %d", req.Method, req.URL.Path, response.StatusCode, status))
	return payload, strings.Split(response.Header.Get("Set-Cookie"), ";")[0]
}
func (l *lab) session() string {
	_, cookie := l.request("", "/api/session", M{}, 200)
	assert(cookie != "", "Falta la sesión local")
	return cookie
}
func (l *lab) post(cookie, path string, data M) M {
	raw, _ := l.request(cookie, path, data, 200)
	var out M
	check(json.Unmarshal(raw, &out))
	return out
}
func (l *lab) get(cookie, path string) []byte {
	raw, _ := l.request(cookie, path, nil, 200)
	return raw
}
func (l *lab) memory() {
	text := l.cli("exec", l.name, "cat", "/sys/fs/cgroup/memory.events")
	assert(strings.Contains(text, "oom_kill 0"), "Memoria agotada")
	fmt.Println("Pico de memoria en bytes", l.cli("exec", l.name, "cat", "/sys/fs/cgroup/memory.peak"))
}
func (l *lab) run() {
	assert(l.candidate != "" && (l.engine == "podman" || l.engine == "docker"), "Se requiere una imagen local y un motor")
	if l.previous == "" {
		l.previous = l.candidate
	}
	for _, ref := range []string{l.previous, l.candidate} {
		assert(!strings.HasPrefix(ref, "-") && l.cli("image", "inspect", "--format", "{{.Os}}/{{.Architecture}}", ref) == "linux/"+l.arch, "Plataforma incorrecta")
	}
	l.name = "tripcheck-" + strings.ToLower(rand.Text()[:14])
	volume := l.name + "-data"
	l.cli("volume", "create", volume)
	defer l.cli("volume", "rm", volume)
	defer l.stop()
	l.start(l.previous, false, "")
	owner, viewer := l.session(), l.session()
	access := l.prepareConnection(owner)
	trip := "/api/trips/" + l.post(owner, "/api/demo", M{})["id"].(string)
	token := l.post(owner, trip+"/invite", M{"member": "noa"})["token"]
	l.post(viewer, "/api/join", M{"token": token})
	share := "/s/" + l.post(owner, trip+"/share", M{})["share"].(string)
	ticket := l.get(owner, trip+"/documents/flight-a")
	for _, m := range []string{"m01", "m02", "m03"} {
		l.post(owner, trip+"/replay/"+m, M{})
	}
	assert(bytes.HasPrefix(ticket, []byte("%PDF-")), "Billete original ilegible")
	verify := func() {
		assert(bytes.Equal(l.get(owner, trip+"/documents/flight-a"), ticket), "El billete ha cambiado")
		l.request(viewer, trip+"/documents/flight-a", nil, 404)
		for _, data := range [][]byte{l.get(viewer, trip), l.get("", share), l.get("", share+"/calendar.ics")} {
			for _, secret := range []string{"FICT-A7", "NOTA-LILA-42", "FICT-B9", "private-mark"} {
				assert(!bytes.Contains(data, []byte(secret)), "Se han expuesto campos privados")
			}
		}
	}
	verify()
	l.start(l.candidate, true, "")
	l.cli("exec", l.name, "trippanel", "sonda")
	access.migrate(l)
	l.cli("exec", l.name, "sh", "-ec", `test "$(id -u)" = 1001 && test -z "$(command -v python3 || command -v python)" && test -z "$(find /app /usr /opt -name '*.py' -o -name '*.pyc' -o -name '*.pyo')"`)
	verify()
	for _, asset := range []string{"horizon.js", "push-worker.js", "passenger-guide.js", "mcp-consent.js", "terminal-geometry.json", "horizon.css", "vendor/leaflet/leaflet.css", "fonts/sofia-sans-latin.woff2"} {
		assert(len(l.get("", "/"+asset)) > 100, "Falta "+asset)
	}
	for _, old := range []string{"/app.js", "/i18n.js", "/planner.js", "/vendor/leaflet/leaflet.js", "/offline.js"} {
		l.request("", old, nil, 404)
	}
	l.post(owner, trip+"/changes/m03/approve", M{})
	l.post(owner, trip+"/notes/nota-local-de-prueba", M{"title": "Mi nota", "body": "private-mark", "shared": false, "version": 0})
	l.post(owner, trip+"/costs/coste-local-de-prueba", M{"name": "Metro", "day": "2027-02-06", "amount": "21.31", "currency": "EUR", "shared": true, "version": 0})
	l.post(owner, trip+"/bookings", M{"kind": "train", "date": "2027-02-11", "from": "東京", "to": "大阪", "depart": "07:30", "travelers": []string{"alex"}})
	l.post(owner, trip+"/imports", M{"file": base64.StdEncoding.EncodeToString(ticket)})
	verify()
	pdf := l.get(owner, trip+"/itinerary.pdf?scope=mine")
	assert(bytes.HasPrefix(pdf, []byte("%PDF-")), "No se generó el PDF")
	raw := l.get(owner, trip+"/offline.zip?doc=flight-a&map=1&notes=personal")
	archive, err := zip.NewReader(bytes.NewReader(raw), int64(len(raw)))
	check(err)
	for _, name := range []string{"viaje.html", "adjuntos/0001.pdf"} {
		f, err := archive.Open(name)
		check(err)
		data, err := io.ReadAll(f)
		check(err)
		f.Close()
		if name == "viaje.html" {
			assert(bytes.Contains(data, []byte("private-mark")), "Falta la nota personal")
		} else {
			assert(bytes.Equal(data, ticket), "Billete ZIP alterado")
		}
	}
	l.cli("exec", l.name, "trippanel", "backup", "--db", "/data/trippanel.sqlite3", "--output", "/tmp/backup.db")
	l.cli("exec", l.name, "trippanel", "restore", "--backup", "/tmp/backup.db", "--db", "/data/restore.db")
	l.memory()
	l.start(l.previous, true, "")
	verify()
	access.verify(l)
	assert(bytes.Contains(l.get(owner, trip), []byte("21.31")), "Pérdida de importes tras retorno")
	assert(bytes.Contains(l.get(owner, trip+"/notes/nota-local-de-prueba"), []byte("private-mark")), "Pérdida de notas tras retorno")
	l.start(l.candidate, true, "/data/restore.db")
	l.request("", share, nil, 404)
	l.itinerary(access.current, 401)
	assert(bytes.Equal(ticket, l.get(owner, trip+"/documents/flight-a")), "Restauración incorrecta")
	l.start(l.candidate, true, "")
	verify()
	access.verify(l)
	fmt.Println("Actualización, retorno, OAuth, revocaciones, incidencias cerradas, copia, restauración y reapertura verificados.")
}
func main() {
	l := lab{}
	flag.StringVar(&l.engine, "engine", "docker", "docker o podman")
	flag.StringVar(&l.connection, "connection", "", "conexión Podman")
	flag.StringVar(&l.arch, "arch", "", "arquitectura")
	flag.StringVar(&l.candidate, "candidate", "", "imagen candidata")
	flag.StringVar(&l.previous, "previous", "", "imagen anterior")
	flag.Parse()
	defer func() {
		if v := recover(); v != nil {
			fmt.Fprintln(os.Stderr, v)
			os.Exit(1)
		}
	}()
	l.run()
}
