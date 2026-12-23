package main

import (
	"cmp"
	"context"
	"encoding/binary"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"regexp"
	"strings"
)

const apiVersion = "/v1.44"

var healthSuffix = regexp.MustCompile(` \((?:health: )?(healthy|unhealthy|starting)\)$`)

type docker struct {
	client *http.Client
	base   string
}

type dockerError struct {
	status  int
	message string
}

func (e *dockerError) Error() string { return "docker: " + e.message }

type container struct {
	Name   string            `json:"name"`
	Image  string            `json:"image"`
	State  string            `json:"state"`
	Status string            `json:"status"`
	Health string            `json:"health"`
	Labels map[string]string `json:"labels"`
}

func newDocker(host string) (*docker, error) {
	u, err := url.Parse(host)
	if err != nil {
		return nil, err
	}
	switch u.Scheme {
	case "tcp":
		return &docker{&http.Client{}, "http://" + u.Host}, nil
	case "unix":
		dial := func(ctx context.Context, _, _ string) (net.Conn, error) {
			return new(net.Dialer).DialContext(ctx, "unix", u.Path)
		}
		return &docker{&http.Client{Transport: &http.Transport{DialContext: dial}}, "http://docker"}, nil
	}
	return nil, fmt.Errorf("DOCKER_HOST must be tcp:// or unix://, got %q", host)
}

func (d *docker) do(ctx context.Context, method, path string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(ctx, method, d.base+path, nil)
	if err != nil {
		return nil, err
	}
	resp, err := d.client.Do(req)
	if err != nil {
		return nil, err
	}
	if resp.StatusCode >= 400 { // 304 means already started or stopped
		defer resp.Body.Close()
		var body struct{ Message string }
		json.NewDecoder(resp.Body).Decode(&body)
		return nil, &dockerError{resp.StatusCode, cmp.Or(body.Message, resp.Status)}
	}
	return resp, nil
}

func (d *docker) ping(ctx context.Context) error {
	resp, err := d.do(ctx, http.MethodGet, "/_ping")
	if err != nil {
		return err
	}
	return resp.Body.Close()
}

func (d *docker) list(ctx context.Context) ([]container, error) {
	resp, err := d.do(ctx, http.MethodGet, apiVersion+"/containers/json?all=1")
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	var raw []struct {
		Names                []string
		Image, State, Status string
		Labels               map[string]string
	}
	if err := json.NewDecoder(resp.Body).Decode(&raw); err != nil {
		return nil, err
	}
	containers := []container{}
	for _, c := range raw {
		if len(c.Names) == 0 {
			continue
		}
		status, health := splitHealth(c.Status)
		containers = append(containers, container{strings.TrimPrefix(c.Names[0], "/"), c.Image, c.State, status, health, c.Labels})
	}
	return containers, nil
}

func splitHealth(status string) (string, string) {
	m := healthSuffix.FindStringSubmatchIndex(status)
	if m == nil {
		return status, ""
	}
	return status[:m[0]], status[m[2]:m[3]]
}

func (d *docker) logs(ctx context.Context, w io.Writer, name string, tail int) error {
	resp, err := d.do(ctx, http.MethodGet, fmt.Sprintf("%s/containers/%s/logs?stdout=1&stderr=1&timestamps=1&tail=%d", apiVersion, name, tail))
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.Header.Get("Content-Type") == "application/vnd.docker.multiplexed-stream" {
		return demultiplex(w, resp.Body)
	}
	_, err = io.Copy(w, resp.Body)
	return err
}

func demultiplex(w io.Writer, r io.Reader) error {
	var header [8]byte // stream type, 3 bytes of padding, big-endian payload length
	for {
		if _, err := io.ReadFull(r, header[:]); err == io.EOF {
			return nil
		} else if err != nil {
			return err
		}
		if _, err := io.CopyN(w, r, int64(binary.BigEndian.Uint32(header[4:]))); err != nil {
			return err
		}
	}
}

func (d *docker) act(ctx context.Context, name, action string) error {
	resp, err := d.do(ctx, http.MethodPost, apiVersion+"/containers/"+name+"/"+action)
	if err != nil {
		return err
	}
	return resp.Body.Close()
}
