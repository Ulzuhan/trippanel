package main

import (
	"fmt"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"time"
)

// The smoke test can only target a private loopback registry created here.
func registryLab(app, routing string) {
	dir, e := os.MkdirTemp("", "trip-registry-")
	check(e)
	defer os.RemoveAll(dir)
	cert, key := filepath.Join(dir, "cert.pem"), filepath.Join(dir, "key.pem")
	check(exec.Command("openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1", "-keyout", key, "-out", cert).Run())
	listener, e := net.Listen("tcp4", "127.0.0.1:0")
	check(e)
	origin := listener.Addr().String()
	conf := filepath.Join(dir, "registry.json")
	write(conf, encode(object{"version": "0.1", "log": object{"level": "error", "accesslog": object{"disabled": true}}, "storage": object{"filesystem": object{"rootdirectory": filepath.Join(dir, "blobs")}}, "http": object{"addr": origin, "tls": object{"certificate": cert, "key": key}}}))
	check(os.Setenv("SSL_CERT_FILE", cert))
	check(os.Setenv("NO_PROXY", "127.0.0.1"))
	check(os.Setenv("no_proxy", "127.0.0.1"))
	binary, e := exec.LookPath("docker-registry")
	if e != nil {
		binary = "registry"
	}
	cmd := exec.Command(binary, "serve", conf)
	cmd.Stderr = os.Stderr
	cmd.Stdout = os.Stdout
	check(listener.Close())
	check(cmd.Start())
	defer func() { cmd.Process.Kill(); cmd.Wait() }()
	for range 150 {
		if conn, err := net.DialTimeout("tcp", origin, time.Second); err == nil {
			conn.Close()
			break
		}
		time.Sleep(100 * time.Millisecond)
	}
	base := origin + "/trippanel"
	refs := []string{}
	single := ""
	copyImage := func(from, to string) { run(nil, "skopeo", "copy", "--all", "--preserve-digests", from, "docker://"+to) }
	for i, layout := range []string{routing, app} {
		ref := []string{base + "-routing", base}[i]
		source := "oci:" + layout + ":verified"
		raw := run(nil, "skopeo", "inspect", "--raw", source)
		platforms := map[string]int{}
		for _, b := range decode[ociIndex](raw).Manifests {
			d := decode[descriptor](b)
			if d.Platform.OS == "linux" {
				platforms[d.Platform.Architecture]++
				if d.Platform.Architecture == "amd64" {
					single = d.Digest
				}
			}
		}
		require(len(platforms) == 2 && platforms["amd64"] == 1 && platforms["arm64"] == 1, "Falta una arquitectura")
		refs = append(refs, ref+"@"+sum(raw))
		copyImage(source, ref+":candidate")
	}
	for _, tag := range []string{"v0.0.1", "v0.0.1", "v0.0.2"} {
		if tag == "v0.0.2" {
			copyImage("docker://"+refs[0], base+"-routing:0.0.2")
		}
		promotePair(base, tag, refs[0], refs[1])
	}
	copyImage("docker://"+base+"@"+single, base+":0.0.3")
	func() {
		defer func() {
			reason := recover()
			require(reason == "Ya existe otra imagen con ese tag", "No se rechazó el conflicto previsto")
		}()
		promotePair(base, "v0.0.3", refs[0], refs[1])
	}()
	tags := string(run(nil, "skopeo", "list-tags", "docker://"+base+"-routing"))
	require(!strings.Contains(tags, "0.0.3") && remote(base+":0.0.3") == single, "Promoción parcial ante un conflicto")
	fmt.Println("Promoción, reintento y recuperación de ambos índices verificados en el registro TLS de prueba.")
}
