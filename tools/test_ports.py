import os
import socket
import unittest
from contextlib import ExitStack
from tempfile import TemporaryDirectory
from unittest.mock import patch

from ports import reserve


class PortTests(unittest.TestCase):
    def setUp(self):
        home = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.dict(os.environ, {"HOME": home, "TEST_PORT": ""}))

    def test_simultaneous_launches_and_release(self):
        with ExitStack() as first, ExitStack() as second:
            port = reserve(first, "TEST_PORT", 8000)
            self.assertNotEqual(reserve(second, "TEST_PORT", port), port)
            os.environ["TEST_PORT"] = str(port)
            with self.assertRaises(SystemExit):
                reserve(second, "TEST_PORT", 8000)
        with ExitStack() as later:
            self.assertEqual(reserve(later, "TEST_PORT", 8000), port)

    def test_skip_existing_server_unless_pinned(self):
        with socket.socket() as server, ExitStack() as stack:
            server.bind(("127.0.0.1", 0))
            server.listen()
            port = server.getsockname()[1]
            self.assertNotEqual(reserve(stack, "TEST_PORT", port), port)
            os.environ["TEST_PORT"] = str(port)
            with self.assertRaises(SystemExit):
                reserve(stack, "TEST_PORT", port)
