import io
import time
import unittest
from types import SimpleNamespace

from dev_phone import extract_tunnel_url, wait_for_tunnel_url


class DevPhoneTests(unittest.TestCase):
    def test_extract_tunnel_url(self):
        line = "2026-12-20T22:00:00Z INF |  https://warm-olive-garden-42.trycloudflare.com  |"
        self.assertEqual(
            extract_tunnel_url(line),
            "https://warm-olive-garden-42.trycloudflare.com",
        )
        self.assertIsNone(extract_tunnel_url("INF Requesting new quick Tunnel"))
        self.assertIsNone(extract_tunnel_url("http://insecure.trycloudflare.com"))

    def test_wait_for_tunnel_url(self):
        fake = SimpleNamespace(
            stderr=io.StringIO(
                "INF Starting tunnel\n"
                "INF | https://crispy-apple-pie.trycloudflare.com |\n"
                "INF Registered tunnel connection\n"
            )
        )
        self.assertEqual(
            wait_for_tunnel_url(fake, timeout=2.0),  # type: ignore[arg-type]
            "https://crispy-apple-pie.trycloudflare.com",
        )

    def test_wait_for_tunnel_url_fails_fast_on_early_exit(self):
        fake = SimpleNamespace(stderr=io.StringIO("ERR failed to connect\n"))
        started = time.monotonic()
        with self.assertRaises(SystemExit) as ctx:
            wait_for_tunnel_url(fake, timeout=10.0)  # type: ignore[arg-type]
        self.assertLess(time.monotonic() - started, 1.0)
        self.assertIn("failed to connect", str(ctx.exception))


if __name__ == "__main__":
    unittest.main()
