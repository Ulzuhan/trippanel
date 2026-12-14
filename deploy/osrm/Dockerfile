FROM ghcr.io/project-osrm/osrm-backend:v26.11.0-debian@sha256:e1929ae2818226284d7ef007329098a30851c11528ab3712bc9c8d68da78278b AS system
RUN apt-get update \
    && DEBIAN_FRONTEND=noninteractive apt-get upgrade -y \
    && rm -rf /var/lib/apt/lists/* \
    && install -d -m 0755 -o 1001 -g 1001 /data
# La base incluye asistentes de GDB. Solo la raíz filtrada pasa a las capas distribuidas.
RUN rm -rf /usr/share/gcc/python /usr/share/gdb/auto-load \
    && test -z "$(find /usr /opt -type f \( -name '*.py' -o -name '*.pyc' -o -name '*.pyo' \) -print -quit)"

FROM scratch AS runtime
COPY --from=system / /
WORKDIR /opt
EXPOSE 5000
CMD ["bash"]
ENV HOME=/tmp
USER 1001:1001
LABEL org.opencontainers.image.licenses="BSD-2-Clause" \
      org.opencontainers.image.source="https://github.com/Project-OSRM/osrm-backend" \
      org.opencontainers.image.title="TripPanel OSRM" \
      org.opencontainers.image.description="Motor privado de rutas de coche para TripPanel"
