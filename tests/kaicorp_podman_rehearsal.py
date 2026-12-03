"""Ensaya el alta con Podman sin root en una VM Linux de laboratorio."""

import argparse
from contextlib import ExitStack, contextmanager
import json
import os
from pathlib import Path
import re
import secrets
import socket
import subprocess
import sys
import tempfile
import time
from urllib.error import URLError

from image_smoke import request, session

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from scripts.kaicorp_service import render
from scripts.verify_oci import verify


def pod(*args, timeout=120):
    return subprocess.check_output(["podman", *args], text=True, timeout=timeout).strip()


def healthy(base):
    for _ in range(100):
        try:
            if request(base, "/healthz")[1] == {"status": "ok"}:
                return
        except (ConnectionError, TimeoutError, URLError):
            pass
        time.sleep(0.1)
    raise RuntimeError("La aplicación no abrió el puerto de ensayo.")


def exercise(infra, digest, image):
    sys.path.insert(0, str(infra / "deploy/cd"))
    import engine
    import ficha

    catalog = ficha.load_all(infra / "deploy/services")
    used = {ficha.local_port(service) for service in catalog.values()}
    for port in range(14500, 20000):
        if port not in used:
            with socket.socket() as sock:
                try:
                    sock.bind(("127.0.0.1", port))
                    break
                except OSError:
                    continue
    else:
        raise RuntimeError("Falta un puerto de loopback disponible para el ensayo.")
    base = f"http://127.0.0.1:{port}"
    record = render(infra, "v0.1.0", digest, port, "/srv/kaicorp/ensayo/trippanel.env")
    name = "kaicorp-trippanel-ensayo-" + secrets.token_hex(8)
    volume = name + "-data"

    # La VM aporta el entorno temporal y el almacén OCI local. El cotejo lo hace el motor real.
    class LabHost(engine.Host):
        def image_env(self, ref):
            return json.loads(pod("image", "inspect", "--format", "{{json .Config.Env}}", ref))

    cd = engine.Engine({"trippanel": record}, LabHost(), None, None)
    with tempfile.TemporaryDirectory() as temp, ExitStack() as resources:
        env = Path(temp) / "private.env"
        env.touch(mode=0o600)
        pod("network", "create", "--internal", name)
        resources.callback(pod, "network", "rm", name)
        pod("volume", "create", volume)
        resources.callback(pod, "volume", "rm", volume)
        c = record["container"]
        c["name"], c["networks"], c["env_file"] = name, [name], str(env)
        c["volumes"] = [volume + ":/data:rw,nosuid,nodev"]
        record["data"]["paths"] = [volume]

        @contextmanager
        def container(selected_volume):
            args = ficha.create_args(record, name=name, image_ref=record["baseline"]["image"],
                                     selinux_level=None, attempt=secrets.token_hex(16))
            args[args.index("-v") + 1] = selected_volume + ":/data:rw,nosuid,nodev"
            cid = pod(*args[:-1], image)
            try:
                pod("start", cid)
                yield cid
            finally:
                pod("rm", "-f", cid)

        def compare(cid):
            info, = json.loads(pod("container", "inspect", cid))
            return cd.equivalence(record, info)

        strict = "TRIPPANEL_REQUIRE_EXISTING_DB=1\n"
        with container(volume) as first:
            healthy(base)
            cookie = session(base)
            trip = request(base, "/api/demo", cookie=cookie, data={})[1]["id"]
            ticket_path = "/api/trips/" + trip + "/documents/flight-a"
            ticket = request(base, ticket_path, cookie=cookie)[1]
            assert ticket.startswith(b"%PDF-")
            env.write_text(strict)
            pod("restart", first)
            healthy(base)
            assert compare(first) == ["entorno (TRIPPANEL_REQUIRE_EXISTING_DB)"]

        with container(volume) as active:
            healthy(base)
            assert compare(active) == []
            assert request(base, ticket_path, cookie=cookie)[1] == ticket
            assert pod("exec", active, "cat", "/sys/fs/cgroup/memory.max") == "402653184"
            assert pod("exec", active, "cat", "/sys/fs/cgroup/memory.swap.max") == "0"
            env.write_text("")
            assert compare(active) == ["entorno (TRIPPANEL_REQUIRE_EXISTING_DB)"]
            env.write_text(strict)
            assert compare(active) == []

        empty = name + "-empty-data"
        pod("volume", "create", empty)
        resources.callback(pod, "volume", "rm", empty)
        with container(empty) as bad:
            pod("wait", bad, timeout=15)
            assert pod("inspect", "--format", "{{.State.ExitCode}}", bad) == "1"
        with container(volume) as active:
            healthy(base)
            assert compare(active) == []
            assert request(base, ticket_path, cookie=cookie)[1] == ticket
            pod("stop", "-t", "6", active)
            assert pod("inspect", "--format", "{{.State.ExitCode}}", active) == "0"
    print("Alta ARM64 verificada con Podman: entorno, volumen, billete y límites de memoria.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--infra", type=Path, required=True)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--layout", type=Path, help="directorio OCI del artefacto ARM64 de CI")
    source.add_argument("--published", action="store_true", help="usar el índice de GHCR ya verificado y descargado")
    parser.add_argument("--digest", required=True)
    parser.add_argument("--revision", required=True)
    args = parser.parse_args()
    if os.getuid() == 0 or pod("info", "--format", "{{.Host.Security.Rootless}}") != "true":
        parser.exit(1, "El ensayo requiere Podman sin root.\n")
    if args.published:
        if not re.fullmatch(r"sha256:[a-f0-9]{64}", args.digest) or not re.fullmatch(r"[a-f0-9]{40}", args.revision):
            parser.error("indica el digest completo del índice y el SHA del commit publicado")
        image = "ghcr.io/ulzuhan/trippanel@" + args.digest
        info, = json.loads(pod("image", "inspect", image))
        labels = info["Config"].get("Labels") or {}
        if (image not in (info.get("RepoDigests") or []) or (info["Os"], info["Architecture"]) != ("linux", "arm64") or
                labels.get("org.opencontainers.image.revision") != args.revision or
                labels.get("io.kaicorp.trippanel.component") != "trippanel"):
            parser.error("la imagen local no corresponde al índice, revisión y componente ARM64 esperados")
    else:
        layout = args.layout.resolve()
        image = verify(layout, args.digest, "arm64", args.revision, "", "trippanel")
        pod("pull", "--quiet", "oci:" + str(layout))
        assert pod("image", "inspect", "--format", "{{.Id}}", image).removeprefix("sha256:") == image[7:]
    exercise(args.infra.resolve(), args.digest, image)
