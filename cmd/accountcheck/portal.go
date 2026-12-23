package main

import (
	"bytes"
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/sha256"
	"crypto/tls"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/base64"
	"encoding/pem"
	"fmt"
	"io"
	"log"
	"maps"
	"math/big"
	"net"
	"net/http"
	"net/http/httputil"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"
)

func (l *lab) certificate(hosts []string) (tls.Certificate, string) {
	now := time.Now()
	rootKey, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	check(err)
	ca := &x509.Certificate{SerialNumber: big.NewInt(1), Subject: pkix.Name{CommonName: "TripPanel local CA"}, NotBefore: now.Add(-time.Minute), NotAfter: now.Add(24 * time.Hour), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign | x509.KeyUsageCRLSign}
	root, err := x509.CreateCertificate(rand.Reader, ca, ca, &rootKey.PublicKey, rootKey)
	check(err)
	check(os.WriteFile(filepath.Join(l.dir, "ca.pem"), pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: root}), 0644))
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	check(err)
	leaf := &x509.Certificate{SerialNumber: big.NewInt(2), Subject: pkix.Name{CommonName: "TripPanel local"}, NotBefore: ca.NotBefore, NotAfter: ca.NotAfter,
		DNSNames: hosts, IPAddresses: []net.IP{net.ParseIP("127.0.0.1")}, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}, KeyUsage: x509.KeyUsageDigitalSignature, BasicConstraintsValid: true}
	der, err := x509.CreateCertificate(rand.Reader, leaf, ca, &key.PublicKey, rootKey)
	check(err)
	public, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	check(err)
	pin := sha256.Sum256(public)
	return tls.Certificate{Certificate: [][]byte{der, root}, PrivateKey: key}, base64.StdEncoding.EncodeToString(pin[:])
}

// Two independent loopback gateways. The public one excludes administrative
// endpoints. Only the portal can use the second listener to administer users.
type gateway struct {
	public       bool
	issuer, auth string
	sites        map[string]string
	routes       sync.Map
}

const assistantHost = "assistant.example"

var privateAuthPath = regexp.MustCompile(`^/auth/v1/(admin|signup|recover|resend|magiclink|otp|invite|reauthenticate|user)(/|$)`)

func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	host, _, err := net.SplitHostPort(r.Host)
	if err != nil {
		host = r.Host
	}
	if g.public && host == assistantHost && r.Method == "GET" && r.URL.Path == "/callback" {
		w.Header().Set("Cache-Control", "no-store")
		_, _ = io.WriteString(w, "ok")
		return
	}
	upstream := g.sites[host]
	isAuth := host == g.issuer || host == "127.0.0.1"
	if isAuth {
		if !strings.HasPrefix(r.URL.Path, "/auth/v1/") || g.public && privateAuthPath.MatchString(r.URL.Path) {
			http.NotFound(w, r)
			return
		}
		upstream = g.auth
	}
	if upstream == "" {
		http.NotFound(w, r)
		return
	}
	proxy := &httputil.ReverseProxy{Rewrite: func(p *httputil.ProxyRequest) {
		p.SetURL(urlOf(upstream))
		p.Out.Host = p.In.Host
		p.Out.Header.Set("X-Forwarded-Proto", "https")
		if isAuth {
			p.Out.URL.Path = strings.TrimPrefix(p.Out.URL.Path, "/auth/v1")
			p.Out.URL.RawPath = ""
			if !g.public {
				p.Out.Host = g.issuer
			}
		}
	}, ModifyResponse: func(response *http.Response) error {
		if response.StatusCode == 200 && g.public && host == "127.0.0.1" {
			g.routes.Store(r.Method+" "+r.URL.Path, true)
		}
		return nil
	}, ErrorLog: log.New(io.Discard, "", 0)}
	proxy.ServeHTTP(w, r)
}

func startGateway(listener net.Listener, g *gateway, cert tls.Certificate, secure bool) func() {
	srv := &http.Server{Handler: g, ReadHeaderTimeout: 10 * time.Second, ErrorLog: log.New(io.Discard, "", 0)}
	if secure {
		listener = tls.NewListener(listener, &tls.Config{Certificates: []tls.Certificate{cert}, MinVersion: tls.VersionTLS12})
	}
	go func() { _ = srv.Serve(listener) }()
	return func() { srv.Close() }
}

