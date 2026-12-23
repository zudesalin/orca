"""Unit tests for the local WeChat listener HTTP server resilience.

Run with: python -m unittest config/scripts/wechat-panel-listener/test_local_weixin_listener.py
"""

from __future__ import annotations

import http.client
import importlib.util
import json
import socket
import struct
import tempfile
import threading
import time
import unittest
from pathlib import Path

LISTENER_PATH = Path(__file__).with_name("local-weixin-listener.py")


def _load_listener():
    spec = importlib.util.spec_from_file_location("local_weixin_listener", LISTENER_PATH)
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


listener = _load_listener()
TOKEN = "test-token-123"


class FlakyHandler(listener.PanelHandler):
    def _dispatch_request(self, method: str) -> None:
        if self.path == "/api/boom-reset":
            raise ConnectionResetError(10054, "远程主机强迫关闭了一个现有的连接")
        if self.path == "/api/boom-pipe":
            raise BrokenPipeError(32, "broken pipe")
        if self.path == "/api/boom-aborted":
            raise ConnectionAbortedError(103, "aborted")
        if self.path == "/api/boom-error":
            raise RuntimeError("unexpected handler failure")
        super()._dispatch_request(method)


class PanelServerResilienceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        root = Path(self.temp_dir.name)
        self.store = listener.StateStore(root / "local-weixin-state.json")
        self.server = listener.PanelHTTPServer(
            ("127.0.0.1", 0),
            FlakyHandler,
            self.store,
            TOKEN,
            root / "images",
            None,
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(
            target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True
        )
        self.thread.start()
        self.addCleanup(self._stop_server)

    def _stop_server(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2)

    def _get(self, path: str, include_token: bool = True) -> tuple[int, dict]:
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=2)
        headers = {"Connection": "close"}
        if include_token:
            headers["X-Panel-Token"] = TOKEN
        try:
            connection.request("GET", path, headers=headers)
            response = connection.getresponse()
            body = response.read()
            return response.status, json.loads(body.decode("utf-8"))
        finally:
            connection.close()

    def test_handler_connection_errors_do_not_stop_the_server(self) -> None:
        for path in ("/api/boom-reset", "/api/boom-pipe", "/api/boom-aborted"):
            with self.subTest(path=path):
                with self.assertRaises((http.client.HTTPException, OSError)):
                    self._get(path)
                status, body = self._get("/api/drafts")
                self.assertEqual(status, 200)
                self.assertEqual(body["drafts"], [])
                self.assertTrue(self.thread.is_alive())

    def test_unexpected_handler_error_answers_500_and_keeps_serving(self) -> None:
        status, body = self._get("/api/boom-error")
        self.assertEqual(status, 500)
        self.assertIn("error", body)
        status, body = self._get("/api/drafts")
        self.assertEqual(status, 200)
        self.assertEqual(body["drafts"], [])

    def test_abrupt_poller_disconnect_does_not_break_followup_requests(self) -> None:
        for _ in range(5):
            raw = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            raw.connect(("127.0.0.1", self.port))
            raw.sendall(
                b"GET /api/drafts HTTP/1.1\r\nHost: 127.0.0.1\r\n"
                + f"X-Panel-Token: {TOKEN}\r\n".encode("ascii")
            )
            raw.setsockopt(socket.SOL_SOCKET, socket.SO_LINGER, struct.pack("hh", 1, 0))
            raw.close()
        time.sleep(0.1)
        status, body = self._get("/api/drafts")
        self.assertEqual(status, 200)
        self.assertEqual(body["drafts"], [])
        self.assertTrue(self.thread.is_alive())

    def test_disconnect_error_classification(self) -> None:
        for error in (
            ConnectionResetError(10054, "reset"),
            BrokenPipeError(32, "pipe"),
            ConnectionAbortedError(103, "aborted"),
            TimeoutError("timed out"),
            socket.timeout("timed out"),
            OSError(10054, "reset"),
        ):
            with self.subTest(error=type(error).__name__):
                self.assertTrue(listener._is_client_disconnect(error))
        self.assertFalse(listener._is_client_disconnect(RuntimeError("bug")))


class PollLoopResilienceTest(unittest.TestCase):
    def test_poll_loop_recovers_after_transient_failure(self) -> None:
        temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(temp_dir.cleanup)
        store = listener.StateStore(Path(temp_dir.name) / "state.json")
        calls = 0
        finished = threading.Event()

        class FlakyMonitor:
            def poll_once(self) -> dict:
                nonlocal calls
                calls += 1
                if calls == 1:
                    raise listener.DecryptError("database locked")
                finished.set()
                return {"privateSessions": 1, "candidates": 0}

        stop = threading.Event()
        original_retry_wait = 3.0
        thread = threading.Thread(
            target=listener.run_poll_loop,
            args=(FlakyMonitor(), store, stop, 0.01),
            daemon=True,
        )
        started = time.monotonic()
        thread.start()
        self.assertTrue(finished.wait(timeout=original_retry_wait + 2.0))
        stop.set()
        thread.join(timeout=2.0)
        self.assertFalse(thread.is_alive())
        self.assertGreaterEqual(calls, 2)
        self.assertGreater(time.monotonic() - started, 0.5)


class SendAutomationRegressionTest(unittest.TestCase):
    def test_region_changed_pixels_samples_left_edge_of_crop(self) -> None:
        width, height = 20, 10
        before = bytes(width * height * 4)
        after = bytearray(before)
        x, y = 2, 2
        after[(y * width + x) * 4 : (y * width + x) * 4 + 4] = b"\xff\xff\xff\xff"
        self.assertEqual(
            listener.region_changed_pixels(before, bytes(after), width, height, (2, 2, 6, 6)),
            1,
        )

    def test_region_luminance_stats_reads_inside_crop(self) -> None:
        width, height = 20, 10
        dark = bytearray(width * height * 4)
        x, y = 2, 2
        dark[(y * width + x) * 4 : (y * width + x) * 4 + 4] = b"\xff\xff\xff\xff"
        stats = listener.region_luminance_stats(bytes(dark), width, height, (2, 2, 8, 8))
        self.assertGreater(stats["sampled"], 0)
        self.assertLess(stats["median"], 128)
        self.assertEqual(stats["ink"], 1)

    def test_search_popup_ignores_suggestions_and_chooses_exact_contact_row(self) -> None:
        boxes = [
            {"text": "文件传输助手打开", "x": 38, "y": 50, "w": 100, "h": 12},
            {"text": "搜索网络结果", "x": 38, "y": 20, "w": 100, "h": 12},
            {"text": "文件传输助手", "x": 80, "y": 269, "w": 84, "h": 12},
        ]
        contacts = listener.search_popup_contact_boxes(boxes, 56, 63)
        self.assertEqual(len(contacts), 1)
        self.assertEqual(contacts[0]["text"], "文件传输助手")
        self.assertEqual((contacts[0]["x"], contacts[0]["y"]), (136, 332))
        chosen = listener.choose_search_result(contacts, "文件传输助手")
        self.assertEqual(chosen["text"], "文件传输助手")

        self.assertEqual(listener.search_popup_contact_boxes(boxes[:1], 56, 63), [])


if __name__ == "__main__":
    unittest.main()
