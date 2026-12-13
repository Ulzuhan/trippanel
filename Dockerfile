FROM docker.io/library/debian:trixie-slim@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 TRIPPANEL_OCR_LANG=spa+eng
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
    && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
       ca-certificates openssl python3 python3-jwt python3-http-ece python3-cryptography python3-pil python3-icalendar poppler-utils tesseract-ocr tesseract-ocr-eng tesseract-ocr-spa tzdata \
       weasyprint fonts-dejavu-core fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/* \
    && groupadd --gid 1001 trippanel \
    && useradd --uid 1001 --gid 1001 --no-create-home --home-dir /data --shell /usr/sbin/nologin trippanel \
    && install -d -m 0700 -o 1001 -g 1001 /data
WORKDIR /app
COPY LICENSE ./
COPY server.py mcp_oauth.py reservation_review.py booking_documents.py i18n.py wallet.py identity.py device_push.py flight_history.py notifications.py notes.py store.py trip_copy.py planning.py idea_changes.py booking_changes.py checklist.py costs.py routing.py assistant_api.py capture.py import_batches.py migration.py imap_mail.py inbound.py reconciliation.py recovery.py itinerary.py document_work.py ./
COPY fixtures/ ./fixtures/
COPY web/ ./web/
USER 1001:1001
EXPOSE 8765
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python3","-c","import json, urllib.request as u; assert json.load(u.urlopen('http://127.0.0.1:8765/healthz', timeout=3))['status'] == 'ok'"]
CMD ["python3", "server.py", "--listen", "0.0.0.0", "--port", "8765", "--db", "/data/trippanel.sqlite3"]
LABEL org.opencontainers.image.title="TripPanel" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.description="Itinerarios de grupo, billetes y revisión de cambios de reserva"