func (l *lab) portalApp(env map[string]string, port string) func() {
	if l.image == "" {
		command(l.root, nil, nil, "go", "build", "-o", l.dir+"/trippanel", "./cmd/trippanel")
		return start(l.root, processEnv(env), l.dir+"/trippanel", "--db", l.dir+"/trip.db", "--port", port)
	}
	flags := []string{"run", "-d", "--pull=never", "--network=host", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--pids-limit=120", "--memory=384m", "--memory-swap=384m",
		"--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=96m", "--tmpfs", "/data:rw,uid=1001,gid=1001,mode=0700,size=32m",
		"--mount", "type=bind,src=" + l.dir + "/ca.pem,dst=/tmp/portal-ca.pem,readonly"}
	env["SSL_CERT_FILE"] = "/tmp/portal-ca.pem"
	tmpEnv := os.Environ()
	for k, v := range env {
		flags = append(flags, "--env", k)
		tmpEnv = append(tmpEnv, k+"="+v)
	}
	flags = append(flags, l.image, "trippanel", "--listen", "127.0.0.1", "--port", port, "--db", "/data/trip.db")
	container := strings.TrimSpace(string(command(l.root, tmpEnv, nil, "docker", flags...)))
	return func() {
		defer command(l.root, nil, nil, "docker", "rm", "-fv", container)
		image := strings.TrimSpace(string(command(l.root, nil, nil, "docker", "inspect", "-f", "{{.Image}}", container)))
		must(image == l.image, "La imagen de la prueba no coincide")
		counter := func(name string) string {
			return strings.TrimSpace(string(command(l.root, nil, nil, "docker", "exec", container, "cat", "/sys/fs/cgroup/memory."+name)))
		}
		must(counter("swap.max") == "0" && regexp.MustCompile(`(?m)^oom_kill 0$`).MatchString(counter("events")), "Memoria inesperada en la prueba del portal")
		fmt.Printf("Account en Chromium · pico de TripPanel %s bytes · cero muertes OOM\n", counter("peak"))
	}
}

