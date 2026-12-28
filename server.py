#!/usr/bin/env python3
"""Prosty serwer HTTP dla kalkulatora ROI (tylko biblioteka standardowa)."""
from __future__ import annotations

import argparse
import mimetypes
import os
import posixpath
import sys
from http.server import BaseHTTPRequestHandler, HTTPServer
from urllib.parse import unquote

ROOT = os.path.dirname(os.path.abspath(__file__))

ALLOWED_PREFIXES = ("web/", "engine/", "docs/")
ALLOWED_ROOT_FILES = frozenset({"config.json", "README.md", "LICENSE"})


def is_public_path(norm: str) -> bool:
    """Czy znormalizowana ścieżka względna jest dozwolona do serwowania."""
    if norm in ALLOWED_ROOT_FILES:
        return True
    return any(norm.startswith(prefix) for prefix in ALLOWED_PREFIXES)

MIME_OVERRIDES = {
    ".js": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".html": "text/html; charset=utf-8",
    ".png": "image/png",
}


def safe_resolve(path: str) -> str | None:
    """Mapuje ścieżkę URL na plik w katalogu projektu; odrzuca path traversal."""
    path = unquote(path)
    if "\x00" in path:
        return None
    path = path.split("?", 1)[0].split("#", 1)[0]
    if path.startswith("/"):
        path = path[1:]
    if path == "" or path.endswith("/"):
        path = posixpath.join(path, "web/index.html") if path != "" else "web/index.html"
    norm = posixpath.normpath(path)
    if norm.startswith("..") or "/../" in f"/{norm}/":
        return None
    if not is_public_path(norm):
        return None
    try:
        full = os.path.realpath(os.path.join(ROOT, norm))
    except (OSError, ValueError):
        return None
    root_real = os.path.realpath(ROOT)
    if not full.startswith(root_real + os.sep) and full != root_real:
        return None
    try:
        rel = os.path.relpath(full, root_real)
    except ValueError:
        return None
    rel_norm = posixpath.normpath(rel.replace(os.sep, "/"))
    if not is_public_path(rel_norm):
        return None
    if not os.path.isfile(full):
        return None
    return full


class AppHandler(BaseHTTPRequestHandler):
    server_version = "RoiHttpServer/1.0"

    def log_message(self, fmt: str, *args) -> None:
        sys.stderr.write("%s - %s\n" % (self.address_string(), fmt % args))

    def do_GET(self) -> None:
        full = safe_resolve(self.path)
        if full is None:
            self.send_error(404, "Nie znaleziono")
            return
        ext = os.path.splitext(full)[1].lower()
        ctype = MIME_OVERRIDES.get(ext) or mimetypes.guess_type(full)[0] or "application/octet-stream"
        try:
            with open(full, "rb") as f:
                data = f.read()
        except OSError:
            self.send_error(404, "Nie znaleziono")
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    def list_directory(self, _path: str) -> None:
        self.send_error(403, "Listowanie katalogów wyłączone")


def main() -> int:
    parser = argparse.ArgumentParser(description="Serwer kalkulatora ROI")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", type=int, default=8792)
    args = parser.parse_args()
    os.chdir(ROOT)
    httpd = HTTPServer((args.host, args.port), AppHandler)
    print(f"Serwer: http://{args.host}:{args.port}/", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        print("\nZatrzymano.", flush=True)
        return 0
    finally:
        httpd.server_close()


if __name__ == "__main__":
    raise SystemExit(main())