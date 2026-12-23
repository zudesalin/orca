#!/usr/bin/env python3
"""Local WeChat (Windows Weixin 4.x) listener for Orca's bot right-sidebar panel.

Monitors the already logged-in WeChat desktop client by reading its local SQLCipher databases:
- The database keys are read from Weixin.exe process memory (WCDB Config.Cipher, read-only
  ReadProcessMemory; no DLL injection, no process memory writes, no admin required).
- session/contact/message databases and their WAL files are decrypted in memory
  (sqlite3.Connection.deserialize), so no plaintext database is written to disk.
- Unanswered private-chat messages become pending drafts served on the existing panel HTTP
  contract (127.0.0.1:47823 + X-Panel-Token), so Orca's read side stays unchanged.
- Messages of WeChat's own cache that exist as plain thumbnails
  (`cache/<month>/Message/<md5(user)>/Thumb/<localId>_<createTime>_thumb.jpg`) are copied into
  the state directory and served from `/api/images/<name>`; other media stay text placeholders.
- `POST /api/drafts/<id>/send` drives the visible WeChat window with UI automation (search the
  contact, verify the opened chat title with Windows OCR, paste text via the clipboard, press
  Enter) and confirms the new outgoing row in the local message database before reporting
  success. Any target the automation cannot confirm is refused instead of risking a wrong chat.
  Images can be attached as data URLs and are pasted through the file clipboard.

Requirements: Windows 10/11, Python 3.11+, `cryptography`, `zstandard` (optional but needed to
decode compressed message bodies). Sending additionally needs Windows PowerShell 5.1 with the
built-in `zh-Hans-CN` OCR engine (present on standard Windows 10/11 installs).
"""

from __future__ import annotations

import argparse
import base64
import binascii
import ctypes
import ctypes.wintypes as wt
import difflib
import glob
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import shutil
import signal
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
import time
import traceback
import urllib.parse
import zlib
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

try:
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes
except ImportError as exc:  # pragma: no cover - startup guard
    raise SystemExit(
        "缺少依赖 cryptography，请先执行：python -m pip install cryptography zstandard"
    ) from exc

try:
    import zstandard as zstd
except ImportError:  # pragma: no cover - optional dependency
    zstd = None


DEFAULT_PORT = 47823
DEFAULT_BOT_NAME = "wechat"
LISTENER_DIR_NAME = "wecom-listener"
STATE_FILE_NAME = "local-weixin-state.json"
TOKEN_FILE_NAME = "panel-token.txt"
DEFAULT_POLL_MS = 1500
DEFAULT_BACKFILL_HOURS = 24.0
FILE_TRANSFER_HELPER_USERNAME = "filehelper"
FILE_TRANSFER_HELPER_DISPLAY_NAME = "文件传输助手"
# Search results float in their own top-level window; suggestion rows start near x=38,
# while a real contact/chat/function row starts after its avatar (x~80).
SEARCH_POPUP_CLASS_RE = re.compile(r"^Qt\d+QWindowToolSaveBits$")
SEARCH_POPUP_RESULT_MIN_X = 70
SEARCH_POPUP_SCAN_RATIO = 0.35
MAX_MESSAGES_PER_DRAFT = 20
MAX_TAIL_ROWS = 200
MAX_BODY_BYTES = 1024 * 1024
MAX_SEND_BODY_BYTES = 36 * 1024 * 1024
MAX_SEND_IMAGES = 4
MAX_SEND_IMAGE_BYTES = 8 * 1024 * 1024
MAX_IMAGE_BYTES = 15 * 1024 * 1024
RECENT_SENT_REPLIES_PER_CONVERSATION = 5
IMAGE_DATA_URL_RE = re.compile(r"^data:image/(png|jpeg|jpg|gif|webp);base64,([A-Za-z0-9+/=\s]+)$")
IMAGE_EXTENSIONS = ("jpg", "png", "gif", "webp")
IMAGE_CONTENT_TYPES = {
    "jpg": "image/jpeg",
    "jpeg": "image/jpeg",
    "png": "image/png",
    "gif": "image/gif",
    "webp": "image/webp",
}
OCR_LANGUAGE_TAG = "zh-Hans-CN"

DRAFT_ID_RE = re.compile(r"^[A-Za-z0-9_.-]{1,120}$")
IMAGE_NAME_RE = re.compile(r"^[A-Za-z0-9_]{1,80}-[0-9]{14}-[0-9]{1,3}\.(jpg|png|gif|webp)$")
MESSAGE_SHARD_RE = re.compile(r"^message_(\d+)\.db$")

PAGE_SIZE = 4096
USABLE_SIZE = 4016
RESERVE_SIZE = 80
SQLITE_MAGIC = b"SQLite format 3\x00"
WAL_MAGICS = {0x377F0682, 0x377F0683}
ZSTD_MAGIC = b"\x28\xb5\x2f\xfd"

CONFIG_CIPHER_NAME = b"com.Tencent.WCDB.Config.Cipher"
CONFIG_XOR_MASK = bytes.fromhex(
    "d2c7442458020000004889442450488b450048844c2448488944254048584c24"
)
CONFIG_LITERAL_RE = re.compile(rb"[xX]'([0-9a-fA-F]{64,192})'")
CONFIG_BLOB_MAX = 1024
MAX_USER_ADDRESS = 0x0000_8000_0000_0000

PROCESS_QUERY_INFORMATION = 0x0400
PROCESS_VM_READ = 0x0010
MEM_COMMIT = 0x1000
READABLE_PROTECTS = {0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80}
MAX_REGION_BYTES = 500 * 1024 * 1024
MAX_DERIVE_ATTEMPTS = 96

APPMSG_TITLE_RE = re.compile(r"<title>(.*?)</title>", re.S)


def log(message: str) -> None:
    stamp = time.strftime("%H:%M:%S")
    print(f"[{stamp}] {message}", file=sys.stderr, flush=True)


def log_debug(message: str) -> None:
    if os.environ.get("ORCA_WECHAT_LISTENER_DEBUG"):
        log(f"[debug] {message}")


_CLIENT_DISCONNECT_WINERRORS = {10053, 10054, 10058, 10060}


def _is_client_disconnect(exc: BaseException) -> bool:
    if isinstance(exc, (ConnectionError, TimeoutError, socket.timeout)):
        return True
    return isinstance(exc, OSError) and getattr(exc, "winerror", None) in _CLIENT_DISCONNECT_WINERRORS


def _install_thread_excepthook() -> None:
    def hook(args: threading.ExceptHookArgs) -> None:
        exc_type = args.exc_type or Exception
        if issubclass(exc_type, (ConnectionError, TimeoutError, OSError)) and args.exc_value is not None and _is_client_disconnect(args.exc_value):
            log_debug(f"后台线程客户端断开：{exc_type.__name__}: {args.exc_value}")
            return
        log(f"后台线程未捕获异常（服务继续）：{exc_type.__name__}: {args.exc_value}")
        if args.exc_traceback is not None:
            log("".join(traceback.format_exception(exc_type, args.exc_value, args.exc_traceback)).rstrip())

    threading.excepthook = hook


class ListenerError(RuntimeError):
    pass


class KeyExtractionError(ListenerError):
    pass


class DecryptError(ListenerError):
    pass