func (l *lab) testPortal() {
	// Account 0013 requires an actual product hostname. The browser resolves
	// these names only to the isolated loopback gateway, even without a site.
	domain, tripHost := "kaicorplabs.com", "trippanel.kaicorplabs.com"
	var site any
	if l.landing != 0 {
		site = "https://" + domain
	}
	issuerHost, portalHost := "id."+domain, "account."+domain
	appURL, accountURL := "https://"+tripHost, "https://"+portalHost
	public, private, portal, app := socket(), socket(), socket(), socket()
	defer public.Close()
	defer private.Close()
	defer portal.Close()
	defer app.Close()
	publicPort, portalPort, appPort := port(public), port(portal), port(app)
	stopAuth := l.startAuth("https://"+issuerHost+"/auth/v1", accountURL)
	defer stopAuth()
	ready(local, l.auth+"/health")
	cert, pin := l.certificate([]string{domain, tripHost, portalHost, issuerHost, assistantHost})
	edge := &gateway{public: true, issuer: issuerHost, auth: l.auth, sites: map[string]string{tripHost: origin(appPort), portalHost: origin(portalPort)}}
	if l.landing != 0 {
		edge.sites[domain] = origin(strconv.Itoa(l.landing))
	}
	stopEdge := startGateway(public, edge, cert, true)
	defer stopEdge()
	// Darwin uses the OS keychain for Go's system roots. The portal's documented
	// test-only loopback mode avoids installing a CA in the user's keychain.
	privateTLS := runtime.GOOS != "darwin"
	stopPrivate := startGateway(private, &gateway{issuer: issuerHost, auth: l.auth}, cert, privateTLS)
	defer stopPrivate()
	accountGateway := "https://" + private.Addr().String() + "/auth/v1"
	if !privateTLS {
		accountGateway = origin(port(private)) + "/auth/v1"
	}
	registration := l.register(appURL + callback)
	password, migrationPW, runtimePW := secret(24), hexKey(24), hexKey(24)
	bootstrap := "\\set account_password " + runtimePW + "\n\\set account_migration_password " + migrationPW + "\n" + string(read(filepath.Join(l.accountSource, "db", "bootstrap.sql")))
	l.sql(bootstrap)
	ca := l.dir + "/ca.pem"
	accountEnv := map[string]string{
		"SSL_CERT_FILE": ca, "PORT": portalPort, "HOSTNAME": "127.0.0.1", "ACCOUNT_PUBLIC_URL": accountURL,
		"ACCOUNT_GOTRUE_URL": accountGateway, "ACCOUNT_ANON_KEY": l.anon, "ACCOUNT_SERVICE_KEY": l.admin,
		"ACCOUNT_DATABASE_URL": l.database("account", runtimePW), "ACCOUNT_SESSION_KEY": hexKey(32),
		"ACCOUNT_EMAIL_LINK_TTL_SECONDS": emailLinkSeconds, "GOTRUE_MAILER_OTP_EXP": emailLinkSeconds, "ACCOUNT_UNCONFIRMED_DAYS": "0",
	}
	if !privateTLS {
		accountEnv["ACCOUNT_GOTRUE_INSECURE_HTTP"] = "1"
	}
	migration := maps.Clone(accountEnv)
	migration["ACCOUNT_MIGRATION_DATABASE_URL"] = l.database("account_migrator", migrationPW)
	command(l.dir, processEnv(migration), nil, l.accountBin, "migrar")
	l.sql(bootstrap)
	l.sql("INSERT INTO account.grupos(nombre,titulo,tipo,solicitable) VALUES ('account-admin','Admin','rol',false);")
	people := map[string]string{"owner": "alex@example.test", "reader": "noa@example.test", "guest": "luz@example.test", "reviewer": "revisor@example.test"}
	for _, email := range people {
		request(local, l.auth+"/signup", object{"email": email, "password": password}, "", 200)
	}
	l.sql("INSERT INTO account.grupos(nombre,titulo,tipo,solicitable,url) VALUES ('trippanel','TripPanel','herramienta',true,'" + appURL + "'),('otra-herramienta','Otra herramienta','herramienta',true,'');")
	account := func(args ...string) { command(l.dir, processEnv(accountEnv), nil, l.accountBin, args...) }
	account("vincular", "trippanel", text(registration["client_id"]))
	account("aprobar", people["owner"], "trippanel")
	account("aprobar", people["reader"], "otra-herramienta")
	account("admin", people["reviewer"])
	check(portal.Close())
	stopPortal := start(l.dir, processEnv(accountEnv), l.accountBin)
	defer stopPortal()
	ready(local, origin(portalPort)+"/api/health")
	appEnv := map[string]string{"SSL_CERT_FILE": ca, "TRIPPANEL_AUTH_MODE": "account", "TRIPPANEL_OIDC_ISSUER": l.issuer,
		"TRIPPANEL_OIDC_INTERNAL_BASE": "https://" + public.Addr().String(), "TRIPPANEL_OIDC_CLIENT_ID": text(registration["client_id"]),
		"TRIPPANEL_OIDC_CLIENT_SECRET": text(registration["client_secret"]), "TRIPPANEL_OIDC_REQUIRED_GROUP": "trippanel",
		"TRIPPANEL_OIDC_REDIRECT_URI": appURL + callback, "TRIPPANEL_ACCOUNT_URL": accountURL,
		"TRIPPANEL_MCP_SELF_SERVICE": "1"}
	check(app.Close())
	stopApp := l.portalApp(appEnv, appPort)
	defer stopApp()
	ready(local, origin(appPort)+"/healthz")
	home := l.dir + "/browser"
	check(os.Mkdir(home, 0700))
	if runtime.GOOS == "linux" {
		nss, xdg := home+"/.pki/nssdb", home+"/.local/share/pki"
		check(os.MkdirAll(nss, 0700))
		check(os.MkdirAll(xdg, 0700))
		check(os.Symlink(nss, xdg+"/nssdb"))
		command(l.dir, nil, nil, "certutil", "-d", "sql:"+nss, "-N", "--empty-password")
		command(l.dir, nil, nil, "certutil", "-d", "sql:"+nss, "-A", "-t", "C,,", "-n", "TripPanel CI", "-i", ca)
	}
	browser := func(revoked bool) {
		ctx, cancel := context.WithTimeout(context.Background(), 150*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, "node", "tests/account_portal_browser.cjs")
		cmd.Stdin = bytes.NewReader(jsonData(object{"app": appURL, "portal": accountURL, "issuer": l.issuer, "people": people, "password": password,
			"assistant": "https://" + assistantHost + "/callback",
			"site":      site, "home": home, "pin": pin, "edgePort": portNumber(publicPort), "revoked": revoked}))
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		check(cmd.Run())
	}
	browser(false)
	account("revocar", people["owner"], "trippanel")
	browser(true)
	for _, route := range []string{"GET /auth/v1/.well-known/openid-configuration", "GET /auth/v1/.well-known/jwks.json", "POST /auth/v1/oauth/token", "GET /auth/v1/oauth/userinfo"} {
		_, ok := edge.routes.Load(route)
		must(ok, "Falta petición a la pasarela pública "+route)
	}
	fmt.Println("TripPanel completó discovery, claves, canje y UserInfo mediante el portal de Account.")
}
func portNumber(s string) int { n, err := strconv.Atoi(s); check(err); return n }
