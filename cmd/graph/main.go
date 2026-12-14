// Command graph builds a regional OSRM MLD graph from a verified local extract.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"math"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type options struct {
	input, output, sha256, image, engine, connection, memory string
	threads                                                  int
}

func checksum(filename string) (string, int64, error) {
	file, err := os.Open(filename)
	if err != nil {
		return "", 0, err
	}
	defer file.Close()
	h := sha256.New()
	n, err := io.Copy(h, file)
	return hex.EncodeToString(h.Sum(nil)), n, err
}
func graphSize(graph, pattern string, save bool) (int64, error) {
	files, err := filepath.Glob(filepath.Join(graph, pattern))
	if err != nil {
		return 0, err
	}
	var total int64
	var lines strings.Builder
	for _, path := range files {
		info, err := os.Lstat(path)
		if err != nil {
			return 0, err
		}
		if !info.Mode().IsRegular() {
			return 0, fmt.Errorf("componente no válido: %s", path)
		}
		total += info.Size()
		if save {
			sha, _, err := checksum(path)
			if err != nil {
				return 0, err
			}
			fmt.Fprintf(&lines, "%s  %s\n", sha, filepath.Base(path))
		}
	}
	if save {
		err = os.WriteFile(filepath.Join(graph, "graph.sha256"), []byte(lines.String()), 0644)
	}
	return total, err
}
func copyExtract(source, target string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(target, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	closeErr := out.Close()
	if err != nil {
		return err
	}
	return closeErr
}

var imageDigest = regexp.MustCompile(`^(sha256:)?[0-9a-f]{64}$`)
var peakMemory = regexp.MustCompile(`(?m)^memory_peak=(\d+)$`)

func (o options) build() error {
	if o.input == "" || o.output == "" || o.sha256 == "" || o.image == "" || o.memory == "" || o.engine != "docker" && o.engine != "podman" || o.threads < 1 || o.threads > 8 {
		return fmt.Errorf("revisa los parámetros de construcción, motor e hilos (1 a 8)")
	}
	source, err := filepath.EvalSymlinks(o.input)
	if err != nil {
		return err
	}
	output, err := filepath.Abs(o.output)
	if err != nil {
		return err
	}
	if _, err = os.Lstat(output); !os.IsNotExist(err) {
		return fmt.Errorf("se requiere un destino nuevo")
	}
	filename := "region.osm"
	if strings.HasSuffix(source, ".osm.pbf") {
		filename += ".pbf"
	} else if !strings.HasSuffix(source, ".osm") {
		return fmt.Errorf("se requiere un extracto OSM")
	}
	calculated, size, err := checksum(source)
	if err != nil {
		return err
	}
	if calculated != o.sha256 {
		return fmt.Errorf("el SHA-256 del extracto no coincide")
	}
	cli := func(args ...string) *exec.Cmd {
		if o.connection != "" {
			args = append([]string{"--connection", o.connection}, args...)
		}
		return exec.Command(o.engine, args...)
	}
	result, err := cli("image", "inspect", "--format", "{{.Id}}", o.image).Output()
	if err != nil {
		return err
	}
	imageID := strings.TrimSpace(string(result))
	if !imageDigest.MatchString(imageID) {
		return fmt.Errorf("no se pudo fijar la imagen local del motor")
	}
	parent := filepath.Dir(output)
	if err = os.MkdirAll(parent, 0755); err != nil {
		return err
	}
	folder, err := os.MkdirTemp(parent, ".osrm-build-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(folder)
	graph := filepath.Join(folder, "graph")
	if err = os.Mkdir(graph, 0755); err != nil {
		return err
	}
	pbf := filepath.Join(graph, filename)
	if err = copyExtract(source, pbf); err != nil {
		return err
	}
	stages := map[string]any{}
	report := map[string]any{"source": filepath.Base(source), "sha256": calculated, "source_bytes": size, "image_id": imageID, "threads": o.threads, "memory_limit": o.memory, "stages": stages}
	threads := strconv.Itoa(o.threads)
	recipe := []struct {
		name string
		args []string
	}{
		{"extract", []string{"osrm-extract", "-p", "/opt/car.lua", "/data/" + filename}},
		{"partition", []string{"osrm-partition", "/data/region.osrm"}},
		{"customize", []string{"osrm-customize", "/data/region.osrm"}},
	}
	for _, step := range recipe {
		args := []string{"run", "--rm", "--network=none", "--read-only", "--cap-drop=ALL", "--security-opt=no-new-privileges", "--memory", o.memory, "--cpus", threads, "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=128m"}
		if o.engine == "podman" {
			args = append(args, "--userns", "keep-id:uid=1001,gid=1001")
		} else {
			args = append(args, "--user", fmt.Sprintf("%d:%d", os.Getuid(), os.Getgid()))
		}
		args = append(args, "-v", graph+":/data:rw,Z", "--entrypoint", "sh", imageID, "-ec", `"$@"; if test -r /sys/fs/cgroup/memory.peak; then printf "memory_peak="; cat /sys/fs/cgroup/memory.peak; fi`, "sh")
		args = append(args, step.args...)
		args = append(args, "-t", threads)
		fmt.Printf("Procesando %s…\n", step.name)
		start := time.Now()
		out, err := cli(args...).CombinedOutput()
		if err != nil {
			return fmt.Errorf("falló %s (%w): %s", step.name, err, out[max(0, len(out)-4000):])
		}
		var peak any
		if m := peakMemory.FindSubmatch(out); m != nil {
			peak, _ = strconv.ParseInt(string(m[1]), 10, 64)
		}
		n, err := graphSize(graph, "region.osrm*", false)
		if err != nil {
			return err
		}
		stages[step.name] = map[string]any{"seconds": math.Round(time.Since(start).Seconds()*100) / 100, "peak_bytes": peak, "graph_bytes_after_stage": n}
		fmt.Println(step.name, stages[step.name])
	}
	if err = os.Remove(pbf); err != nil {
		return err
	}
	for _, suffix := range []string{"partition", "cells", "cell_metrics", "mldgr"} {
		if info, e := os.Lstat(filepath.Join(graph, "region.osrm."+suffix)); e != nil || !info.Mode().IsRegular() {
			return fmt.Errorf("falta el componente MLD %s", suffix)
		}
	}
	report["graph_bytes"], err = graphSize(graph, "region.osrm.*", true)
	if err != nil {
		return err
	}
	data, err := json.MarshalIndent(report, "", "  ")
	if err != nil {
		return err
	}
	if err = os.WriteFile(filepath.Join(graph, "build.json"), append(data, '\n'), 0644); err != nil {
		return err
	}
	if err = os.Rename(graph, output); err != nil {
		return err
	}
	fmt.Println(string(data))
	return nil
}
func main() {
	log.SetFlags(0)
	var o options
	flag.StringVar(&o.input, "input", "", "extracto local .osm o .osm.pbf")
	flag.StringVar(&o.output, "output", "", "directorio de salida nuevo")
	flag.StringVar(&o.sha256, "sha256", "", "SHA-256 del extracto")
	flag.StringVar(&o.image, "image", "", "imagen local verificada del motor")
	flag.StringVar(&o.engine, "engine", "podman", "motor docker o podman")
	flag.StringVar(&o.connection, "connection", "", "conexión del motor")
	flag.IntVar(&o.threads, "threads", 2, "hilos por fase, entre 1 y 8")
	flag.StringVar(&o.memory, "memory", "", "límite de memoria por fase")
	flag.Parse()
	if flag.NArg() != 0 {
		flag.Usage()
		os.Exit(2)
	}
	if err := o.build(); err != nil {
		log.Fatal(err)
	}
}
