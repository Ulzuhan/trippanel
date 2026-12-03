"""Ensayo HTTPS de TripPanel con un portal KaiCorp Account, GoTrue y PostgreSQL efímeros."""

import argparse
import base64
from contextlib import ExitStack
import hashlib
import json
import os
import re
from pathlib import Path
import secrets
import shutil
import socket
import ssl
import subprocess
import sys
from tempfile import TemporaryDirectory
import time
from urllib.parse import quote
from urllib.request import urlopen

from gotrue_smoke import call, register_client, setup_auth

ROOT = Path(__file__).resolve().parents[1]
PEOPLE = {"owner": "alex@example.test", "reader": "noa@example.test", "guest": "luz@example.test",
          "reviewer": "revisor@example.test"}


def certificate(folder, hosts):
    def openssl(*args, data=None):
        return subprocess.run(["openssl", *args], cwd=folder, input=data, capture_output=True, check=True).stdout
    openssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=TripPanel local CA",
            "-addext", "basicConstraints=critical,CA:TRUE,pathlen:0", "-addext", "subjectKeyIdentifier=hash",
            "-addext", "keyUsage=critical,keyCertSign,cRLSign", "-keyout", "ca.key", "-out", "ca.pem")
    openssl("req", "-newkey", "rsa:2048", "-nodes", "-subj", "/CN=TripPanel local", "-keyout", "leaf.key", "-out", "leaf.csr")
    (folder / "extensions").write_text("extendedKeyUsage=serverAuth\nbasicConstraints=critical,CA:FALSE\n"
        "authorityKeyIdentifier=keyid:always\nsubjectKeyIdentifier=hash\nkeyUsage=critical,digitalSignature,keyEncipherment\n"
        "subjectAltName=" + ",".join("DNS:" + host for host in hosts) + ",IP:127.0.0.1\n")
    openssl("x509", "-req", "-in", "leaf.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial",
            "-days", "1", "-extfile", "extensions", "-out", "leaf.pem")
    pub = openssl("x509", "-in", "leaf.pem", "-pubkey", "-noout")
    return base64.b64encode(hashlib.sha256(openssl("pkey", "-pubin", "-outform", "DER", data=pub)).digest()).decode()


