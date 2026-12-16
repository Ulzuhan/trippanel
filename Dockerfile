FROM docker.io/library/node:26-alpine@sha256:86e5f875d14818ce8131f24a3e8936c20694140045b8f03b645e60534852424e AS assets
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY vite.config.mts tsconfig.json ./
COPY src/ ./src/
COPY web/ ./web/
RUN npm run build:web

FROM docker.io/library/golang:1.27.5-alpine@sha256:5f45016684b61f62471a0fb44e9f5db16a4583df2cd2897c8e601123415c124d AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
RUN CGO_ENABLED=0 go build -trimpath -ldflags="-s -w" -o /out/trippanel ./cmd/trippanel

FROM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0 AS system
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       ca-certificates openssl poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-spa tzdata \
       pango1.0-tools fonts-dejavu-core fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1001 trippanel \
    && useradd --uid 1001 --gid 1001 --no-create-home --home-dir /data --shell /usr/sbin/nologin trippanel \
    && install -d -m 0700 -o 1001 -g 1001 /data
# La base incluye asistentes de GDB. Solo la raíz filtrada pasa a las capas distribuidas.
RUN rm -rf /usr/share/gcc/python /usr/share/gdb/auto-load \
    && test -z "$(find /usr /opt -type f \( -name '*.py' -o -name '*.pyc' -o -name '*.pyo' \) -print -quit)"

FROM scratch AS runtime
COPY --from=system / /
ENV GOMEMLIMIT=210MiB TRIPPANEL_OCR_LANG=spa+eng
WORKDIR /app
COPY LICENSE ./
COPY fixtures/ ./fixtures/
# Solo entra la versión de la web compilada en la etapa de Vite.
COPY --from=assets /app/web/ ./web/
COPY --from=build /out/trippanel /usr/local/bin/trippanel
COPY --from=build /usr/local/go/LICENSE ./GO-LICENSE
# El modo privado de un archivo en el equipo de desarrollo no debe impedir
# que UID 1001 lea el código. El almacén escribible queda aparte, en /data.
RUN chmod -R a=rX /app
USER 1001:1001
EXPOSE 8765
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["trippanel", "sonda"]
CMD ["trippanel", "--listen", "0.0.0.0", "--port", "8765", "--db", "/data/trippanel.sqlite3"]
LABEL org.opencontainers.image.title="TripPanel" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.description="Itinerarios de grupo, billetes y revisión de cambios de reserva"
