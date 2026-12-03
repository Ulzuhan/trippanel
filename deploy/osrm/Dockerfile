FROM ghcr.io/project-osrm/osrm-backend:v26.11.0-debian@sha256:e1929ae2818226284d7ef007329098a30851c11528ab3712bc9c8d68da78278b
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0755 -o 1001 -g 1001 /data
ENV HOME=/tmp
USER 1001:1001
LABEL org.opencontainers.image.title="TripPanel OSRM" \
      org.opencontainers.image.description="Motor privado de rutas de coche para TripPanel"
