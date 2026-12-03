"""Pase de prueba firmado con una identidad efímera y sin validez ante Apple."""

import hashlib
import io
import json
import os
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory
import zipfile
import zlib


def archive(files):
    raw = io.BytesIO()
    with zipfile.ZipFile(raw, "w", zipfile.ZIP_DEFLATED) as package:
        for name, content in files.items():
            package.writestr(name, content)
    return raw.getvalue()


def air_pass_fields():
    return {
        "semantics": {"airlineCode": "5J", "flightNumber": 572, "departureAirportCode": "CEB",
                      "destinationAirportCode": "MNL", "originalDepartureDate": "2027-02-06T15:40:00Z",
                      "currentDepartureDate": "2027-02-07T00:25:00+08:00", "confirmationNumber": "PRIVADO-PASE"},
        "boardingPass": {
            "transitType": "PKTransitTypeAir",
            "headerFields": [{"key": "gate", "label": "Gate", "value": "F12",
                              "semantics": {"departureGate": "F12", "departureTerminal": "T1"}}],
            "secondaryFields": [{"key": "status", "label": "Status", "value": "Delayed",
                                 "semantics": {"transitStatus": "Delayed"}}],
        },
    }


def sample_pass(large=False, *, fields=None):
    files = {"pass.json": json.dumps({"formatVersion": 1, "description": "Pase de prueba",
             **(fields if fields is not None else {"generic": {}}),
             "serialNumber": "PRIVADO-CARTERA", "teamIdentifier": "FICTICIO00", "organizationName": "Pruebas",
             "passTypeIdentifier": "pass.invalid.example.test"}).encode(),
             "icon.png": (Path(__file__).resolve().parents[1] / "web/app-icon.png").read_bytes()}
    if large:
        def chunk(kind, data):
            return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))
        pixels = b"".join(b"\0" + os.urandom(1024) for _ in range(1024))
        files["strip.png"] = (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", 1024, 1024, 8, 0, 0, 0, 0))
                              + chunk(b"IDAT", zlib.compress(pixels)) + chunk(b"IEND", b""))
    manifest = json.dumps({k: hashlib.sha1(v, usedforsecurity=False).hexdigest() for k, v in files.items()}).encode()
    with TemporaryDirectory() as directory:
        def openssl(*args, data=None):
            return subprocess.run(["openssl", *args], cwd=directory, check=True, input=data, capture_output=True).stdout
        openssl("req", "-x509", "-newkey", "rsa:2048", "-keyout", "key.pem", "-out", "cert.pem",
                "-nodes", "-subj", "/CN=TripPanel test only", "-days", "1")
        signature = openssl("smime", "-sign", "-binary", "-outform", "DER", "-signer", "cert.pem",
                            "-inkey", "key.pem", data=manifest)
    return archive({**files, "manifest.json": manifest, "signature": signature})
