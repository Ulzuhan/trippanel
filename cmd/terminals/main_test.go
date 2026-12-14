package main

import (
	"bytes"
	"os"
	"testing"
)

func TestReproducibleGeometry(t *testing.T) {
	fixture, err := os.ReadFile("../../fixtures/terminales-filipinas.json")
	if err != nil {
		t.Fatal(err)
	}
	want, err := os.ReadFile("../../web/terminal-geometry.json")
	if err != nil {
		t.Fatal(err)
	}
	got, err := generate(fixture)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(want, got) {
		t.Fatal("web/terminal-geometry.json differs from the pinned extract. Regenerate with go run ./cmd/terminals fixtures/terminales-filipinas.json web/terminal-geometry.json")
	}
}
