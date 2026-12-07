from __future__ import annotations

import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import vm_server  # noqa: E402


class TestHttpJsonContract(unittest.TestCase):
    def _lower_headers(self, headers):
        return {str(k).lower(): str(v) for k, v in (headers or {}).items()}

    def test_vm_build_is_plain_json_even_if_gzip_requested(self):
        status, headers, body = vm_server.dispatch_http(
            "GET",
            "/api/vm-build",
            {"Accept-Encoding": "gzip, deflate, br"},
        )
        self.assertEqual(status, 200)
        h = self._lower_headers(headers)
        # App darajasida JSON gzip qilmaymiz: reverse-proxy bilan double-encode xavfi.
        self.assertNotIn("content-encoding", h)
        payload = json.loads(body.decode("utf-8"))
        self.assertTrue(payload.get("ok"))
        self.assertIn("build", payload)

    def test_health_endpoint_json_is_parseable(self):
        status, headers, body = vm_server.dispatch_http(
            "GET",
            "/api/health",
            {"Accept-Encoding": "gzip, deflate"},
        )
        self.assertEqual(status, 200)
        h = self._lower_headers(headers)
        self.assertNotIn("content-encoding", h)
        payload = json.loads(body.decode("utf-8"))
        self.assertTrue(payload.get("ok"))


if __name__ == "__main__":
    unittest.main()
