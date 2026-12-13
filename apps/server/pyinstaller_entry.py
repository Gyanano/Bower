#!/usr/bin/env python3
"""PyInstaller-compatible standalone entrypoint for the Bower FastAPI backend."""

from __future__ import annotations

import argparse
import multiprocessing
import os
import sys
from pathlib import Path

# Ensure apps/server is importable when executed directly outside uv/installed mode.
_HERE = Path(__file__).resolve().parent
if str(_HERE) not in sys.path:
    sys.path.insert(0, str(_HERE))

# Guard against None stdio streams in --noconsole PyInstaller builds on Windows.
if sys.stdout is None:
    sys.stdout = open(os.devnull, "w", encoding="utf-8")
if sys.stderr is None:
    sys.stderr = open(os.devnull, "w", encoding="utf-8")

# Explicit imports ensure PyInstaller bundles Uvicorn protocol/lifespan plugins
# and FastAPI/auth dependencies without relying on dynamic string loading.
import bcrypt  # noqa: E402,F401
import email_validator  # noqa: E402,F401
import jwt  # noqa: E402,F401
import multipart  # noqa: E402,F401
import uvicorn  # noqa: E402
import uvicorn.lifespan.on  # noqa: E402,F401
import uvicorn.logging  # noqa: E402,F401
import uvicorn.loops.auto  # noqa: E402,F401
import uvicorn.protocols.http.auto  # noqa: E402,F401
import uvicorn.protocols.websockets.auto  # noqa: E402,F401

from app.main import app  # noqa: E402


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Bower standalone FastAPI backend server")
    parser.add_argument(
        "--host",
        default=os.environ.get("BOWER_HOST", "127.0.0.1"),
        help="Bind host (default: $BOWER_HOST or 127.0.0.1)",
    )
    parser.add_argument(
        "--port",
        type=int,
        default=int(os.environ.get("BOWER_PORT", "8000")),
        help="Bind port (default: $BOWER_PORT or 8000)",
    )
    parser.add_argument(
        "--log-level",
        default=os.environ.get("BOWER_LOG_LEVEL", "info"),
        help="Uvicorn log level (default: $BOWER_LOG_LEVEL or info)",
    )
    return parser.parse_args(argv)


def main(argv: list[str] | None = None) -> int:
    args = parse_args(argv)
    uvicorn.run(
        app,
        host=args.host,
        port=args.port,
        log_level=args.log_level,
        use_colors=False,
        workers=1,
    )
    return 0


if __name__ == "__main__":
    multiprocessing.freeze_support()
    raise SystemExit(main())
