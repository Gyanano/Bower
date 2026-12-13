from pathlib import Path

import app.db.sqlite as sqlite_db
from app.db.sqlite import DATA_DIR

STORE_DIR = DATA_DIR / "store"
_INITIAL_STORE_DIR = STORE_DIR
MAX_FILE_SIZE_BYTES = 10 * 1024 * 1024


def resolve_store_dir() -> Path:
    if STORE_DIR != _INITIAL_STORE_DIR:
        return Path(STORE_DIR)
    return sqlite_db.resolve_data_dir() / "store"


def persist_upload(payload: bytes, storage_key: str) -> str:
    relative_path = Path(storage_key).relative_to("store")
    destination = resolve_store_dir() / relative_path
    destination.parent.mkdir(parents=True, exist_ok=True)
    destination.write_bytes(payload)
    return storage_key
