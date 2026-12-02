"""Ensaya la promoción de dos índices OCI en un registro efímero con TLS y loopback."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import shutil
import socket
import ssl
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.error import URLError
from urllib.request import urlopen


def check(app, routing):
    with TemporaryDirectory() as directory:
        tmp = Path(directory)
        cert, key = tmp / "cert.pem", tmp / "key.pem"
        subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
                        "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1",
                        "-keyout", key, "-out", cert], check=True, stderr=subprocess.DEVNULL)
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            origin = f"127.0.0.1:{sock.getsockname()[1]}"
        config = tmp / "registry.json"  # JSON is a subset of YAML.
        config.write_text(json.dumps({
            "version": "0.1", "log": {"level": "error", "accesslog": {"disabled": True}},
            "storage": {"filesystem": {"rootdirectory": str(tmp / "blobs")}},
            "http": {"addr": origin, "tls": {"certificate": str(cert), "key": str(key)}},
        }))
        env = {**os.environ, "SSL_CERT_FILE": str(cert), "NO_PROXY": "127.0.0.1", "no_proxy": "127.0.0.1"}
        binary = shutil.which("docker-registry") or "registry"
        with subprocess.Popen([binary, "serve", config], env=env) as registry:
            try:
                context = ssl.create_default_context(cafile=str(cert))
                deadline = time.monotonic() + 15
                while True:
                    try:
                        with urlopen(f"https://{origin}/v2/", context=context, timeout=1) as response:
                            assert response.status == 200
                        break
                    except (URLError, TimeoutError):
                        if registry.poll() is not None or time.monotonic() >= deadline:
                            raise
                        time.sleep(0.1)
                exercise(origin, app, routing, env)
            finally:
                registry.terminate()


def exercise(origin, app, routing, env):
    def skopeo(*args):
        return subprocess.check_output(["skopeo", *args], env=env)

    def copy(source, target):
        skopeo("copy", "--all", "--preserve-digests", source, "docker://" + target)

    def digest(reference):
        return "sha256:" + hashlib.sha256(skopeo("inspect", "--raw", reference)).hexdigest()

    engine, service = origin + "/trippanel-routing", origin + "/trippanel"
    refs = {}
    for image, layout in ((engine, routing), (service, app)):
        source = f"oci:{layout}:verified"
        raw = skopeo("inspect", "--raw", source)
        platforms = [m.get("platform", {}) for m in json.loads(raw)["manifests"]]
        assert sorted(p["architecture"] for p in platforms if p.get("os") == "linux") == ["amd64", "arm64"]
        refs[image] = image + "@sha256:" + hashlib.sha256(raw).hexdigest()
        copy(source, image + ":candidate")

    def promote(version, *, success=True):
        result = subprocess.run([sys.executable, "-m", "scripts.promote_images", "--tag", "v" + version,
                                 "--routing", refs[engine], "--application", refs[service]],
                                cwd=Path(__file__).resolve().parents[1], env=env, capture_output=True)
        if success:
            if result.returncode:
                raise RuntimeError(result.stderr.decode())
            for image, ref in refs.items():
                assert digest("docker://" + image + ":" + version) == ref.split("@")[1]
        else:
            assert result.returncode and b"otro manifiesto" in result.stderr, result.stderr

    promote("0.0.1")
    promote("0.0.1")
    copy("docker://" + refs[engine], engine + ":0.0.2")
    promote("0.0.2")
    # A pre-existing single-platform tag must block both multiarch promotions.
    app_index = json.loads(skopeo("inspect", "--raw", "docker://" + refs[service]))
    wrong, = (entry["digest"] for entry in app_index["manifests"]
              if entry.get("platform", {}).get("architecture") == "amd64"
              and entry["platform"].get("os") == "linux")
    copy("docker://" + service + "@" + wrong, service + ":0.0.3")
    promote("0.0.3", success=False)
    assert "0.0.3" not in json.loads(skopeo("list-tags", "docker://" + engine))["Tags"]
    assert digest("docker://" + service + ":0.0.3") == wrong
    print("Registro TLS local · ambos índices promovidos · reintento y recuperación parcial correctos · conflicto rechazado.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--app", required=True, type=Path)
    parser.add_argument("--routing", required=True, type=Path)
    args = parser.parse_args()
    check(args.app, args.routing)
