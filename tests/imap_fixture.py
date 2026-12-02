"""Servidor IMAPS de prueba, con fallos controlados y registro de órdenes sin secretos."""

import argparse
from contextlib import contextmanager
from email.message import EmailMessage
from pathlib import Path
import re
import socketserver
import ssl
import subprocess
import threading


def certificate(root):
    cert, key = root / "ca.pem", root / "tls.key"
    subprocess.run(["openssl", "req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2",
                    "-subj", "/CN=localhost", "-addext", "subjectAltName=DNS:localhost,IP:127.0.0.1",
                    "-keyout", str(key), "-out", str(cert)], check=True, capture_output=True)
    return cert, key


def mail(subject="Confirmación de ferry", body="Billete de ferry para revisar"):
    email = EmailMessage()
    email["From"] = "reservas@operador.example"
    email["Subject"] = subject
    email.set_content(body)
    return email.as_bytes()


class Handler(socketserver.StreamRequestHandler):
    def send(self, line):
        self.wfile.write(line + b"\r\n")

    def handle(self):
        s = self.server
        self.send(b"* OK IMAP de prueba")
        logged = opened = False
        for line in self.rfile:
            tag, cmd, *options = line.strip().split(b" ", 2)
            args = options[0] if options else b""
            s.commands.append(cmd.decode() if cmd == b"LOGIN" else (cmd + b" " + args).decode())
            if cmd == b"CAPABILITY":
                self.send(b"* CAPABILITY IMAP4rev1")
            elif cmd == b"LOGOUT":
                self.send(b"* BYE")
                self.send(tag + b" OK LOGOUT")
                return
            elif cmd == b"LOGIN":
                if args != b'"viajero" "clave-de-prueba"':
                    self.send(tag + b" NO Login denied")
                    continue
                logged = True
            elif cmd == b"EXAMINE" and logged:
                if args not in (b'"Filipinas"', b'"Filipinas &- Ceb&APo-"'):
                    self.send(tag + b" NO No such folder")
                    continue
                self.send(b"* FLAGS (\\Seen)")
                self.send(f"* {len(s.messages)} EXISTS".encode())
                self.send(f"* OK [UIDVALIDITY {s.epoch}]".encode())
                self.send(f"* OK [UIDNEXT {max(s.messages, default=0) + 1}]".encode())
                opened = True
            elif cmd == b"UID" and opened:
                search = re.fullmatch(rb"SEARCH UID (\d+):(\d+)", args)
                fetch = re.fullmatch(rb"FETCH (\d+) \(UID (RFC822.SIZE|BODY.PEEK\[\]<0.4194305>)\)", args)
                if search:
                    ids = sorted(u for u in s.messages if int(search[1]) <= u <= int(search[2]))
                    self.send(b"* SEARCH " + b" ".join(str(u).encode() for u in ids))
                elif fetch:
                    uid = int(fetch[1])
                    if uid == s.fail:
                        self.send(tag + b" NO Temporary problem")
                        continue
                    if uid in s.messages:
                        raw = s.messages[uid]
                        if fetch[2] == b"RFC822.SIZE":
                            self.send(f"* 1 FETCH (UID {uid} RFC822.SIZE {len(raw)})".encode())
                        else:
                            s.fetched.append(uid)
                            if s.waiting:
                                s.waiting.set()
                                s.release.wait(5)
                            self.send(f"* 1 FETCH (BODY[]<0> {{{len(raw)}}}".encode())
                            self.wfile.write(raw)
                            self.send(f" UID {uid})".encode())
                else:
                    self.send(tag + b" BAD Unsupported UID command")
                    continue
            else:
                self.send(tag + b" BAD Unsupported command")
                continue
            self.send(tag + b" OK Done")


@contextmanager
def provider(cert, key, port=0):
    with socketserver.ThreadingTCPServer(("127.0.0.1", port), Handler) as service:
        service.daemon_threads = True
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert, key)
        service.socket = context.wrap_socket(service.socket, server_side=True)
        service.commands, service.fetched = [], []
        service.epoch, service.fail, service.waiting = 751, None, None
        service.release = threading.Event()
        service.messages = {2: mail()}
        thread = threading.Thread(target=service.serve_forever, args=(0.02,), daemon=True)
        thread.start()
        try:
            yield service
        finally:
            service.release.set()
            service.shutdown()
            thread.join()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("cert", type=Path)
    parser.add_argument("key", type=Path)
    parser.add_argument("--port", type=int, default=19993)
    args = parser.parse_args()
    with provider(args.cert, args.key, args.port) as service:
        service.messages[3] = mail("Billete largo de prueba", "Confirmación de ferry. " * 67000)
        threading.Event().wait()
