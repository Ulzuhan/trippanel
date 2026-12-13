"""Credenciales de asistente: sellado de la concesión y paso desde la tabla de la v0.3."""

import unittest
from contextlib import closing

import assistant_api
import identity
import store

try:
    import cryptography  # noqa: F401
except ImportError:
    cryptography = None


def config(secret="secreto-del-cliente", group="trippanel"):
    return identity.Config(
        "https://issuer.example/auth/v1",
        "trippanel",
        secret,
        "https://trip.example/api/auth/callback",
        "http://127.0.0.1:9",
        group,
        7200,
        "",
    )


@unittest.skipUnless(cryptography, "El sellado requiere cryptography")
class Sealing(unittest.TestCase):
    def test_grant_opens_only_for_its_credential_and_client(self):
        cfg = config()
        sealed = identity.seal_grant(cfg, "credencial-a", "refresh-de-prueba")
        self.assertNotIn(b"refresh-de-prueba", sealed)
        self.assertNotEqual(sealed, identity.seal_grant(cfg, "credencial-a", "refresh-de-prueba"))
        self.assertEqual("refresh-de-prueba", identity.unseal_grant(cfg, "credencial-a", sealed))
        self.assertIsNone(identity.unseal_grant(cfg, "credencial-b", sealed))
        self.assertIsNone(identity.unseal_grant(config(secret="otro"), "credencial-a", sealed))
        self.assertIsNone(identity.unseal_grant(config(group="otro"), "credencial-a", sealed))
        self.assertIsNone(identity.unseal_grant(cfg, "credencial-a", sealed[:-1]))


class Migration(unittest.TestCase):
    def test_v03_keys_move_once_and_stay_revoked(self):
        with closing(store.connect(":memory:")) as db:
            store.initialize(db)
            db.execute("INSERT INTO sessions VALUES('persona')")
            trip = store.create_trip(db, "persona", {}, demo=True)
            member = store.get_member(db, trip, "persona")
            for id, expires in (("vigente", "unixepoch()+60"), ("caducada", "unixepoch()-1")):
                db.execute(
                    f"""INSERT INTO assistant_keys(id,trip,member,label,secret,scopes,expires)
                        VALUES(?,?,?,'agenda',?,'["read"]',{expires})""",
                    (id, trip, member["id"], store.digest("tp_" + id)),
                )
            store.initialize(db)
            self.assertEqual(0, db.execute("SELECT count(*) FROM assistant_keys").fetchone()[0])
            moved = db.execute("SELECT * FROM assistant_credentials").fetchall()
            self.assertEqual(
                [("vigente", "persona", trip, "local", store.digest("tp_vigente"))],
                [(r["id"], r["principal"], r["trip"], r["binding"], r["secret"]) for r in moved],
            )
            db.execute("BEGIN")
            grant = assistant_api.authenticate(db, "Bearer tp_vigente", write=True)
            self.assertEqual((member["id"], {"read"}), (grant.member["id"], grant.visible))
            db.execute("COMMIT")
            listed = assistant_api.connections(db, member["session"], "local", trip=trip)
            self.assertEqual([("vigente", "active")], [(c["id"], c["status"]) for c in listed])
            db.execute("DELETE FROM assistant_credentials")
            store.initialize(db)
            self.assertEqual(0, db.execute("SELECT count(*) FROM assistant_credentials").fetchone()[0])


if __name__ == "__main__":
    unittest.main()
