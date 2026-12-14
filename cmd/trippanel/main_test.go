package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestProbeRequiresDatabaseReady(t *testing.T) {
	for _, tt := range []struct {
		status int
		body   string
		ok     bool
	}{
		{200, `{"status":"ok"}`, true},
		{200, `{"status":"unavailable"}`, false},
		{503, `{"status":"ok"}`, false},
		{200, "<!doctype html>", false},
		{302, "", false},
	} {
		t.Run(tt.body, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.URL.Path == "/redirect" {
					t.Error("probe followed redirect")
				}
				if tt.status == 302 {
					w.Header().Set("Location", "/redirect")
				}
				w.WriteHeader(tt.status)
				_, _ = io.WriteString(w, tt.body)
			}))
			defer server.Close()
			if err := probe(server.URL + "/healthz"); (err == nil) != tt.ok {
				t.Errorf("probe %d %s: %v", tt.status, tt.body, err)
			}
		})
	}
}