def start(stack, command, folder, env=None):
    process = subprocess.Popen(command, cwd=folder, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    def stop():
        process.terminate()
        try:
            process.wait(timeout=8)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()
    stack.callback(stop)
    return process


def ready(url, process=None, context=None):
    deadline = time.monotonic() + 12
    error = None
    while (not process or process.poll() is None) and time.monotonic() < deadline:
        try:
            with urlopen(url, context=context, timeout=1) as response:
                if response.status == 200:
                    return
        except OSError as exc:
            error = exc
        time.sleep(0.1)
    raise RuntimeError(f"No respondió la sonda local {url}") from error


def proxy_config(folder, public, local, auth, portal, trip, domain, trip_host, site_port):
    def vhost(host, port, path="/", target_path="", extra=""):
        return f"""server {{
            listen 127.0.0.1:{public} ssl;
            server_name {host};
            {extra}
            location {path} {{ proxy_pass http://127.0.0.1:{port}{target_path}; }}
        }}"""
    issuer_routes = """
        access_log member-oidc.log oidc_route;
        location ~ ^/auth/v1/(admin|signup|recover|resend|magiclink|otp|invite|reauthenticate|user)(/|$) { return 404; }
    """
    (folder / "nginx.conf").write_text(f"""
        daemon off;
        pid nginx.pid;
        error_log stderr crit;
        events {{ worker_connections 64; }}
        http {{
            log_format oidc_route '$host $request_method $uri $status';
            access_log off;
            ssl_certificate "{folder}/leaf.pem";
            ssl_certificate_key "{folder}/leaf.key";
            client_body_temp_path client;
            proxy_temp_path proxy;
            fastcgi_temp_path fastcgi;
            uwsgi_temp_path uwsgi;
            scgi_temp_path scgi;
            proxy_set_header Host $http_host;
            proxy_set_header X-Forwarded-Proto https;
            proxy_set_header X-Forwarded-Host "";
            server {{ listen 127.0.0.1:{public} ssl default_server; return 404; }}
            {vhost(trip_host, trip)}
            {vhost(domain, site_port) if site_port else ""}
            {vhost("account." + domain, portal)}
            {vhost("id." + domain + " 127.0.0.1", auth, "/auth/v1/", "/", issuer_routes)}
            server {{
                listen 127.0.0.1:{local} ssl;
                location /auth/v1/ {{
                    proxy_set_header Host id.{domain};
                    proxy_set_header X-Forwarded-Proto https;
                    proxy_set_header X-Forwarded-Host "";
                    proxy_pass http://127.0.0.1:{auth}/;
                }}
            }}
        }}
    """)


def run(args, folder, stack):
    domain = "kaicorplabs.com" if args.landing_port else "kaicorp.test"
    trip_host = "trippanel.kaicorplabs.com" if args.landing_port else "trip.kaicorp.test"
    issuer = f"https://id.{domain}/auth/v1"
    account_url = f"https://account.{domain}"
    app_url = "https://" + trip_host
    # Allocate distinct ports while all sockets remain reserved.
    with ExitStack() as sockets:
        ports = []
        for _ in range(4):
            sock = sockets.enter_context(socket.socket())
            sock.bind(("127.0.0.1", 0))
            ports.append(sock.getsockname()[1])
        public, local, portal, app = ports
        account_gateway = f"https://127.0.0.1:{local}"
        auth, _, admin, anon = setup_auth(stack, folder, args.auth_bin, issuer=issuer, portal=account_url)
    pin = certificate(folder, [domain, trip_host, "account." + domain, "id." + domain])
    proxy_config(folder, public, local, auth, portal, app, domain, trip_host, args.landing_port)
    subprocess.run([args.nginx, "-e", "stderr", "-t", "-p", str(folder) + "/", "-c", "nginx.conf"], check=True)
    edge = start(stack, [args.nginx, "-e", "stderr", "-p", str(folder) + "/", "-c", "nginx.conf"], folder)
    ready(account_gateway + "/auth/v1/health", edge, ssl.create_default_context(cafile=folder / "ca.pem"))
    registration = register_client(auth, app_url + "/api/auth/callback", admin)
    password = secrets.token_urlsafe(24)
    migration_pw, runtime_pw = secrets.token_hex(24), secrets.token_hex(24)
    def sql(query):
        subprocess.run(["psql", "-Xq", "-h", str(folder), "-U", "postgres", "-d", "postgres", "-v", "ON_ERROR_STOP=1"],
                       input=query, text=True, check=True, stdout=subprocess.DEVNULL)
    bootstrap = ("\\set account_password " + runtime_pw + "\n\\set account_migration_password " + migration_pw + "\n"
                 + (args.account_source / "db/bootstrap.sql").read_text())
    sql(bootstrap)
    def database(role, pw):
        return f"postgres://{role}:{pw}@localhost/postgres?sslmode=disable&host={quote(str(folder), safe='')}"
    # Restrict the child environment to this installation and its temporary CA.
    common = {"PATH": os.environ["PATH"], "SSL_CERT_FILE": str(folder / "ca.pem")}
    account_env = {**common, "PORT": str(portal), "HOSTNAME": "127.0.0.1", "ACCOUNT_PUBLIC_URL": account_url,
                   "ACCOUNT_GOTRUE_URL": account_gateway + "/auth/v1", "ACCOUNT_ANON_KEY": anon, "ACCOUNT_SERVICE_KEY": admin,
                   "ACCOUNT_DATABASE_URL": database("account", runtime_pw), "ACCOUNT_SESSION_KEY": secrets.token_hex(32),
                   "ACCOUNT_EMAIL_LINK_TTL_SECONDS": "3600", "GOTRUE_MAILER_OTP_EXP": "3600", "ACCOUNT_UNCONFIRMED_DAYS": "0"}
    subprocess.run([args.account_bin, "migrar"], check=True, env={**account_env,
                   "ACCOUNT_MIGRATION_DATABASE_URL": database("account_migrator", migration_pw)}, stdout=subprocess.DEVNULL)
    sql(bootstrap)
    sql("INSERT INTO account.grupos(nombre,titulo,tipo,solicitable) VALUES ('account-admin','Admin','rol',false);")
    for email in PEOPLE.values():
        call(auth, "/signup", {"email": email, "password": password})
    sql("INSERT INTO account.grupos(nombre,titulo,tipo,solicitable,url) "
        f"VALUES ('trippanel','TripPanel','herramienta',true,'{app_url}'),"
        "('otra-herramienta','Otra herramienta','herramienta',true,'');")
    def account_command(*command):
        subprocess.run([args.account_bin, *command], env=account_env, stdout=subprocess.DEVNULL, check=True)
    account_command("vincular", "trippanel", registration["client_id"])
    account_command("aprobar", PEOPLE["owner"], "trippanel")
    account_command("aprobar", PEOPLE["reader"], "otra-herramienta")
    account_command("admin", PEOPLE["reviewer"])
    portal_process = start(stack, [args.account_bin], folder, account_env)
    ready(f"http://127.0.0.1:{portal}/api/health", portal_process)
    # Chromium resolves the issuer through the test proxy. Use the same public TLS listener from Python.
    member_gateway = f"https://127.0.0.1:{public}"
    app_env = {**common, "TRIPPANEL_AUTH_MODE": "account", "TRIPPANEL_OIDC_ISSUER": issuer,
               "TRIPPANEL_OIDC_INTERNAL_BASE": member_gateway, "TRIPPANEL_OIDC_CLIENT_ID": registration["client_id"],
               "TRIPPANEL_OIDC_CLIENT_SECRET": registration["client_secret"], "TRIPPANEL_OIDC_REQUIRED_GROUP": "trippanel",
               "TRIPPANEL_OIDC_REDIRECT_URI": app_url + "/api/auth/callback", "TRIPPANEL_ACCOUNT_URL": account_url}
    container = None
    application = None
    if args.app_image:
        # The app binds to loopback and uses the temporary HTTPS gateway on that same runner.
        env = {k: v for k, v in app_env.items() if k.startswith("TRIPPANEL_")}
        env["SSL_CERT_FILE"] = "/tmp/portal-ca.pem"
        flags = [part for key in env for part in ("--env", key)]
        container = subprocess.check_output([
            "docker", "run", "-d", "--pull=never", "--network=host", "--read-only", "--cap-drop=ALL",
            "--security-opt=no-new-privileges", "--pids-limit=120", "--memory=384m", "--memory-swap=384m",
            "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=96m", "--tmpfs", "/data:rw,uid=1001,gid=1001,mode=0700,size=32m",
            "--mount", f"type=bind,src={folder}/ca.pem,dst=/tmp/portal-ca.pem,readonly", *flags, args.app_image,
            "python3", "server.py", "--listen", "127.0.0.1", "--port", str(app), "--db", "/data/trip.db",
        ], env={**os.environ, **env}, text=True).strip()
        stack.callback(subprocess.run, ["docker", "rm", "-fv", container], stdout=subprocess.DEVNULL, check=True)
        assert subprocess.check_output(["docker", "inspect", "-f", "{{.Image}}", container], text=True).strip() == args.app_image
    else:
        application = start(stack, [sys.executable, str(ROOT / "server.py"), "--db", str(folder / "trip.db"),
                                    "--port", str(app)], ROOT, app_env)
    ready(f"http://127.0.0.1:{app}/healthz", application)
    browser_home = folder / "browser"
    browser_home.mkdir()
    if sys.platform.startswith("linux"):
        nss = browser_home / ".pki/nssdb"
        nss.mkdir(parents=True)
        xdg = browser_home / ".local/share/pki"
        xdg.mkdir(parents=True)
        (xdg / "nssdb").symlink_to(nss, target_is_directory=True)
        for command in (["-N", "--empty-password"], ["-A", "-t", "C,,", "-n", "TripPanel CI", "-i", str(folder / "ca.pem")]):
            subprocess.run(["certutil", "-d", "sql:" + str(nss), *command], check=True)
    def browser(revoked=False):
        subprocess.run(["node", str(ROOT / "tests/account_portal_browser.cjs")], check=True, input=json.dumps({
            "app": app_url, "portal": account_url, "issuer": issuer, "people": PEOPLE, "password": password,
            "site": "https://" + domain if args.landing_port else None,
            "home": str(browser_home), "pin": pin, "edgePort": public, "revoked": revoked,
        }), text=True, timeout=150)

    browser()
    account_command("revocar", PEOPLE["owner"], "trippanel")
    browser(revoked=True)
    routes = set((folder / "member-oidc.log").read_text().splitlines())
    expected = {
        "127.0.0.1 GET /auth/v1/.well-known/openid-configuration 200",
        "127.0.0.1 GET /auth/v1/.well-known/jwks.json 200",
        "127.0.0.1 POST /auth/v1/oauth/token 200",
        "127.0.0.1 GET /auth/v1/oauth/userinfo 200",
    }
    assert expected <= routes, f"Faltaron peticiones OIDC de la aplicación en la pasarela pública: {sorted(expected - routes)}"
    print("TripPanel completó discovery, la lectura de claves, el canje y UserInfo en la pasarela pública.")
    if container:
        def counter(name):
            return subprocess.check_output(["docker", "exec", container, "cat", "/sys/fs/cgroup/memory." + name], text=True)
        assert int(counter("swap.max")) == 0
        assert dict(line.split() for line in counter("events").splitlines())["oom_kill"] == "0"
        print(f"Account en Chromium · pico de TripPanel {int(counter('peak'))} bytes · cero muertes OOM")



if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--auth-bin", type=Path, required=True)
    parser.add_argument("--account-bin", type=Path, required=True)
    parser.add_argument("--account-source", type=Path, required=True)
    parser.add_argument("--nginx", default=shutil.which("nginx") or "nginx")
    parser.add_argument("--app-image", help="ID local de la imagen verificada que se ensaya en Linux.")
    parser.add_argument("--landing-port", type=int, help="puerto HTTP de Nginx en loopback con la ficha de TripPanel")
    args = parser.parse_args()
    if args.landing_port is not None and not 1 <= args.landing_port <= 65535:
        parser.error("--landing-port requiere un puerto entre 1 y 65535")
    if args.app_image and not re.fullmatch(r"sha256:[a-f0-9]{64}", args.app_image):
        parser.error("--app-image requiere el ID de configuración SHA-256 de la imagen local")
    args.auth_bin, args.account_bin, args.account_source = (x.resolve() for x in (args.auth_bin, args.account_bin, args.account_source))
    with TemporaryDirectory(prefix="tp-portal-", dir="/tmp") as directory, ExitStack() as stack:
        run(args, Path(directory), stack)
