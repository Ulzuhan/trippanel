"""Vincula las etiquetas históricas con sus compilaciones originales verificables."""

import hashlib
import json
import re
import subprocess

# Solo las versiones publicadas antes de la migración. Cada clave contiene el
# tag y su revisión actual. El valor fija el ID de ejecución y la huella del
# identificador original que el registro y las atestaciones siguen usando.
PUBLISHED = {
    ("v0.1.0", "7c6b957b2cfc383eefb03e1e8e88711ac25263dd"): (
        47070999460, "c783db8fc658047d68f1cae66165b405802b2988040cc4a00ef70f90ff639fed",
    ),
    ("v0.2.0", "c61667307716ec5bec7a073056bdbef6da77d484"): (
        47111190466, "fd33874475d7d89b3106dbf25defa39e71ab170efd7ab8b26d0112785b477f8b",
    ),
    ("v0.2.1", "b962fd51e70886f4d1da491bcf6e0918124c03ed"): (
        47232607544, "ae8b5d3ceb4429c048f1cb1ae476ce71cd2bc927e7f945ace1bfb3be0a2170d3",
    ),
    ("v0.3.0", "42a14bf25a42f794951517536aae09254cdf88eb"): (
        47328065745, "1be2d86ff7425b53f3c900a3a7cc6df9d98f13cfd56a57b046632513f681519f",
    ),
    ("v0.4.0", "de845e70913eea868135a883cb100a8aaeea50d4"): (
        47501392098, "e68f548003a971e265dbd21e7aad2077dbc310269e90c2ad3998cb2b70a51af6",
    ),
    ("v0.5.0", "d595741f4851b853cd33d04b446d15c4012a840e"): (
        47642148925, "1152966f17b3cd27f96ce5ecac5b411ef803a14c14af0552d0569b5c5706dd0d",
    ),
    ("v0.6.0", "c9490d9a184d381aec7eb7e767ef45c3df398e92"): (
        48037310511, "98d608ffb8945b09a134981e597f9a92093e56b280010d96ba890b8240014941",
    ),
    ("v0.6.1", "0cdf3a70eb414f43164fe5a7f878f956aa59ead2"): (
        48391714650, "73b6aeb3c94c01eaa83f8fc1590c35718645c0a5abc703002fb555a6c977e652",
    ),
    ("v0.6.2", "d34a64e3341fc5d2226306bbf9faaca745678ef6"): (
        48409251119, "bf0b8a2f337a51d8ca49733882324121d9cac1d9ce52d840cb43b7eca4cc4785",
    ),
    ("v0.7.0", "bbd74f6fea68d40b706edff863ee74df27946e47"): (
        48488724263, "1b0e075fc7bcf0e1c4e7fafd728e71ba8bb371aa778559c26d3ed17f12a194b0",
    ),
    ("v0.8.0", "9a8c9f00d329e0cc511b74598b7799a26cf801d7"): (
        48786075027, "f6d7aadb539dcb57df88119b447267a1fa5a257aeb4274c29b0cbe6d6b55832a",
    ),
    ("v0.9.0", "dede0c991b7a7adf04bf6a095b1433bd67923956"): (
        49084273766, "ec281d54765553eeae5688db56cb2ba572da53d573ba4b874cc863e00d9d8a53",
    ),
    ("v0.9.1", "e34301194a446566830bf87eb53a18c4f6c9f747"): (
        49101438187, "97714621d666a7a65a388e0a4b64fb050176bd0c451115d21b8b393e9fbe3c16",
    ),
    ("v0.10.0", "6549da43f3ce6d8ce90184951833f6fd9031d2ee"): (
        49114124837, "3d0c466a9d5003b0ecf0437769380cad606a5d219f8298bc7e064ea0d3e8a073",
    ),
}


def publication_commit(tag, commit):
    pinned = PUBLISHED.get((tag, commit))
    if pinned is None:
        return commit
    run_id, fingerprint = pinned
    run = json.loads(subprocess.check_output([
        "gh", "api", f"repos/Ulzuhan/trippanel/actions/runs/{run_id}"
    ]))
    original = run.get("head_sha", "")
    if not (
        run.get("id") == run_id
        and run.get("head_branch") == tag
        and run.get("path") == ".github/workflows/docker.yml"
        and (run.get("head_repository") or {}).get("full_name") == "Ulzuhan/trippanel"
        and run.get("event") == "push"
        and run.get("status") == "completed"
        and run.get("conclusion") == "success"
        and isinstance(original, str)
        and re.fullmatch(r"[0-9a-f]{40}", original)
        and hashlib.sha256(original.encode()).hexdigest() == fingerprint
    ):
        raise ValueError(f"La publicación original de {tag} no coincide con la verificada.")
    return original
