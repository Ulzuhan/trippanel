// Command release verifies and promotes the exact OCI artifacts tested by CI.
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	_ "embed"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"log"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"
)

const repo = "Ulzuhan/trippanel"
const image = "ghcr.io/ulzuhan/trippanel"
const publisher = ".github/workflows/docker.yml"
const indexType = "application/vnd.oci.image.index.v1+json"

type object = map[string]any

var digestRE = regexp.MustCompile(`^sha256:[a-f0-9]{64}$`)
var shaRE = regexp.MustCompile(`^[a-f0-9]{40}$`)
var tagRE = regexp.MustCompile(`^v(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})\.(0|[1-9][0-9]{0,3})$`)

func check(e error) {
	if e != nil {
		panic(e)
	}
}
func require(ok bool, s string) {
	if !ok {
		panic(s)
	}
}
func encode(v any) []byte      { b, e := json.Marshal(v); check(e); return b }
func read(p string) []byte     { b, e := os.ReadFile(p); check(e); return b }
func write(p string, b []byte) { check(os.WriteFile(p, b, 0644)) }
func run(input []byte, tool string, args ...string) []byte {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	cmd := exec.CommandContext(ctx, tool, args...)
	cmd.Stdin = bytes.NewReader(input)
	cmd.Stderr = os.Stderr
	b, err := cmd.Output()
	check(err)
	return b
}
func git(args ...string) string { return strings.TrimSpace(string(run(nil, "git", args...))) }
func sum(b []byte) string       { return fmt.Sprintf("sha256:%x", sha256.Sum256(b)) }
func decode[T any](b []byte) T  { var v T; check(json.Unmarshal(b, &v)); return v }

type descriptor struct {
	Digest      string
	Size        int64
	Annotations map[string]string
	Platform    struct{ OS, Architecture string }
}
type ociIndex struct {
	SchemaVersion int
	MediaType     string
	Manifests     []json.RawMessage
}
type ociManifest struct {
	Config descriptor
	Layers []descriptor
}
type ociConfig struct {
	OS, Architecture string
	Config           struct{ Labels map[string]string }
}
type statement struct {
	PredicateType string
	Subject       []struct{ Digest map[string]string }
}

