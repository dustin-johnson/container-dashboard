FROM golang:1.27 AS build
WORKDIR /src
COPY go.mod *.go ./
COPY static static
RUN CGO_ENABLED=0 go build -trimpath -ldflags=-s -o /container-dashboard .

FROM scratch
COPY --from=build /container-dashboard /container-dashboard
USER 65534:65534
EXPOSE 8080
HEALTHCHECK --interval=30s CMD ["/container-dashboard", "health"]
ENTRYPOINT ["/container-dashboard"]