def iso_utc(epoch_seconds: int) -> str:
    moment = datetime.fromtimestamp(int(epoch_seconds), tz=timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.") + f"{moment.microsecond // 1000:03d}Z"


def _is_private_username(username: object) -> bool:
    return isinstance(username, str) and username.startswith("wxid_") and "@" not in username


def _valid_draft_id(draft_id: object) -> bool:
    return (
        isinstance(draft_id, str)
        and bool(DRAFT_ID_RE.fullmatch(draft_id))
        and any(ch != "." for ch in draft_id)
    )


# ---------------------------------------------------------------------------
# Read-only key extraction from Weixin.exe memory (WCDB Config.Cipher)
# ---------------------------------------------------------------------------

if os.name == "nt":
    _k32 = ctypes.windll.kernel32
    _advapi32 = ctypes.windll.advapi32

    _k32.OpenProcess.restype = ctypes.c_void_p
    _k32.OpenProcess.argtypes = [ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
    _k32.ReadProcessMemory.restype = ctypes.c_int
    _k32.ReadProcessMemory.argtypes = [
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_size_t,
        ctypes.POINTER(ctypes.c_size_t),
    ]
    _k32.VirtualQueryEx.restype = ctypes.c_size_t
    _k32.VirtualQueryEx.argtypes = [
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_void_p,
        ctypes.c_size_t,
    ]
    _k32.CloseHandle.restype = ctypes.c_int
    _k32.CloseHandle.argtypes = [ctypes.c_void_p]


class _MemoryBasicInformation(ctypes.Structure):
    _fields_ = [
        ("BaseAddress", ctypes.c_uint64),
        ("AllocationBase", ctypes.c_uint64),
        ("AllocationProtect", ctypes.c_uint32),
        ("_pad1", ctypes.c_uint32),
        ("RegionSize", ctypes.c_uint64),
        ("State", ctypes.c_uint32),
        ("Protect", ctypes.c_uint32),
        ("Type", ctypes.c_uint32),
        ("_pad2", ctypes.c_uint32),
    ]


def _enable_debug_privilege() -> None:
    if os.name != "nt":
        return
    token_adjust = 0x20
    token_query = 0x8
    privilege_enabled = 0x2

    class _Luid(ctypes.Structure):
        _fields_ = [("LowPart", ctypes.c_uint32), ("HighPart", ctypes.c_int32)]

    class _LuidAndAttributes(ctypes.Structure):
        _fields_ = [("Luid", _Luid), ("Attributes", ctypes.c_uint32)]

    class _TokenPrivileges(ctypes.Structure):
        _fields_ = [("PrivilegeCount", ctypes.c_uint32), ("Privileges", _LuidAndAttributes * 1)]

    handle = ctypes.c_void_p()
    if not _advapi32.OpenProcessToken(
        _k32.GetCurrentProcess(), token_adjust | token_query, ctypes.byref(handle)
    ):
        return
    try:
        luid = _Luid()
        if not _advapi32.LookupPrivilegeValueW(None, "SeDebugPrivilege", ctypes.byref(luid)):
            return
        privileges = _TokenPrivileges()
        privileges.PrivilegeCount = 1
        privileges.Privileges[0].Luid = luid
        privileges.Privileges[0].Attributes = privilege_enabled
        _advapi32.AdjustTokenPrivileges(
            handle, False, ctypes.byref(privileges), 0, None, None
        )
    finally:
        _k32.CloseHandle(handle)


def _find_weixin_processes() -> list[dict]:
    if os.name != "nt":
        return []
    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        result = subprocess.run(
            ["tasklist", "/FI", "IMAGENAME eq Weixin.exe", "/FO", "CSV", "/NH"],
            capture_output=True,
            text=True,
            errors="ignore",
            creationflags=creation_flags,
        )
    except OSError:
        return []
    processes = []
    for line in result.stdout.strip().splitlines():
        parts = line.strip().strip('"').split('","')
        if len(parts) < 5:
            continue
        try:
            pid = int(parts[1])
            memory_kb = int(parts[4].replace(",", "").replace(" K", "").strip() or 0)
        except ValueError:
            continue
        processes.append({"pid": pid, "name": parts[0], "mem_kb": memory_kb})
    processes.sort(key=lambda item: item["mem_kb"], reverse=True)
    return processes


def _open_process(pid: int) -> int | None:
    handle = _k32.OpenProcess(PROCESS_QUERY_INFORMATION | PROCESS_VM_READ, False, pid)
    return handle or None


def _read_memory(handle: int, address: int, size: int) -> bytes | None:
    if size <= 0:
        return b""
    buffer = ctypes.create_string_buffer(size)
    read = ctypes.c_size_t(0)
    ok = _k32.ReadProcessMemory(
        handle, ctypes.c_void_p(address), buffer, size, ctypes.byref(read)
    )
    if not ok:
        return None
    return buffer.raw[: read.value]


def _process_regions(handle: int) -> list[tuple[int, int]]:
    regions = []
    address = 0
    info = _MemoryBasicInformation()
    while address < 0x7FFF_FFFF_FFFF:
        if not _k32.VirtualQueryEx(
            handle, ctypes.c_void_p(address), ctypes.byref(info), ctypes.sizeof(info)
        ):
            break
        if (
            info.State == MEM_COMMIT
            and info.Protect in READABLE_PROTECTS
            and 0 < info.RegionSize < MAX_REGION_BYTES
        ):
            regions.append((int(info.BaseAddress), int(info.RegionSize)))
        next_address = info.BaseAddress + info.RegionSize
        if next_address <= address:
            break
        address = next_address
    return regions


def _iter_chunks(regions, read_region, chunk_size=2 * 1024 * 1024, overlap=0):
    for base, size in regions:
        offset = 0
        tail = b""
        tail_base = base
        while offset < size:
            current = min(chunk_size, size - offset)
            chunk = read_region(base + offset, current) or b""
            data_base = tail_base if tail else base + offset
            data = tail + chunk
            if data:
                yield data_base, data
                if overlap:
                    tail = data[-overlap:]
                    tail_base = data_base + max(0, len(data) - len(tail))
                else:
                    tail = b""
                    tail_base = base + offset + current
            else:
                tail = b""
                tail_base = base + offset + current
            offset += current


def _u64(data: bytes, offset: int) -> int:
    if offset < 0 or offset + 8 > len(data):
        return 0
    return struct.unpack_from("<Q", data, offset)[0]


def _xor_repeat(data: bytes, mask: bytes) -> bytes:
    return bytes(value ^ mask[index % len(mask)] for index, value in enumerate(data))


def _looks_like_key(key: bytes) -> bool:
    return len(key) == 32 and len(set(key)) >= 15 and key not in {b"\x00" * 32, b"\xff" * 32}


def _candidates_from_literal_run(run: bytes) -> list[tuple[str, str | None]]:
    output = []
    starts = [0]
    if len(run) > 96:
        starts.extend(range(0, len(run) - 63, 32))
        starts.append(len(run) - 64)
    for start in dict.fromkeys(starts):
        if start < 0 or start + 64 > len(run):
            continue
        key_hex = run[start : start + 64]
        try:
            if not _looks_like_key(bytes.fromhex(key_hex.decode("ascii"))):
                continue
        except (ValueError, UnicodeDecodeError):
            continue
        salt = run[start + 64 : start + 96].decode("ascii") if start + 96 <= len(run) else None
        output.append((key_hex.decode("ascii"), salt))
    return output


def _candidates_from_config_blob(blob: bytes) -> list[tuple[str, str | None]]:
    if not blob or len(blob) > CONFIG_BLOB_MAX:
        return []
    decoded = _xor_repeat(blob, CONFIG_XOR_MASK)
    output = []
    for match in CONFIG_LITERAL_RE.finditer(decoded):
        output.extend(_candidates_from_literal_run(match.group(1)))
    return output


def _verify_enc_key(enc_key: bytes, page1: bytes) -> bool:
    if len(page1) < PAGE_SIZE:
        return False
    salt = page1[:16]
    mac_salt = bytes(byte ^ 0x3A for byte in salt)
    mac_key = hashlib.pbkdf2_hmac("sha512", enc_key, mac_salt, 2, dklen=32)
    digest = hmac.new(mac_key, page1[16 : PAGE_SIZE - RESERVE_SIZE + 16], hashlib.sha512)
    digest.update(struct.pack("<I", 1))
    return hmac.compare_digest(digest.digest(), page1[PAGE_SIZE - 64 : PAGE_SIZE])


class KeyExtractor:
    """Resolves SQLCipher keys for the given database files from Weixin.exe memory."""

    def __init__(self, db_paths: list[str]):
        self.salt_pages: dict[str, bytes] = {}
        self.missing_paths: list[str] = []
        for path in db_paths:
            try:
                with open(path, "rb") as handle:
                    page1 = handle.read(PAGE_SIZE)
            except OSError:
                self.missing_paths.append(path)
                continue
            if len(page1) < PAGE_SIZE:
                self.missing_paths.append(path)
                continue
            self.salt_pages.setdefault(page1[:16].hex(), page1)
        self.keys: dict[str, bytes] = {}
        self.candidates: list[tuple[str, str | None]] = []
        self._candidate_set: set[tuple[str, str | None]] = set()
        self.derive_attempts = 0
        self.stats: dict = {
            "processes": [],
            "scan": [],
            "resolved": 0,
            "total": len(self.salt_pages),
            "elapsedMs": 0,
        }

    def _try_key(self, key_hex: str, salt_hint: str | None) -> int:
        try:
            key = bytes.fromhex(key_hex)
        except ValueError:
            return 0
        if not _looks_like_key(key):
            return 0
        order = []
        if salt_hint and salt_hint in self.salt_pages and salt_hint not in self.keys:
            order.append(salt_hint)
        order.extend(salt for salt in self.salt_pages if salt not in self.keys and salt not in order)
        hits = 0
        for salt in order:
            if salt in self.keys:
                continue
            if _verify_enc_key(key, self.salt_pages[salt]):
                self.keys[salt] = key
                hits += 1
        return hits

    def _collect_candidates(self, key_hex: str, salt_hint: str | None) -> None:
        item = (key_hex, salt_hint)
        if item not in self._candidate_set:
            self._candidate_set.add(item)
            self.candidates.append(item)

    def _scan_process(self, pid: int) -> dict:
        handle = _open_process(pid)
        if not handle:
            return {"pid": pid, "error": f"OpenProcess 失败（{ctypes.get_last_error()}）"}
        stats = {
            "pid": pid,
            "needle": 0,
            "refs": 0,
            "nodes": 0,
            "blobs": 0,
            "candidates": 0,
            "hit": 0,
        }
        try:
            regions = _process_regions(handle)
            read_region = lambda address, size: _read_memory(handle, address, size)
            needles: set[int] = set()
            for base, data in _iter_chunks(regions, read_region, overlap=len(CONFIG_CIPHER_NAME) - 1):
                position = data.find(CONFIG_CIPHER_NAME)
                while position >= 0:
                    needles.add(base + position)
                    position = data.find(CONFIG_CIPHER_NAME, position + 1)
            stats["needle"] = len(needles)
            if not needles:
                return stats
            patterns = [
                struct.pack("<Q", address) + struct.pack("<Q", len(CONFIG_CIPHER_NAME))
                for address in needles
            ]
            for base, data in _iter_chunks(regions, read_region, overlap=0x80):
                if len(self.keys) == len(self.salt_pages):
                    break
                for pattern in patterns:
                    position = data.find(pattern)
                    while position >= 0:
                        stats["refs"] += 1
                        node = read_region(base + position - 0x10, 0x50)
                        if node and len(node) >= 0x50:
                            if (
                                _u64(node, 0x10) in needles
                                and _u64(node, 0x18) == len(CONFIG_CIPHER_NAME)
                            ):
                                cfg = _u64(node, 0x28)
                                if 0x10000 <= cfg < MAX_USER_ADDRESS:
                                    stats["nodes"] += 1
                                    obj = read_region(cfg + 0x88, 0x28)
                                    if obj and len(obj) >= 0x18:
                                        dptr = _u64(obj, 0x8)
                                        dlen = _u64(obj, 0x10)
                                        if (
                                            0 < dlen <= CONFIG_BLOB_MAX
                                            and 0x10000 <= dptr < MAX_USER_ADDRESS
                                        ):
                                            blob = read_region(dptr, int(dlen))
                                            if blob and len(blob) == dlen:
                                                stats["blobs"] += 1
                                                for key_hex, salt_hint in _candidates_from_config_blob(
                                                    blob
                                                ):
                                                    stats["candidates"] += 1
                                                    self._collect_candidates(key_hex, salt_hint)
                                                    stats["hit"] += self._try_key(
                                                        key_hex, salt_hint
                                                    )
                        position = data.find(pattern, position + 1)
        finally:
            _k32.CloseHandle(handle)
        return stats

    def _derive_remaining(self) -> None:
        for key_hex, salt_hint in self.candidates:
            if len(self.keys) == len(self.salt_pages) or self.derive_attempts >= MAX_DERIVE_ATTEMPTS:
                break
            try:
                passphrase = bytes.fromhex(key_hex)
            except ValueError:
                continue
            order = []
            if salt_hint and salt_hint in self.salt_pages and salt_hint not in self.keys:
                order.append(salt_hint)
            order.extend(
                salt for salt in self.salt_pages if salt not in self.keys and salt not in order
            )
            for salt in order:
                if len(self.keys) == len(self.salt_pages) or self.derive_attempts >= MAX_DERIVE_ATTEMPTS:
                    break
                self.derive_attempts += 1
                derived = hashlib.pbkdf2_hmac(
                    "sha512", passphrase, bytes.fromhex(salt), 256000, dklen=32
                )
                if _verify_enc_key(derived, self.salt_pages[salt]):
                    self.keys[salt] = derived
                    break

    def extract(self) -> dict[str, bytes]:
        if os.name != "nt":
            raise KeyExtractionError("本地微信监听只支持 Windows")
        if not self.salt_pages:
            raise KeyExtractionError("找不到可读取的微信数据库文件")
        started = time.time()
        _enable_debug_privilege()
        processes = _find_weixin_processes()
        self.stats["processes"] = [item["pid"] for item in processes]
        for process in processes:
            if len(self.keys) == len(self.salt_pages):
                break
            self.stats["scan"].append(self._scan_process(process["pid"]))
        if len(self.keys) < len(self.salt_pages):
            self._derive_remaining()
        self.stats["resolved"] = len(self.keys)
        self.stats["total"] = len(self.salt_pages)
        self.stats["elapsedMs"] = int((time.time() - started) * 1000)
        return self.keys


# ---------------------------------------------------------------------------
# SQLCipher4 + WAL decryption in memory
# ---------------------------------------------------------------------------


def _decrypt_page(enc_key: bytes, page: bytes, pgno: int) -> bytes:
    iv = page[USABLE_SIZE : USABLE_SIZE + 16]
    decryptor = Cipher(algorithms.AES(enc_key), modes.CBC(iv)).decryptor()
    if pgno == 1:
        return (
            SQLITE_MAGIC
            + decryptor.update(page[16:USABLE_SIZE])
            + decryptor.finalize()
            + b"\x00" * RESERVE_SIZE
        )
    return (
        decryptor.update(page[:USABLE_SIZE])
        + decryptor.finalize()
        + b"\x00" * RESERVE_SIZE
    )


def _read_stable(path: str) -> bytes:
    last_error: OSError | None = None
    data = b""
    for _ in range(3):
        try:
            stat_before = os.stat(path)
            with open(path, "rb") as handle:
                data = handle.read()
            stat_after = os.stat(path)
            if (
                len(data) == stat_after.st_size
                and stat_before.st_size == stat_after.st_size
                and stat_before.st_mtime_ns == stat_after.st_mtime_ns
            ):
                return data
        except OSError as exc:
            last_error = exc
        time.sleep(0.03)
    if last_error is not None and not data:
        raise last_error
    return data


def decrypt_database(db_path: str, enc_key: bytes) -> bytes:
    raw = _read_stable(db_path)
    if len(raw) < PAGE_SIZE:
        raise DecryptError(f"数据库文件过小：{os.path.basename(db_path)}")
    page_count = len(raw) // PAGE_SIZE
    output = bytearray(page_count * PAGE_SIZE)
    for index in range(page_count):
        start = index * PAGE_SIZE
        output[start : start + PAGE_SIZE] = _decrypt_page(
            enc_key, raw[start : start + PAGE_SIZE], index + 1
        )
    if bytes(output[:16]) != SQLITE_MAGIC:
        raise DecryptError(f"数据库头解密失败：{os.path.basename(db_path)}")

    wal_path = db_path + "-wal"
    try:
        wal = _read_stable(wal_path)
    except OSError:
        wal = b""
    if (
        len(wal) >= 32
        and int.from_bytes(wal[0:4], "big") in WAL_MAGICS
        and int.from_bytes(wal[8:12], "big") == PAGE_SIZE
    ):
        header_salt = wal[16:24]
        offset = 32
        pending: dict[int, bytes] = {}
        while offset + 24 + PAGE_SIZE <= len(wal):
            frame_header = wal[offset : offset + 24]
            pgno = int.from_bytes(frame_header[0:4], "big")
            db_size = int.from_bytes(frame_header[4:8], "big")
            frame_salt = frame_header[8:16]
            page = wal[offset + 24 : offset + 24 + PAGE_SIZE]
            offset += 24 + PAGE_SIZE
            if frame_salt != header_salt or pgno < 1 or pgno > 1_000_000:
                continue
            pending[pgno] = _decrypt_page(enc_key, page, pgno)
            if db_size > 0:
                if db_size > 1_000_000:
                    pending.clear()
                    continue
                for pending_pgno, pending_page in pending.items():
                    position = (pending_pgno - 1) * PAGE_SIZE
                    if position + PAGE_SIZE > len(output):
                        output.extend(b"\x00" * (position + PAGE_SIZE - len(output)))
                    output[position : position + PAGE_SIZE] = pending_page
                target_length = db_size * PAGE_SIZE
                if target_length < len(output):
                    del output[target_length:]
                pending.clear()

    # In-memory SQLite cannot open WAL-mode databases; switch the header to rollback mode.
    output[18] = 1
    output[19] = 1
    output[28:32] = (len(output) // PAGE_SIZE).to_bytes(4, "big")
    return bytes(output)


def open_memory_sqlite(data: bytes) -> sqlite3.Connection:
    connection = sqlite3.connect(":memory:")
    connection.deserialize(data)
    return connection


# ---------------------------------------------------------------------------
# WeChat content helpers
# ---------------------------------------------------------------------------


def decode_message_content(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, memoryview):
        value = bytes(value)
    if isinstance(value, bytes):
        if value[:4] == ZSTD_MAGIC:
            if zstd is None:
                return ""
            decompressor = zstd.ZstdDecompressor()
            try:
                return decompressor.decompress(value, max_output_size=2_000_000).decode(
                    "utf-8", "replace"
                )
            except Exception:
                try:
                    with decompressor.stream_reader(value) as reader:
                        return reader.read(2_000_000).decode("utf-8", "replace")
                except Exception:
                    return ""
        return value.decode("utf-8", "replace")
    return str(value)


def message_type(local_type: object) -> int:
    """Weixin 4 stores flags in the high 32 bits of local_type; the message kind is low 32."""
    return int(local_type or 0) & 0xFFFFFFFF


def format_message(local_type: int, raw_text: str) -> str | None:
    kind = message_type(local_type)
    if kind == 1:
        text = (raw_text or "").strip()
        return text or "[文本消息]"
    if kind == 3:
        return "[图片]"
    if kind == 34:
        return "[语音]"
    if kind == 42:
        return "[名片]"
    if kind == 43 or kind == 62:
        return "[视频]"
    if kind == 47:
        return "[表情]"
    if kind == 48:
        return "[位置]"
    if kind == 49:
        match = APPMSG_TITLE_RE.search(raw_text or "")
        title = html.unescape(match.group(1)).strip() if match else ""
        return f"[链接/文件] {title}" if title else "[链接/文件]"
    if kind == 50:
        return "[语音通话]"
    if kind in (10000, 10002):
        return None
    return "[其他消息]"


# ---------------------------------------------------------------------------
# Account discovery and reader
# ---------------------------------------------------------------------------


def _file_pair_sig(path: str) -> tuple:
    result = []
    for candidate in (path, path + "-wal"):
        try:
            stat = os.stat(candidate)
            result.append((stat.st_size, stat.st_mtime_ns))
        except OSError:
            result.append(None)
    return tuple(result)


def _account_roots(explicit: str | None) -> list[Path]:
    if explicit:
        root = Path(explicit).expanduser()
        if (root / "db_storage").is_dir() or (root / "xwechat_files").is_dir():
            return [root]
        return [root]
    roots: list[Path] = []
    appdata = os.environ.get("APPDATA")
    if appdata:
        config_dir = Path(appdata) / "Tencent" / "xwechat" / "config"
        for ini_path in sorted(glob.glob(str(config_dir / "*.ini"))):
            try:
                raw = Path(ini_path).read_bytes()
            except OSError:
                continue
            text = ""
            for encoding in ("utf-8-sig", "utf-16", "gbk"):
                try:
                    text = raw.decode(encoding).strip()
                    if text:
                        break
                except UnicodeError:
                    continue
            if not text:
                continue
            base = Path(text)
            roots.extend([base / "xwechat_files", base])
    roots.append(Path.home() / "Documents" / "xwechat_files")
    unique: list[Path] = []
    seen = set()
    for root in roots:
        key = str(root).lower()
        if key not in seen:
            seen.add(key)
            unique.append(root)
    return unique


def _message_shard_paths(storage: Path) -> list[Path]:
    message_dir = storage / "message"
    shards = []
    try:
        for path in message_dir.iterdir():
            match = MESSAGE_SHARD_RE.fullmatch(path.name)
            if match and path.is_file():
                shards.append((int(match.group(1)), path))
    except OSError:
        pass
    shards.sort(key=lambda item: item[0])
    return [path for _index, path in shards]


def discover_account(data_root: str | None, account_override: str | None) -> dict:
    accounts = []
    for root in _account_roots(data_root):
        if root.is_dir() and (root / "db_storage").is_dir():
            account_dirs = [root]
            root = root.parent
        else:
            if not root.is_dir():
                continue
            if root.name.lower() == "xwechat_files" or not (root / "db_storage").is_dir():
                try:
                    account_dirs = sorted(root.iterdir())
                except OSError:
                    continue
            else:
                account_dirs = [root]
        for account_dir in account_dirs:
            if not account_dir.is_dir() or account_dir.name in ("all_users", "Backup"):
                continue
            storage = account_dir / "db_storage"
            session_db = storage / "session" / "session.db"
            contact_db = storage / "contact" / "contact.db"
            message_shards = _message_shard_paths(storage)
            if session_db.is_file() and contact_db.is_file() and message_shards:
                accounts.append((account_dir, root))
    if not accounts:
        raise ListenerError(
            "找不到本机微信数据目录（xwechat_files/*/db_storage）；请确认微信 4.x 已登录，"
            "或用 --data-dir 指定 xwechat_files 目录"
        )
    if account_override:
        matches = [
            item for item in accounts if item[0].name.lower() == account_override.lower()
        ]
        if not matches:
            names = ", ".join(sorted(item[0].name for item in accounts))
            raise ListenerError(f"找不到账号目录 {account_override}；可用账号：{names}")
        account_dir, root = matches[0]
    else:

        def account_mtime(account_dir: Path) -> float:
            storage = account_dir / "db_storage"
            best = 0.0
            for path in (storage / "session" / "session.db", storage / "contact" / "contact.db"):
                for candidate in (path, Path(str(path) + "-wal")):
                    try:
                        best = max(best, os.stat(candidate).st_mtime)
                    except OSError:
                        pass
            for shard in _message_shard_paths(storage):
                for candidate in (shard, Path(str(shard) + "-wal")):
                    try:
                        best = max(best, os.stat(candidate).st_mtime)
                    except OSError:
                        pass
            return best

        accounts.sort(key=lambda item: account_mtime(item[0]), reverse=True)
        account_dir, root = accounts[0]

    storage = account_dir / "db_storage"
    message_shards = _message_shard_paths(storage)
    return {
        "account_dir": str(account_dir),
        "account_name": account_dir.name,
        "data_root": str(root),
        "db_storage": str(storage),
        "session_db": str(storage / "session" / "session.db"),
        "contact_db": str(storage / "contact" / "contact.db"),
        "message_shards": [str(path) for path in message_shards],
    }


class WeixinReader:
    def __init__(
        self,
        data_root: str | None = None,
        account_override: str | None = None,
        logger=log,
    ):
        self.log = logger
        account = discover_account(data_root, account_override)
        self.account_dir = account["account_dir"]
        self.account_name = account["account_name"]
        self.data_root = account["data_root"]
        self.db_storage = account["db_storage"]
        self.session_db = account["session_db"]
        self.contact_db = account["contact_db"]
        self.message_shards = account["message_shards"]
        self.keys: dict[str, bytes] = {}
        self.extract_stats: dict = {}
        self.contacts: dict[str, dict] = {}
        self.contacts_loaded = False
        self.contacts_sig: tuple | None = None
        self.contacts_loaded_at = 0.0
        self.lock = threading.RLock()

    def _all_db_paths(self) -> list[str]:
        return [self.session_db, self.contact_db, *self.message_shards]

    def _salt_for(self, db_path: str) -> str:
        try:
            with open(db_path, "rb") as handle:
                page1 = handle.read(PAGE_SIZE)
        except OSError as exc:
            raise ListenerError(f"读取数据库失败：{os.path.basename(db_path)}：{exc}") from exc
        if len(page1) < PAGE_SIZE:
            raise ListenerError(f"数据库文件不完整：{os.path.basename(db_path)}")
        return page1[:16].hex()

    def ensure_keys(self) -> None:
        with self.lock:
            self._ensure_keys_locked()

    def _ensure_keys_locked(self) -> None:
        unresolved = []
        for db_path in self._all_db_paths():
            salt = self._salt_for(db_path)
            if salt not in self.keys:
                unresolved.append(db_path)
        if not unresolved:
            return
        extractor = KeyExtractor(self._all_db_paths())
        keys = extractor.extract()
        self.extract_stats = extractor.stats
        for salt, key in keys.items():
            self.keys[salt] = key
        missing_salts = [salt for salt in extractor.salt_pages if salt not in self.keys]
        resolved = len(extractor.salt_pages) - len(missing_salts)
        total = len(extractor.salt_pages)
        if missing_salts:
            processes = extractor.stats.get("processes") or []
            if not processes:
                raise KeyExtractionError(
                    "未找到正在运行的 Weixin.exe 进程：请先登录 Windows 微信桌面客户端"
                )
            raise KeyExtractionError(
                f"无法从 Weixin.exe 内存提取数据库密钥（已解出 {resolved}/{total}）；"
                "当前客户端版本可能不兼容（已验证 Weixin 4.2.0.13）"
            )
        self.log(
            f"已从微信进程内存提取数据库密钥 {resolved}/{total}"
            f"（{extractor.stats.get('elapsedMs', 0)} ms，只读）"
        )

    def open_db(self, db_path: str) -> sqlite3.Connection:
        salt = self._salt_for(db_path)
        enc_key = self.keys.get(salt)
        if enc_key is None:
            self.ensure_keys()
            enc_key = self.keys.get(salt)
        if enc_key is None:
            raise KeyExtractionError(f"缺少数据库密钥：{os.path.basename(db_path)}")
        try:
            data = decrypt_database(db_path, enc_key)
        except DecryptError:
            # Key rotation with the same salt: drop the cached key and extract again once.
            self.keys.pop(salt, None)
            self.ensure_keys()
            enc_key = self.keys.get(salt)
            if enc_key is None:
                raise
            data = decrypt_database(db_path, enc_key)
        return open_memory_sqlite(data)

    def refresh_contacts(self, force: bool = False) -> None:
        with self.lock:
            self._refresh_contacts_locked(force)

    def _refresh_contacts_locked(self, force: bool = False) -> None:
        sig = _file_pair_sig(self.contact_db)
        now = time.time()
        if (
            not force
            and self.contacts_loaded
            and self.contacts_sig == sig
            and now - self.contacts_loaded_at < 60
        ):
            return
        connection = self.open_db(self.contact_db)
        try:
            contacts: dict[str, dict] = {}
            for username, remark, nick_name, alias, flag, verify_flag in connection.execute(
                "SELECT username, remark, nick_name, alias, flag, verify_flag "
                "FROM contact WHERE username LIKE 'wxid_%'"
            ):
                if not _is_private_username(username):
                    continue
                display = (remark or "").strip() or (nick_name or "").strip() or username
                contacts[username] = {
                    "display": display,
                    "alias": (alias or "").strip(),
                    "flag": int(flag or 0),
                    "verify_flag": int(verify_flag or 0),
                }
            self.contacts = contacts
            self.contacts_loaded = True
            self.contacts_sig = sig
            self.contacts_loaded_at = now
        finally:
            connection.close()

    def is_private_friend(self, username: str) -> bool:
        contact = self.contacts.get(username)
        if contact is None:
            return True
        if contact["verify_flag"] != 0:
            return False
        return (contact["flag"] & 2) != 0

    def display_name(self, username: str) -> str:
        contact = self.contacts.get(username)
        return contact["display"] if contact else username

    def find_cached_thumb(
        self, username: str, local_id: int, create_time: int
    ) -> tuple[Path, str] | None:
        """Weixin's plain thumbnail cache, when it kept one for this row (best effort)."""
        if not username or int(local_id) <= 0 or int(create_time) <= 0:
            return None
        user_hash = hashlib.md5(username.encode("utf-8")).hexdigest()
        cache_root = Path(self.account_dir) / "cache"
        try:
            month_dirs = sorted(cache_root.iterdir(), reverse=True)
        except OSError:
            return None
        wanted = f"{int(local_id)}_{int(create_time)}_thumb."
        for month_dir in month_dirs:
            if not month_dir.is_dir():
                continue
            thumb_dir = month_dir / "Message" / user_hash / "Thumb"
            try:
                names = os.listdir(thumb_dir)
            except OSError:
                continue
            for name in names:
                if not name.startswith(wanted):
                    continue
                ext = name.rsplit(".", 1)[-1].lower()
                if ext not in IMAGE_EXTENSIONS:
                    continue
                path = thumb_dir / name
                try:
                    size = path.stat().st_size
                except OSError:
                    continue
                if path.is_file() and 0 < size <= MAX_IMAGE_BYTES:
                    return path, ext
        return None

    def read_sessions(self) -> dict[str, dict]:
        connection = self.open_db(self.session_db)
        try:
            rows = connection.execute(
                "SELECT username, unread_count, summary, last_timestamp, last_msg_type, "
                "last_msg_locald_id, last_sender_display_name FROM SessionTable"
            ).fetchall()
        finally:
            connection.close()
        sessions: dict[str, dict] = {}
        for (
            username,
            unread_count,
            summary,
            last_timestamp,
            last_msg_type,
            last_local_id,
            last_display_name,
        ) in rows:
            if not _is_private_username(username):
                continue
            if self.contacts_loaded and not self.is_private_friend(username):
                continue
            sessions[username] = {
                "ts": int(last_timestamp or 0),
                "localId": int(last_local_id or 0),
                "unread": int(unread_count or 0),
                "lastType": int(last_msg_type or 0),
                "summary": summary or "",
                "lastDisplayName": last_display_name or "",
            }
        return sessions


class MessagePool:
    """Lazily decrypts message shards and reads trailing inbound messages per private chat."""

    def __init__(self, reader: WeixinReader):
        self.reader = reader
        self.shard_paths = list(reader.message_shards)
        self.conns: list[tuple[str, sqlite3.Connection]] = []
        self.opened: set[str] = set()
        self.self_id: int | None = None

    def close(self) -> None:
        for _path, connection in self.conns:
            connection.close()
        self.conns.clear()
        self.opened.clear()

    def _open_shard(self, path: str) -> sqlite3.Connection:
        connection = self.reader.open_db(path)
        self.opened.add(path)
        self.conns.append((path, connection))
        return connection

    def _table_exists(self, connection: sqlite3.Connection, table: str) -> bool:
        row = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (table,)
        ).fetchone()
        return row is not None

    def _find_table_connection(self, table: str) -> sqlite3.Connection | None:
        for _path, connection in self.conns:
            if self._table_exists(connection, table):
                return connection
        for path in self.shard_paths:
            if path in self.opened:
                continue
            connection = self._open_shard(path)
            if self._table_exists(connection, table):
                return connection
        return None

    def _table_name(self, username: str) -> str:
        return "Msg_" + hashlib.md5(username.encode("utf-8")).hexdigest()

    def table_path(self, username: str) -> str | None:
        table = self._table_name(username)
        for path, connection in self.conns:
            if self._table_exists(connection, table):
                return path
        for path in self.shard_paths:
            if path in self.opened:
                continue
            connection = self._open_shard(path)
            if self._table_exists(connection, table):
                return path
        return None

    def latest_local_id(self, username: str) -> int:
        """Reads the shard fresh from disk so a just-written row is visible."""
        path = self.table_path(username)
        if path is None:
            return 0
        table = self._table_name(username)
        connection = self.reader.open_db(path)
        try:
            row = connection.execute(f'SELECT COALESCE(MAX(local_id), 0) FROM "{table}"').fetchone()
            return int(row[0] or 0) if row else 0
        except sqlite3.Error:
            return 0
        finally:
            connection.close()

    def self_messages_after(
        self, username: str, self_id: int, after_local_id: int
    ) -> list[dict]:
        path = self.table_path(username)
        if path is None:
            return []
        table = self._table_name(username)
        connection = self.reader.open_db(path)
        try:
            rows = connection.execute(
                f'SELECT local_id, local_type, create_time, message_content FROM "{table}" '
                f"WHERE local_id > ? AND real_sender_id = ? ORDER BY local_id ASC LIMIT 40",
                (int(after_local_id), int(self_id)),
            ).fetchall()
        except sqlite3.Error:
            return []
        finally:
            connection.close()
        messages = []
        for local_id, local_type, create_time, content in rows:
            raw_type = int(local_type or 0)
            messages.append(
                {
                    "localId": int(local_id or 0),
                    "createTime": int(create_time or 0),
                    "type": message_type(raw_type),
                    "rawType": raw_type,
                    "text": decode_message_content(content),
                }
            )
        return messages

    def ensure_self_id(self) -> int:
        if self.self_id is not None:
            return self.self_id
        rows = None
        for path in self.shard_paths:
            if path not in self.opened:
                connection = self._open_shard(path)
            else:
                connection = next(conn for conn_path, conn in self.conns if conn_path == path)
            try:
                rows = connection.execute("SELECT rowid, user_name FROM Name2Id").fetchall()
                break
            except sqlite3.Error:
                continue
        self_id = 1
        if rows:
            prefix = (
                self.reader.account_name.rsplit("_", 1)[0]
                if "_" in self.reader.account_name
                else self.reader.account_name
            )
            candidate = None
            for rowid, user_name in rows:
                if isinstance(user_name, str) and user_name.lower() == prefix.lower():
                    candidate = int(rowid)
                    break
            if candidate is None and any(int(rowid) == 1 for rowid, _ in rows):
                candidate = 1
            if candidate is not None:
                self_id = candidate
        self.self_id = self_id
        return self_id

    def trailing_inbound(
        self, username: str, self_id: int
    ) -> tuple[list[dict], int | None]:
        """Returns (inbound messages after the latest self message, oldest first, self local_id)."""
        table = "Msg_" + hashlib.md5(username.encode("utf-8")).hexdigest()
        connection = self._find_table_connection(table)
        if connection is None:
            return [], None
        rows = connection.execute(
            f'SELECT local_id, local_type, create_time, real_sender_id, message_content '
            f'FROM "{table}" ORDER BY local_id DESC LIMIT ?',
            (MAX_TAIL_ROWS,),
        ).fetchall()
        inbound: list[dict] = []
        stopped_at_self: int | None = None
        for local_id, local_type, create_time, real_sender_id, content in rows:
            local_id = int(local_id or 0)
            local_type = int(local_type or 0)
            sender = int(real_sender_id or 0)
            if local_type in (10000, 10002) or sender == 0:
                continue
            if sender == self_id:
                stopped_at_self = local_id
                break
            if local_id <= 0:
                continue
            text = format_message(local_type, decode_message_content(content))
            if text is None:
                continue
            inbound.append(
                {
                    "localId": local_id,
                    "createTime": int(create_time or 0),
                    "receivedAt": iso_utc(int(create_time or 0)),
                    "text": text,
                }
            )
            if len(inbound) >= MAX_MESSAGES_PER_DRAFT:
                break
        inbound.reverse()
        return inbound, stopped_at_self


# ---------------------------------------------------------------------------
# UI automation sender (Win32 + Windows OCR)
# Used only by an explicit POST /api/drafts/<id>/send. WeChat is brought to the
# foreground, the target chat is opened and verified, then text/images are
# pasted through the clipboard and the new outgoing row is checked in the DB.
# ---------------------------------------------------------------------------

VK_BACK = 0x08
VK_RETURN = 0x0D
VK_CONTROL = 0x11
VK_MENU = 0x12
VK_A = 0x41
VK_V = 0x56
KEYEVENTF_KEYUP = 0x0002
MOUSEEVENTF_LEFTDOWN = 0x0002
MOUSEEVENTF_LEFTUP = 0x0004
INPUT_MOUSE = 0
INPUT_KEYBOARD = 1
SW_SHOW = 5
SW_RESTORE = 9
PW_RENDERFULLCONTENT = 2
CF_UNICODETEXT = 13
CF_HDROP = 15
GMEM_MOVEABLE = 0x0002

# Layout of the Weixin 4.2.0.13 main window measured on a 1022x718 window; the left rail, chat
# list and search box have fixed pixel sizes while the chat pane grows with the window.
LAYOUT_REF_WIDTH = 1022
LAYOUT_REF_HEIGHT = 718
SEARCH_CLICK = (165, 56)
SEARCH_BOX_CROP = (60, 30, 290, 84)
SEARCH_RESULTS_CROP = (58, 84, 312, 500)
HEADER_CROP = (300, 12, 760, 88)
INPUT_CLICK = (613, 608)
INPUT_CROP = (316, 571, 994, 654)
TEXT_PASTE_MIN_CHANGED = 6
IMAGE_PASTE_MIN_CHANGED = 150
OCR_TIMEOUT_SECONDS = 25

OCR_PS1 = r"""param([string]$Path, [string]$OutFile = "")
Add-Type -AssemblyName System.Runtime.WindowsRuntime
$asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object { $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1' })[0]
function Await($WinRtTask, $ResultType) { $asTask = $asTaskGeneric.MakeGenericMethod($ResultType); $netTask = $asTask.Invoke($null, @($WinRtTask)); $netTask.Wait(-1) | Out-Null; $netTask.Result }
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Graphics.Imaging.BitmapDecoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null
[Windows.Media.Ocr.OcrEngine, Windows.Foundation, ContentType = WindowsRuntime] | Out-Null
[Windows.Globalization.Language, Windows.Globalization, ContentType = WindowsRuntime] | Out-Null
$file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($Path)) ([Windows.Storage.StorageFile])
$stream = Await ($file.OpenAsync([Windows.Storage.FileAccessMode]::Read)) ([Windows.Storage.Streams.IRandomAccessStream])
$decoder = Await ([Windows.Graphics.Imaging.BitmapDecoder]::CreateAsync($stream)) ([Windows.Graphics.Imaging.BitmapDecoder])
$bitmap = Await ($decoder.GetSoftwareBitmapAsync()) ([Windows.Graphics.Imaging.SoftwareBitmap])
$lang = New-Object Windows.Globalization.Language("zh-Hans-CN")
$engine = [Windows.Media.Ocr.OcrEngine]::TryCreateFromLanguage($lang)
if ($null -eq $engine) { [System.IO.File]::WriteAllText($OutFile, "[]", (New-Object System.Text.UTF8Encoding($false))); exit 0 }
$result = Await ($engine.RecognizeAsync($bitmap)) ([Windows.Media.Ocr.OcrResult])
$items = New-Object System.Collections.ArrayList
foreach ($line in $result.Lines) {
  $texts = @(); $minX = 1e9; $minY = 1e9; $maxX = 0.0; $maxY = 0.0
  foreach ($w in $line.Words) {
    $texts += $w.Text
    $rect = $w.BoundingRect
    $x = [double]$rect.X; $y = [double]$rect.Y; $ww = [double]$rect.Width; $hh = [double]$rect.Height
    if ($x -lt $minX) { $minX = $x }
    if ($y -lt $minY) { $minY = $y }
    if (($x + $ww) -gt $maxX) { $maxX = $x + $ww }
    if (($y + $hh) -gt $maxY) { $maxY = $y + $hh }
  }
  $obj = New-Object psobject -Property @{ text = ($texts -join ' '); x = [int]$minX; y = [int]$minY; w = [int]($maxX - $minX); h = [int]($maxY - $minY) }
  [void]$items.Add($obj)
}
$json = ConvertTo-Json -InputObject @($items) -Compress -Depth 4
[System.IO.File]::WriteAllText($OutFile, $json, (New-Object System.Text.UTF8Encoding($false)))
"""


class SendError(RuntimeError):
    def __init__(self, message: str, status: int = 409):
        super().__init__(message)
        self.status = int(status)
        self.parts_sent: list[str] = []


if os.name == "nt":
    _user32 = ctypes.WinDLL("user32", use_last_error=True)
    _gdi32 = ctypes.WinDLL("gdi32", use_last_error=True)
    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)

    ULONG_PTR = ctypes.c_size_t

    class _KEYBDINPUT(ctypes.Structure):
        _fields_ = [
            ("wVk", wt.WORD),
            ("wScan", wt.WORD),
            ("dwFlags", wt.DWORD),
            ("time", wt.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    class _MOUSEINPUT(ctypes.Structure):
        _fields_ = [
            ("dx", wt.LONG),
            ("dy", wt.LONG),
            ("mouseData", wt.DWORD),
            ("dwFlags", wt.DWORD),
            ("time", wt.DWORD),
            ("dwExtraInfo", ULONG_PTR),
        ]

    class _HARDWAREINPUT(ctypes.Structure):
        _fields_ = [("uMsg", wt.DWORD), ("wParamL", wt.WORD), ("wParamH", wt.WORD)]

    class _INPUT_UNION(ctypes.Union):
        _fields_ = [("ki", _KEYBDINPUT), ("mi", _MOUSEINPUT), ("hi", _HARDWAREINPUT)]

    class _INPUT(ctypes.Structure):
        _anonymous_ = ("u",)
        _fields_ = [("type", wt.DWORD), ("u", _INPUT_UNION)]

    class _BITMAPINFOHEADER(ctypes.Structure):
        _fields_ = [
            ("biSize", wt.DWORD),
            ("biWidth", wt.LONG),
            ("biHeight", wt.LONG),
            ("biPlanes", wt.WORD),
            ("biBitCount", wt.WORD),
            ("biCompression", wt.DWORD),
            ("biSizeImage", wt.DWORD),
            ("biXPelsPerMeter", wt.LONG),
            ("biYPelsPerMeter", wt.LONG),
            ("biClrUsed", wt.DWORD),
            ("biClrImportant", wt.DWORD),
        ]

    def _configure_win32() -> None:
        try:
            _user32.SetProcessDpiAwarenessContext(ctypes.c_void_p(-4))
        except (AttributeError, OSError):
            try:
                ctypes.windll.shcore.SetProcessDpiAwareness(2)
            except (AttributeError, OSError):
                try:
                    _user32.SetProcessDPIAware()
                except (AttributeError, OSError):
                    pass
        _user32.SendInput.argtypes = [wt.UINT, ctypes.POINTER(_INPUT), ctypes.c_int]
        _user32.SendInput.restype = wt.UINT
        _user32.MapVirtualKeyW.argtypes = [wt.UINT, wt.UINT]
        _user32.MapVirtualKeyW.restype = wt.UINT
        _user32.GetForegroundWindow.restype = wt.HWND
        _user32.SetForegroundWindow.argtypes = [wt.HWND]
        _user32.SetForegroundWindow.restype = wt.BOOL
        switch_to = getattr(_user32, "SwitchToThisWindow", None)
        if switch_to is not None:
            switch_to.argtypes = [wt.HWND, wt.BOOL]
            switch_to.restype = None
        _user32.BringWindowToTop.argtypes = [wt.HWND]
        _user32.BringWindowToTop.restype = wt.BOOL
        _user32.SetActiveWindow.argtypes = [wt.HWND]
        _user32.SetActiveWindow.restype = wt.HWND
        _user32.SetFocus.argtypes = [wt.HWND]
        _user32.SetFocus.restype = wt.HWND
        _user32.ShowWindow.argtypes = [wt.HWND, ctypes.c_int]
        _user32.ShowWindow.restype = wt.BOOL
        _user32.IsIconic.argtypes = [wt.HWND]
        _user32.IsIconic.restype = wt.BOOL
        _user32.IsWindowVisible.argtypes = [wt.HWND]
        _user32.IsWindowVisible.restype = wt.BOOL
        _user32.GetAncestor.argtypes = [wt.HWND, wt.UINT]
        _user32.GetAncestor.restype = wt.HWND
        _user32.GetWindowRect.argtypes = [wt.HWND, ctypes.POINTER(wt.RECT)]
        _user32.GetWindowRect.restype = wt.BOOL
        _user32.GetWindowThreadProcessId.argtypes = [wt.HWND, ctypes.POINTER(wt.DWORD)]
        _user32.GetWindowThreadProcessId.restype = wt.DWORD
        _user32.AttachThreadInput.argtypes = [wt.DWORD, wt.DWORD, wt.BOOL]
        _user32.AttachThreadInput.restype = wt.BOOL
        _user32.GetClassNameW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
        _user32.GetClassNameW.restype = ctypes.c_int
        _user32.GetWindowTextW.argtypes = [wt.HWND, wt.LPWSTR, ctypes.c_int]
        _user32.GetWindowTextW.restype = ctypes.c_int
        _user32.SetCursorPos.argtypes = [ctypes.c_int, ctypes.c_int]
        _user32.SetCursorPos.restype = wt.BOOL
        _user32.GetCursorPos.argtypes = [ctypes.POINTER(wt.POINT)]
        _user32.GetCursorPos.restype = wt.BOOL
        _user32.GetWindowDC.argtypes = [wt.HWND]
        _user32.GetWindowDC.restype = ctypes.c_void_p
        _user32.GetDC.argtypes = [wt.HWND]
        _user32.GetDC.restype = ctypes.c_void_p
        _user32.ReleaseDC.argtypes = [wt.HWND, ctypes.c_void_p]
        _user32.ReleaseDC.restype = ctypes.c_int
        _user32.PrintWindow.argtypes = [wt.HWND, ctypes.c_void_p, wt.UINT]
        _user32.PrintWindow.restype = wt.BOOL
        _user32.OpenClipboard.argtypes = [wt.HWND]
        _user32.OpenClipboard.restype = wt.BOOL
        _user32.CloseClipboard.restype = wt.BOOL
        _user32.EmptyClipboard.restype = wt.BOOL
        _user32.SetClipboardData.argtypes = [wt.UINT, ctypes.c_void_p]
        _user32.SetClipboardData.restype = ctypes.c_void_p
        _user32.GetClipboardData.argtypes = [wt.UINT]
        _user32.GetClipboardData.restype = ctypes.c_void_p
        _user32.EnumWindows.argtypes = [
            ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM),
            wt.LPARAM,
        ]
        _user32.EnumWindows.restype = wt.BOOL
        _user32.EnumChildWindows.argtypes = [
            wt.HWND,
            ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM),
            wt.LPARAM,
        ]
        _user32.EnumChildWindows.restype = wt.BOOL
        _gdi32.CreateCompatibleDC.argtypes = [ctypes.c_void_p]
        _gdi32.CreateCompatibleDC.restype = ctypes.c_void_p
        _gdi32.CreateCompatibleBitmap.argtypes = [ctypes.c_void_p, ctypes.c_int, ctypes.c_int]
        _gdi32.CreateCompatibleBitmap.restype = ctypes.c_void_p
        _gdi32.SelectObject.argtypes = [ctypes.c_void_p, ctypes.c_void_p]
        _gdi32.SelectObject.restype = ctypes.c_void_p
        _gdi32.DeleteObject.argtypes = [ctypes.c_void_p]
        _gdi32.DeleteObject.restype = wt.BOOL
        _gdi32.DeleteDC.argtypes = [ctypes.c_void_p]
        _gdi32.DeleteDC.restype = wt.BOOL
        _gdi32.GetDIBits.argtypes = [
            ctypes.c_void_p,
            ctypes.c_void_p,
            wt.UINT,
            wt.UINT,
            ctypes.c_void_p,
            ctypes.c_void_p,
            wt.UINT,
        ]
        _gdi32.GetDIBits.restype = ctypes.c_int
        _gdi32.BitBlt.argtypes = [
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_int,
            ctypes.c_void_p,
            ctypes.c_int,
            ctypes.c_int,
            wt.DWORD,
        ]
        _gdi32.BitBlt.restype = wt.BOOL
        _kernel32.GlobalAlloc.argtypes = [wt.UINT, ctypes.c_size_t]
        _kernel32.GlobalAlloc.restype = ctypes.c_void_p
        _kernel32.GlobalLock.argtypes = [ctypes.c_void_p]
        _kernel32.GlobalLock.restype = ctypes.c_void_p
        _kernel32.GlobalUnlock.argtypes = [ctypes.c_void_p]
        _kernel32.GlobalUnlock.restype = wt.BOOL
        _kernel32.GlobalFree.argtypes = [ctypes.c_void_p]
        _kernel32.GlobalFree.restype = ctypes.c_void_p
        _kernel32.GetCurrentThreadId.restype = wt.DWORD
        _kernel32.QueryFullProcessImageNameW.argtypes = [
            ctypes.c_void_p,
            wt.DWORD,
            wt.LPWSTR,
            ctypes.POINTER(wt.DWORD),
        ]
        _kernel32.QueryFullProcessImageNameW.restype = wt.BOOL

    _configure_win32()


def _process_exe_name(pid: int) -> str:
    handle = _kernel32.OpenProcess(0x1000, False, int(pid))
    if not handle:
        return ""
    try:
        size = wt.DWORD(1024)
        buffer = ctypes.create_unicode_buffer(1024)
        if _kernel32.QueryFullProcessImageNameW(handle, 0, buffer, ctypes.byref(size)):
            return os.path.basename(buffer.value).lower()
        return ""
    finally:
        _k32.CloseHandle(handle)


def _has_mmui_child(hwnd: int) -> bool:
    found = [False]

    def callback(child, _lparam):
        try:
            name = ctypes.create_unicode_buffer(256)
            _user32.GetClassNameW(child, name, 256)
            if name.value.startswith("MMUIRenderSubWindow"):
                found[0] = True
                return False
        except Exception:
            pass
        return True

    callback_ref = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)(callback)
    try:
        _user32.EnumChildWindows(hwnd, callback_ref, 0)
    except Exception:
        return False
    return found[0]


def find_weixin_window() -> dict | None:
    """Finds the Weixin.exe main window without showing or activating it."""
    if os.name != "nt":
        return None
    candidates: list[dict] = []

    def callback(hwnd, _lparam):
        try:
            class_name = ctypes.create_unicode_buffer(256)
            _user32.GetClassNameW(hwnd, class_name, 256)
            if not re.match(r"^Qt\d+QWindowIcon$", class_name.value):
                return True
            if not _has_mmui_child(hwnd):
                return True
            pid = wt.DWORD(0)
            _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if _process_exe_name(pid.value) != "weixin.exe":
                return True
            rect = wt.RECT()
            if not _user32.GetWindowRect(hwnd, ctypes.byref(rect)):
                return True
            width = int(rect.right - rect.left)
            height = int(rect.bottom - rect.top)
            if width < 800 or height < 560:
                return True
            title = ctypes.create_unicode_buffer(256)
            _user32.GetWindowTextW(hwnd, title, 256)
            candidates.append(
                {
                    "hwnd": int(hwnd or 0),
                    "title": title.value,
                    "left": int(rect.left),
                    "top": int(rect.top),
                    "width": width,
                    "height": height,
                    "area": width * height,
                }
            )
        except Exception:
            pass
        return True

    callback_ref = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)(callback)
    try:
        _user32.EnumWindows(callback_ref, 0)
    except Exception:
        return None
    if not candidates:
        return None
    candidates.sort(key=lambda item: item["area"], reverse=True)
    return candidates[0]


