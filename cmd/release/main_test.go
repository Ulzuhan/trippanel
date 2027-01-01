package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

const testRevision = "0123456789abcdef0123456789abcdef01234567"

func rejected(t *testing.T, fn func()) {
	t.Helper()
	defer func() {
		if recover() == nil {
			t.Fatal("expected rejection")
		}
	}()
	fn()
}

// Build a tiny synthetic OCI export, including the nested index that BuildKit
// produces for a single platform with provenance and SBOM enabled.
func fixtureOCI(t *testing.T, arch, mode string) (string, string, string) {
	t.Helper()
	dir := t.TempDir()
	layout := filepath.Join(dir, "oci")
	blobs := filepath.Join(layout, "blobs", "sha256")
	check(os.MkdirAll(blobs, 0755))
	put := func(value any) object {
		raw := encode(value)
		hash := sum(raw)
		write(filepath.Join(blobs, hash[7:]), raw)
		return object{"digest": hash, "size": len(raw)}
	}
	labels := object{"io.kaicorp.trippanel.component": "trippanel", "org.opencontainers.image.revision": testRevision, "io.kaicorp.trippanel.rollback-image": "previous"}
	platform := object{"os": "linux", "architecture": arch}
	cfg := put(object{"os": "linux", "architecture": arch, "config": object{"Labels": labels}})
	layer := put("application")
	app := put(object{"config": cfg, "layers": []object{layer}})
	app["platform"] = platform
	subject := app["digest"].(string)[7:]
	if mode == "subject" {
		subject = sum(nil)[7:]
	}
	var attestations []object
	for _, kind := range []string{"https://spdx.dev/Document", "https://slsa.dev/provenance/v1"} {
		if mode == "missing" && strings.Contains(kind, "spdx") {
			continue
		}
		attestations = append(attestations, put(object{"predicateType": kind, "subject": []object{{"digest": object{"sha256": subject}}}}))
	}
	att := put(object{"config": put(object{}), "layers": attestations})
	att["annotations"] = object{"vnd.docker.reference.type": "attestation-manifest", "vnd.docker.reference.digest": app["digest"]}
	items := []object{app, att}
	if mode == "duplicate" {
		items = append(items, app)
	}
	idx := put(object{"schemaVersion": 2, "mediaType": indexType, "manifests": items})
	if mode == "content" {
		write(filepath.Join(blobs, layer["digest"].(string)[7:]), encode("APPLICATION"))
	}
	write(filepath.Join(layout, "index.json"), encode(object{"schemaVersion": 2, "manifests": []object{idx}}))
	digest := idx["digest"].(string)
	write(filepath.Join(dir, "digest.txt"), []byte(digest+"\n"))
	return dir, digest, cfg["digest"].(string)
}

func TestMergeVerifiesBothPlatforms(t *testing.T) {
	inputs := map[string]string{}
	for _, arch := range []string{"amd64", "arm64"} {
		dir, digest, config := fixtureOCI(t, arch, "")
		found, index := verify(filepath.Join(dir, "oci"), digest, arch, testRevision, "previous", "trippanel")
		if found != config || len(index.Manifests) != 2 {
			t.Fatal("runtime or attestations missing", arch)
		}
		inputs[arch] = dir
	}
	dest := filepath.Join(t.TempDir(), "multi")
	digest := merge(inputs, dest, testRevision, "previous", "trippanel")
	index := decode[ociIndex](read(filepath.Join(dest, "index.json")))
	ref := decode[descriptor](index.Manifests[0])
	if ref.Digest != digest || ref.Annotations["org.opencontainers.image.ref.name"] != "verified" {
		t.Fatal("missing verified digest")
	}
	joined := decode[ociIndex](read(blob(dest, ref)))
	if len(joined.Manifests) != 4 {
		t.Fatal("lost manifest")
	}
	for _, m := range joined.Manifests {
		blob(dest, decode[descriptor](m))
	}
}

func TestRejectsMismatchedBuild(t *testing.T) {
	for _, mode := range []string{"subject", "missing", "duplicate", "content", "arch", "digest", "revision", "component", "baseline"} {
		t.Run(mode, func(t *testing.T) {
			dir, digest, _ := fixtureOCI(t, "arm64", mode)
			arch, revision, component, previous := "arm64", testRevision, "trippanel", "previous"
			switch mode {
			case "arch":
				arch = "amd64"
			case "digest":
				digest = sum(nil)
			case "revision":
				revision = strings.Repeat("f", 40)
			case "component":
				component = "trippanel-routing"
			case "baseline":
				previous = "another"
			}
			rejected(t, func() { verify(filepath.Join(dir, "oci"), digest, arch, revision, previous, component) })
		})
	}
}
func TestPatchRelease(t *testing.T) {
	if next("v0.10.9") != "0.10.10" || version("v0.11.0") <= version("v0.10.99") {
		t.Fatal("patch order")
	}
	for _, tag := range []string{"v0.11.00", "0.11.0", "v0.11.1-rc.1", "v0.11.9999"} {
		rejected(t, func() { next(tag) })
	}
	if !outside("docs/guide.md") || outside("src/main.tsx") || !guarded("internal/domain/schema.sql") || !guarded("release/deploy.json") {
		t.Fatal("release classification")
	}
}

func TestReturnRequiresAccountSessions(t *testing.T) {
	for _, tag := range []string{"", "v0.18.1", "v0.19.0-rc1"} {
		rejected(t, func() { requireSessionReturn(tag) })
	}
	requireSessionReturn("v0.19.0")
	requireSessionReturn("v0.19.1")
}
