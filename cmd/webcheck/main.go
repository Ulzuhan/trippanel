// Command webcheck runs each browser journey with its own temporary installation.
package main

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"github.com/Ulzuhan/trippanel/internal/domain"
	"github.com/Ulzuhan/trippanel/internal/web"
)

func main() {
	if len(os.Args) < 2 {
		log.Fatal("Uso: go run ./cmd/webcheck horizon_browser.cjs …")
	}
	failed := []string{}
	for _, script := range os.Args[1:] {
		if !regexp.MustCompile(`^[a-z0-9_]+\.cjs$`).MatchString(script) {
			log.Fatal("Nombre de prueba no válido")
		}
		fmt.Println("·", script)
		if err := run(script); err != nil {
			fmt.Println("FAIL", script, err)
			failed = append(failed, script)
		} else {
			fmt.Println("PASS", script)
		}
	}
	if len(failed) > 0 {
		log.Fatal(strings.Join(failed, ", "))
	}
}
func run(script string) error {
	dir, err := os.MkdirTemp("", "trip-browser-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Minute)
	defer cancel()
	listener, err := net.Listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	defer listener.Close()
	origin := "http://" + listener.Addr().String()
	for _, item := range os.Environ() {
		k, _, _ := strings.Cut(item, "=")
		if strings.HasPrefix(k, "TRIPPANEL_") && !strings.Contains(k, "BROWSER") && k != "TRIPPANEL_PREVIEWS" {
			os.Unsetenv(k)
		}
	}
	os.Setenv("TRIPPANEL_STREET_TILES", "https://tiles.example.test/{z}/{x}/{y}.png")
	os.Setenv("KAICORP_FOOTER_LINKS", "0")
	switch script {
	case "assistant_setup_browser.cjs":
		os.Setenv("TRIPPANEL_MCP_SELF_SERVICE", "1")
	case "house_browser.cjs":
		os.Setenv("KAICORP_FOOTER_LINKS", "1")
	case "acceptance_browser.cjs":
		os.Setenv("TRIPPANEL_MAIL_DOMAIN", "replay.example")
	case "push_browser.cjs":
		var key [32]byte
		rand.Read(key[:])
		os.Setenv("TRIPPANEL_PUSH_PRIVATE_KEY", base64.RawURLEncoding.EncodeToString(key[:]))
		os.Setenv("TRIPPANEL_PUSH_CONTACT", "mailto:prueba@example.invalid")
	case "wallet_browser.cjs":
		data, err := os.ReadFile("fixtures/disconnected.pkpass")
		if err != nil {
			return err
		}
		if err = os.WriteFile(filepath.Join(dir, "ejemplo.pkpass"), data, 0600); err != nil {
			return err
		}
	case "mcp_oauth_browser.cjs", "accessibility_browser.cjs":
		os.Setenv("TRIPPANEL_MCP_CLIENTS", `{"lector":"`+origin+`/test-client"}`)
	}
	app, err := domain.NewApp(filepath.Join(dir, "trip.db"))
	if err != nil {
		return err
	}
	defer app.DB.Close()
	handler, err := web.Frontend(app, "web")
	if err != nil {
		return err
	}
	if err = app.Workers(ctx); err != nil {
		return err
	}
	srv := http.Server{Handler: handler, ReadHeaderTimeout: 5 * time.Second}
	go srv.Serve(listener)
	defer srv.Close()
	cmd := exec.CommandContext(ctx, "node", "--require", "tsx/cjs", filepath.Join("tests", script), origin, dir, "./trippanel")
	cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
	return cmd.Run()
}