def _foreground_is(hwnd: int) -> bool:
    foreground = _user32.GetForegroundWindow()
    if not foreground:
        return False
    if int(foreground) == int(hwnd):
        return True
    root = _user32.GetAncestor(foreground, 2)
    return bool(root) and int(root) == int(hwnd)


def _force_foreground(hwnd: int) -> None:
    foreground = _user32.GetForegroundWindow()
    current_tid = int(_kernel32.GetCurrentThreadId())
    foreground_tid = int(_user32.GetWindowThreadProcessId(foreground, None)) if foreground else 0
    target_tid = int(_user32.GetWindowThreadProcessId(hwnd, None))
    attached: list[int] = []
    try:
        for tid in (foreground_tid, target_tid):
            if tid and tid != current_tid and tid not in attached:
                if _user32.AttachThreadInput(current_tid, tid, True):
                    attached.append(tid)
        _user32.BringWindowToTop(hwnd)
        _user32.SetForegroundWindow(hwnd)
        _user32.SetActiveWindow(hwnd)
        _user32.SetFocus(hwnd)
        if not _foreground_is(hwnd):
            switch_to = getattr(_user32, "SwitchToThisWindow", None)
            if switch_to is not None:
                switch_to(hwnd, True)
    finally:
        for tid in attached:
            _user32.AttachThreadInput(current_tid, tid, False)


