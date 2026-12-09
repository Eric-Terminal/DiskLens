.PHONY: all web server build test clean run

BINARY := disklens

all: build

web:
	cd web && (test -d node_modules || pnpm install) && pnpm run build
	touch internal/webdist/dist/.gitkeep

server:
	go build -trimpath -o $(BINARY) ./cmd/disklens

build: web server

test:
	go test -race ./...

run: build
	./$(BINARY)

clean:
	rm -f $(BINARY)
	find internal/webdist/dist -mindepth 1 ! -name '.gitkeep' -delete
