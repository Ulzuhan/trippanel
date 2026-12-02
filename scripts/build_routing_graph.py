"""Construye un grafo regional MLD en un destino nuevo y registra las medidas por fase."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import time


def graph_checksums(graph):
    lines = []
    for component in sorted(graph.glob("region.osrm.*")):
        with component.open("rb") as handle:
            lines.append(f"{hashlib.file_digest(handle, 'sha256').hexdigest()}  {component.name}\n")
    (graph / "graph.sha256").write_text("".join(lines))


def build(args):
    source = args.input.resolve(strict=True)
    output = args.output.absolute()
    if output.exists() or output.is_symlink() or not source.name.endswith((".osm.pbf", ".osm")):
        raise ValueError("Se requiere un extracto OSM y un destino nuevo.")
    filename = "region.osm.pbf" if source.name.endswith(".osm.pbf") else "region.osm"
    with source.open("rb") as handle:
        calculated = hashlib.file_digest(handle, "sha256").hexdigest()
    if calculated != args.sha256:
        raise ValueError("El SHA-256 del extracto no coincide.")
    cli = [args.engine] + (["--connection", args.connection] if args.connection else [])
    image = subprocess.check_output([*cli, "image", "inspect", "--format", "{{.Id}}", args.image], text=True).strip()
    if not re.fullmatch(r"(sha256:)?[0-9a-f]{64}", image):
        raise ValueError("No se pudo fijar la imagen local del motor.")
    recipe = [
        ("extract", ["osrm-extract", "-p", "/opt/car.lua", "/data/" + filename]),
        ("partition", ["osrm-partition", "/data/region.osrm"]),
        ("customize", ["osrm-customize", "/data/region.osrm"]),
    ]
    report = {"source": source.name, "sha256": calculated, "source_bytes": source.stat().st_size,
              "image_id": image, "threads": args.threads, "memory_limit": args.memory, "stages": {}}
    output.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=output.parent, prefix=".osrm-build-") as work:
        graph = Path(work) / "graph"
        graph.mkdir()
        pbf = graph / filename
        try:
            os.link(source, pbf)
        except OSError:
            shutil.copyfile(source, pbf)
        for stage, command in recipe:
            start = time.monotonic()
            args_run = [*cli, "run", "--rm", "--network=none", "--read-only", "--cap-drop=ALL",
                        "--security-opt=no-new-privileges", "--memory", args.memory, "--cpus", str(args.threads),
                        "--tmpfs", "/tmp:rw,noexec,nosuid,nodev,size=128m"]
            if args.engine == "podman":
                args_run += ["--userns", "keep-id:uid=1001,gid=1001"]
            else:
                args_run += ["--user", f"{os.getuid()}:{os.getgid()}"]
            args_run += ["-v", f"{graph}:/data:rw,Z", "--entrypoint", "sh", image, "-ec",
                         '"$@"; if test -r /sys/fs/cgroup/memory.peak; then printf "memory_peak="; '
                         'cat /sys/fs/cgroup/memory.peak; fi', "sh", *command, "-t", str(args.threads)]
            print(f"Procesando {stage}…", flush=True)
            result = subprocess.run(args_run, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            if result.returncode:
                raise RuntimeError(f"Falló {stage} con estado {result.returncode}:\n{result.stdout[-4000:]}")
            peak = re.search(r"^memory_peak=(\d+)$", result.stdout, re.M)
            report["stages"][stage] = {
                "seconds": round(time.monotonic() - start, 2),
                "peak_bytes": int(peak[1]) if peak else None,
                "graph_bytes_after_stage": sum(item.stat().st_size for item in graph.glob("region.osrm*")),
            }
            print(stage, report["stages"][stage], flush=True)
        pbf.unlink()
        parts = list(graph.glob("region.osrm.*"))
        for suffix in ("partition", "cells", "cell_metrics", "mldgr"):
            if not (graph / ("region.osrm." + suffix)).is_file():
                raise ValueError(f"Falta el componente MLD {suffix}")
        report["graph_bytes"] = sum(p.stat().st_size for p in parts)
        graph_checksums(graph)
        (graph / "build.json").write_text(json.dumps(report, indent=2) + "\n")
        graph.rename(output)
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--input", type=Path, required=True)
    p.add_argument("--output", type=Path, required=True)
    p.add_argument("--sha256", required=True)
    p.add_argument("--image", required=True, help="imagen local comprobada del motor")
    p.add_argument("--engine", choices=["docker", "podman"], default="podman")
    p.add_argument("--connection")
    p.add_argument("--threads", type=int, choices=range(1, 9), default=2)
    p.add_argument("--memory", required=True, help="límite por fase, p. ej. 11g para la edición probada de Filipinas")
    build(p.parse_args())