def activate_weixin_window(hwnd: int) -> bool:
    if _user32.IsIconic(hwnd):
        _user32.ShowWindow(hwnd, SW_RESTORE)
    else:
        _user32.ShowWindow(hwnd, SW_SHOW)
    time.sleep(0.08)
    if _foreground_is(hwnd):
        return True
    _force_foreground(hwnd)
    if _foreground_is(hwnd):
        return True
    # Windows foreground lock can refuse SetForegroundWindow from a background listener.
    # A minimize/restore cycle and a synthetic Alt tap are the standard foreground-lock bypasses.
    try:
        _user32.ShowWindow(hwnd, 6)  # SW_MINIMIZE
        time.sleep(0.1)
        _user32.ShowWindow(hwnd, SW_RESTORE)
        time.sleep(0.15)
    except Exception:
        pass
    if _foreground_is(hwnd):
        return True
    try:
        _send_inputs([_key_event(VK_MENU, 0), _key_event(VK_MENU, KEYEVENTF_KEYUP)])
        time.sleep(0.05)
    except Exception:
        pass
    _force_foreground(hwnd)
    deadline = time.time() + 2.5
    while time.time() < deadline:
        if _foreground_is(hwnd):
            return True
        time.sleep(0.05)
    return _foreground_is(hwnd)


