package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func fakeDocker(t *testing.T) http.Handler {
	t.Helper()
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1.44/containers/json", func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `[{"Names":["/web"],"Image":"nginx","State":"running","Status":"Up 3 hours (healthy)"}]`)
	})
	mux.HandleFunc("GET /v1.44/containers/web/logs", func(w http.ResponseWriter, r *http.Request) {
		if r.FormValue("tail") != "5" || r.FormValue("timestamps") != "1" {
			t.Errorf("unexpected query %q", r.URL.RawQuery)
		}
		w.Header().Set("Content-Type", "application/vnd.docker.multiplexed-stream")
		io.WriteString(w, "\x01\x00\x00\x00\x00\x00\x00\x04out\n\x02\x00\x00\x00\x00\x00\x00\x04err\n")
	})
	mux.HandleFunc("GET /v1.44/containers/tty/logs", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/vnd.docker.raw-stream")
		io.WriteString(w, "raw\r\n")
	})
	mux.HandleFunc("POST /v1.44/containers/web/restart", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /v1.44/containers/web/stop", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	mux.HandleFunc("POST /v1.44/containers/web/start", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotModified)
	})
	mux.HandleFunc("/", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
		io.WriteString(w, `{"message":"No such container"}`)
	})
	return mux
}

func TestAPI(t *testing.T) {
	daemon := httptest.NewServer(fakeDocker(t))
	defer daemon.Close()
	d, err := newDocker(strings.Replace(daemon.URL, "http://", "tcp://", 1))
	if err != nil {
		t.Fatal(err)
	}
	h := handler(d)

	for _, test := range []struct {
		method, path, site string
		status             int
		body               string
	}{
		{"GET", "/", "", 200, "<title>Containers</title>"},
		{"GET", "/manifest.json", "", 200, "icon-512.png"},
		{"GET", "/icon-512.png", "", 200, "PNG"},
		{"GET", "/api/containers", "", 200, `[{"name":"web","image":"nginx","state":"running","status":"Up 3 hours","health":"healthy"}]`},
		{"GET", "/api/containers/web/logs?tail=5", "", 200, "out\nerr\n"},
		{"GET", "/api/containers/tty/logs?tail=5", "", 200, "raw\r\n"},
		{"GET", "/api/containers/gone/logs?tail=5", "", 404, "No such container"},
		{"GET", "/api/containers/web/logs", "", 400, "invalid"},
		{"GET", "/api/containers/web/logs?tail=0", "", 400, "invalid"},
		{"GET", "/api/containers/web/logs?tail=10001", "", 400, "invalid"},
		{"GET", "/api/containers/web%2Fjson%3F/logs?tail=5", "", 400, "invalid"},
		{"GET", "/api/containers/%2e%2e/logs?tail=5", "", 400, "invalid"},
		{"POST", "/api/containers/web/restart", "same-origin", 204, ""},
		{"POST", "/api/containers/web/stop", "same-origin", 204, ""},
		{"POST", "/api/containers/web/start", "same-origin", 204, ""},
		{"POST", "/api/containers/gone/start", "same-origin", 404, "No such container"},
		{"POST", "/api/containers/web/kill", "same-origin", 405, ""},
		{"POST", "/api/containers/web/restart", "cross-site", 403, "cross-origin"},
		{"POST", "/api/containers/web/stop", "cross-site", 403, "cross-origin"},
		{"POST", "/api/containers/web%2F..%2Fx/restart", "same-origin", 400, "invalid"},
		{"GET", "/api/containers/web/restart", "", 404, ""},
	} {
		req := httptest.NewRequest(test.method, test.path, nil)
		if test.site != "" {
			req.Header.Set("Sec-Fetch-Site", test.site)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		if w.Code != test.status || !strings.Contains(w.Body.String(), test.body) {
			t.Errorf("%s %s: got %d %q, want %d %q", test.method, test.path, w.Code, w.Body, test.status, test.body)
		}
	}
}

func TestSplitHealth(t *testing.T) {
	for in, want := range map[string][2]string{
		"Up 3 hours (healthy)":            {"Up 3 hours", "healthy"},
		"Up 2 days (unhealthy)":           {"Up 2 days", "unhealthy"},
		"Up 1 second (health: starting)":  {"Up 1 second", "starting"},
		"Up 2 weeks":                      {"Up 2 weeks", ""},
		"Up 2 hours (Paused)":             {"Up 2 hours (Paused)", ""},
		"Exited (137) About a minute ago": {"Exited (137) About a minute ago", ""},
	} {
		if status, health := splitHealth(in); status != want[0] || health != want[1] {
			t.Errorf("splitHealth(%q) = %q, %q", in, status, health)
		}
	}
}

func TestDemultiplexTruncated(t *testing.T) {
	if err := demultiplex(io.Discard, strings.NewReader("\x01\x00\x00\x00\x00\x00\x00\x09cut")); err == nil {
		t.Error("expected an error for a truncated frame")
	}
}
