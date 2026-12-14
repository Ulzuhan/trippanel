// Command mobilecheck starts a loopback-only TripPanel lab to verify two
// successive offline copies from Safari, Chrome or a local HTTP client.
package main

import (
	"archive/zip"
	"bufio"
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"net/http/cookiejar"
	"net/url"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"strings"
	"syscall"
	"time"

	"github.com/Ulzuhan/trippanel/internal/domain"
	"github.com/Ulzuhan/trippanel/internal/web"
)

// The synthetic QR reads TEST-TP-010 and is shared by both versions.
//
//go:embed boarding.png
var qr []byte

type data = domain.M
type client struct {
	base string
	http *http.Client
}

func check(err error) {
	if err != nil {
		panic(err)
	}
}
func session(base string) *client {
	jar, err := cookiejar.New(nil)
	check(err)
	c := &client{base, &http.Client{Jar: jar, Timeout: 10 * time.Second}}
	c.json("/api/session", data{})
	return c
}
func (c *client) request(path string, d data, expected int) []byte {
	var resp *http.Response
	var err error
	if d == nil {
		resp, err = c.http.Get(c.base + path)
	} else {
		raw, e := json.Marshal(d)
		check(e)
		resp, err = c.http.Post(c.base+path, "application/json", bytes.NewReader(raw))
	}
	check(err)
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	check(err)
	if resp.StatusCode != expected {
		panic(fmt.Errorf("respuesta %d, se esperaba %d", resp.StatusCode, expected))
	}
	return body
}
func (c *client) json(path string, d data) data {
	var out data
	check(json.Unmarshal(c.request(path, d, 200), &out))
	return out
}
func ticketPDF(ctx context.Context, folder, person, departure string) []byte {
	path := filepath.Join(folder, "ferry.pdf")
	text := fmt.Sprintf("TripPanel · Ensayo sin validez\n\n<span weight=\"bold\" size=\"xx-large\">%s · %s</span>\n\nFerry · Cebú a Bohol", person, departure)
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, "pango-view", "--no-display", "--markup", "--margin=36", "--font=Sans 13", "--output="+path, "--text="+text)
	if err := cmd.Run(); err != nil {
		panic(fmt.Errorf("se necesita pango-view para preparar el billete de prueba: %w", err))
	}
	raw, err := os.ReadFile(path)
	check(err)
	return raw
}
func verifyCopy(reader io.ReaderAt, size int64, departure string, ticket []byte) error {
	if size <= 0 || size > 8<<20 {
		return fmt.Errorf("tamaño inesperado para el ZIP de ensayo")
	}
	z, err := zip.NewReader(reader, size)
	if err != nil {
		return err
	}
	if len(z.File) != 3 {
		return fmt.Errorf("se esperaban la agenda y dos adjuntos")
	}
	seen := map[string]bool{}
	for _, entry := range z.File {
		if entry.Modified.Year() <= 1980 || entry.UncompressedSize64 > 8<<20 || seen[entry.Name] {
			return fmt.Errorf("entrada de ZIP no válida: %s", entry.Name)
		}
		seen[entry.Name] = true
		f, err := entry.Open()
		if err != nil {
			return err
		}
		content, err := io.ReadAll(io.LimitReader(f, (8<<20)+1))
		f.Close()
		if err != nil {
			return err
		}
		switch entry.Name {
		case "viaje.html":
			page, _, _ := strings.Cut(string(content), "<script")
			if !strings.Contains(page, departure) || strings.Contains(page, "privado-Alex.pdf") || !strings.Contains(page, "billete-Sam.pdf") || !strings.Contains(page, "embarque.png") || strings.Contains(page, "Billete anterior al cambio") != (departure == "10:40") {
				return fmt.Errorf("revisa la hora, visibilidad de adjuntos y aviso de la agenda")
			}
		case "adjuntos/0001.pdf":
			if !bytes.Equal(content, ticket) {
				return fmt.Errorf("el PDF no coincide con el de Sam a las %s", departure)
			}
		case "adjuntos/0002.png":
			if !bytes.Equal(content, qr) {
				return fmt.Errorf("la imagen del QR ha cambiado")
			}
		default:
			return fmt.Errorf("entrada inesperada %q", entry.Name)
		}
	}
	return nil
}
func run(ctx context.Context, port int, selfTest bool) {
	for _, env := range os.Environ() {
		k, _, _ := strings.Cut(env, "=")
		if strings.HasPrefix(k, "TRIPPANEL_") {
			check(os.Unsetenv(k))
		}
	}
	check(os.Setenv("KAICORP_FOOTER_LINKS", "0"))
	temp, err := os.MkdirTemp("", "trippanel-mobile-")
	check(err)
	defer os.RemoveAll(temp)
	app, err := domain.NewApp(filepath.Join(temp, "trip.db"))
	check(err)
	defer app.DB.Close()
	handler, err := web.Frontend(app, "web")
	check(err)
	listener, err := net.Listen("tcp4", fmt.Sprintf("127.0.0.1:%d", port))
	check(err)
	server := &http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	go server.Serve(listener)
	defer server.Close()
	base := "http://" + listener.Addr().String()
	owner := session(base)
	day := time.Now().UTC().AddDate(0, 0, 3).Format(time.DateOnly)
	trip := owner.json("/api/trips", data{"title": "Islas de prueba", "timezone": "Asia/Manila", "date": day, "name": "Alex"})["id"].(string)
	path := "/api/trips/" + trip
	token := owner.json(path+"/invite", data{"name": "Sam", "role": "viewer"})["token"].(string)
	ids := map[string]string{}
	for _, raw := range owner.json(path, nil)["members"].([]any) {
		m := raw.(data)
		ids[m["name"].(string)] = m["id"].(string)
	}
	leg := owner.json(path+"/bookings", data{"kind": "ferry", "date": day, "from": "Cebú", "to": "Bohol", "depart": "09:50", "travelers": []string{ids["Alex"], ids["Sam"]}})["id"]
	upload := func(request, name string, content []byte, readers []string, replace string) string {
		fmt.Printf("%s %x\n", name, sha256.Sum256(content))
		d := data{"booking": leg, "requestId": request, "name": name, "file": base64.StdEncoding.EncodeToString(content), "travelers": readers}
		if replace != "" {
			d["replace"], d["version"] = replace, 1
		}
		return owner.json(path+"/documents", d)["id"].(string)
	}
	first := ticketPDF(ctx, temp, "Sam", "09:50")
	second := ticketPDF(ctx, temp, "Sam", "10:40")
	shared := []string{ids["Sam"]}
	private := upload("alex", "privado-Alex.pdf", ticketPDF(ctx, temp, "Alex", "09:50"), []string{}, "")
	ticket := upload("original", "billete-Sam.pdf", first, shared, "")
	image := upload("qr", "embarque.png", qr, shared, "")
	var viewer *client
	if selfTest {
		viewer = session(base)
		viewer.json("/api/join", data{"token": token})
	} else {
		fmt.Println(base + "/#invite=" + token)
		fmt.Println(base + "/?viaje=" + trip)
	}
	input := bufio.NewScanner(os.Stdin)
	inspect := func(departure string, want []byte) {
		if selfTest {
			viewer.request(path+"/documents/"+private, nil, 404)
			viewer.request(path+"/offline.zip?doc="+url.QueryEscape(image)+"&doc="+url.QueryEscape(private), nil, 404)
			raw := viewer.request(path+"/offline.zip?doc="+url.QueryEscape(ticket)+"&doc="+url.QueryEscape(image), nil, 200)
			check(verifyCopy(bytes.NewReader(raw), int64(len(raw)), departure, want))
		} else {
			fmt.Printf("Descarga la copia de las %s. Introduce la ruta del ZIP para verificarlo o pulsa Intro para omitir la comprobación.\n", departure)
			ready := make(chan bool, 1)
			go func() { ready <- input.Scan() }()
			select {
			case <-ctx.Done():
				panic(ctx.Err())
			case ok := <-ready:
				if !ok {
					check(input.Err())
					panic("entrada cerrada")
				}
			}
			name := strings.TrimSpace(input.Text())
			if name == "" {
				return
			}
			f, err := os.Open(name)
			check(err)
			defer f.Close()
			info, err := f.Stat()
			check(err)
			if !info.Mode().IsRegular() {
				panic("se requiere un ZIP local")
			}
			check(verifyCopy(f, info.Size(), departure, want))
		}
		fmt.Println("Copia verificada", departure)
	}
	inspect("09:50", first)
	owner.json(path+"/proposals", data{"booking": leg, "time": "10:40", "reason": "Cambio de prueba"})
	changes := owner.json(path, nil)["changes"].([]any)
	if len(changes) != 1 || changes[0].(data)["status"] != "pending" {
		panic("falta la propuesta")
	}
	owner.json(path+"/changes/"+changes[0].(data)["id"].(string)+"/approve", data{})
	if owner.json(path, nil)["bookings"].([]any)[0].(data)["depart"] != "10:40" {
		panic("el cambio no se aplicó")
	}
	upload("replacement", "billete-Sam.pdf", second, shared, ticket)
	inspect("10:40", second)
}
func main() {
	log.SetFlags(0)
	port := flag.Int("port", 0, "puerto local, cero para asignación automática")
	self := flag.Bool("self-test", false, "descarga y verifica ambas copias por HTTP local")
	flag.Parse()
	if flag.NArg() != 0 || *port < 0 || *port > 65535 {
		flag.Usage()
		os.Exit(2)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer func() {
		stop()
		if e := recover(); e != nil {
			log.Fatal(e)
		}
	}()
	run(ctx, *port, *self)
}