def _is_blank_capture(buf: bytes, width: int, height: int) -> bool:
    total = width * height * 4
    if total <= 0 or len(buf) < total:
        return True
    lows = []
    step = max(4, (total // 400) * 4)
    position = 0
    while position + 3 < total:
        blue = buf[position]
        green = buf[position + 1]
        red = buf[position + 2]
        lows.append((red * 299 + green * 587 + blue * 114) // 1000)
        position += step
    if not lows:
        return True
    return max(lows) < 24 or (max(lows) - min(lows)) < 8


def _read_bitmap_bgra(memory_dc: int, bitmap: int, width: int, height: int) -> bytes | None:
    header = _BITMAPINFOHEADER()
    header.biSize = ctypes.sizeof(_BITMAPINFOHEADER)
    header.biWidth = width
    header.biHeight = -height
    header.biPlanes = 1
    header.biBitCount = 32
    header.biCompression = 0
    buffer = ctypes.create_string_buffer(width * height * 4)
    rows = _gdi32.GetDIBits(
        memory_dc,
        bitmap,
        0,
        height,
        ctypes.cast(buffer, ctypes.c_void_p),
        ctypes.cast(ctypes.byref(header), ctypes.c_void_p),
        0,
    )
    return buffer.raw if rows == height else None


def capture_window(info: dict) -> tuple[bytes, int, int] | None:
    """PrintWindow of the visible Weixin window as top-down BGRA bytes."""
    if os.name != "nt":
        return None
    hwnd = int(info["hwnd"])
    width = int(info["width"])
    height = int(info["height"])
    if width <= 0 or height <= 0 or width > 4096 or height > 4096:
        return None
    window_dc = _user32.GetWindowDC(hwnd)
    if not window_dc:
        return None
    memory_dc = None
    bitmap = None
    try:
        memory_dc = _gdi32.CreateCompatibleDC(window_dc)
        bitmap = _gdi32.CreateCompatibleBitmap(window_dc, width, height)
        if not memory_dc or not bitmap:
            return None
        _gdi32.SelectObject(memory_dc, bitmap)
        if _user32.PrintWindow(hwnd, memory_dc, PW_RENDERFULLCONTENT):
            data = _read_bitmap_bgra(memory_dc, bitmap, width, height)
            if data is not None and not _is_blank_capture(data, width, height):
                return data, width, height
        # Layered popups (WeChat's search result window) can print blank; the foreground
        # screen pixels beneath the window rect are the real visible content then.
        rect = wt.RECT()
        screen_dc = _user32.GetDC(None)
        if screen_dc and _user32.GetWindowRect(hwnd, ctypes.byref(rect)):
            try:
                if _gdi32.BitBlt(
                    memory_dc,
                    0,
                    0,
                    width,
                    height,
                    screen_dc,
                    int(rect.left),
                    int(rect.top),
                    0x00CC0020 | 0x40000000,
                ):
                    data = _read_bitmap_bgra(memory_dc, bitmap, width, height)
                    if data is not None and not _is_blank_capture(data, width, height):
                        return data, width, height
            finally:
                _user32.ReleaseDC(None, screen_dc)
        return None
    finally:
        if bitmap:
            _gdi32.DeleteObject(bitmap)
        if memory_dc:
            _gdi32.DeleteDC(memory_dc)
        _user32.ReleaseDC(hwnd, window_dc)


def _clamp_crop(crop: tuple[int, int, int, int], width: int, height: int) -> tuple[int, int, int, int]:
    x0, y0, x1, y1 = crop
    x0 = max(0, min(width - 1, int(x0)))
    y0 = max(0, min(height - 1, int(y0)))
    x1 = max(x0 + 1, min(width, int(x1)))
    y1 = max(y0 + 1, min(height, int(y1)))
    return x0, y0, x1, y1


def _expand_row(values: bytes, scale: int) -> bytes:
    if scale <= 1:
        return values
    expanded = bytearray(len(values) * scale)
    for offset in range(scale):
        expanded[offset::scale] = values
    return bytes(expanded)


def _crop_scale_rgb_rows(
    buf: bytes, width: int, height: int, crop: tuple[int, int, int, int], scale: int
) -> tuple[list[bytes], int, int]:
    x0, y0, x1, y1 = _clamp_crop(crop, width, height)
    crop_width = x1 - x0
    crop_height = y1 - y0
    scale = max(1, int(scale))
    rows: list[bytes] = []
    for source_y in range(y0, y1):
        base = (source_y * width + x0) * 4
        end = base + crop_width * 4
        source_r = buf[base + 2 : end : 4]
        source_g = buf[base + 1 : end : 4]
        source_b = buf[base:end:4]
        expanded_r = _expand_row(source_r, scale)
        expanded_g = _expand_row(source_g, scale)
        expanded_b = _expand_row(source_b, scale)
        row = bytearray(crop_width * scale * 3)
        row[0::3] = expanded_r
        row[1::3] = expanded_g
        row[2::3] = expanded_b
        row_bytes = bytes(row)
        for _ in range(scale):
            rows.append(row_bytes)
    return rows, crop_width * scale, crop_height * scale


def _png_chunk(tag: bytes, data: bytes) -> bytes:
    return (
        struct.pack(">I", len(data))
        + tag
        + data
        + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    )


def write_rgb_png(path: Path, width: int, height: int, rows: list[bytes]) -> None:
    raw = b"".join(b"\x00" + row for row in rows)
    payload = (
        b"\x89PNG\r\n\x1a\n"
        + _png_chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0))
        + _png_chunk(b"IDAT", zlib.compress(raw, 6))
        + _png_chunk(b"IEND", b"")
    )
    path.write_bytes(payload)


def _powershell_path() -> str:
    system_root = os.environ.get("SystemRoot", r"C:\Windows")
    candidate = os.path.join(
        system_root, "System32", "WindowsPowerShell", "v1.0", "powershell.exe"
    )
    return candidate if os.path.isfile(candidate) else "powershell"


def ocr_boxes(
    buf: bytes, width: int, height: int, crop: tuple[int, int, int, int], scale: int = 3
) -> list[dict]:
    """Runs the built-in Windows OCR on a crop; boxes are returned in window coordinates."""
    if os.name != "nt":
        return []
    rows, png_width, png_height = _crop_scale_rgb_rows(buf, width, height, crop, scale)
    x0, y0, _x1, _y1 = _clamp_crop(crop, width, height)
    creation_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    try:
        with tempfile.TemporaryDirectory(prefix="orca-weixin-ocr-") as temp_dir:
            script_path = Path(temp_dir) / "ocr.ps1"
            png_path = Path(temp_dir) / "crop.png"
            out_path = Path(temp_dir) / "boxes.json"
            script_path.write_text(OCR_PS1, encoding="ascii")
            write_rgb_png(png_path, png_width, png_height, rows)
            subprocess.run(
                [
                    _powershell_path(),
                    "-NoProfile",
                    "-NonInteractive",
                    "-ExecutionPolicy",
                    "Bypass",
                    "-File",
                    str(script_path),
                    "-Path",
                    str(png_path),
                    "-OutFile",
                    str(out_path),
                ],
                capture_output=True,
                timeout=OCR_TIMEOUT_SECONDS,
                creationflags=creation_flags,
            )
            raw = out_path.read_text(encoding="utf-8-sig").strip()
    except (OSError, subprocess.SubprocessError, ValueError):
        return []
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except ValueError:
        return []
    if isinstance(parsed, dict):
        parsed = [parsed]
    if not isinstance(parsed, list):
        return []
    boxes = []
    for item in parsed:
        if not isinstance(item, dict):
            continue
        text = item.get("text")
        if not isinstance(text, str) or not text.strip():
            continue
        try:
            boxes.append(
                {
                    "text": text,
                    "x": x0 + float(item.get("x", 0)) / scale,
                    "y": y0 + float(item.get("y", 0)) / scale,
                    "w": float(item.get("w", 0)) / scale,
                    "h": float(item.get("h", 0)) / scale,
                }
            )
        except (TypeError, ValueError):
            continue
    return boxes


def normalize_ocr_text(text: str) -> str:
    return "".join(ch for ch in (text or "").lower() if ch.isalnum())


def name_similarity(possible: str, target: str) -> float:
    left = normalize_ocr_text(possible)
    right = normalize_ocr_text(target)
    if not left or not right:
        return 0.0
    if left == right:
        return 1.0
    ratio = difflib.SequenceMatcher(None, left, right).ratio()
    if len(right) >= 2 and right in left:
        ratio = max(ratio, 0.9)
    return ratio


def header_matches_text(boxes: list[dict], target: str) -> bool:
    target_norm = normalize_ocr_text(target)
    if len(target_norm) < 2:
        return False
    observed = normalize_ocr_text("".join(box.get("text", "") for box in boxes))
    if not observed:
        return False
    ratio = difflib.SequenceMatcher(None, observed, target_norm).ratio()
    if target_norm in observed and len(observed) - len(target_norm) <= 6:
        ratio = max(ratio, 0.9)
    threshold = 0.85 if len(target_norm) <= 2 else 0.75 if len(target_norm) == 3 else 0.7
    if abs(len(observed) - len(target_norm)) > max(4, len(target_norm) // 2):
        ratio = min(ratio, 0.5)
    return ratio >= threshold


def choose_search_result(boxes: list[dict], target: str) -> dict | None:
    target_norm = normalize_ocr_text(target)
    if len(target_norm) < 2:
        return None
    candidates = []
    seen_y = set()
    for box in sorted(boxes, key=lambda item: (item["y"], item["x"])):
        text_norm = normalize_ocr_text(box.get("text", ""))
        if len(text_norm) < 2:
            continue
        ratio = difflib.SequenceMatcher(None, text_norm, target_norm).ratio()
        if text_norm == target_norm:
            ratio = 1.0
        elif target_norm in text_norm:
            ratio = max(ratio, 0.92)
        elif text_norm in target_norm and len(text_norm) / max(1, len(target_norm)) >= 0.6:
            ratio = max(ratio, 0.7)
        if ratio < 0.62:
            continue
        bucket = round(box["y"] / 6)
        if bucket in seen_y:
            continue
        seen_y.add(bucket)
        candidates.append((ratio, box["y"], box))
    if not candidates:
        return None
    # Prefer an exact name over a suggestion that merely contains it.
    candidates.sort(key=lambda item: (-item[0], item[1]))
    return candidates[0][2]


def find_weixin_search_popup(main_info: dict) -> dict | None:
    """Finds the separate search-results popup shown under WeChat's search box."""
    if os.name != "nt":
        return None
    candidates: list[dict] = []

    def callback(hwnd, _lparam):
        try:
            if int(hwnd or 0) == int(main_info["hwnd"]):
                return True
            if not _user32.IsWindowVisible(hwnd):
                return True
            class_name = ctypes.create_unicode_buffer(256)
            _user32.GetClassNameW(hwnd, class_name, 256)
            if not SEARCH_POPUP_CLASS_RE.match(class_name.value):
                return True
            pid = wt.DWORD(0)
            _user32.GetWindowThreadProcessId(hwnd, ctypes.byref(pid))
            if _process_exe_name(pid.value) != "weixin.exe":
                return True
            rect = wt.RECT()
            if not _user32.GetWindowRect(hwnd, ctypes.byref(rect)):
                return True
            width = int(rect.right - rect.left)
            height = int(rect.bottom - rect.top)
            if width < 200 or width > 600 or height < 60 or height > 720:
                return True
            if not (main_info["left"] - 40 <= rect.left <= main_info["left"] + 420):
                return True
            if not (main_info["top"] - 40 <= rect.top <= main_info["top"] + 240):
                return True
            candidates.append(
                {
                    "hwnd": int(hwnd or 0),
                    "left": int(rect.left),
                    "top": int(rect.top),
                    "width": width,
                    "height": height,
                }
            )
        except Exception:
            pass
        return True

    callback_ref = ctypes.WINFUNCTYPE(wt.BOOL, wt.HWND, wt.LPARAM)(callback)
    try:
        _user32.EnumWindows(callback_ref, 0)
    except Exception:
        return None
    if not candidates:
        return None
    candidates.sort(key=lambda item: item["height"], reverse=True)
    return candidates[0]


def search_popup_contact_boxes(
    boxes: list[dict], offset_x: int, offset_y: int
) -> list[dict]:
    """Keeps real contact/chat/function rows in main-window coordinates, dropping suggestions."""
    result: list[dict] = []
    for box in boxes:
        if float(box.get("x", 0)) < SEARCH_POPUP_RESULT_MIN_X:
            continue
        result.append(
            {
                **box,
                "x": float(box["x"]) + offset_x,
                "y": float(box["y"]) + offset_y,
            }
        )
    return result


def region_luminance_stats(
    buf: bytes, width: int, height: int, crop: tuple[int, int, int, int]
) -> dict:
    """Ink estimate inside the input box: sampled dark pixels (light theme) or light ones."""
    x0, y0, x1, y1 = _clamp_crop(crop, width, height)
    lums: list[int] = []
    for y in range(y0, y1, 2):
        base = y * width * 4
        for x in range(x0, x1, 2):
            position = base + x * 4
            blue = buf[position]
            green = buf[position + 1]
            red = buf[position + 2]
            lums.append((red * 299 + green * 587 + blue * 114) // 1000)
    if not lums:
        return {"ink": 0, "median": 255, "sampled": 0, "light": True}
    lums.sort()
    median = lums[len(lums) // 2]
    light = median >= 128
    if light:
        ink = sum(1 for value in lums if value < 105)
    else:
        ink = sum(1 for value in lums if value > 190)
    return {"ink": ink, "median": median, "sampled": len(lums), "light": light}


def region_changed_pixels(
    before: bytes,
    after: bytes,
    width: int,
    height: int,
    crop: tuple[int, int, int, int],
) -> int:
    x0, y0, x1, y1 = _clamp_crop(crop, width, height)
    changed = 0
    for y in range(y0, y1, 2):
        base = y * width * 4
        for x in range(x0, x1, 2):
            position = base + x * 4
            if (
                abs(before[position] - after[position]) > 28
                or abs(before[position + 1] - after[position + 1]) > 28
                or abs(before[position + 2] - after[position + 2]) > 28
            ):
                changed += 1
    return changed


def _open_clipboard() -> bool:
    for _ in range(12):
        if _user32.OpenClipboard(None):
            return True
        time.sleep(0.05)
    return False


def _set_clipboard_bytes(clipboard_format: int, data: bytes) -> None:
    if not _open_clipboard():
        raise SendError("系统剪贴板被其他程序占用，无法写入", 409)
    try:
        _user32.EmptyClipboard()
        memory = _kernel32.GlobalAlloc(GMEM_MOVEABLE, len(data))
        if not memory:
            raise SendError("无法分配剪贴板内存", 500)
        pointer = _kernel32.GlobalLock(memory)
        if not pointer:
            _kernel32.GlobalFree(memory)
            raise SendError("无法锁定剪贴板内存", 500)
        try:
            ctypes.memmove(pointer, data, len(data))
        finally:
            _kernel32.GlobalUnlock(memory)
        if not _user32.SetClipboardData(clipboard_format, memory):
            _kernel32.GlobalFree(memory)
            raise SendError("写入系统剪贴板失败", 500)
    finally:
        _user32.CloseClipboard()


def set_clipboard_text(text: str) -> None:
    _set_clipboard_bytes(CF_UNICODETEXT, (text + "\0").encode("utf-16-le"))


def set_clipboard_files(paths: list[str]) -> None:
    header = struct.pack("<IiiII", 20, 0, 0, 0, 1)
    listing = "".join(path + "\0" for path in paths) + "\0"
    _set_clipboard_bytes(CF_HDROP, header + listing.encode("utf-16-le"))


def snapshot_clipboard_text() -> str | None:
    try:
        if not _open_clipboard():
            return None
        try:
            handle = _user32.GetClipboardData(CF_UNICODETEXT)
            if not handle:
                return None
            pointer = _kernel32.GlobalLock(handle)
            if not pointer:
                return None
            try:
                return ctypes.wstring_at(pointer)
            finally:
                _kernel32.GlobalUnlock(handle)
        finally:
            _user32.CloseClipboard()
    except Exception:
        return None


def restore_clipboard_text(text: str | None) -> None:
    if text is None:
        return
    try:
        set_clipboard_text(text)
    except Exception:
        pass


def _key_event(vk: int, flags: int = 0) -> "_INPUT":
    scan = int(_user32.MapVirtualKeyW(vk, 0))
    event = _INPUT()
    event.type = INPUT_KEYBOARD
    event.ki = _KEYBDINPUT(
        wVk=vk & 0xFFFF, wScan=scan & 0xFFFF, dwFlags=flags, time=0, dwExtraInfo=0
    )
    return event


def _mouse_event(flags: int) -> "_INPUT":
    event = _INPUT()
    event.type = INPUT_MOUSE
    event.mi = _MOUSEINPUT(dx=0, dy=0, mouseData=0, dwFlags=flags, time=0, dwExtraInfo=0)
    return event


def _send_inputs(events: list["_INPUT"]) -> None:
    if not events:
        return
    array = (_INPUT * len(events))(*events)
    sent = _user32.SendInput(len(events), array, ctypes.sizeof(_INPUT))
    if sent != len(events):
        raise SendError("系统拒绝注入输入事件或鼠标事件（前台可能被锁定）", 409)


def _extract_image_data_url(value: object) -> tuple[bytes, str] | None:
    if not isinstance(value, str):
        return None
    match = IMAGE_DATA_URL_RE.fullmatch(value)
    if not match:
        return None
    subtype = match.group(1).lower()
    ext = "jpg" if subtype == "jpeg" else subtype
    try:
        raw = base64.b64decode(re.sub(r"\s+", "", match.group(2)), validate=True)
    except (binascii.Error, ValueError):
        return None
    if not raw or len(raw) > MAX_SEND_IMAGE_BYTES:
        return None
    return raw, ext


def _message_text_equal(stored: str, expected: str) -> bool:
    normalize = lambda value: (value or "").replace("\r\n", "\n").replace("\r", "\n").strip()
    return normalize(stored) == normalize(expected)


def _attach_cached_thumbs(
    reader: WeixinReader,
    images_dir: Path,
    conversation_id: str,
    username: str,
    messages: list[dict],
    logger=log,
) -> bool:
    """Copies matching plain thumbnail cache files into the state images dir, best effort."""
    changed = False
    for index, message in enumerate(messages):
        if not isinstance(message, dict) or message.get("imageFileNames"):
            continue
        local_id = int(message.get("localId", 0) or 0)
        create_time = int(message.get("createTime", 0) or 0)
        found = reader.find_cached_thumb(username, local_id, create_time)
        if found is None:
            continue
        source, ext = found
        try:
            with open(source, "rb") as handle:
                head = handle.read(16)
        except OSError:
            continue
        plain_image = (
            head[:3] == b"\xff\xd8\xff"
            or head[:8] == b"\x89PNG\r\n\x1a\n"
            or head[:4] == b"GIF8"
            or (head[:4] == b"RIFF" and head[8:12] == b"WEBP")
        )
        if not plain_image:
            continue
        file_name = f"{conversation_id}-{create_time:014d}-{index + 1}.{ext}"
        if not IMAGE_NAME_RE.fullmatch(file_name):
            continue
        destination = images_dir / file_name
        try:
            if not destination.exists():
                images_dir.mkdir(parents=True, exist_ok=True)
                shutil.copyfile(source, destination)
        except OSError as exc:
            logger(f"复制缓存缩略图失败：{exc}")
            continue
        message["imageFileNames"] = [file_name]
        changed = True
    return changed


class WeixinUiSender:
    """Sends drafts into the local Weixin window; refuses whenever the target is not certain."""

    def __init__(self, reader: WeixinReader, logger=log):
        self.reader = reader
        self.log = logger

    def _require_foreground(self, hwnd: int) -> None:
        if not _foreground_is(hwnd):
            raise SendError("微信窗口当前不在前台，已取消后续输入以防发错会话", 409)

    def _capture(self, info: dict) -> tuple[bytes, int, int]:
        capture = capture_window(info)
        if capture is None:
            raise SendError("无法截取微信窗口画面（窗口可能被隐藏或最小化），已取消发送", 409)
        return capture

    def _header_matches(self, info: dict, target_name: str) -> bool:
        buf, width, height = self._capture(info)
        crop = (HEADER_CROP[0], HEADER_CROP[1], min(HEADER_CROP[2], width), HEADER_CROP[3])
        boxes = ocr_boxes(buf, width, height, crop, scale=3)
        return header_matches_text(boxes, target_name)

    def _verified_target_name(self, username: str, stored_name: str) -> str:
        self.reader.refresh_contacts(force=True)
        if username == FILE_TRANSFER_HELPER_USERNAME:
            if any(
                normalize_ocr_text(str(contact.get("display", "")))
                == normalize_ocr_text(FILE_TRANSFER_HELPER_DISPLAY_NAME)
                for contact in self.reader.contacts.values()
            ):
                raise SendError("存在与文件传输助手同名的联系人，无法唯一定位目标会话，已取消发送", 409)
            stored = stored_name.strip()
            if stored and stored != FILE_TRANSFER_HELPER_DISPLAY_NAME:
                raise SendError("联系人的备注/昵称已变化，无法确认目标会话，已取消发送", 409)
            return FILE_TRANSFER_HELPER_DISPLAY_NAME
        if not _is_private_username(username):
            raise SendError("目标会话不是私聊好友，无法发送", 409)
        if self.reader.contacts_loaded and not self.reader.is_private_friend(username):
            raise SendError("目标联系人不是双向好友，无法发送", 409)
        display = (self.reader.display_name(username) or "").strip()
        if not display or display.lower().startswith("wxid_"):
            raise SendError("目标联系人没有可搜索的备注或昵称，无法在微信中唯一定位", 409)
        if stored_name and stored_name.strip() and stored_name.strip() != display:
            # A renamed contact: searching the old name could open nobody or someone else.
            raise SendError("联系人的备注/昵称已变化，无法确认目标会话，已取消发送", 409)
        target_norm = normalize_ocr_text(display)
        if len(target_norm) < 2:
            raise SendError("联系人名称过短或只含符号，无法可靠核对会话，已取消发送", 409)
        same_name = [
            other
            for other, contact in self.reader.contacts.items()
            if normalize_ocr_text(str(contact.get("display", ""))) == target_norm
        ]
        if len(same_name) != 1 or same_name[0] != username:
            raise SendError("存在同名联系人，无法唯一定位目标会话，已取消发送", 409)
        return display

    def _require_geometry(self, info: dict) -> None:
        if info["width"] < LAYOUT_REF_WIDTH - 160 or info["height"] < LAYOUT_REF_HEIGHT - 140:
            raise SendError("微信窗口尺寸过小，无法安全定位搜索框和输入框，请放大窗口后重试", 409)

    def _click(self, info: dict, window_x: int, window_y: int) -> None:
        hwnd = info["hwnd"]
        self._require_foreground(hwnd)
        screen_x = int(info["left"] + window_x)
        screen_y = int(info["top"] + window_y)
        moved = False
        for _attempt in range(5):
            if _user32.SetCursorPos(screen_x, screen_y):
                point = wt.POINT()
                if (
                    _user32.GetCursorPos(ctypes.byref(point))
                    and int(point.x) == screen_x
                    and int(point.y) == screen_y
                ):
                    moved = True
                    break
            time.sleep(0.04)
        if not moved:
            raise SendError("无法移动鼠标到微信窗口（窗口可能不在可见屏幕内）", 409)
        time.sleep(0.06)
        self._require_foreground(hwnd)
        # A competing pointer move must not send the click to a different control.
        point = wt.POINT()
        if not (
            _user32.GetCursorPos(ctypes.byref(point))
            and int(point.x) == screen_x
            and int(point.y) == screen_y
        ):
            raise SendError("鼠标指针没有停在微信目标控件上，已取消发送", 409)
        _send_inputs([_mouse_event(MOUSEEVENTF_LEFTDOWN)])
        time.sleep(0.04)
        _send_inputs([_mouse_event(MOUSEEVENTF_LEFTUP)])
        time.sleep(0.12)

    def _chord(self, info: dict, modifiers: tuple[int, ...], vk: int) -> None:
        self._require_foreground(info["hwnd"])
        for modifier in modifiers:
            _send_inputs([_key_event(modifier, 0)])
            time.sleep(0.04)
        _send_inputs([_key_event(vk, 0)])
        time.sleep(0.05)
        _send_inputs([_key_event(vk, KEYEVENTF_KEYUP)])
        time.sleep(0.04)
        for modifier in reversed(modifiers):
            _send_inputs([_key_event(modifier, KEYEVENTF_KEYUP)])
            time.sleep(0.03)

    def _press_enter(self, info: dict) -> None:
        self._require_foreground(info["hwnd"])
        _send_inputs([_key_event(VK_RETURN, 0)])
        time.sleep(0.04)
        _send_inputs([_key_event(VK_RETURN, KEYEVENTF_KEYUP)])

    @staticmethod
    def _input_crop(width: int, height: int) -> tuple[int, int, int, int]:
        return (INPUT_CROP[0], height - 147, min(INPUT_CROP[2], width - 24), height - 64)

    def _prepare_input(self, info: dict, target_name: str) -> tuple[bytes, int, int]:
        """Focuses the input of the verified chat, clears any leftover text and returns the empty capture."""
        click_x = int(INPUT_CLICK[0] * info["width"] / LAYOUT_REF_WIDTH)
        click_y = int(info["height"] - (LAYOUT_REF_HEIGHT - INPUT_CLICK[1]))
        self._click(info, click_x, click_y)
        time.sleep(0.25)
        self._require_foreground(info["hwnd"])
        self._chord(info, (VK_CONTROL,), VK_A)
        time.sleep(0.08)
        _send_inputs([_key_event(VK_BACK, 0)])
        time.sleep(0.04)
        _send_inputs([_key_event(VK_BACK, KEYEVENTF_KEYUP)])
        time.sleep(0.35)
        self._require_foreground(info["hwnd"])
        if not self._header_matches(info, target_name):
            raise SendError("发送前复核会话目标失败，已取消发送", 409)
        return self._capture(info)

    def _find_search_result(self, info: dict, target_name: str) -> dict | None:
        for _attempt in range(4):
            popup = find_weixin_search_popup(info)
            if popup is not None:
                capture = capture_window(popup)
                if capture is not None:
                    buf, width, height = capture
                    boxes = ocr_boxes(buf, width, height, (0, 0, width, height), scale=2)
                    candidate_boxes = search_popup_contact_boxes(
                        boxes,
                        popup["left"] - info["left"],
                        popup["top"] - info["top"],
                    )
                    candidate = choose_search_result(candidate_boxes, target_name)
                    if candidate is not None:
                        return candidate
            else:
                # Older WeChat builds render search matches in the main window's left list.
                capture = self._capture(info)
                buf, width, height = capture
                crop = (
                    SEARCH_RESULTS_CROP[0],
                    SEARCH_RESULTS_CROP[1],
                    min(SEARCH_RESULTS_CROP[2], width - 8),
                    min(SEARCH_RESULTS_CROP[3], height - 8),
                )
                boxes = ocr_boxes(buf, width, height, crop, scale=2)
                candidate = choose_search_result(boxes, target_name)
                if candidate is not None:
                    return candidate
            time.sleep(0.45)
        return None

    def _open_chat(self, info: dict, target_name: str) -> None:
        search_x, search_y = SEARCH_CLICK
        self._click(info, search_x, search_y)
        time.sleep(0.25)
        self._require_foreground(info["hwnd"])
        set_clipboard_text(target_name)
        self._chord(info, (VK_CONTROL,), VK_A)
        time.sleep(0.08)
        self._chord(info, (VK_CONTROL,), VK_V)
        time.sleep(0.7)
        capture = self._capture(info)
        buf, width, height = capture
        search_crop = (SEARCH_BOX_CROP[0], SEARCH_BOX_CROP[1], SEARCH_BOX_CROP[2], SEARCH_BOX_CROP[3])
        search_boxes = ocr_boxes(buf, width, height, search_crop, scale=3)
        search_text = normalize_ocr_text("".join(box["text"] for box in search_boxes))
        target_norm = normalize_ocr_text(target_name)
        if (
            search_text
            and target_norm not in search_text
            and name_similarity(search_text, target_name) < SEARCH_POPUP_SCAN_RATIO
        ):
            raise SendError("未能确认微信搜索框里输入了联系人名称，已取消发送", 409)
        candidate = self._find_search_result(info, target_name)
        if candidate is None:
            raise SendError(f"微信搜索里找不到联系人「{target_name}」，已取消发送", 409)
        click_x = int(candidate["x"] + candidate["w"] / 2)
        click_y = int(candidate["y"] + candidate["h"] / 2)
        self._click(info, click_x, click_y)
        time.sleep(0.7)
        if not self._header_matches(info, target_name):
            time.sleep(0.5)
            if not self._header_matches(info, target_name):
                raise SendError(
                    f"点击搜索结果后无法确认当前会话是「{target_name}」，已取消发送", 409
                )

    def _verify_input_text(
        self, info: dict, text: str, baseline: tuple[bytes, int, int]
    ) -> tuple[bool, str]:
        capture = self._capture(info)
        buf, width, height = capture
        base_buf, base_width, base_height = baseline
        crop = self._input_crop(width, height)
        if base_width != width or base_height != height:
            return False, "窗口尺寸在粘贴过程中发生变化"
        changed = region_changed_pixels(base_buf, buf, width, height, crop)
        expected = normalize_ocr_text(text)
        required_changed = min(80, max(TEXT_PASTE_MIN_CHANGED, len(expected) * 2))
        if changed < required_changed:
            return False, f"输入框像素变化过小（{changed}）"
        if not expected:
            return True, ""
        boxes = ocr_boxes(buf, width, height, crop, scale=3)
        boxes.sort(key=lambda box: (round(box["y"] / 4), box["x"]))
        observed = normalize_ocr_text("".join(box.get("text", "") for box in boxes))
        if observed:
            prefix = expected[: max(len(observed), 1)]
            ratio = difflib.SequenceMatcher(None, observed, prefix).ratio()
            if ratio < 0.45 and observed not in expected and expected not in observed:
                return False, observed
        return True, ""

    def _clear_input_best_effort(self, info: dict, target_name: str) -> None:
        try:
            if not _foreground_is(info["hwnd"]):
                return
            if not self._header_matches(info, target_name):
                return
            self._chord(info, (VK_CONTROL,), VK_A)
            time.sleep(0.08)
            _send_inputs([_key_event(VK_BACK, 0)])
            time.sleep(0.04)
            _send_inputs([_key_event(VK_BACK, KEYEVENTF_KEYUP)])
        except Exception:
            pass

    def _wait_for_db(
        self,
        pool: MessagePool,
        username: str,
        self_id: int,
        baseline_local_id: int,
        kind: str,
        expected_text: str | None,
        timeout: float,
    ) -> bool:
        deadline = time.time() + timeout
        while True:
            try:
                messages = pool.self_messages_after(username, self_id, baseline_local_id)
            except Exception:
                messages = []
            for message in messages:
                if kind == "text":
                    if message["type"] == 1 and _message_text_equal(
                        message["text"], expected_text or ""
                    ):
                        return True
                elif kind == "image":
                    if message["type"] == 3:
                        return True
            if time.time() >= deadline:
                return False
            time.sleep(0.25)

    def _press_and_verify(
        self,
        info: dict,
        pool: MessagePool,
        username: str,
        self_id: int,
        baseline_local_id: int,
        kind: str,
        expected_text: str | None,
        target_name: str,
        cleared_baseline: tuple[bytes, int, int],
    ) -> None:
        self._press_enter(info)
        if self._wait_for_db(
            pool, username, self_id, baseline_local_id, kind, expected_text, timeout=2.0
        ):
            return
        # Some WeChat installs send with Ctrl+Enter; only try that while our text is still in the input.
        still_has_content = False
        try:
            if _foreground_is(info["hwnd"]) and self._header_matches(info, target_name):
                capture = self._capture(info)
                buf, width, height = capture
                base_buf, base_width, base_height = cleared_baseline
                if base_width == width and base_height == height:
                    changed = region_changed_pixels(
                        base_buf, buf, width, height, self._input_crop(width, height)
                    )
                    still_has_content = changed >= TEXT_PASTE_MIN_CHANGED
        except SendError:
            still_has_content = False
        if still_has_content:
            self._chord(info, (VK_CONTROL,), VK_RETURN)
        if self._wait_for_db(
            pool, username, self_id, baseline_local_id, kind, expected_text, timeout=8.0
        ):
            return
        raise SendError(
            "已按下发送键，但未能在微信数据库中确认消息发出；请到微信里核对（草稿已保留）",
            504,
        )

    def _send_text_via_ui(
        self,
        info: dict,
        pool: MessagePool,
        self_id: int,
        username: str,
        target_name: str,
        text: str,
    ) -> None:
        cleared_baseline = self._prepare_input(info, target_name)
        set_clipboard_text(text)
        self._chord(info, (VK_CONTROL,), VK_V)
        verified = False
        observed = ""
        deadline = time.time() + 2.5
        while True:
            time.sleep(0.18 if not verified else 0.0)
            verified, observed = self._verify_input_text(info, text, cleared_baseline)
            if verified or time.time() >= deadline:
                break
        if not verified:
            self._clear_input_best_effort(info, target_name)
            detail = f"（识别到：{observed[:40]}）" if observed else ""
            raise SendError(f"无法确认回复已正确粘贴到微信输入框{detail}，已取消发送", 409)
        if not self._header_matches(info, target_name):
            self._clear_input_best_effort(info, target_name)
            raise SendError("发送前复核会话目标失败，已取消发送", 409)
        baseline = pool.latest_local_id(username)
        self._press_and_verify(
            info,
            pool,
            username,
            self_id,
            baseline,
            "text",
            text,
            target_name,
            cleared_baseline,
        )

    def _send_image_via_ui(
        self,
        info: dict,
        pool: MessagePool,
        self_id: int,
        username: str,
        target_name: str,
        image_path: Path,
    ) -> None:
        cleared_baseline = self._prepare_input(info, target_name)
        self._require_foreground(info["hwnd"])
        set_clipboard_files([str(image_path)])
        self._chord(info, (VK_CONTROL,), VK_V)
        changed = 0
        deadline = time.time() + 3.5
        while True:
            time.sleep(0.25)
            after = self._capture(info)
            width = after[1]
            height = after[2]
            if (width, height) != (cleared_baseline[1], cleared_baseline[2]):
                break
            changed = region_changed_pixels(
                cleared_baseline[0], after[0], width, height, self._input_crop(width, height)
            )
            if changed >= IMAGE_PASTE_MIN_CHANGED or time.time() >= deadline:
                break
        if changed < IMAGE_PASTE_MIN_CHANGED:
            self._clear_input_best_effort(info, target_name)
            raise SendError("图片没有进入微信输入框（剪贴板或粘贴被拒绝），已取消发送", 409)
        if not self._header_matches(info, target_name):
            self._clear_input_best_effort(info, target_name)
            raise SendError("发送前复核会话目标失败，已取消发送", 409)
        baseline = pool.latest_local_id(username)
        self._press_and_verify(
            info,
            pool,
            username,
            self_id,
            baseline,
            "image",
            None,
            target_name,
            cleared_baseline,
        )

    def send_parts(
        self,
        username: str,
        stored_sender_name: str,
        text: str,
        image_paths: list[Path],
    ) -> list[str]:
        if os.name != "nt":
            raise SendError("自动发送只支持 Windows 本机微信", 503)
        self.reader.ensure_keys()
        target_name = self._verified_target_name(username, stored_sender_name)
        info = find_weixin_window()
        if info is None:
            raise SendError("找不到正在运行的微信主窗口（Weixin.exe），请确认微信已登录并保持运行", 503)
        self._require_geometry(info)
        if not activate_weixin_window(info["hwnd"]):
            raise SendError("无法把微信窗口置于前台，已取消发送", 409)
        time.sleep(0.35)
        previous_clipboard = snapshot_clipboard_text()
        parts_sent: list[str] = []
        hwnd = info["hwnd"]
        try:
            self._require_foreground(hwnd)
            if not self._header_matches(info, target_name):
                self._open_chat(info, target_name)
            if not self._header_matches(info, target_name):
                raise SendError(
                    f"无法确认当前打开的是「{target_name}」的会话，已取消发送", 409
                )
            pool = MessagePool(self.reader)
            try:
                self_id = pool.ensure_self_id()
                if text:
                    self._send_text_via_ui(
                        info, pool, self_id, username, target_name, text
                    )
                    parts_sent.append("文字")
                    time.sleep(0.35)
                for index, image_path in enumerate(image_paths):
                    self._send_image_via_ui(
                        info, pool, self_id, username, target_name, image_path
                    )
                    parts_sent.append(f"图片{index + 1}")
                    time.sleep(0.35)
            except SendError as exc:
                exc.parts_sent = list(parts_sent)
                raise
            finally:
                pool.close()
            return parts_sent
        finally:
            restore_clipboard_text(previous_clipboard)


# ---------------------------------------------------------------------------
# Persistent panel state
# ---------------------------------------------------------------------------


def _set_dismissed(state: dict, username: str, local_id: int) -> None:
    if local_id <= 0:
        return
    dismissed = state.setdefault("dismissed", {})
    previous = int(dismissed.get(username, {}).get("localId", 0))
    if local_id > previous:
        dismissed[username] = {"localId": int(local_id)}


class StateStore:
    def __init__(self, path: Path, logger=log):
        self.path = path
        self.log = logger
        self.lock = threading.RLock()
        self.state = self._load()

    def _load(self) -> dict:
        state = {
            "version": 1,
            "seq": 1,
            "drafts": [],
            "sessions": {},
            "dismissed": {},
            "sentReplies": [],
        }
        try:
            loaded = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return state
        if not isinstance(loaded, dict):
            return state
        if isinstance(loaded.get("seq"), int):
            state["seq"] = max(1, loaded["seq"])
        for key in ("drafts", "sentReplies"):
            if isinstance(loaded.get(key), list):
                state[key] = loaded[key]
        for key in ("sessions", "dismissed"):
            if isinstance(loaded.get(key), dict):
                state[key] = loaded[key]
        state["drafts"] = [
            draft
            for draft in state["drafts"]
            if isinstance(draft, dict)
            and _valid_draft_id(draft.get("id"))
            and isinstance(draft.get("messages"), list)
            and draft["messages"]
        ]
        return state

    def has_sessions(self) -> bool:
        with self.lock:
            return bool(self.state.get("sessions"))

    def persist_locked(self) -> None:
        try:
            payload = json.dumps(self.state, ensure_ascii=False, indent=2) + "\n"
            temp_path = self.path.with_name(f"{self.path.name}.{os.getpid()}.tmp")
            temp_path.write_text(payload, encoding="utf-8")
            try:
                os.chmod(temp_path, 0o600)
            except OSError:
                pass
            os.replace(temp_path, self.path)
        except OSError as exc:
            self.log(f"保存监听状态失败：{exc}")

    def draft_count(self) -> int:
        with self.lock:
            return len(self.state.get("drafts", []))

    @staticmethod
    def _public_messages(messages: object) -> list[dict]:
        output: list[dict] = []
        for message in messages if isinstance(messages, list) else []:
            if not isinstance(message, dict):
                continue
            item = {
                "receivedAt": str(message.get("receivedAt", "")),
                "text": str(message.get("text", "")),
            }
            raw_names = message.get("imageFileNames")
            if isinstance(raw_names, list):
                names = [
                    name
                    for name in raw_names
                    if isinstance(name, str) and IMAGE_NAME_RE.fullmatch(name)
                ]
                if names:
                    item["imageFileNames"] = names
            output.append(item)
        return output

    def public_payload(self) -> dict:
        with self.lock:
            state = self.state
            pending = []
            for draft in state.get("drafts", []):
                messages = self._public_messages(draft.get("messages", []))
                if not messages:
                    continue
                pending.append(
                    (
                        int(draft.get("lastCreateTime", 0)),
                        {
                            "id": draft["id"],
                            "conversationId": str(draft.get("conversationId", "")),
                            "senderName": str(draft.get("senderName", "")),
                            "receivedAt": str(draft.get("receivedAt", "")),
                            "question": str(draft.get("question", "")),
                            "messages": messages,
                            "draft": str(draft.get("draft", "")),
                        },
                    )
                )
            pending.sort(key=lambda item: item[0], reverse=True)
            sent_replies = []
            for reply in state.get("sentReplies", []):
                if not isinstance(reply, dict):
                    continue
                reply_id = reply.get("id")
                if not isinstance(reply_id, str) or not reply_id:
                    continue
                sent_replies.append(
                    {
                        "id": reply_id,
                        "conversationId": str(reply.get("conversationId", "")),
                        "senderName": str(reply.get("senderName", "")),
                        "sentAt": str(reply.get("sentAt", "")),
                        "messages": self._public_messages(reply.get("messages", [])),
                        "reply": str(reply.get("reply", "")),
                    }
                )
            return {
                "drafts": [item[1] for item in pending],
                "sentReplies": sent_replies,
                "isSendToWecomEnabled": True,
            }

    def get_draft(self, draft_id: str) -> dict | None:
        with self.lock:
            for draft in self.state.get("drafts", []):
                if draft.get("id") == draft_id:
                    snapshot = dict(draft)
                    snapshot["messages"] = [
                        dict(message)
                        for message in draft.get("messages", [])
                        if isinstance(message, dict)
                    ]
                    return snapshot
            return None

    def has_draft(self, draft_id: str) -> bool:
        with self.lock:
            return any(
                draft.get("id") == draft_id for draft in self.state.get("drafts", [])
            )

    def save_draft(self, draft_id: str, text: str) -> bool:
        with self.lock:
            for draft in self.state.get("drafts", []):
                if draft.get("id") == draft_id:
                    draft["draft"] = text
                    self.persist_locked()
                    return True
            return False

    def mark_done(self, draft_id: str) -> bool:
        with self.lock:
            drafts = self.state.get("drafts", [])
            index = next(
                (i for i, draft in enumerate(drafts) if draft.get("id") == draft_id), None
            )
            if index is None:
                return False
            draft = drafts.pop(index)
            username = draft.get("username")
            if username:
                last_id = int(draft.get("lastLocalId", 0))
                if not last_id:
                    for message in draft.get("messages", []):
                        last_id = max(last_id, int(message.get("localId", 0)))
                _set_dismissed(self.state, username, last_id)
            self.persist_locked()
            return True

    def record_sent(self, draft_id: str, snapshot: dict, reply_text: str) -> bool:
        """Closes the draft and records what went out; the poll loop may already have closed it."""
        with self.lock:
            state = self.state
            drafts = state.get("drafts", [])
            index = next(
                (i for i, draft in enumerate(drafts) if draft.get("id") == draft_id), None
            )
            draft = drafts.pop(index) if index is not None else snapshot
            username = draft.get("username")
            if username:
                last_id = int(draft.get("lastLocalId", 0))
                if not last_id:
                    for message in draft.get("messages", []):
                        last_id = max(last_id, int(message.get("localId", 0)))
                _set_dismissed(state, username, last_id)
            sequence = int(state.get("seq", 1))
            conversation_id = str(draft.get("conversationId", ""))
            sent_replies = state.setdefault("sentReplies", [])
            sent_replies.append(
                {
                    "id": f"sr_{sequence}",
                    "conversationId": conversation_id,
                    "senderName": str(draft.get("senderName", "")),
                    "sentAt": iso_utc(int(time.time())),
                    "messages": self._public_messages(draft.get("messages", [])),
                    "reply": reply_text,
                }
            )
            state["seq"] = sequence + 1
            by_conversation: dict[str, list[dict]] = {}
            for reply in sent_replies:
                key = str(reply.get("conversationId", "")) if isinstance(reply, dict) else ""
                by_conversation.setdefault(key, []).append(reply)
            trimmed: list[dict] = []
            for replies in by_conversation.values():
                trimmed.extend(replies[-RECENT_SENT_REPLIES_PER_CONVERSATION:])
            trimmed.sort(key=lambda reply: str(reply.get("sentAt", "")))
            state["sentReplies"] = trimmed
            self.persist_locked()
            return True


# ---------------------------------------------------------------------------
# Monitor: turns new private inbound messages into drafts
# ---------------------------------------------------------------------------


def _update_draft_from_messages(draft: dict, sender_name: str) -> None:
    messages = draft["messages"]
    draft["senderName"] = sender_name
    draft["receivedAt"] = messages[0]["receivedAt"]
    draft["question"] = "\n".join(message["text"] for message in messages)
    draft["lastLocalId"] = max(int(message["localId"]) for message in messages)
    draft["lastCreateTime"] = max(int(message["createTime"]) for message in messages)


class Monitor:
    def __init__(
        self,
        reader: WeixinReader,
        store: StateStore,
        backfill_hours: float,
        images_dir: Path | None = None,
        logger=log,
    ):
        self.reader = reader
        self.store = store
        self.backfill_hours = max(0.0, float(backfill_hours))
        self.images_dir = Path(images_dir) if images_dir is not None else store.path.parent / "images"
        self.log = logger

    def _attach_thumbs_locked(self, draft: dict) -> bool:
        return _attach_cached_thumbs(
            self.reader,
            self.images_dir,
            str(draft.get("conversationId", "")),
            str(draft.get("username", "")),
            draft.get("messages", []),
            self.log,
        )

    def rehydrate_thumbs(self) -> int:
        """Best effort for drafts carried over in the state file: attach cached plain thumbnails."""
        changed = 0
        with self.store.lock:
            for draft in self.store.state.get("drafts", []):
                if self._attach_thumbs_locked(draft):
                    changed += 1
            if changed:
                self.store.persist_locked()
        return changed

    def _create_draft_locked(
        self, username: str, sender_name: str, messages: list[dict]
    ) -> dict:
        state = self.store.state
        sequence = int(state.get("seq", 1))
        conversation_hash = hashlib.sha1(username.encode("utf-8")).hexdigest()[:16]
        conversation_id = f"wx_{conversation_hash}"
        draft = {
            "id": f"{conversation_id}_{sequence}",
            "conversationId": conversation_id,
            "username": username,
            "senderName": sender_name,
            "receivedAt": messages[0]["receivedAt"],
            "question": "\n".join(message["text"] for message in messages),
            "messages": messages,
            "draft": "",
            "lastLocalId": max(int(message["localId"]) for message in messages),
            "lastCreateTime": max(int(message["createTime"]) for message in messages),
        }
        self._attach_thumbs_locked(draft)
        state["seq"] = sequence + 1
        state["drafts"].append(draft)
        return draft

    def _apply_conversation(
        self,
        pool: MessagePool,
        self_id: int,
        username: str,
        session_info: dict,
        min_create_time: int,
    ) -> None:
        with self.store.lock:
            pending = next(
                (
                    draft
                    for draft in self.store.state.get("drafts", [])
                    if draft.get("username") == username
                ),
                None,
            )
            draft_last_id = int(pending.get("lastLocalId", 0)) if pending else 0
            dismissed_id = int(
                self.store.state.get("dismissed", {}).get(username, {}).get("localId", 0)
            )
        incoming, stopped_at_self = pool.trailing_inbound(username, self_id)
        replied_after_draft = (
            pending is not None
            and stopped_at_self is not None
            and stopped_at_self > draft_last_id
        )
        sender_name = self.reader.display_name(username)

        with self.store.lock:
            state = self.store.state
            draft = next(
                (
                    item
                    for item in state.get("drafts", [])
                    if item.get("username") == username
                ),
                None,
            )
            action = None
            if draft is not None and replied_after_draft:
                fresh = [
                    message
                    for message in incoming
                    if int(message["localId"]) > max(dismissed_id, draft_last_id)
                    and (stopped_at_self is None or int(message["localId"]) > stopped_at_self)
                ]
                if not fresh:
                    state["drafts"].remove(draft)
                    _set_dismissed(state, username, int(session_info.get("localId", 0)))
                    action = "resolved"
                else:
                    draft["messages"] = fresh
                    draft["draft"] = ""
                    _update_draft_from_messages(draft, sender_name)
                    self._attach_thumbs_locked(draft)
                    action = "replaced"
                self.store.persist_locked()
            elif draft is not None:
                existing_ids = {
                    int(message.get("localId", 0)) for message in draft.get("messages", [])
                }
                new_messages = [
                    message
                    for message in incoming
                    if int(message["localId"]) not in existing_ids
                    and int(message["localId"]) > dismissed_id
                    and (
                        int(message["createTime"]) >= min_create_time
                        or int(message["localId"]) > draft_last_id
                    )
                ]
                if new_messages:
                    messages = list(draft.get("messages", [])) + new_messages
                    messages.sort(key=lambda message: (message["createTime"], message["localId"]))
                    if len(messages) > MAX_MESSAGES_PER_DRAFT:
                        messages = messages[-MAX_MESSAGES_PER_DRAFT:]
                    draft["messages"] = messages
                    _update_draft_from_messages(draft, sender_name)
                    self._attach_thumbs_locked(draft)
                    action = "appended"
                    self.store.persist_locked()
                elif draft.get("senderName") != sender_name:
                    draft["senderName"] = sender_name
                    action = "renamed"
                    self.store.persist_locked()
            else:
                fresh = [
                    message
                    for message in incoming
                    if int(message["localId"]) > dismissed_id
                    and int(message["createTime"]) >= min_create_time
                ]
                if fresh:
                    self._create_draft_locked(username, sender_name, fresh)
                    action = "added"
                    self.store.persist_locked()
            if action is not None:
                names = {"added": "新增草稿", "appended": "追加消息", "replaced": "更新草稿", "resolved": "已在微信回复，自动关闭草稿", "renamed": "更新联系人"}
                self.log(f"{names[action]}：{sender_name}")

    def poll_once(self) -> dict:
        now = time.time()
        self.reader.ensure_keys()
        self.reader.refresh_contacts()
        sessions = self.reader.read_sessions()
        fresh_state = not self.store.has_sessions()
        cutoff = now - self.backfill_hours * 3600
        candidates: list[tuple[str, int]] = []
        with self.store.lock:
            state_sessions = self.store.state.get("sessions", {})
            for username, info in sessions.items():
                signature = {"ts": int(info["ts"]), "localId": int(info["localId"])}
                previous = state_sessions.get(username)
                if previous is None:
                    if not fresh_state:
                        candidates.append((username, min(signature["ts"], int(now)) - 120))
                    elif self.backfill_hours > 0 and signature["ts"] >= cutoff:
                        candidates.append((username, int(cutoff)))
                elif (
                    int(previous.get("ts", -1)) != signature["ts"]
                    or int(previous.get("localId", -1)) != signature["localId"]
                ):
                    previous_ts = int(previous.get("ts", 0))
                    candidates.append(
                        (username, previous_ts if previous_ts > 0 else int(cutoff))
                    )
        if candidates:
            pool = MessagePool(self.reader)
            try:
                self_id = pool.ensure_self_id()
                for username, min_create_time in candidates:
                    self._apply_conversation(
                        pool, self_id, username, sessions[username], min_create_time
                    )
            finally:
                pool.close()
        new_sessions = {
            username: {"ts": int(info["ts"]), "localId": int(info["localId"])}
            for username, info in sessions.items()
        }
        with self.store.lock:
            if self.store.state.get("sessions") != new_sessions:
                self.store.state["sessions"] = new_sessions
                self.store.persist_locked()
        return {"privateSessions": len(sessions), "candidates": len(candidates)}


def dump_snapshot(reader: WeixinReader, limit: int, backfill_hours: float) -> dict:
    reader.ensure_keys()
    reader.refresh_contacts(force=True)
    sessions = reader.read_sessions()
    cutoff = int(time.time() - max(0.0, backfill_hours) * 3600)
    pool = MessagePool(reader)
    try:
        self_id = pool.ensure_self_id()
        ordered = sorted(sessions.items(), key=lambda item: item[1]["ts"], reverse=True)
        if limit > 0:
            ordered = ordered[:limit]
        items = []
        for username, info in ordered:
            inbound, stopped_at_self = pool.trailing_inbound(username, self_id)
            recent_inbound = [
                message
                for message in inbound
                if backfill_hours <= 0 or int(message["createTime"]) >= cutoff
            ]
            contact = reader.contacts.get(username, {})
            items.append(
                {
                    "username": username,
                    "senderName": reader.display_name(username),
                    "alias": contact.get("alias", ""),
                    "unreadCount": info["unread"],
                    "lastMessageAt": iso_utc(info["ts"]),
                    "lastMessageType": info["lastType"],
                    "summary": info["summary"],
                    "lastMessageFromSelf": stopped_at_self is not None and not inbound,
                    "pendingInboundCount": len(recent_inbound),
                    "pendingInbound": [
                        {"receivedAt": message["receivedAt"], "text": message["text"]}
                        for message in recent_inbound
                    ],
                }
            )
    finally:
        pool.close()
    stats = {
        key: reader.extract_stats.get(key)
        for key in ("resolved", "total", "elapsedMs", "processes")
    }
    return {
        "account": {
            "name": reader.account_name,
            "dbStorage": reader.db_storage,
            "dataRoot": reader.data_root,
        },
        "readMode": "read-only process memory key extraction + in-memory SQLCipher/WAL decrypt",
        "keyExtractor": stats,
        "selfId": self_id,
        "privateSessionCount": len(sessions),
        "dumpedSessionCount": len(items),
        "sessions": items,
    }


# ---------------------------------------------------------------------------
# Local panel HTTP API (same contract as wecom/iLink listeners)
# ---------------------------------------------------------------------------


class PanelHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    # On Windows SO_REUSEADDR lets a second process bind the same port and overwrite the panel token.
    allow_reuse_address = os.name != "nt"
    request_queue_size = 64

    def __init__(
        self,
        address,
        handler,
        store: StateStore,
        token: str,
        images_dir: Path,
        sender: "WeixinUiSender | None" = None,
    ):
        super().__init__(address, handler)
        self.store = store
        self.panel_token = token
        self.images_dir = Path(images_dir)
        self.sender = sender
        self.send_lock = threading.Lock()

    def handle_error(self, request, client_address) -> None:
        exc = sys.exc_info()[1]
        if exc is None:
            return
        if _is_client_disconnect(exc):
            log_debug(f"客户端断开（{client_address}）：{type(exc).__name__}: {exc}")
            return
        exc_type = type(exc).__name__
        log(f"处理面板请求出错（{client_address}）：{exc_type}: {exc}")
        traceback.print_exc()


class PanelHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "OrcaWechatLocal/1.0"
    timeout = 60

    def log_message(self, format_string, *args):  # noqa: A002 - quiet polling access logs
        return

    def handle_one_request(self) -> None:
        try:
            super().handle_one_request()
        except Exception as exc:
            if not _is_client_disconnect(exc):
                raise
            self.close_connection = True
            log_debug(f"请求处理时客户端断开：{type(exc).__name__}: {exc}")

    def finish(self) -> None:
        try:
            super().finish()
        except Exception as exc:
            if not _is_client_disconnect(exc):
                raise
            log_debug(f"关闭连接时客户端已断开：{type(exc).__name__}: {exc}")

    def _send_json(self, status: int, body: dict) -> None:
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        try:
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
        except Exception as exc:
            if not _is_client_disconnect(exc):
                raise
            self.close_connection = True
            log_debug(f"返回响应时客户端已断开：{type(exc).__name__}: {exc}")

    def _read_json_body(self, limit: int = MAX_BODY_BYTES) -> dict | str | None:
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length or "0")
        except ValueError:
            return None
        if length < 0:
            return None
        if length > limit:
            self.close_connection = True
            return "too-large"
        if length == 0:
            return {}
        data = self.rfile.read(length)
        try:
            parsed = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return None
        return parsed if isinstance(parsed, dict) else None

    def _send_bytes(self, status: int, payload: bytes, content_type: str) -> None:
        try:
            self.send_response(status)
            self.send_header("Content-Type", content_type)
            self.send_header("Content-Length", str(len(payload)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(payload)
        except Exception as exc:
            if not _is_client_disconnect(exc):
                raise
            self.close_connection = True
            log_debug(f"返回图片时客户端已断开：{type(exc).__name__}: {exc}")

    def _token_ok(self) -> bool:
        provided = self.headers.get("X-Panel-Token")
        if not isinstance(provided, str) or not provided:
            return False
        try:
            return hmac.compare_digest(
                provided.encode("utf-8"), self.server.panel_token.encode("ascii")
            )
        except Exception:
            return False

    def do_GET(self) -> None:  # noqa: N802
        self._dispatch("GET")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def _dispatch(self, method: str) -> None:
        try:
            self._dispatch_request(method)
        except Exception as exc:
            if _is_client_disconnect(exc):
                raise
            log(f"处理面板请求异常：{type(exc).__name__}: {exc}")
            traceback.print_exc()
            try:
                self._send_json(500, {"error": "内部错误，请查看监听日志"})
            except Exception:
                pass

    def _dispatch_request(self, method: str) -> None:
        path = urllib.parse.urlsplit(self.path).path
        if not path.startswith("/api/"):
            self._send_json(404, {"error": "not found"})
            return
        if not self._token_ok():
            self._send_json(401, {"error": "unauthorized"})
            return
        if method == "GET" and path == "/api/drafts":
            self._send_json(200, self.server.store.public_payload())
            return

        match = re.fullmatch(r"/api/drafts/([^/]+)/(save|done|send)", path)
        if match and method == "POST":
            draft_id = urllib.parse.unquote(match.group(1))
            action = match.group(2)
            if not _valid_draft_id(draft_id):
                self._send_json(400, {"error": "草稿编号不合法"})
                return
            body = self._read_json_body(MAX_SEND_BODY_BYTES if action == "send" else MAX_BODY_BYTES)
            if body == "too-large":
                self._send_json(413, {"error": "发送内容过大，请减少图片数量或尺寸" if action == "send" else "请求内容过大"})
                return
            if not isinstance(body, dict):
                self._send_json(400, {"error": "请求内容不合法"})
                return
            if action == "save":
                draft_text = body.get("draft")
                if not isinstance(draft_text, str):
                    self._send_json(400, {"error": "草稿内容不合法"})
                    return
                if self.server.store.save_draft(draft_id, draft_text):
                    self._send_json(200, {"ok": True})
                else:
                    self._send_json(404, {"error": "草稿不存在或已处理"})
                return
            if action == "done":
                if self.server.store.mark_done(draft_id):
                    self._send_json(200, {"ok": True})
                else:
                    self._send_json(404, {"error": "草稿不存在或已处理"})
                return
            self._handle_send(draft_id, body)
            return

        match = re.fullmatch(r"/api/images/([^/]+)", path)
        if match and method == "GET":
            file_name = urllib.parse.unquote(match.group(1))
            if not IMAGE_NAME_RE.fullmatch(file_name):
                self._send_json(400, {"error": "图片文件名不合法"})
                return
            ext = file_name.rsplit(".", 1)[-1].lower()
            image_path = self.server.images_dir / file_name
            try:
                if not image_path.is_file():
                    raise FileNotFoundError
                payload = image_path.read_bytes()
            except OSError:
                self._send_json(404, {"error": "图片不存在"})
                return
            self._send_bytes(
                200, payload, IMAGE_CONTENT_TYPES.get(ext, "application/octet-stream")
            )
            return

        self._send_json(404, {"error": "not found"})

    def _handle_send(self, draft_id: str, body: dict) -> None:
        draft_text = body.get("draft")
        if not isinstance(draft_text, str):
            self._send_json(400, {"error": "草稿内容不合法"})
            return
        raw_urls = body.get("imageDataUrls")
        if raw_urls is None and "imageDataUrl" in body:
            raw_urls = [body.get("imageDataUrl")]
        if raw_urls is None:
            raw_urls = []
        if not isinstance(raw_urls, list):
            self._send_json(400, {"error": "图片内容不合法"})
            return
        if len(raw_urls) > MAX_SEND_IMAGES:
            self._send_json(400, {"error": f"一次最多发送 {MAX_SEND_IMAGES} 张图片"})
            return
        decoded_images: list[tuple[bytes, str]] = []
        for value in raw_urls:
            decoded = _extract_image_data_url(value)
            if decoded is None:
                self._send_json(
                    400,
                    {"error": "图片内容不合法或超过 8MB（仅支持 PNG/JPEG/GIF/WebP）"},
                )
                return
            decoded_images.append(decoded)
        if not draft_text.strip() and not decoded_images:
            self._send_json(400, {"error": "草稿内容为空，请先填写回复或添加图片"})
            return
        store = self.server.store
        sender = self.server.sender
        if sender is None:
            self._send_json(503, {"error": "发送服务未初始化"})
            return
        if not store.has_draft(draft_id):
            self._send_json(404, {"error": "草稿不存在或已处理"})
            return
        if not self.server.send_lock.acquire(blocking=False):
            self._send_json(409, {"error": "已有另一条消息正在发送，请稍后再试"})
            return
        temp_dir: Path | None = None
        try:
            store.save_draft(draft_id, draft_text)
            snapshot = store.get_draft(draft_id)
            if snapshot is None:
                self._send_json(404, {"error": "草稿不存在或已处理"})
                return
            username = str(snapshot.get("username") or "")
            if not username:
                self._send_json(409, {"error": "草稿缺少联系信息，无法定位微信会话"})
                return
            image_paths: list[Path] = []
            if decoded_images:
                temp_dir = Path(tempfile.mkdtemp(prefix="orca-wechat-send-"))
                for index, (raw, ext) in enumerate(decoded_images):
                    path = temp_dir / f"image-{index + 1}.{ext}"
                    path.write_bytes(raw)
                    image_paths.append(path)
            sender.send_parts(
                username,
                str(snapshot.get("senderName") or ""),
                draft_text,
                image_paths,
            )
            reply_text = draft_text.strip()
            if not reply_text:
                reply_text = " ".join("[图片]" for _ in image_paths)
            store.record_sent(draft_id, snapshot, reply_text)
            self._send_json(200, {"ok": True})
        except SendError as exc:
            message = str(exc)
            if exc.parts_sent:
                message += f"（已发出：{'、'.join(exc.parts_sent)}；其余内容未发送，草稿已保留）"
            self._send_json(exc.status or 409, {"error": message})
        except Exception as exc:  # never leave the panel hanging without a reason
            self.server.store.log(f"发送异常：{type(exc).__name__}: {exc}")
            self._send_json(500, {"error": f"发送失败：{type(exc).__name__}: {exc}"})
        finally:
            if temp_dir is not None:
                shutil.rmtree(temp_dir, ignore_errors=True)
            self.server.send_lock.release()


# ---------------------------------------------------------------------------
# CLI and server lifecycle
# ---------------------------------------------------------------------------


def _env_value(name: str) -> str | None:
    value = os.environ.get(name)
    return value if value not in (None, "") else None


def parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="监听本机已登录的 Windows 微信（Weixin 4.x），为 Orca 面板提供待回复私聊草稿"
    )
    parser.add_argument("--port", type=int, default=int(_env_value("ORCA_WECHAT_PANEL_PORT") or DEFAULT_PORT))
    parser.add_argument("--bot", default=_env_value("ORCA_WECHAT_BOT_NAME") or DEFAULT_BOT_NAME)
    parser.add_argument("--state-dir", default=_env_value("ORCA_WECHAT_LISTENER_DIR"))
    parser.add_argument("--data-dir", default=_env_value("ORCA_WECHAT_DATA_DIR"))
    parser.add_argument("--account", default=_env_value("ORCA_WECHAT_ACCOUNT"))
    parser.add_argument("--poll-ms", type=int, default=int(_env_value("ORCA_WECHAT_POLL_MS") or DEFAULT_POLL_MS))
    parser.add_argument(
        "--backfill-hours",
        type=float,
        default=float(_env_value("ORCA_WECHAT_BACKFILL_HOURS") or DEFAULT_BACKFILL_HOURS),
    )
    parser.add_argument("--dump", action="store_true", help="只读诊断：打印当前私聊会话和待回复消息后退出")
    parser.add_argument("--dump-limit", type=int, default=30)
    return parser.parse_args(argv)


def run_poll_loop(
    monitor: Monitor,
    store: StateStore,
    stop: threading.Event,
    poll_interval: float,
) -> None:
    last_error_key: str | None = None
    first_success = False
    while not stop.is_set():
        wait = poll_interval
        try:
            result = monitor.poll_once()
            if not first_success:
                first_success = True
                log(
                    f"初始同步完成：{result['privateSessions']} 个私聊会话，"
                    f"{store.draft_count()} 条待回复草稿"
                )
            elif result["candidates"]:
                log(
                    f"同步完成：检查 {result['candidates']} 个有变化的会话，"
                    f"当前 {store.draft_count()} 条待回复草稿"
                )
            last_error_key = None
        except Exception as exc:  # keep serving last known drafts while WeChat is unavailable
            key = f"{type(exc).__name__}:{exc}"
            if key != last_error_key:
                log(f"读取本地微信失败：{exc}")
            last_error_key = key
            wait = max(3.0, poll_interval * 2)
        stop.wait(wait)


def main(argv: list[str] | None = None) -> int:
    _install_thread_excepthook()
    args = parse_args(argv if argv is not None else sys.argv[1:])
    if os.name != "nt":
        log("本地微信监听只支持 Windows")
        return 1
    try:
        reader = WeixinReader(data_root=args.data_dir, account_override=args.account)
    except ListenerError as exc:
        log(str(exc))
        return 1

    if args.dump:
        try:
            snapshot = dump_snapshot(reader, max(0, args.dump_limit), args.backfill_hours)
        except ListenerError as exc:
            log(str(exc))
            return 1
        print(json.dumps(snapshot, ensure_ascii=False, indent=2))
        return 0

    state_dir = (
        Path(args.state_dir).expanduser()
        if args.state_dir
        else Path.home() / ".orca" / "bots" / args.bot / LISTENER_DIR_NAME
    )
    state_dir.mkdir(parents=True, exist_ok=True)
    images_dir = state_dir / "images"
    images_dir.mkdir(parents=True, exist_ok=True)
    store = StateStore(state_dir / STATE_FILE_NAME)
    monitor = Monitor(reader, store, args.backfill_hours, images_dir)
    sender = WeixinUiSender(reader)
    token = secrets.token_hex(32)
    try:
        server = PanelHTTPServer(
            ("127.0.0.1", args.port), PanelHandler, store, token, images_dir, sender
        )
    except OSError as exc:
        log(
            f"无法监听 127.0.0.1:{args.port}：{exc}。"
            "如果 47823 上的旧监听（如 iLink）还在运行，请先停掉它再启动本地微信监听"
        )
        return 1

    token_path = state_dir / TOKEN_FILE_NAME
    try:
        token_path.write_text(token + "\n", encoding="ascii")
        try:
            os.chmod(token_path, 0o600)
        except OSError:
            pass
    except OSError as exc:
        server.server_close()
        log(f"写入口令文件失败：{exc}")
        return 1

    log(f"微信账号：{reader.account_name}（{reader.db_storage}）")
    log(f"本地微信面板监听已启动：http://127.0.0.1:{args.port}")
    log(f"面板口令文件：{token_path}")
    log("发送功能已启用：通过微信窗口界面自动化发送，仅在能核对当前会话联系人时才会发送")
    try:
        rehydrated = monitor.rehydrate_thumbs()
        if rehydrated:
            log(f"已为 {rehydrated} 条历史草稿补充缓存缩略图")
    except Exception as exc:
        log(f"补充历史草稿缩略图失败：{exc}")

    stop = threading.Event()

    def handle_signal(_signum, _frame):
        stop.set()

    for signal_name in ("SIGINT", "SIGTERM"):
        try:
            signal.signal(getattr(signal, signal_name), handle_signal)
        except (AttributeError, ValueError, OSError):
            pass

    def serve_http():
        try:
            server.serve_forever(poll_interval=0.2)
        except Exception as exc:
            log(f"HTTP 服务异常退出：{type(exc).__name__}: {exc}")
            traceback.print_exc()
            stop.set()

    server_thread = threading.Thread(target=serve_http, name="wechat-panel-http", daemon=True)
    server_thread.start()
    return_code = 0
    try:
        run_poll_loop(monitor, store, stop, max(0.5, args.poll_ms / 1000.0))
    except KeyboardInterrupt:
        stop.set()
    except BaseException as exc:
        log(f"轮询主循环异常退出：{type(exc).__name__}: {exc}")
        traceback.print_exc()
        return_code = 1
        # Keep serving the last known drafts until an explicit stop or a fatal HTTP failure.
        while not stop.is_set() and server_thread.is_alive():
            stop.wait(1.0)
    finally:
        try:
            server.shutdown()
        except Exception:
            pass
        server.server_close()
        try:
            with store.lock:
                store.persist_locked()
        except Exception as exc:
            log(f"退出前保存状态失败：{exc}")
    if not server_thread.is_alive():
        log("HTTP 服务已停止，监听进程退出")
        return_code = 1
    return return_code


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except SystemExit:
        raise
    except BaseException as exc:
        log(f"监听进程异常退出：{type(exc).__name__}: {exc}")
        traceback.print_exc()
        raise SystemExit(1)