func blob(layout string, d descriptor) string {
	require(digestRE.MatchString(d.Digest), "Digest OCI inválido")
	p := filepath.Join(layout, "blobs", "sha256", d.Digest[7:])
	info, e := os.Lstat(p)
	check(e)
	require(info.Mode().IsRegular() && info.Size() == d.Size, "Tamaño OCI incorrecto")
	f, e := os.Open(p)
	check(e)
	defer f.Close()
	h := sha256.New()
	_, e = io.Copy(h, f)
	check(e)
	require(fmt.Sprintf("sha256:%x", h.Sum(nil)) == d.Digest, "Contenido OCI incorrecto")
	return p
}
func verify(layout, digest, arch, revision, previous, component string) (string, ociIndex) {
	require(digestRE.MatchString(digest) && shaRE.MatchString(revision), "Identidad de build no válida")
	require(arch == "amd64" || arch == "arm64", "Arquitectura no admitida")
	require(component == "trippanel" || component == "trippanel-routing", "Componente no válido")
	raw := read(filepath.Join(layout, "index.json"))
	root := decode[ociIndex](raw)
	if sum(raw) != digest {
		require(len(root.Manifests) == 1, "Índice OCI inesperado")
		d := decode[descriptor](root.Manifests[0])
		require(d.Digest == digest, "Índice distinto del build")
		root = decode[ociIndex](read(blob(layout, d)))
	}
	require(root.MediaType == indexType && root.SchemaVersion == 2, "Se requiere un índice OCI")
	runtime, config := "", ""
	predicates := map[string]map[string]bool{}
	for _, item := range root.Manifests {
		d := decode[descriptor](item)
		manifest := decode[ociManifest](read(blob(layout, d)))
		cfg := decode[ociConfig](read(blob(layout, manifest.Config)))
		attestation := d.Annotations["vnd.docker.reference.type"] == "attestation-manifest"
		for _, layer := range manifest.Layers {
			p := blob(layout, layer)
			if attestation {
				ref := d.Annotations["vnd.docker.reference.digest"]
				require(digestRE.MatchString(ref), "Sujeto OCI inválido")
				s := decode[statement](read(p))
				found := false
				for _, subject := range s.Subject {
					if subject.Digest["sha256"] == ref[7:] {
						found = true
					}
				}
				require(found, "La atestación corresponde a otra imagen")
				if predicates[ref] == nil {
					predicates[ref] = map[string]bool{}
				}
				predicates[ref][s.PredicateType] = true
			}
		}
		if attestation {
			continue
		}
		require(runtime == "" && d.Platform.OS == "linux" && d.Platform.Architecture == arch && cfg.OS == "linux" && cfg.Architecture == arch, "Plataforma incorrecta o duplicada")
		labels := cfg.Config.Labels
		require(labels["io.kaicorp.trippanel.component"] == component && labels["org.opencontainers.image.revision"] == revision && labels["io.kaicorp.trippanel.rollback-image"] == previous, "Etiquetas de imagen incorrectas")
		runtime, config = d.Digest, manifest.Config.Digest
	}
	types := predicates[runtime]
	provenance := false
	for k := range types {
		if strings.HasPrefix(k, "https://slsa.dev/provenance/") {
			provenance = true
		}
	}
	require(runtime != "" && len(predicates) == 1 && types["https://spdx.dev/Document"] && provenance, "Falta la procedencia o el inventario de software")
	return config, root
}
func merge(inputs map[string]string, out, revision, previous, component string) string {
	dir := filepath.Join(out, "blobs", "sha256")
	check(os.Mkdir(out, 0755))
	check(os.MkdirAll(dir, 0755))
	manifests := []json.RawMessage{}
	for _, arch := range []string{"amd64", "arm64"} {
		root := inputs[arch]
		layout := filepath.Join(root, "oci")
		_, index := verify(layout, strings.TrimSpace(string(read(filepath.Join(root, "digest.txt")))), arch, revision, previous, component)
		manifests = append(manifests, index.Manifests...)
		source := filepath.Join(layout, "blobs", "sha256")
		files, e := os.ReadDir(source)
		check(e)
		for _, f := range files {
			require(digestRE.MatchString("sha256:"+f.Name()) && f.Type().IsRegular(), "Entrada OCI incorrecta")
			if err := os.Link(filepath.Join(source, f.Name()), filepath.Join(dir, f.Name())); err != nil && !os.IsExist(err) {
				check(err)
			}
		}
	}
	data := encode(object{"schemaVersion": 2, "mediaType": indexType, "manifests": manifests})
	digest := sum(data)
	write(filepath.Join(dir, digest[7:]), data)
	ref := object{"mediaType": indexType, "digest": digest, "size": len(data), "annotations": object{"org.opencontainers.image.ref.name": "verified"}}
	write(filepath.Join(out, "index.json"), encode(object{"schemaVersion": 2, "manifests": []object{ref}}))
	write(filepath.Join(out, "oci-layout"), []byte(`{"imageLayoutVersion":"1.0.0"}`))
	return digest
}
func remote(ref string) string {
	raw := run(nil, "skopeo", "inspect", "--raw", "docker://"+ref)
	require(len(raw) > 0, "El registro no devolvió ningún manifiesto")
	return sum(raw)
}
func promote(tag, routing, app string) { promotePair(image, tag, routing, app) }
func promotePair(base, tag, routing, app string) {
	require(tagRE.MatchString(tag), "Tag no válido")
	type transfer struct{ src, dest, digest string }
	var pending []transfer
	for i, ref := range []string{routing, app} {
		name, digest, _ := strings.Cut(ref, "@")
		require(name == []string{base + "-routing", base}[i] && digestRE.MatchString(digest), "Referencia no válida")
		require(remote(ref) == digest, "El registro sirve otro manifiesto")
		tags := decode[struct{ Tags []string }](run(nil, "skopeo", "list-tags", "docker://"+name)).Tags
		target := name + ":" + tag[1:]
		if slices.Contains(tags, tag[1:]) {
			require(remote(target) == digest, "Ya existe otra imagen con ese tag")
		} else {
			pending = append(pending, transfer{ref, target, digest})
		}
	}
	for _, p := range pending {
		run(nil, "skopeo", "copy", "--all", "--preserve-digests", "docker://"+p.src, "docker://"+p.dest)
		require(remote(p.dest) == p.digest, "Ha cambiado el digest durante la promoción")
	}
}

//go:embed published.json
var published []byte

type pin struct {
	Commit, Fingerprint string
	Run                 int64
}
type workflowRun struct {
	ID                              int64
	HeadSHA                         string `json:"head_sha"`
	Branch                          string `json:"head_branch"`
	Path, Event, Status, Conclusion string
	Repository                      struct {
		Full string `json:"full_name"`
	} `json:"head_repository"`
}

