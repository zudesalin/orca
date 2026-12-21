#!/usr/bin/env python3
"""Local WeChat (Windows Weixin 4.x) listener for Orca's bot right-sidebar panel.

Monitors the already logged-in WeChat desktop client by reading its local SQLCipher databases:
- The database keys are read from Weixin.exe process memory (WCDB Config.Cipher, read-only
  ReadProcessMemory; no DLL injection, no process memory writes, no admin required).
- session/contact/message databases and their WAL files are decrypted in memory
  (sqlite3.Connection.deserialize), so no plaintext database is written to disk.
- Unanswered private-chat messages become pending drafts served on the existing panel HTTP
  contract (127.0.0.1:47823 + X-Panel-Token), so Orca's read side stays unchanged.

Sending replies back into WeChat is intentionally disabled here: the hidden Qt tray window does
not expose an accessibility tree on Weixin 4.2, and enabling one requires showing/focusing the
window and patching a version-specific process-memory gate. Use the panel's Copy button and paste
into WeChat manually. See README.md for limitations and tradeoffs.

Requirements: Windows 10/11, Python 3.11+, `cryptography`, `zstandard` (optional but needed to
decode compressed message bodies).
"""

from __future__ import annotations

import argparse
import ctypes
import glob
import hashlib
import hmac
import html
import json
import os
import re
import secrets
import signal
import sqlite3
import struct
import subprocess
import sys
import threading
import time
import urllib.parse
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
MAX_MESSAGES_PER_DRAFT = 20
MAX_TAIL_ROWS = 200
MAX_BODY_BYTES = 1024 * 1024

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


def format_message(local_type: int, raw_text: str) -> str | None:
    if local_type == 1:
        text = (raw_text or "").strip()
        return text or "[文本消息]"
    if local_type == 3:
        return "[图片]"
    if local_type == 34:
        return "[语音]"
    if local_type == 42:
        return "[名片]"
    if local_type == 43 or local_type == 62:
        return "[视频]"
    if local_type == 47:
        return "[表情]"
    if local_type == 48:
        return "[位置]"
    if local_type == 49:
        match = APPMSG_TITLE_RE.search(raw_text or "")
        title = html.unescape(match.group(1)).strip() if match else ""
        return f"[链接/文件] {title}" if title else "[链接/文件]"
    if local_type == 50:
        return "[语音通话]"
    if local_type in (10000, 10002):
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

    def public_payload(self) -> dict:
        with self.lock:
            state = self.state
            pending = []
            for draft in state.get("drafts", []):
                messages = [
                    {"receivedAt": str(message.get("receivedAt", "")), "text": str(message.get("text", ""))}
                    for message in draft.get("messages", [])
                    if isinstance(message, dict)
                ]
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
                if not isinstance(reply, dict) or not isinstance(reply.get("id"), str):
                    continue
                sent_replies.append(reply)
            return {
                "drafts": [item[1] for item in pending],
                "sentReplies": sent_replies,
                "isSendToWecomEnabled": False,
            }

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
        logger=log,
    ):
        self.reader = reader
        self.store = store
        self.backfill_hours = max(0.0, float(backfill_hours))
        self.log = logger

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

    def __init__(self, address, handler, store: StateStore, token: str):
        super().__init__(address, handler)
        self.store = store
        self.panel_token = token


class PanelHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    server_version = "OrcaWechatLocal/1.0"

    def log_message(self, format_string, *args):  # noqa: A002 - quiet polling access logs
        return

    def _send_json(self, status: int, body: dict) -> None:
        payload = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        try:
            self.wfile.write(payload)
        except (BrokenPipeError, ConnectionResetError):
            pass

    def _read_json_body(self) -> dict | None:
        raw_length = self.headers.get("Content-Length")
        try:
            length = int(raw_length or "0")
        except ValueError:
            return None
        if length < 0 or length > MAX_BODY_BYTES:
            return None
        if length == 0:
            return {}
        data = self.rfile.read(length)
        try:
            parsed = json.loads(data.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return None
        return parsed if isinstance(parsed, dict) else None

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
            body = self._read_json_body()
            if body is None:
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
            if not self.server.store.has_draft(draft_id):
                self._send_json(404, {"error": "草稿不存在或已处理"})
                return
            self._send_json(
                501,
                {
                    "error": "本地微信监听只读接入，未开通自动发送；请点击“复制”后到微信里粘贴发送",
                },
            )
            return

        match = re.fullmatch(r"/api/images/([^/]+)", path)
        if match and method == "GET":
            file_name = urllib.parse.unquote(match.group(1))
            if not IMAGE_NAME_RE.fullmatch(file_name):
                self._send_json(400, {"error": "图片文件名不合法"})
                return
            self._send_json(404, {"error": "图片不存在"})
            return

        self._send_json(404, {"error": "not found"})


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
    store = StateStore(state_dir / STATE_FILE_NAME)
    monitor = Monitor(reader, store, args.backfill_hours)
    token = secrets.token_hex(32)
    try:
        server = PanelHTTPServer(("127.0.0.1", args.port), PanelHandler, store, token)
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

    stop = threading.Event()

    def handle_signal(_signum, _frame):
        stop.set()

    for signal_name in ("SIGINT", "SIGTERM"):
        try:
            signal.signal(getattr(signal, signal_name), handle_signal)
        except (AttributeError, ValueError, OSError):
            pass

    server_thread = threading.Thread(
        target=server.serve_forever, kwargs={"poll_interval": 0.2}, daemon=True
    )
    server_thread.start()
    try:
        run_poll_loop(monitor, store, stop, max(0.5, args.poll_ms / 1000.0))
    except KeyboardInterrupt:
        stop.set()
    finally:
        server.shutdown()
        server.server_close()
        with store.lock:
            store.persist_locked()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
