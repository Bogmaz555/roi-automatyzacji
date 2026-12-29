"""Testy serwera HTTP."""
from __future__ import annotations

import os
import socket
import threading
import unittest
import urllib.error
import urllib.request

import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from server import safe_resolve  # noqa: E402


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


class SafeResolveTests(unittest.TestCase):
    def test_index(self):
        path = safe_resolve("/")
        self.assertIsNotNone(path)
        self.assertTrue(path.endswith("web/index.html"))

    def test_config(self):
        path = safe_resolve("/config.json")
        self.assertIsNotNone(path)
        self.assertTrue(path.endswith("config.json"))

    def test_traversal_blocked(self):
        self.assertIsNone(safe_resolve("/../etc/passwd"))
        self.assertIsNone(safe_resolve("/web/../../etc/passwd"))

    def test_git_not_served(self):
        self.assertIsNone(safe_resolve("/.git/HEAD"))

    def test_server_py_not_served(self):
        self.assertIsNone(safe_resolve("/server.py"))


class HttpServerTests(unittest.TestCase):
    def setUp(self):
        import server as srv

        self.srv_module = srv
        port = free_port()
        self.port = port
        self.httpd = srv.HTTPServer(("127.0.0.1", port), srv.AppHandler)
        self.thread = threading.Thread(target=self.httpd.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.httpd.shutdown()
        self.thread.join(timeout=2)

    def get(self, path: str):
        url = f"http://127.0.0.1:{self.port}{path}"
        return urllib.request.urlopen(url, timeout=5)

    def test_index_ok(self):
        resp = self.get("/")
        self.assertEqual(resp.status, 200)
        body = resp.read(200)
        self.assertIn(b"html", body.lower())

    def test_config_json_ok(self):
        resp = self.get("/config.json")
        self.assertEqual(resp.status, 200)
        self.assertIn("application/json", resp.headers.get("Content-Type", ""))

    def test_js_mime(self):
        resp = self.get("/engine/calculator.js")
        self.assertEqual(resp.status, 200)
        self.assertIn("javascript", resp.headers.get("Content-Type", ""))

    def test_not_found(self):
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self.get("/nie-istnieje.xyz")
        self.assertEqual(ctx.exception.code, 404)

    def test_git_head_404(self):
        with self.assertRaises(urllib.error.HTTPError) as ctx:
            self.get("/.git/HEAD")
        self.assertEqual(ctx.exception.code, 404)

    def test_og_image_ok(self):
        resp = self.get("/og.jpg")
        self.assertEqual(resp.status, 200)
        self.assertIn("image/jpeg", resp.headers.get("Content-Type", ""))

    def test_favicon_ok(self):
        resp = self.get("/web/favicon.svg")
        self.assertEqual(resp.status, 200)
        self.assertIn("image/svg+xml", resp.headers.get("Content-Type", ""))


if __name__ == "__main__":
    unittest.main()