func publication(tag, commit string) string {
	p, ok := decode[map[string]pin](published)[tag]
	if !ok || p.Commit != commit {
		return commit
	}
	r := decode[workflowRun](run(nil, "gh", "api", fmt.Sprintf("repos/%s/actions/runs/%d", repo, p.Run)))
	require(r.ID == p.Run && r.Branch == tag && r.Path == publisher && r.Repository.Full == repo && r.Event == "push" && r.Status == "completed" && r.Conclusion == "success" && shaRE.MatchString(r.HeadSHA) && sum([]byte(r.HeadSHA))[7:] == p.Fingerprint, "Publicación histórica sin verificar")
	return r.HeadSHA
}
func runs(workflow, commit, branch string) []workflowRun {
	url := fmt.Sprintf("repos/%s/actions/workflows/%s/runs?head_sha=%s&event=push&per_page=100", repo, filepath.Base(workflow), commit)
	pages := decode[[]struct {
		Runs []workflowRun `json:"workflow_runs"`
	}](run(nil, "gh", "api", "--paginate", "--slurp", url))
	var result []workflowRun
	for _, page := range pages {
		for _, r := range page.Runs {
			if r.Path == workflow && r.HeadSHA == commit && r.Event == "push" && r.Branch == branch && r.Repository.Full == repo {
				result = append(result, r)
			}
		}
	}
	slices.SortFunc(result, func(a, b workflowRun) int { return int(b.ID - a.ID) })
	return result
}
func version(tag string) int64 {
	m := tagRE.FindStringSubmatch(tag)
	require(m != nil, "Se requiere un tag estable vX.Y.Z")
	var n int64
	for _, x := range m[1:] {
		part, e := strconv.Atoi(x)
		check(e)
		n = n*10000 + int64(part)
	}
	return n
}
func tags(ancestor string) []string {
	args := []string{"tag", "--list", "v*"}
	if ancestor != "" {
		args = append(args, "--merged", ancestor)
	}
	var result []string
	for _, tag := range strings.Fields(git(args...)) {
		if tagRE.MatchString(tag) {
			result = append(result, tag)
		}
	}
	slices.SortFunc(result, func(a, b string) int { return int(version(b) - version(a)) })
	return result
}
func released(tag, commit string) bool {
	history := runs(publisher, commit, tag)
	for _, r := range history {
		if r.Conclusion == "success" {
			return true
		}
	}
	require(len(history) > 0, "Falta el historial de publicación de "+tag)
	for _, r := range history {
		require(r.Status == "completed", "Publicación pendiente de "+tag)
	}
	return false
}

// First release able to check a browser session with Account.
func requireSessionReturn(previousTag string) {
	require(previousTag != "" && version(previousTag) >= version("v0.19.0"), "El retorno requiere TripPanel v0.19.0 o posterior para validar sesiones con Account")
}

func gate(tag, commit string) {
	current := version(tag)
	require(shaRE.MatchString(commit) && git("rev-parse", tag+"^{commit}") == commit, "El tag y el commit no coinciden")
	git("merge-base", "--is-ancestor", commit, "origin/main")
	require(string(read("VERSION")) == tag[1:]+"\n", "VERSION incorrecta")
	p := decode[map[string]string](read("release/deploy.json"))
	for k := range p {
		require(k == "deploy" || k == "reason", "Política de promoción inválida")
	}
	manual := p["deploy"] == "manual"
	require(p["deploy"] == "auto" || manual && len(p["reason"]) > 0 && len([]rune(p["reason"])) <= 300, "Política de promoción inválida")
	raw, e := os.ReadFile("release/rollback-image")
	if !os.IsNotExist(e) {
		check(e)
	}
	previous := strings.TrimSpace(string(raw))
	for _, t := range tags("") {
		if version(t) >= current {
			continue
		}
		c := publication(t, git("rev-parse", t+"^{commit}"))
		if !released(t, c) {
			continue
		}
		requireSessionReturn(t)
		require(previous == image+"@"+remote(image+":"+t[1:]), "La pareja de retorno no coincide con la release anterior")
		run(nil, "gh", "attestation", "verify", "oci://"+previous, "--repo", repo, "--signer-workflow", repo+"/"+publisher, "--source-digest", c, "--source-ref", "refs/tags/"+t, "--deny-self-hosted-runners")
		return
	}
	requireSessionReturn("")
}
func main() {
	log.SetFlags(0)
	defer func() {
		if e := recover(); e != nil {
			log.Fatal(e)
		}
	}()
	require(len(os.Args) > 1, "Falta la operación de release")
	f := flag.NewFlagSet("release", flag.ExitOnError)
	v := map[string]*string{}
	for _, name := range strings.Fields("app layout digest arch revision previous component amd64 arm64 output tag commit routing application out decision") {
		v[name] = f.String(name, "", name)
	}
	dry := f.Bool("dry-run", false, "simular")
	check(f.Parse(os.Args[2:]))
	a := map[string]string{}
	for k, p := range v {
		a[k] = *p
	}
	switch os.Args[1] {
	case "verify":
		id, _ := verify(a["layout"], a["digest"], a["arch"], a["revision"], a["previous"], a["component"])
		fmt.Println(id)
	case "merge":
		fmt.Println(merge(a, a["output"], a["revision"], a["previous"], a["component"]))
	case "registry":
		registryLab(a["app"], a["routing"])
	case "gate":
		gate(a["tag"], a["commit"])
	case "promote":
		promote(a["tag"], a["routing"], a["application"])
	case "decide":
		decide(a["out"], *dry)
	case "prepare":
		prepare(loadDecision(a["decision"]))
	case "open-pr":
		openPull(loadDecision(a["decision"]))
	case "check-tag":
		checkTag(f.Arg(0))
	default:
		panic("Operación de release desconocida")
	}
}
