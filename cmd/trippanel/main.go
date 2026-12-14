// Command trippanel runs the web application and its SQLite domain.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"github.com/Ulzuhan/trippanel/internal/domain"
	"io"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/Ulzuhan/trippanel/internal/web"
)

func main() {
	log.SetFlags(0)
	if len(os.Args) > 1 && (os.Args[1] == "backup" || os.Args[1] == "restore") {
		restore := os.Args[1] == "restore"
		args := flag.NewFlagSet(os.Args[1], flag.ExitOnError)
		db := args.String("db", "", "Base de datos")
		path := "output"
		if restore {
			path = "backup"
		}
		snapshot := args.String(path, "", "Ruta de la copia")
		args.Parse(os.Args[2:])
		if args.NArg() != 0 || *db == "" || *snapshot == "" {
			args.Usage()
			os.Exit(2)
		}
		src, dst := *db, *snapshot
		if restore {
			src, dst = dst, src
		}
		if err := domain.CopyDatabase(src, dst, restore); err != nil {
			log.Fatal(err)
		}
		if restore {
			fmt.Println("Base restaurada y verificada.")
		} else {
			fmt.Println("Copia verificada y guardada.")
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "inbound" {
		args := flag.NewFlagSet("inbound", flag.ExitOnError)
		db := args.String("db", ".data/trippanel.sqlite3", "Base de datos")
		recipient := args.String("recipient", "", "Destinatario")
		sender := args.String("verified-sender", "", "Remitente verificado")
		args.Parse(os.Args[2:])
		if args.NArg() != 0 || *recipient == "" {
			args.Usage()
			os.Exit(2)
		}
		os.Exit(domain.DeliverMail(*db, *recipient, *sender, os.Stdin, os.Stderr))
	}
	if len(os.Args) == 2 && os.Args[1] == "sonda" {
		if err := probe("http://127.0.0.1:8765/healthz"); err != nil {
			log.Fatal(err)
		}
		return
	}
	listen := flag.String("listen", "127.0.0.1", "Interfaz de escucha (127.0.0.1 o 0.0.0.0)")
	port := flag.Int("port", 8765, "Puerto HTTP (0 para asignación automática)")
	db := flag.String("db", ".data/trippanel.sqlite3", "Base de datos de TripPanel")
	flag.Parse()
	if (*listen != "127.0.0.1" && *listen != "0.0.0.0") || *port < 0 || *port > 65535 || flag.NArg() != 0 {
		flag.Usage()
		os.Exit(2)
	}

	ctx, cancel := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer cancel()
	if err := run(ctx, fmt.Sprintf("%s:%d", *listen, *port), *db); err != nil {
		log.Fatal(err)
	}
}

func probe(endpoint string) error {
	client := http.Client{
		Timeout:       3 * time.Second,
		Transport:     &http.Transport{DisableKeepAlives: true},
		CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
	}
	resp, err := client.Get(endpoint)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	var body struct{ Status string }
	if resp.StatusCode != http.StatusOK || json.NewDecoder(io.LimitReader(resp.Body, 1024)).Decode(&body) != nil || body.Status != "ok" {
		return errors.New("TripPanel no disponible")
	}
	return nil
}

func run(ctx context.Context, address, db string) error {
	listener, err := net.Listen("tcp4", address)
	if err != nil {
		return err
	}
	defer listener.Close()

	if os.Getenv("TRIPPANEL_REQUIRE_EXISTING_DB") != "1" {
		if err := os.MkdirAll(filepath.Dir(db), 0700); err != nil {
			return err
		}
	}
	app, err := domain.NewApp(db)
	if err != nil {
		return err
	}
	defer app.DB.Close()
	handler, err := web.Frontend(app, "web")
	if err != nil {
		return err
	}
	if err := app.Workers(ctx); err != nil {
		return err
	}
	srv := &http.Server{
		Handler:           handler,
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       2 * time.Minute,
		IdleTimeout:       time.Minute,
		// Shared URLs and OAuth parameters must not appear in diagnostics.
		ErrorLog: log.New(io.Discard, "", 0),
	}
	finished := make(chan error, 1)
	go func() { finished <- srv.Serve(listener) }()
	fmt.Printf("TripPanel en http://%s\n", listener.Addr())
	select {
	case <-ctx.Done():
		// Drain in-flight HTTP requests before closing SQLite.
		drain, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := srv.Shutdown(drain); err != nil {
			_ = srv.Close()
			return err
		}
		return nil
	case err := <-finished:
		return err
	}
}
