"""Presupuesto compartido para trabajos de documentos en el proceso web."""

from contextlib import contextmanager
from threading import BoundedSemaphore, Lock

import store

# One conversion runs, and one request may wait without launching a subprocess.
_places = BoundedSemaphore(2)
_worker = Lock()


@contextmanager
def document_slot(busy_status):
    if not _places.acquire(blocking=False):
        raise store.Problem(busy_status, "Hay otros documentos en proceso. Vuelve a intentarlo en un momento.")
    try:
        with _worker:
            yield
    finally:
        _places.release()
