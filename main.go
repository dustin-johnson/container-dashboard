package main

import (
	"bytes"
	"cmp"
	"context"
	"embed"
	"encoding/json"
	"errors"
	"io/fs"
	"log"
	"net/http"
	"os"
	"os/signal"
	"regexp"
	"strconv"
	"syscall"
	"time"
)

const (
	address = ":8080"
	maxTail = 10000
)

//go:embed static
var static embed.FS

var containerName = regexp.MustCompile(`^[a-zA-Z0-9][a-zA-Z0-9_.-]*$`)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "health" {
		resp, err := http.Get("http://127.0.0.1" + address + "/health")
		if err != nil || resp.StatusCode != http.StatusOK {
			os.Exit(1)
		}
		return
	}

	d, err := newDocker(cmp.Or(os.Getenv("DOCKER_HOST"), "unix:///var/run/docker.sock"))
	if err != nil {
		log.Fatal(err)
	}
	server := &http.Server{Addr: address, Handler: handler(d), ReadHeaderTimeout: 10 * time.Second}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	context.AfterFunc(ctx, func() { server.Close() })

	log.Printf("listening on %s", address)
	if err := server.ListenAndServe(); !errors.Is(err, http.ErrServerClosed) {
		log.Fatal(err)
	}
}

func handler(d *docker) http.Handler {
	files, err := fs.Sub(static, "static")
	if err != nil {
		panic(err)
	}

	mux := http.NewServeMux()
	mux.Handle("GET /", http.FileServerFS(files))

	mux.HandleFunc("GET /health", func(w http.ResponseWriter, r *http.Request) {
		if err := d.ping(r.Context()); err != nil {
			fail(w, err)
		}
	})

	mux.HandleFunc("GET /api/containers", func(w http.ResponseWriter, r *http.Request) {
		containers, err := d.list(r.Context())
		if err != nil {
			fail(w, err)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		json.NewEncoder(w).Encode(containers)
	})

	mux.HandleFunc("GET /api/containers/{name}/logs", func(w http.ResponseWriter, r *http.Request) {
		tail, err := strconv.Atoi(r.FormValue("tail"))
		if err != nil || tail < 1 || tail > maxTail || !containerName.MatchString(r.PathValue("name")) {
			http.Error(w, "invalid container name or tail", http.StatusBadRequest)
			return
		}
		var logs bytes.Buffer
		if err := d.logs(r.Context(), &logs, r.PathValue("name"), tail); err != nil {
			fail(w, err)
			return
		}
		w.Header().Set("Content-Type", "text/plain; charset=utf-8")
		logs.WriteTo(w)
	})

	for _, action := range []string{"start", "stop", "restart"} {
		mux.HandleFunc("POST /api/containers/{name}/"+action, func(w http.ResponseWriter, r *http.Request) {
			name := r.PathValue("name")
			if !containerName.MatchString(name) {
				http.Error(w, "invalid container name", http.StatusBadRequest)
				return
			}
			log.Printf("%s %s", action, name)
			if err := d.act(r.Context(), name, action); err != nil {
				fail(w, err)
				return
			}
			w.WriteHeader(http.StatusNoContent)
		})
	}

	guarded := http.NewCrossOriginProtection().Handler(mux)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("Cache-Control", "no-cache")
		h.Set("Content-Security-Policy", "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'")
		h.Set("Referrer-Policy", "no-referrer")
		h.Set("X-Content-Type-Options", "nosniff")
		guarded.ServeHTTP(w, r)
	})
}

func fail(w http.ResponseWriter, err error) {
	status := http.StatusBadGateway
	if e, ok := errors.AsType[*dockerError](err); ok && e.status == http.StatusNotFound {
		status = http.StatusNotFound
	}
	log.Print(err)
	http.Error(w, err.Error(), status)
}
