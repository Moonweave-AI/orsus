/**
 * Embedded Python 3 worker source for Orsus's zero-invasion Windows NTQQ (`qqauto`) live bridge over
 * newline-delimited UTF-8 JSON-RPC on stdin/stdout.
 *
 * Reads SQLCipher 4 database keys strictly read-only from the running `QQ.exe` process via
 * `ReadProcessMemory` (`PROCESS_QUERY_INFORMATION | PROCESS_VM_READ`), caches verified keys encrypted
 * under Windows DPAPI, decrypts base pages plus committed `-wal` frames on demand, and watches
 * `nt_msg.db` / `nt_msg.db-wal` for real-time incoming messages without modifying any QQ installation
 * or database file.
 * @module @moonweaveai/orsus-experimental-integration-apps/qqauto-worker-source
 */

/** Complete UTF-8 Python source of Orsus's Windows NTQQ (`qqauto`) JSON-RPC daemon worker. */
export const QQAUTO_WORKER_PY = String.raw`# -*- coding: utf-8 -*-
"""Orsus dedicated Windows NTQQ (qqauto) read-only live bridge worker."""

from __future__ import annotations

import argparse
import base64
import ctypes
import ctypes.wintypes as wt
import glob
import hashlib
import hmac
import html
import json
import os
import re
import site
import sqlite3
import struct
import sys
import threading
import time
import traceback
import urllib.request
import xml.etree.ElementTree as ET
from datetime import datetime, timezone
from typing import Any, Callable, Dict, List, Optional, Tuple

# 1. Isolate protocol stdout BEFORE importing any third-party package.
_PROTO_FD = os.dup(1)
_PROTO_OUT = os.fdopen(_PROTO_FD, "w", encoding="utf-8", buffering=1)
os.dup2(2, 1)
if hasattr(sys.stderr, "reconfigure"):
    try:
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
sys.stdout = sys.stderr

_PROTO_LOCK = threading.Lock()


def _emit(payload: Dict[str, Any]) -> None:
    line = json.dumps(payload, ensure_ascii=False, separators=(",", ":"))
    with _PROTO_LOCK:
        _PROTO_OUT.write(line + "\n")
        _PROTO_OUT.flush()


def _bootstrap_packages(pkg_dir: Optional[str]) -> None:
    if not pkg_dir or not os.path.isdir(pkg_dir):
        return
    site.addsitedir(pkg_dir)
    sys32_dir = os.path.join(pkg_dir, "pywin32_system32")
    if os.path.isdir(sys32_dir):
        if hasattr(os, "add_dll_directory"):
            try:
                os.add_dll_directory(sys32_dir)
            except OSError:
                pass
        os.environ["PATH"] = sys32_dir + os.pathsep + os.environ.get("PATH", "")
    for sub in ("win32", os.path.join("win32", "lib"), "Pythonwin"):
        sub_path = os.path.join(pkg_dir, sub)
        if os.path.isdir(sub_path) and sub_path not in sys.path:
            sys.path.insert(0, sub_path)
    if pkg_dir not in sys.path:
        sys.path.insert(0, pkg_dir)


def _iso_utc(ts: Any) -> str:
    try:
        val = float(ts)
        if val <= 0:
            return ""
        if val > 10_000_000_000:
            val /= 1000.0
        return datetime.fromtimestamp(val, tz=timezone.utc).isoformat().replace("+00:00", "Z")
    except Exception:
        return ""


def _safe_str(val: Any) -> str:
    if val is None:
        return ""
    if isinstance(val, bytes):
        return val.decode("utf-8", errors="replace")
    return str(val)


def _looks_like_hex_hash(name: str) -> bool:
    stem = os.path.splitext(name)[0].strip("{}")
    return len(stem) >= 24 and all(c in "0123456789abcdefABCDEF-_" for c in stem)


def _format_bytes(size: Any) -> str:
    try:
        n = int(size)
    except Exception:
        return ""
    if n <= 0:
        return ""
    if n < 1024:
        return f"{n} B"
    if n < 1024 * 1024:
        return f"{n / 1024.0:.1f} KB"
    if n < 1024 * 1024 * 1024:
        return f"{n / (1024.0 * 1024.0):.1f} MB"
    return f"{n / (1024.0 * 1024.0 * 1024.0):.2f} GB"


def _clean_ntqq_path(raw: str) -> str:
    p = (raw or "").strip()
    if not p:
        return ""
    if p.startswith("::NTOSFull::"):
        p = p[len("::NTOSFull::"):]
    if p.startswith("file:///"):
        p = p[len("file:///"):]
    return os.path.normpath(p) if p else ""


def _b64_decode_utf8(raw: str) -> str:
    s = (raw or "").strip()
    if not s:
        return ""
    try:
        padded = s + ("=" * ((4 - len(s) % 4) % 4))
        dec = base64.b64decode(padded, validate=True).decode("utf-8")
        if dec.strip():
            return dec.strip()
    except Exception:
        pass
    return s


_QQ_FACE_NAMES: Dict[int, str] = {
    0: "惊讶", 1: "撇嘴", 2: "色", 3: "发呆", 4: "得意", 5: "流泪", 6: "害羞", 7: "闭嘴",
    8: "睡", 9: "大哭", 10: "尴尬", 11: "发怒", 12: "调皮", 13: "呲牙", 14: "微笑", 15: "难过",
    16: "酷", 18: "抓狂", 19: "吐", 20: "偷笑", 21: "可爱", 22: "白眼", 23: "傲慢", 24: "饥饿",
    25: "困", 26: "惊恐", 27: "流汗", 28: "憨笑", 29: "悠闲", 30: "奋斗", 31: "咒骂", 32: "疑问",
    33: "嘘", 34: "晕", 35: "折磨", 36: "衰", 37: "骷髅", 38: "敲打", 39: "再见", 41: "发抖",
    42: "爱情", 43: "跳跳", 46: "猪头", 49: "拥抱", 53: "蛋糕", 54: "闪电", 55: "炸弹", 56: "刀",
    59: "便便", 60: "咖啡", 61: "饭", 63: "玫瑰", 64: "凋谢", 66: "爱心", 67: "心碎", 69: "礼物",
    74: "太阳", 75: "月亮", 76: "赞", 77: "踩", 78: "握手", 79: "胜利", 85: "飞吻", 86: "怄火",
    89: "西瓜", 96: "冷汗", 97: "擦汗", 98: "抠鼻", 99: "鼓掌", 100: "糗大了", 101: "坏笑",
    102: "左哼哼", 103: "右哼哼", 104: "哈欠", 105: "鄙视", 106: "委屈", 107: "快哭了", 108: "阴险",
    109: "亲亲", 110: "吓", 111: "可怜", 112: "菜刀", 114: "篮球", 116: "示爱", 118: "抱拳",
    119: "勾引", 120: "拳头", 121: "差劲", 122: "爱你", 123: "NO", 124: "OK", 125: "转圈",
    129: "挥手", 137: "鞭炮", 144: "喝彩", 146: "爆筋", 147: "棒棒糖", 171: "茶", 172: "眨眼睛",
    173: "泪奔", 174: "无奈", 175: "卖萌", 176: "小纠结", 177: "喷血", 178: "斜眼笑", 179: "doge",
    180: "惊喜", 181: "骚扰", 182: "笑哭", 183: "我最美", 185: "羊驼", 187: "幽灵", 188: "蛋",
    212: "托腮", 262: "脑阔疼", 263: "沧桑", 264: "捂脸", 265: "辣眼睛", 266: "哦哟", 267: "头秃",
    268: "问号脸", 269: "暗中观察", 270: "emm", 271: "吃瓜", 272: "呵呵哒", 273: "我酸了",
    274: "太南了", 276: "辣椒酱", 277: "汪汪", 278: "汗", 281: "无眼笑", 282: "敬礼", 283: "狂笑",
    284: "面无表情", 285: "摸鱼", 286: "魔鬼笑", 287: "哦", 289: "睁眼", 293: "摸锦鲤", 294: "期待",
    295: "拿到红包", 297: "拜谢", 298: "元宝", 299: "牛啊", 300: "胖三斤", 302: "滑雪", 303: "右亲亲",
    305: "右车头", 306: "牛气冲天", 307: "喵喵", 311: "打call", 312: "变形", 314: "仔细分析",
    317: "菜汪", 318: "崇拜", 319: "比心", 320: "庆祝", 323: "嫌弃", 324: "吃糖", 325: "惊吓",
    326: "生气", 332: "举牌牌", 333: "烟花", 334: "虎虎生威", 336: "豹富", 337: "花朵脸",
    338: "我想开了", 339: "舔屏", 341: "打招呼", 342: "酸Q", 343: "我方了", 344: "大怨种",
    345: "红包多多", 346: "你真棒棒", 347: "大展宏兔", 349: "坚强", 350: "贴贴", 351: "敲敲",
    352: "咦", 353: "拜托", 354: "尊重", 355: "耶", 356: "666", 357: "裂开", 392: "龙年快乐",
    393: "中", 394: "大笑", 395: "略略略", 415: "开心", 416: "笑嘻嘻", 417: "震惊", 419: "思考",
    420: "哇塞", 421: "委屈巴巴", 424: "续火花", 425: "点赞", 426: "收到", 427: "冲鸭", 429: "干杯",
    430: "加油", 431: "晚安", 457: "睡",
}


class _QqMediaIndex:
    """Fast local index of NTQQ nt_data/{Pic,Emoji,Video,Ptt,File} and FileRecv files."""

    def __init__(self, nt_db_dir: str) -> None:
        self.nt_data_dir = os.path.normpath(os.path.join(nt_db_dir, "..", "nt_data"))
        self.uin_root = os.path.normpath(os.path.join(nt_db_dir, "..", ".."))
        self._lock = threading.Lock()
        self._last_scan = 0.0
        self._by_md5: Dict[str, List[str]] = {}
        self._by_name: Dict[str, List[str]] = {}

    def _ensure_fresh(self) -> None:
        now = time.monotonic()
        if now - self._last_scan < 5.0 and (self._by_md5 or self._by_name):
            return
        with self._lock:
            now = time.monotonic()
            if now - self._last_scan < 5.0 and (self._by_md5 or self._by_name):
                return
            by_md5: Dict[str, List[str]] = {}
            by_name: Dict[str, List[str]] = {}
            roots = [
                os.path.join(self.nt_data_dir, "Pic"),
                os.path.join(self.nt_data_dir, "Emoji"),
                os.path.join(self.nt_data_dir, "Video"),
                os.path.join(self.nt_data_dir, "Ptt"),
                os.path.join(self.nt_data_dir, "File"),
                os.path.join(self.uin_root, "FileRecv"),
            ]
            md5_re = re.compile(r"([0-9a-f]{32})", re.I)
            count = 0
            for base in roots:
                if not os.path.isdir(base):
                    continue
                for r, dirs, files in os.walk(base):
                    # Skip huge built-in emoji asset system folder during general media walk.
                    if "BaseEmojiSyastems" in dirs:
                        dirs.remove("BaseEmojiSyastems")
                    for fn in files:
                        count += 1
                        if count > 40_000:
                            break
                        full = os.path.join(r, fn)
                        low_fn = fn.lower()
                        by_name.setdefault(low_fn, []).append(full)
                        m = md5_re.search(low_fn)
                        if m:
                            by_md5.setdefault(m.group(1), []).append(full)
                    if count > 40_000:
                        break
            self._by_md5 = by_md5
            self._by_name = by_name
            self._last_scan = time.monotonic()

    def find_by_md5(self, md5_hex: str, kind: str = "image") -> Tuple[Optional[str], Optional[str]]:
        if not md5_hex:
            return None, None
        self._ensure_fresh()
        cands = [p for p in self._by_md5.get(md5_hex.lower(), []) if os.path.isfile(p)]
        if not cands:
            return None, None
        thumb = next((p for p in cands if "\\thumb\\" in p.lower() or p.lower().endswith("_0.png")), None)
        if kind == "video":
            vid = next((p for p in cands if p.lower().endswith((".mp4", ".mov", ".mkv", ".avi"))), None)
            return (vid or thumb or cands[0]), thumb
        ori = next((p for p in cands if "\\ori\\" in p.lower()), None)
        non_thumb = next((p for p in cands if "\\thumb\\" not in p.lower()), None)
        return (ori or non_thumb or cands[0]), thumb

    def find_by_name(self, filename: str) -> Optional[str]:
        if not filename:
            return None
        self._ensure_fresh()
        cands = [p for p in self._by_name.get(os.path.basename(filename).lower(), []) if os.path.isfile(p)]
        if not cands:
            return None
        # Prefer FileRecv and Ori over Thumb
        for p in cands:
            lp = p.lower()
            if "\\filerecv\\" in lp or "\\ori\\" in lp:
                return p
        return cands[0]

    def face_png(self, fid: int) -> Optional[str]:
        p = os.path.join(
            self.nt_data_dir,
            "Emoji",
            "BaseEmojiSyastems",
            "EmojiSystermResource",
            str(fid),
            "png",
            f"{fid}.png",
        )
        return p if os.path.isfile(p) else None


# ---------------------------------------------------------------------------
# Windows Win32 Toolhelp + ReadProcessMemory (read-only) helpers
# ---------------------------------------------------------------------------

_TH32CS_SNAPPROCESS = 0x00000002
_TH32CS_SNAPMODULE = 0x00000008
_TH32CS_SNAPMODULE32 = 0x00000010
_PROCESS_QUERY_VM_READ = 0x0410
_MEM_COMMIT = 0x1000
_MEM_PRIVATE = 0x20000
_PAGE_GUARD = 0x100
_READABLE_PROTECTS = (0x02, 0x04, 0x08)
_CODEC_CTX_SIG = struct.pack("<iiiiiii", 4000, 2, 16, 32, 16, 16, 4096)


class _PROCESSENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wt.DWORD),
        ("cntUsage", wt.DWORD),
        ("th32ProcessID", wt.DWORD),
        ("th32DefaultHeapID", ctypes.c_size_t),
        ("th32ModuleID", wt.DWORD),
        ("cntThreads", wt.DWORD),
        ("th32ParentProcessID", wt.DWORD),
        ("pcPriClassBase", wt.LONG),
        ("dwFlags", wt.DWORD),
        ("szExeFile", wt.WCHAR * 260),
    ]


class _MODULEENTRY32W(ctypes.Structure):
    _fields_ = [
        ("dwSize", wt.DWORD),
        ("th32ModuleID", wt.DWORD),
        ("th32ProcessID", wt.DWORD),
        ("GlblcntUsage", wt.DWORD),
        ("ProccntUsage", wt.DWORD),
        ("modBaseAddr", ctypes.c_void_p),
        ("modBaseSize", wt.DWORD),
        ("hModule", wt.HMODULE),
        ("szModule", wt.WCHAR * 256),
        ("szExePath", wt.WCHAR * 260),
    ]


class _MEMORY_BASIC_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BaseAddress", ctypes.c_void_p),
        ("AllocationBase", ctypes.c_void_p),
        ("AllocationProtect", wt.DWORD),
        ("PartitionId", wt.WORD),
        ("_pad", wt.WORD),
        ("RegionSize", ctypes.c_size_t),
        ("State", wt.DWORD),
        ("Protect", wt.DWORD),
        ("Type", wt.DWORD),
    ]


_K32 = None


def _kernel32():
    global _K32
    if _K32 is None:
        k32 = ctypes.WinDLL("kernel32", use_last_error=True)
        k32.CreateToolhelp32Snapshot.restype = wt.HANDLE
        k32.CreateToolhelp32Snapshot.argtypes = [wt.DWORD, wt.DWORD]
        k32.Process32FirstW.restype = wt.BOOL
        k32.Process32FirstW.argtypes = [wt.HANDLE, ctypes.POINTER(_PROCESSENTRY32W)]
        k32.Process32NextW.restype = wt.BOOL
        k32.Process32NextW.argtypes = [wt.HANDLE, ctypes.POINTER(_PROCESSENTRY32W)]
        k32.Module32FirstW.restype = wt.BOOL
        k32.Module32FirstW.argtypes = [wt.HANDLE, ctypes.POINTER(_MODULEENTRY32W)]
        k32.Module32NextW.restype = wt.BOOL
        k32.Module32NextW.argtypes = [wt.HANDLE, ctypes.POINTER(_MODULEENTRY32W)]
        k32.CloseHandle.restype = wt.BOOL
        k32.CloseHandle.argtypes = [wt.HANDLE]
        k32.OpenProcess.restype = wt.HANDLE
        k32.OpenProcess.argtypes = [wt.DWORD, wt.BOOL, wt.DWORD]
        k32.VirtualQueryEx.restype = ctypes.c_size_t
        k32.VirtualQueryEx.argtypes = [
            wt.HANDLE,
            ctypes.c_void_p,
            ctypes.POINTER(_MEMORY_BASIC_INFORMATION),
            ctypes.c_size_t,
        ]
        k32.ReadProcessMemory.restype = wt.BOOL
        k32.ReadProcessMemory.argtypes = [
            wt.HANDLE,
            ctypes.c_void_p,
            ctypes.c_void_p,
            ctypes.c_size_t,
            ctypes.POINTER(ctypes.c_size_t),
        ]
        _K32 = k32
    return _K32


def _find_qq_pids() -> Tuple[List[int], List[int]]:
    """Return (wrapper_pids, all_qq_pids) for running QQ.exe processes."""
    if sys.platform != "win32":
        return [], []
    k32 = _kernel32()
    invalid = wt.HANDLE(-1).value
    snap = k32.CreateToolhelp32Snapshot(_TH32CS_SNAPPROCESS, 0)
    if not snap or snap == invalid:
        return [], []
    all_pids: List[int] = []
    try:
        pe = _PROCESSENTRY32W()
        pe.dwSize = ctypes.sizeof(pe)
        if k32.Process32FirstW(snap, ctypes.byref(pe)):
            while True:
                if pe.szExeFile.lower() == "qq.exe":
                    all_pids.append(int(pe.th32ProcessID))
                if not k32.Process32NextW(snap, ctypes.byref(pe)):
                    break
    finally:
        k32.CloseHandle(snap)

    wrapper_pids: List[int] = []
    for pid in all_pids:
        msnap = k32.CreateToolhelp32Snapshot(_TH32CS_SNAPMODULE | _TH32CS_SNAPMODULE32, pid)
        if not msnap or msnap == invalid:
            continue
        try:
            me = _MODULEENTRY32W()
            me.dwSize = ctypes.sizeof(me)
            if k32.Module32FirstW(msnap, ctypes.byref(me)):
                while True:
                    if me.szModule.lower() == "wrapper.node":
                        wrapper_pids.append(pid)
                        break
                    if not k32.Module32NextW(msnap, ctypes.byref(me)):
                        break
        finally:
            k32.CloseHandle(msnap)
    return wrapper_pids, all_pids


# ---------------------------------------------------------------------------
# NTQQ data root & account discovery
# ---------------------------------------------------------------------------

def _discover_qq_roots() -> List[str]:
    roots: List[str] = []
    seen = set()

    def add_root(candidate: Optional[str]) -> None:
        if not candidate:
            return
        expanded = os.path.expandvars(os.path.expanduser(candidate.strip().strip('"')))
        if not expanded:
            return
        for path in (expanded, os.path.join(expanded, "Tencent Files")):
            norm = os.path.normpath(path)
            key = norm.lower()
            if key not in seen and os.path.isdir(norm):
                seen.add(key)
                roots.append(norm)

    userprofile = os.environ.get("USERPROFILE") or os.path.expanduser("~")
    add_root(os.path.join(userprofile, "Documents", "Tencent Files"))

    if sys.platform == "win32":
        try:
            import winreg  # type: ignore

            for reg_path in (
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\Shell Folders",
                r"Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders",
            ):
                try:
                    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, reg_path) as key:
                        personal, _ = winreg.QueryValueEx(key, "Personal")
                        if isinstance(personal, str):
                            add_root(os.path.join(personal, "Tencent Files"))
                except OSError:
                    pass

            try:
                with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Tencent\QQNT") as key:
                    for idx in range(64):
                        try:
                            _, val, _ = winreg.EnumValue(key, idx)
                        except OSError:
                            break
                        if isinstance(val, str) and (":" in val or "\\" in val or "/" in val):
                            add_root(val)
            except OSError:
                pass
        except Exception:
            pass

    appdata = os.environ.get("APPDATA")
    if appdata:
        qq_cfg_dir = os.path.join(appdata, "Tencent", "QQ")
        if os.path.isdir(qq_cfg_dir):
            for cfg_name in ("global\\config.json", "global\\nt_data\\config.json", "config.json"):
                cfg_path = os.path.join(qq_cfg_dir, cfg_name)
                if not os.path.isfile(cfg_path):
                    continue
                try:
                    with open(cfg_path, "r", encoding="utf-8", errors="ignore") as fp:
                        raw = fp.read(262144)
                    for m in re.findall(r"[A-Za-z]:[\\/][^\"'\r\n]{2,200}Tencent Files", raw):
                        add_root(m.replace("\\\\", "\\"))
                except OSError:
                    pass
    return roots


def _discover_nt_accounts() -> List[Tuple[str, str, int]]:
    """Return list of (uin, nt_db_dir, freshness_mtime_ns) sorted newest first."""
    found: Dict[str, Tuple[str, int]] = {}
    for root in _discover_qq_roots():
        try:
            entries = os.listdir(root)
        except OSError:
            continue
        for entry in entries:
            if not (entry.isdigit() and len(entry) >= 5):
                continue
            nt_db = os.path.join(root, entry, "nt_qq", "nt_db")
            msg_db = os.path.join(nt_db, "nt_msg.db")
            prof_db = os.path.join(nt_db, "profile_info.db")
            if not (os.path.isfile(msg_db) and os.path.isfile(prof_db)):
                continue
            fresh = 0
            for probe in (msg_db + "-wal", msg_db, prof_db + "-wal", prof_db):
                try:
                    st = os.stat(probe)
                    if st.st_mtime_ns > fresh:
                        fresh = st.st_mtime_ns
                except OSError:
                    pass
            prev = found.get(entry)
            if prev is None or fresh > prev[1]:
                found[entry] = (nt_db, fresh)
    out = [(uin, pair[0], pair[1]) for uin, pair in found.items()]
    out.sort(key=lambda item: (-item[2], item[0]))
    return out


# ---------------------------------------------------------------------------
# SQLCipher 4 verification, DPAPI key cache, and WAL-overlay decryption
# ---------------------------------------------------------------------------

def _read_db_header_and_p1(db_path: str) -> Optional[Tuple[str, bytes]]:
    try:
        sz = os.path.getsize(db_path)
        if sz < 5120 or (sz - 1024) % 4096 != 0:
            return None
        with open(db_path, "rb") as fp:
            hdr = fp.read(5120)
        if len(hdr) < 5120 or b"QQ_NT DB" not in hdr[:1024]:
            return None
        p1 = hdr[1024:5120]
        return p1[:16].hex(), p1
    except OSError:
        return None


def _verify_page1_hmac(p1: bytes, hmac_key: bytes, reserve_sz: int, hmac_sz: int) -> bool:
    alg = {20: hashlib.sha1, 32: hashlib.sha256, 64: hashlib.sha512}.get(hmac_sz)
    if alg is None or reserve_sz not in (48, 64, 80):
        return False
    mac_off = 4096 - reserve_sz + 16
    if mac_off <= 16 or mac_off + hmac_sz > 4096:
        return False
    calc = hmac.new(hmac_key, p1[16:mac_off] + struct.pack("<I", 1), alg).digest()
    return hmac.compare_digest(calc, p1[mac_off : mac_off + hmac_sz])


def _dpapi_load_keys(cache_path: str) -> Dict[str, Dict[str, Any]]:
    if not os.path.isfile(cache_path):
        return {}
    try:
        import win32crypt  # type: ignore

        with open(cache_path, "rb") as fp:
            blob = fp.read()
        if not blob:
            return {}
        _, plain = win32crypt.CryptUnprotectData(blob, None, None, None, 0)
        parsed = json.loads(plain.decode("utf-8"))
        return parsed if isinstance(parsed, dict) else {}
    except Exception:
        return {}


def _dpapi_save_keys(cache_path: str, data: Dict[str, Dict[str, Any]]) -> None:
    try:
        import win32crypt  # type: ignore

        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        raw = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        protected = win32crypt.CryptProtectData(raw, "orsus-qqauto-keys", None, None, None, 0)
        tmp = f"{cache_path}.{os.getpid()}.{threading.get_ident()}.tmp"
        with open(tmp, "wb") as fp:
            fp.write(protected)
        os.replace(tmp, cache_path)
    except Exception as exc:
        print(f"[orsus-qqauto] DPAPI cache save note: {exc}", file=sys.stderr)


def _scan_qq_memory_for_salts(
    wanted_salts: Dict[str, bytes],
) -> Dict[str, Dict[str, Any]]:
    """Read-only scan of QQ.exe codec_ctx structures to extract verified SQLCipher keys."""
    if not wanted_salts or sys.platform != "win32":
        return {}
    wrapper_pids, all_pids = _find_qq_pids()
    if not all_pids:
        return {}
    scan_order = wrapper_pids + [p for p in all_pids if p not in wrapper_pids]
    k32 = _kernel32()
    extracted: Dict[str, Dict[str, Any]] = {}

    for pid in scan_order:
        handle = k32.OpenProcess(_PROCESS_QUERY_VM_READ, False, pid)
        if not handle:
            continue
        try:
            def rpm(addr: int, size: int) -> Optional[bytes]:
                if not addr or addr < 0x10000 or addr > 0x7FFFFFFFFFFF or size <= 0:
                    return None
                buf = ctypes.create_string_buffer(size)
                rd = ctypes.c_size_t(0)
                if not k32.ReadProcessMemory(handle, ctypes.c_void_p(addr), buf, size, ctypes.byref(rd)):
                    return None
                return buf.raw[: rd.value]

            addr = 0
            mbi = _MEMORY_BASIC_INFORMATION()
            while addr < 0x7FFFFFFFFFFF:
                if not k32.VirtualQueryEx(handle, ctypes.c_void_p(addr), ctypes.byref(mbi), ctypes.sizeof(mbi)):
                    break
                base = mbi.BaseAddress or 0
                rsize = mbi.RegionSize or 0
                if rsize == 0:
                    break
                if (
                    mbi.State == _MEM_COMMIT
                    and mbi.Type == _MEM_PRIVATE
                    and (mbi.Protect & 0xFF) in _READABLE_PROTECTS
                    and not (mbi.Protect & _PAGE_GUARD)
                    and rsize <= 64 * 1024 * 1024
                ):
                    buf = rpm(base, rsize)
                    if buf:
                        pos = 0
                        buf_len = len(buf)
                        while True:
                            idx = buf.find(_CODEC_CTX_SIG, pos)
                            if idx < 0:
                                break
                            pos = idx + 4
                            if idx + 160 > buf_len:
                                continue
                            ctx = buf[idx : idx + 160]
                            reserve_sz, hmac_sz = struct.unpack_from("<ii", ctx, 32)
                            if reserve_sz not in (48, 64, 80) or hmac_sz not in (20, 32, 64):
                                continue
                            salt_ptr = struct.unpack_from("<Q", ctx, 68)[0]
                            sbytes = rpm(salt_ptr, 16)
                            if not sbytes or len(sbytes) != 16:
                                continue
                            salt_hex = sbytes.hex()
                            if salt_hex not in wanted_salts or salt_hex in extracted:
                                continue
                            read_ctx_ptr = struct.unpack_from("<Q", ctx, 100)[0]
                            rctx = rpm(read_ctx_ptr, 64)
                            if not rctx or len(rctx) < 24:
                                continue
                            key_ptr, hkey_ptr = struct.unpack_from("<QQ", rctx, 8)
                            enc_key = rpm(key_ptr, 32)
                            hmac_key = rpm(hkey_ptr, 32)
                            if not enc_key or not hmac_key or len(enc_key) != 32 or len(hmac_key) != 32:
                                continue
                            if _verify_page1_hmac(wanted_salts[salt_hex], hmac_key, reserve_sz, hmac_sz):
                                extracted[salt_hex] = {
                                    "enc_key": enc_key.hex(),
                                    "hmac_key": hmac_key.hex(),
                                    "reserve_sz": reserve_sz,
                                    "hmac_sz": hmac_sz,
                                }
                                if len(extracted) == len(wanted_salts):
                                    break
                if len(extracted) == len(wanted_salts):
                    break
                addr = base + rsize
        finally:
            k32.CloseHandle(handle)
        if len(extracted) == len(wanted_salts):
            break
    return extracted


def _decrypt_sqlite_with_wal(src_path: str, dst_path: str, enc_key: bytes, reserve_sz: int) -> str:
    from cryptography.hazmat.primitives.ciphers import Cipher, algorithms, modes  # type: ignore

    with open(src_path, "rb") as fp:
        raw = fp.read()
    body = raw[1024:]
    npages = len(body) // 4096
    out = bytearray(npages * 4096)

    def dec_page(pgno: int, page: bytes) -> bytes:
        iv = page[4096 - reserve_sz : 4096 - reserve_sz + 16]
        dec = Cipher(algorithms.AES(enc_key), modes.CBC(iv)).decryptor()
        if pgno == 1:
            pt = dec.update(page[16 : 4096 - reserve_sz]) + dec.finalize()
            return b"SQLite format 3\x00" + pt + (b"\x00" * reserve_sz)
        pt = dec.update(page[: 4096 - reserve_sz]) + dec.finalize()
        return pt + (b"\x00" * reserve_sz)

    for pgno in range(1, npages + 1):
        off = (pgno - 1) * 4096
        out[off : off + 4096] = dec_page(pgno, body[off : off + 4096])

    wal_path = src_path + "-wal"
    try:
        if os.path.isfile(wal_path) and os.path.getsize(wal_path) >= 32 + 4120:
            with open(wal_path, "rb") as wfp:
                wraw = wfp.read()
            if len(wraw) >= 32 + 4120:
                wsalt1, wsalt2 = struct.unpack_from(">II", wraw, 16)
                staged: Dict[int, bytes] = {}
                committed: Dict[int, bytes] = {}
                final_db_sz = npages
                off = 32
                wlen = len(wraw)
                while off + 4120 <= wlen:
                    pgno, db_sz, fs1, fs2 = struct.unpack_from(">IIII", wraw, off)
                    if fs1 != wsalt1 or fs2 != wsalt2 or pgno == 0:
                        break
                    staged[pgno] = wraw[off + 24 : off + 4120]
                    if db_sz > 0:
                        committed.update(staged)
                        staged.clear()
                        final_db_sz = db_sz
                    off += 4120
                if committed and final_db_sz > 0:
                    target_bytes = final_db_sz * 4096
                    if target_bytes > len(out):
                        out.extend(b"\x00" * (target_bytes - len(out)))
                    elif target_bytes < len(out):
                        del out[target_bytes:]
                    for pgno, page in committed.items():
                        if 1 <= pgno <= final_db_sz:
                            p_off = (pgno - 1) * 4096
                            out[p_off : p_off + 4096] = dec_page(pgno, page)
    except OSError:
        pass

    if len(out) >= 20:
        out[18] = 1
        out[19] = 1

    os.makedirs(os.path.dirname(dst_path), exist_ok=True)
    tmp_path = f"{dst_path}.{os.getpid()}.{threading.get_ident()}.tmp"
    with open(tmp_path, "wb") as out_fp:
        out_fp.write(out)
    try:
        os.replace(tmp_path, dst_path)
        return dst_path
    except PermissionError:
        # Another thread briefly holds an open sqlite handle on Windows; serve the fresh file directly.
        alt_path = f"{dst_path}.{time.time_ns()}.sqlite"
        os.replace(tmp_path, alt_path)
        return alt_path


# ---------------------------------------------------------------------------
# Protobuf wire parser & NTQQ [40800] / [40051] rich message decoders
# ---------------------------------------------------------------------------

def pb_parse(data: bytes) -> List[Tuple[int, int, Any]]:
    """Decode raw protobuf wire bytes into [(field_num, wire_type, value), ...]."""
    if not data:
        return []
    i = 0
    n = len(data)
    out: List[Tuple[int, int, Any]] = []
    while i < n:
        tag = 0
        shift = 0
        ok = False
        while i < n and shift < 64:
            b = data[i]
            i += 1
            tag |= (b & 0x7F) << shift
            if not (b & 0x80):
                ok = True
                break
            shift += 7
        if not ok or tag == 0:
            break
        fn = tag >> 3
        wt_ = tag & 7
        if wt_ == 0:
            val = 0
            shift = 0
            vok = False
            while i < n and shift < 70:
                b = data[i]
                i += 1
                val |= (b & 0x7F) << shift
                if not (b & 0x80):
                    vok = True
                    break
                shift += 7
            if not vok:
                break
            out.append((fn, 0, val))
        elif wt_ == 1:
            if i + 8 > n:
                break
            out.append((fn, 1, data[i : i + 8]))
            i += 8
        elif wt_ == 2:
            ln = 0
            shift = 0
            lok = False
            while i < n and shift < 35:
                b = data[i]
                i += 1
                ln |= (b & 0x7F) << shift
                if not (b & 0x80):
                    lok = True
                    break
                shift += 7
            if not lok or ln < 0 or i + ln > n:
                break
            out.append((fn, 2, data[i : i + ln]))
            i += ln
        elif wt_ == 5:
            if i + 4 > n:
                break
            out.append((fn, 5, data[i : i + 4]))
            i += 4
        else:
            break
    return out


def _pb_first(fields: List[Tuple[int, int, Any]], fn: int, wt_: Optional[int] = None) -> Any:
    for f, w, v in fields:
        if f == fn and (wt_ is None or w == wt_):
            return v
    return None


def _pb_str(fields: List[Tuple[int, int, Any]], fn: int) -> str:
    val = _pb_first(fields, fn, 2)
    if isinstance(val, bytes):
        return val.decode("utf-8", errors="replace")
    return ""


def _pb_bytes(fields: List[Tuple[int, int, Any]], fn: int) -> bytes:
    val = _pb_first(fields, fn, 2)
    return val if isinstance(val, bytes) else b""


def _pb_md5_hex(fields: List[Tuple[int, int, Any]], fn: int) -> str:
    val = _pb_bytes(fields, fn)
    if len(val) == 16:
        return val.hex().lower()
    if len(val) == 32:
        try:
            s = val.decode("ascii").lower()
            if all(c in "0123456789abcdef" for c in s):
                return s
        except Exception:
            pass
    return ""


def _strip_graytip_xml(raw: str, uid_map: Optional[Dict[str, str]] = None, lookup: Optional[Dict[str, str]] = None) -> str:
    if not raw:
        return ""
    umap = uid_map or {}
    nmap = lookup or {}

    def _resolve_who(token: str) -> str:
        t = (token or "").strip()
        if not t:
            return ""
        if t in umap and umap[t]:
            return umap[t]
        if t in nmap and nmap[t]:
            return nmap[t]
        return t

    if "<" in raw and ">" in raw:
        # Handle <gtip> templates with <qq uin="..." uid="..." nm="..."/> and <nor txt="..."/>
        def _repl_tag(match: re.Match) -> str:
            tag_body = match.group(0)
            m_txt = re.search(r'\btxt="([^"]*)"', tag_body)
            if m_txt:
                return html.unescape(m_txt.group(1))
            m_nm = re.search(r'\bnm="([^"]*)"', tag_body)
            if m_nm and m_nm.group(1).strip():
                return html.unescape(m_nm.group(1))
            m_uin = re.search(r'\b(?:uin|uid)="([^"]*)"', tag_body)
            if m_uin:
                return _resolve_who(html.unescape(m_uin.group(1)))
            return ""

        replaced = re.sub(r"<[^>]+>", _repl_tag, raw)
        cleaned = html.unescape(replaced).strip()
        if cleaned:
            return cleaned
    return raw.strip()


def _parse_multimsg_xml(xml_raw: str) -> Tuple[str, List[Dict[str, Any]]]:
    """Extract forwarded preview lines and summary from NTQQ etype=16 tag 48602 XML."""
    text = (xml_raw or "").strip()
    if not text:
        return "", []
    start = text.find("<msg")
    if start >= 0:
        text = text[start:]
    lines: List[Dict[str, Any]] = []
    header = ""
    summary = ""
    try:
        root = ET.fromstring(text)
        brief = (root.attrib.get("brief") or "").strip()
        titles = [html.unescape((n.text or "").strip()) for n in root.findall(".//title") if (n.text or "").strip()]
        summaries = [html.unescape((n.text or "").strip()) for n in root.findall(".//summary") if (n.text or "").strip()]
        if titles:
            if len(titles) > 1 and ("聊天记录" in titles[0] or "转发" in titles[0]):
                header = titles[0]
                body_titles = titles[1:]
            else:
                header = brief.strip("[]") or "聊天记录"
                body_titles = titles
            for line in body_titles:
                if ": " in line:
                    who, msg = line.split(": ", 1)
                    lines.append({"sender": who.strip(), "text": msg.strip(), "kind": "text"})
                elif "：" in line:
                    who, msg = line.split("：", 1)
                    lines.append({"sender": who.strip(), "text": msg.strip(), "kind": "text"})
                else:
                    lines.append({"sender": "", "text": line, "kind": "text"})
        if summaries:
            summary = summaries[-1]
    except Exception:
        pass
    if lines:
        out_lines = [f"[合并转发] {header or '聊天记录'}"]
        for item in lines[:15]:
            out_lines.append(f"  · {item['sender']}: {item['text']}" if item["sender"] else f"  · {item['text']}")
        if summary:
            out_lines.append(f"  ({summary})")
        return "\n".join(out_lines), lines
    if header or summary:
        return f"[合并转发] {' · '.join(p for p in (header, summary) if p)}", []
    return "", []


def _classify_ark_json(ark_raw: str) -> Tuple[str, str, Dict[str, Any]]:
    extra: Dict[str, Any] = {}
    try:
        obj = json.loads(ark_raw)
    except Exception:
        return "card", "[卡片]", extra
    if not isinstance(obj, dict):
        return "card", "[卡片]", extra
    app = _safe_str(obj.get("app")).lower()
    raw_prompt = _safe_str(obj.get("prompt")).strip()
    prompt = "" if ("不支持该消息类型" in raw_prompt or "请升级" in raw_prompt) else raw_prompt
    desc_top = _safe_str(obj.get("desc")).strip()
    meta = obj.get("meta") if isinstance(obj.get("meta"), dict) else {}

    # 1. Group Announcement (com.tencent.mannounce)
    mann = meta.get("mannounce") if isinstance(meta, dict) else None
    if "mannounce" in app or isinstance(mann, dict):
        m_obj = mann if isinstance(mann, dict) else {}
        is_b64 = int(m_obj.get("encode") or 0) == 1
        m_title = _safe_str(m_obj.get("title")).strip()
        m_text = _safe_str(m_obj.get("text")).strip()
        if is_b64 or (m_title and re.fullmatch(r"[A-Za-z0-9+/=]{8,}", m_title)):
            m_title = _b64_decode_utf8(m_title)
        if is_b64 or (m_text and re.fullmatch(r"[A-Za-z0-9+/=]{8,}", m_text)):
            m_text = _b64_decode_utf8(m_text)
        if m_title:
            extra["title"] = m_title
        if m_text:
            extra["description"] = m_text
        header = m_title or "群公告"
        body = f"[{header}]\n{m_text}".strip() if m_text else f"[{header}]"
        return "announcement", body, extra

    # 2. Mini-program (com.tencent.miniapp_01 / lightapp)
    d1 = meta.get("detail_1") if isinstance(meta, dict) else None
    if "miniapp" in app or "lightapp" in app or isinstance(d1, dict):
        sub = d1 if isinstance(d1, dict) else {}
        app_name = _safe_str(sub.get("title")).strip()
        d_desc = _safe_str(sub.get("desc")).strip()
        d_url = _safe_str(sub.get("qqdocurl") or sub.get("url")).strip()
        appid = _safe_str(sub.get("appid")).strip()
        if d_desc or app_name:
            extra["title"] = app_name or d_desc
        if d_desc:
            extra["description"] = d_desc
        if d_url.startswith(("http://", "https://")):
            extra["url"] = d_url
        if appid:
            extra["card"] = {"appName": app_name, "appId": appid}
        tag = f"小程序 · {app_name}" if app_name else "小程序"
        body = d_desc or prompt or desc_top
        url_suffix = f"\n{d_url}" if d_url.startswith(("http://", "https://")) else ""
        return "miniapp", f"[{tag}] {body}{url_suffix}".strip(), extra

    # 3. Contact / Group Card (com.tencent.contact.lua)
    contact = meta.get("contact") if isinstance(meta, dict) else None
    if "contact" in app or isinstance(contact, dict):
        sub = contact if isinstance(contact, dict) else {}
        nick = _safe_str(sub.get("nickname")).strip()
        c_info = _safe_str(sub.get("contact")).strip()
        jump = _safe_str(sub.get("jumpUrl")).strip()
        extra["card"] = {"nickname": nick, "contact": c_info, **({"jumpUrl": jump} if jump else {})}
        bits = [b for b in (nick, c_info) if b]
        return "card", f"[名片] {' · '.join(bits)}".strip() if bits else (f"[名片] {prompt}" if prompt else "[名片]"), extra

    # 4. Mail / Official Notification (com.tencent.template.public)
    mail = meta.get("mail") if isinstance(meta, dict) else None
    if isinstance(mail, dict):
        m_title = _safe_str(mail.get("title")).strip()
        m_sub = _safe_str(mail.get("subTitle")).strip()
        m_content = _safe_str(mail.get("content")).strip()
        m_url = _safe_str(mail.get("mailUrl") or mail.get("url")).strip()
        if m_title:
            extra["title"] = m_title
        if m_content or m_sub:
            extra["description"] = " — ".join(p for p in (m_sub, m_content) if p)
        if m_url.startswith(("http://", "https://")):
            extra["url"] = m_url
        body = " — ".join(p for p in (m_title, m_sub, m_content) if p)
        return "link", f"[邮件/通知] {body}" + (f"\n{m_url}" if m_url.startswith(("http://", "https://")) else ""), extra

    # 5. Location (com.tencent.map / Location.Search)
    loc = meta.get("Location.Search") if isinstance(meta, dict) else None
    if "location" in app or "tencent.map" in app or isinstance(loc, dict):
        sub = loc if isinstance(loc, dict) else next((v for v in meta.values() if isinstance(v, dict)), {})
        lname = _safe_str(sub.get("name") or sub.get("title")).strip()
        laddr = _safe_str(sub.get("address")).strip()
        lat = _safe_str(sub.get("lat")).strip()
        lng = _safe_str(sub.get("lng")).strip()
        extra["location"] = {
            **({"name": lname} if lname else {}),
            **({"address": laddr} if laddr else {}),
            **({"latitude": lat} if lat else {}),
            **({"longitude": lng} if lng else {}),
        }
        detail = " — ".join(p for p in (lname, laddr) if p)
        coord = f" ({lat}, {lng})" if (lat and lng) else ""
        return "location", f"[位置] {detail or prompt}{coord}".strip(), extra

    # 6. Web Link / Article / Tuwen / Generic meta scan
    tag_name = ""
    title = ""
    summary = ""
    url = ""
    if isinstance(meta, dict):
        ordered_keys = ["news", "detail", "music", "video", "channel", "guild"] + [
            k for k in meta.keys() if k not in ("news", "detail", "music", "video", "channel", "guild")
        ]
        for key in ordered_keys:
            sub = meta.get(key)
            if not isinstance(sub, dict):
                continue
            tag_name = tag_name or _safe_str(sub.get("tag") or sub.get("appName")).strip()
            title = title or _safe_str(sub.get("title") or sub.get("subTitle") or sub.get("nickname") or sub.get("name")).strip()
            summary = summary or _safe_str(sub.get("desc") or sub.get("content") or sub.get("summary")).strip()
            cand_url = _safe_str(sub.get("jumpUrl") or sub.get("qqdocurl") or sub.get("url") or sub.get("musicUrl") or sub.get("mailUrl")).strip()
            if not url and cand_url.startswith(("http://", "https://")):
                url = cand_url

    if title:
        extra["title"] = title
    if summary:
        extra["description"] = summary
    if url:
        extra["url"] = url

    if "multimsg" in app or "聊天记录" in prompt:
        label = prompt or title or summary or desc_top
        return "forward", f"[合并转发] {label}".strip() if label else "[合并转发]", extra
    if "channel" in app or "guild" in app:
        body = " — ".join(p for p in (title, summary) if p) or prompt or desc_top
        return "channel", f"[QQ频道] {body}" + (f"\n{url}" if url else ""), extra
    if "music" in app:
        body = " — ".join(p for p in (title, summary) if p) or prompt or desc_top
        return "audio", f"[音乐] {body}" + (f"\n{url}" if url else ""), extra
    if url or "structmsg" in app or "tuwen" in app or "news" in meta:
        tag = f"链接 · {tag_name}" if tag_name else "链接"
        body = " — ".join(p for p in (title, summary) if p and p != tag_name) or prompt or desc_top
        if body and url:
            return "link", f"[{tag}] {body}\n{url}", extra
        return "link", f"[{tag}] {body or url}".strip(), extra
    body = " — ".join(p for p in (title, summary) if p) or prompt or desc_top
    return "card", f"[{tag_name or '卡片'}] {body}".strip() if body else "[卡片]", extra


def decode_msg_elements_rich(
    blob: Optional[bytes],
    name_map: Optional[Dict[str, str]] = None,
    media_idx: Optional[_QqMediaIndex] = None,
    row_lookup: Optional[Callable[[Optional[str], Optional[int]], Optional[bytes]]] = None,
    depth: int = 0,
) -> Tuple[str, str, List[Dict[str, Any]], Optional[str], Dict[str, Any]]:
    """Decode NTQQ [40800] protobuf blob into (text, message_type, attachments, quoted_message_id, extra)."""
    if not blob:
        return "", "text", [], None, {}
    lookup = name_map or {}
    top = pb_parse(blob)
    raw_elems: List[List[Tuple[int, int, Any]]] = []
    if any(fn == 40800 and wt_ == 2 for fn, wt_, _ in top):
        for fn, wt_, val in top:
            if fn == 40800 and wt_ == 2:
                raw_elems.append(pb_parse(val))
    elif any(fn == 45002 for fn, _, _ in top):
        raw_elems.append(top)
    else:
        for _, wt_, val in top:
            if wt_ == 2:
                sub = pb_parse(val)
                if any(sfn == 45002 for sfn, _, _ in sub):
                    raw_elems.append(sub)

    parts: List[str] = []
    kinds: List[str] = []
    attachments: List[Dict[str, Any]] = []
    quoted_id: Optional[str] = None
    extra: Dict[str, Any] = {}

    for el in raw_elems:
        etype = _pb_first(el, 45002, 0)
        esub = _pb_first(el, 45003, 0) or 0
        if etype == 1:
            txt = _pb_str(el, 45101)
            at_type = _pb_first(el, 45102, 0) or 0
            if not txt and at_type == 1:
                txt = "@全体成员"
            elif not txt and at_type == 2:
                at_uin = _pb_first(el, 45103, 0) or _pb_first(el, 45105, 0)
                at_uid = _pb_str(el, 45104) or _pb_str(el, 45105)
                at_label = lookup.get(str(at_uin)) or lookup.get(at_uid) or str(at_uin or at_uid or "")
                txt = f"@{at_label}" if at_label else "@"
            if txt:
                parts.append(txt)
                kinds.append("text")
        elif etype == 2:
            fname = _pb_str(el, 45402).strip()
            fpath = _clean_ntqq_path(_pb_str(el, 45403)) or _clean_ntqq_path(_pb_str(el, 45404))
            fsize = int(_pb_first(el, 45405, 0) or 0)
            md5_hex = _pb_md5_hex(el, 45406)
            w = int(_pb_first(el, 45411, 0) or 0)
            h = int(_pb_first(el, 45412, 0) or 0)
            summary = _pb_str(el, 45815).strip() or _pb_str(el, 45819).strip()
            host = _pb_str(el, 45816).strip()
            url_path = _pb_str(el, 45804).strip() or _pb_str(el, 45802).strip() or _pb_str(el, 45803).strip()
            remote_url = ""
            if url_path.startswith(("http://", "https://")):
                remote_url = url_path
            elif host and url_path.startswith("/"):
                remote_url = f"https://{host}{url_path}"
            if (not fpath or not os.path.isfile(fpath)) and media_idx is not None:
                found_p, _ = media_idx.find_by_md5(md5_hex, "image")
                if not found_p and fname:
                    found_p = media_idx.find_by_name(fname)
                if found_p:
                    fpath = found_p
            sub_type = _pb_first(el, 45821, 0) or 0
            is_sticker = (
                (sub_type != 0)
                or ("表情" in summary)
                or ("sticker" in summary.lower())
                or (bool(fpath) and "\\emoji\\" in fpath.lower())
            )
            kind = "sticker" if is_sticker else "image"
            if summary and summary.startswith("[") and summary.endswith("]"):
                label = summary
            elif is_sticker:
                label = f"[动画表情: {summary}]" if summary else "[动画表情]"
            else:
                bits = []
                if fname and not _looks_like_hex_hash(fname):
                    bits.append(fname)
                if w > 0 and h > 0:
                    bits.append(f"{w}x{h}")
                sz_s = _format_bytes(fsize)
                if sz_s:
                    bits.append(sz_s)
                label = f"[图片: {', '.join(bits)}]" if bits else "[图片]"
            exists_local = bool(fpath and os.path.isfile(fpath))
            att: Dict[str, Any] = {
                "kind": kind,
                "name": fname or (f"{md5_hex[:12]}.jpg" if md5_hex else None),
                "path": fpath if exists_local else (fpath or None),
                "state": "local" if exists_local else ("remote" if remote_url else "reference"),
            }
            if remote_url:
                att["url"] = remote_url
            if fsize > 0:
                att["bytes"] = fsize
            if w > 0:
                att["width"] = w
            if h > 0:
                att["height"] = h
            if md5_hex:
                att["md5"] = md5_hex
            attachments.append(att)
            if exists_local and "filePath" not in extra:
                extra["filePath"] = fpath
            parts.append(label)
            kinds.append(kind)
        elif etype == 3:
            fname = _pb_str(el, 45402).strip()
            fpath = _clean_ntqq_path(_pb_str(el, 45403))
            fsize = int(_pb_first(el, 45405, 0) or 0)
            md5_hex = _pb_md5_hex(el, 45406)
            if (not fpath or not os.path.isfile(fpath)) and media_idx is not None:
                found_p = media_idx.find_by_name(fname)
                if not found_p and md5_hex:
                    found_p, _ = media_idx.find_by_md5(md5_hex, "file")
                if found_p:
                    fpath = found_p
            exists_local = bool(fpath and os.path.isfile(fpath))
            if exists_local and fsize <= 0:
                try:
                    fsize = os.path.getsize(fpath)
                except OSError:
                    pass
            sz_s = _format_bytes(fsize)
            att = {
                "kind": "file",
                "name": fname or (os.path.basename(fpath) if fpath else None),
                "path": fpath or None,
                "state": "local" if exists_local else "reference",
            }
            if fsize > 0:
                att["bytes"] = fsize
            if md5_hex:
                att["md5"] = md5_hex
            attachments.append(att)
            if exists_local:
                extra["filePath"] = fpath
            if fname:
                extra["fileName"] = fname
            if fsize > 0:
                extra["fileSize"] = fsize
            label = f"[文件: {fname}" + (f" ({sz_s})" if sz_s else "") + "]" if fname else "[文件]"
            parts.append(label)
            kinds.append("file")
        elif etype == 4:
            fname = _pb_str(el, 45402).strip()
            fpath = _clean_ntqq_path(_pb_str(el, 45403))
            fsize = int(_pb_first(el, 45405, 0) or 0)
            md5_hex = _pb_md5_hex(el, 45406)
            dur = int(_pb_first(el, 45410, 0) or _pb_first(el, 45411, 0) or _pb_first(el, 45906, 0) or _pb_first(el, 45955, 0) or 0)
            asr = _pb_str(el, 45908).strip() or _pb_str(el, 45921).strip()
            if (not fpath or not os.path.isfile(fpath)) and media_idx is not None:
                found_p = media_idx.find_by_name(fname)
                if not found_p and md5_hex:
                    found_p, _ = media_idx.find_by_md5(md5_hex, "audio")
                if found_p:
                    fpath = found_p
            exists_local = bool(fpath and os.path.isfile(fpath))
            att = {
                "kind": "audio",
                "name": fname or "voice.amr",
                "path": fpath or None,
                "state": "local" if exists_local else "reference",
            }
            if fsize > 0:
                att["bytes"] = fsize
            if 0 < dur < 3600:
                att["durationSec"] = dur
            if md5_hex:
                att["md5"] = md5_hex
            attachments.append(att)
            if exists_local and "filePath" not in extra:
                extra["filePath"] = fpath
            base = f"[语音 {dur}秒]" if 0 < dur < 3600 else "[语音]"
            parts.append(f"{base} {asr}".strip() if asr else base)
            kinds.append("voice")
        elif etype == 5:
            fname = _pb_str(el, 45402).strip()
            fpath = _clean_ntqq_path(_pb_str(el, 45403))
            fsize = int(_pb_first(el, 45405, 0) or 0)
            md5_hex = _pb_md5_hex(el, 45406)
            dur = int(_pb_first(el, 45410, 0) or 0)
            w = int(_pb_first(el, 45411, 0) or 0)
            h = int(_pb_first(el, 45412, 0) or 0)
            thumb_name = _pb_str(el, 45422).strip()
            thumb_path: Optional[str] = None
            if (not fpath or not os.path.isfile(fpath)) and media_idx is not None:
                found_p, thumb_path = media_idx.find_by_md5(md5_hex, "video")
                if not found_p and fname:
                    found_p = media_idx.find_by_name(fname)
                if not thumb_path and thumb_name:
                    thumb_path = media_idx.find_by_name(thumb_name)
                if found_p:
                    fpath = found_p
            exists_local = bool(fpath and os.path.isfile(fpath))
            att = {
                "kind": "video",
                "name": fname or (f"{md5_hex[:12]}.mp4" if md5_hex else "video.mp4"),
                "path": fpath or thumb_path or None,
                "state": "local" if (exists_local or bool(thumb_path)) else "reference",
            }
            if fsize > 0:
                att["bytes"] = fsize
            if dur > 0:
                att["durationSec"] = dur
            if w > 0:
                att["width"] = w
            if h > 0:
                att["height"] = h
            if md5_hex:
                att["md5"] = md5_hex
            attachments.append(att)
            if exists_local and "filePath" not in extra:
                extra["filePath"] = fpath
            bits = []
            if fname and not _looks_like_hex_hash(fname):
                bits.append(fname)
            if dur > 0:
                bits.append(f"{dur}秒")
            if w > 0 and h > 0:
                bits.append(f"{w}x{h}")
            sz_s = _format_bytes(fsize)
            if sz_s:
                bits.append(sz_s)
            parts.append(f"[视频 ({', '.join(bits)})]" if bits else "[视频]")
            kinds.append("video")
        elif etype == 6:
            ftext = _pb_str(el, 47602).strip()
            fid = _pb_first(el, 47601, 0)
            if ftext:
                clean = ftext.lstrip("/")
                parts.append(f"[{clean}]" if not (clean.startswith("[") and clean.endswith("]")) else clean)
            elif fid is not None:
                fname_cn = _QQ_FACE_NAMES.get(int(fid))
                parts.append(f"[表情: {fname_cn}]" if fname_cn else f"[表情#{fid}]")
                if media_idx is not None:
                    png = media_idx.face_png(int(fid))
                    if png:
                        attachments.append({"kind": "sticker", "name": f"{fname_cn or fid}.png", "path": png, "state": "local"})
            else:
                parts.append("[表情]")
            kinds.append("sticker")
        elif etype == 7:
            rep_seq = _pb_first(el, 47402, 0) or _pb_first(el, 47401, 0)
            rep_msg_id = _pb_first(el, 47422, 0)
            rep_sender_uin = _pb_first(el, 47403, 0)
            rep_sender = lookup.get(str(rep_sender_uin)) if rep_sender_uin else ""
            if rep_msg_id:
                quoted_id = str(rep_msg_id)
            elif rep_seq:
                quoted_id = str(rep_seq)
            q_preview = ""
            nested_raw = _pb_first(el, 47423, 2)
            if isinstance(nested_raw, bytes) and depth < 2:
                sub_text, _, _, _, _ = decode_msg_elements_rich(nested_raw, lookup, media_idx, None, depth + 1)
                q_preview = sub_text.strip()
            if not q_preview and row_lookup is not None and depth < 1:
                try:
                    ref_blob = row_lookup(str(rep_msg_id) if rep_msg_id else None, int(rep_seq) if rep_seq else None)
                    if ref_blob:
                        sub_text, _, _, _, _ = decode_msg_elements_rich(ref_blob, lookup, media_idx, None, depth + 1)
                        q_preview = sub_text.strip()
                except Exception:
                    pass
            if q_preview or rep_sender or quoted_id:
                extra["quotedMessage"] = {
                    **({"id": quoted_id} if quoted_id else {}),
                    **({"sender": rep_sender} if rep_sender else {}),
                    "text": q_preview,
                }
            if q_preview:
                short = q_preview[:140] + ("…" if len(q_preview) > 140 else "")
                parts.append(f"[引用 {rep_sender}: {short}]" if rep_sender else f"[引用: {short}]")
            elif quoted_id:
                parts.append(f"[引用消息 #{quoted_id}]")
            else:
                parts.append("[引用消息]")
            kinds.append("quote")
        elif etype == 8:
            # Build local uid/uin -> display name table from tag 48210 entries (1005 -> 1006)
            local_uid_map: Dict[str, str] = {}
            for fn, wt_, val in el:
                if fn == 48210 and wt_ == 2 and isinstance(val, bytes):
                    sub = pb_parse(val)
                    k_uid = _pb_str(sub, 1005).strip()
                    v_nm = _pb_str(sub, 1006).strip()
                    if k_uid and v_nm:
                        local_uid_map[k_uid] = lookup.get(k_uid) or v_nm

            gtext = ""
            gkind = "system"
            if esub == 1:
                op_uid = _pb_str(el, 47707).strip() or _pb_str(el, 47703).strip()
                op_nick = _pb_str(el, 47716).strip() or lookup.get(op_uid) or local_uid_map.get(op_uid) or op_uid
                gtext = f"[撤回消息] {op_nick} 撤回了一条消息" if op_nick else "[撤回消息] 撤回了一条消息"
                gkind = "recall"
            else:
                # Try structured 48271 JSON items first (nudge/poke/group system)
                j48271 = _pb_str(el, 48271).strip()
                if j48271.startswith("{"):
                    try:
                        parsed = json.loads(j48271)
                        jitems = parsed.get("items") if isinstance(parsed, dict) else None
                        if isinstance(jitems, list):
                            jparts: List[str] = []
                            for it in jitems:
                                if not isinstance(it, dict):
                                    continue
                                itype = _safe_str(it.get("type")).lower()
                                if itype == "qq":
                                    uid_v = _safe_str(it.get("uid") or it.get("uin")).strip()
                                    who = lookup.get(uid_v) or local_uid_map.get(uid_v) or _safe_str(it.get("nm") or it.get("txt")).strip() or uid_v
                                    jparts.append(who)
                                else:
                                    t_v = _safe_str(it.get("txt") or it.get("text")).strip()
                                    if t_v:
                                        jparts.append(t_v)
                            gtext = "".join(jparts).strip()
                    except Exception:
                        pass
                if not gtext:
                    gtexts: List[str] = []
                    for tag in (48214, 47707, 48504, 48507):
                        val = _pb_str(el, tag).strip()
                        if val:
                            cleaned = _strip_graytip_xml(val, local_uid_map, lookup)
                            if cleaned and cleaned not in gtexts:
                                gtexts.append(cleaned)
                    gtext = " ".join(gtexts).strip() or "[系统消息]"
                if "撤回" in gtext:
                    gkind = "recall"
                elif any(w in gtext for w in ("拍了拍", "戳了戳", "揉了揉")):
                    gkind = "pat"
            parts.append(gtext)
            kinds.append(gkind)
        elif etype == 9:
            title = _pb_str(el, 48402).strip() or _pb_str(el, 48403).strip() or _pb_str(el, 47802).strip() or _pb_str(el, 47803).strip()
            parts.append(f"[QQ红包] {title}" if title else "[QQ红包]")
            kinds.append("redpacket")
        elif etype == 10:
            ark_raw = _pb_str(el, 47901).strip()
            akind, alabel, ark_extra = _classify_ark_json(ark_raw) if ark_raw else ("card", "[卡片]", {})
            for k, v in ark_extra.items():
                if k not in extra and v:
                    extra[k] = v
            parts.append(alabel)
            kinds.append(akind)
        elif etype == 11:
            mname = _pb_str(el, 80900).strip() or _pb_str(el, 47702).strip() or _pb_str(el, 47703).strip()
            md5_hex = _pb_md5_hex(el, 80903)
            w = int(_pb_first(el, 80909, 0) or 0)
            h = int(_pb_first(el, 80910, 0) or 0)
            fpath = None
            if media_idx is not None and md5_hex:
                fpath, _ = media_idx.find_by_md5(md5_hex, "image")
            exists_local = bool(fpath and os.path.isfile(fpath))
            att = {
                "kind": "sticker",
                "name": mname or (f"{md5_hex[:12]}.gif" if md5_hex else "market_sticker"),
                "path": fpath if exists_local else None,
                "state": "local" if exists_local else "reference",
            }
            if w > 0:
                att["width"] = w
            if h > 0:
                att["height"] = h
            if md5_hex:
                att["md5"] = md5_hex
            attachments.append(att)
            clean_m = mname.strip("[]") if mname else ""
            parts.append(f"[商城表情: {clean_m}]" if clean_m else "[商城表情]")
            kinds.append("sticker")
        elif etype == 16:
            md = _pb_str(el, 48901).strip()
            if md:
                parts.append(md)
                kinds.append("markdown")
            else:
                xml_fwd = _pb_str(el, 48602).strip()
                fwd_text, fwd_items = _parse_multimsg_xml(xml_fwd) if xml_fwd else ("", [])
                if fwd_items:
                    extra["forwardedMessages"] = fwd_items
                if fwd_text:
                    parts.append(fwd_text)
                else:
                    parts.append("[合并转发]")
                kinds.append("forward")
        else:
            fallback = _pb_str(el, 45101).strip() or _pb_str(el, 49093).strip()
            if fallback:
                parts.append(fallback)
                kinds.append("other")
            elif etype is not None:
                parts.append(f"[消息类型 {etype}]")
                kinds.append("other")

    joined = "".join(
        (p if (i == 0 or p.startswith((" ", "\n")) or parts[i - 1].endswith((" ", "\n"))) else (" " + p if p.startswith("[") or parts[i - 1].endswith("]") else p))
        for i, p in enumerate(parts)
    ).strip()

    priority = (
        "file", "video", "voice", "audio", "image", "announcement", "miniapp", "channel",
        "link", "forward", "location", "card", "redpacket", "recall", "pat", "system",
        "markdown", "sticker", "other", "quote", "text",
    )
    primary = "text"
    for candidate in priority:
        if candidate in kinds:
            primary = candidate
            break
    return joined, primary, attachments, quoted_id, extra


def decode_msg_elements(
    blob: Optional[bytes],
    name_map: Optional[Dict[str, str]] = None,
) -> Tuple[str, str, List[Dict[str, Any]], Optional[str]]:
    """Decode NTQQ [40800] protobuf blob into (text, message_type, attachments, quoted_message_id)."""
    text, primary, attachments, quoted_id, _ = decode_msg_elements_rich(blob, name_map)
    return text, primary, attachments, quoted_id


def decode_summary_blob(blob: Optional[bytes]) -> str:
    """Decode NTQQ recent_contact_v3_table [40051] summary blob into readable preview text."""
    if not blob:
        return ""
    top = pb_parse(blob)
    entries: List[List[Tuple[int, int, Any]]] = []
    if any(fn == 40051 and wt_ == 2 for fn, wt_, _ in top):
        for fn, wt_, val in top:
            if fn == 40051 and wt_ == 2:
                entries.append(pb_parse(val))
    else:
        entries.append(top)

    pieces: List[str] = []
    for sub in entries:
        etype = _pb_first(sub, 45002, 0)
        text_45101 = _pb_str(sub, 45101).strip()
        summary_49093 = _pb_str(sub, 49093).strip()
        summary_49109 = _pb_str(sub, 49109).strip()
        if etype == 1 and text_45101:
            pieces.append(text_45101)
        elif summary_49093:
            pieces.append(summary_49093)
        elif summary_49109:
            pieces.append(summary_49109)
        elif text_45101:
            pieces.append(text_45101)
        else:
            decoded_txt, _, _, _ = decode_msg_elements(
                b"".join(v for _, w, v in sub if w == 2) if etype is None else blob
            )
            if decoded_txt:
                pieces.append(decoded_txt)
    return " ".join(p for p in pieces if p).strip()


# ---------------------------------------------------------------------------
# Account Runtime: key cache, stamp-cached decryption, queries & live watcher
# ---------------------------------------------------------------------------

class _QqAccountRuntime:
    def __init__(self, uin: str, nt_db_dir: str, state_dir: str) -> None:
        self.uin = uin
        self.nt_db_dir = nt_db_dir
        self.state_dir = state_dir
        self.cache_path = os.path.join(state_dir, f"qq_keys_{uin}.dpapi")
        self.decrypt_dir = os.path.join(state_dir, "decrypted", uin)
        self.media_dir = os.path.join(state_dir, "media", uin)
        self.media_idx = _QqMediaIndex(nt_db_dir)
        os.makedirs(self.decrypt_dir, exist_ok=True)
        os.makedirs(self.media_dir, exist_ok=True)

        self._keys_lock = threading.Lock()
        self._keys: Dict[str, Dict[str, Any]] = {}
        self._db_locks: Dict[str, threading.Lock] = {}
        self._db_locks_guard = threading.Lock()
        self._stamps: Dict[str, Tuple[int, int, int, int]] = {}
        self._active_paths: Dict[str, str] = {}

        self._events_lock = threading.Lock()
        self._event_seq = 0
        self._events: List[Dict[str, Any]] = []
        self._listening = False
        self._stop_event = threading.Event()
        self._watch_thread: Optional[threading.Thread] = None
        self._hw_marks: Dict[str, Tuple[int, int]] = {}
        self._last_msg_stamp: Optional[Tuple[int, int, int, int]] = None

        self._load_or_extract_keys()
        self.uid = ""
        self.nickname = ""
        self._refresh_self_identity()

    def _lock_for_db(self, db_name: str) -> threading.Lock:
        with self._db_locks_guard:
            lk = self._db_locks.get(db_name)
            if lk is None:
                lk = threading.Lock()
                self._db_locks[db_name] = lk
            return lk

    def _all_encrypted_dbs(self) -> Dict[str, Tuple[str, str, bytes]]:
        """Map salt_hex -> (db_name, full_path, page1_bytes) for all encrypted .db files."""
        out: Dict[str, Tuple[str, str, bytes]] = {}
        for path in sorted(glob.glob(os.path.join(self.nt_db_dir, "*.db"))):
            info = _read_db_header_and_p1(path)
            if info is not None:
                salt_hex, p1 = info
                out[salt_hex] = (os.path.basename(path), path, p1)
        return out

    def _load_or_extract_keys(self, force_scan: bool = False) -> int:
        with self._keys_lock:
            dbs = self._all_encrypted_dbs()
            cached = _dpapi_load_keys(self.cache_path)
            valid: Dict[str, Dict[str, Any]] = {}
            missing: Dict[str, bytes] = {}
            for salt_hex, (_, _, p1) in dbs.items():
                entry = cached.get(salt_hex) if not force_scan else None
                if isinstance(entry, dict):
                    try:
                        hk = bytes.fromhex(str(entry["hmac_key"]))
                        ek = bytes.fromhex(str(entry["enc_key"]))
                        rsz = int(entry["reserve_sz"])
                        hsz = int(entry["hmac_sz"])
                        if len(ek) == 32 and len(hk) == 32 and _verify_page1_hmac(p1, hk, rsz, hsz):
                            valid[salt_hex] = {
                                "enc_key": ek.hex(),
                                "hmac_key": hk.hex(),
                                "reserve_sz": rsz,
                                "hmac_sz": hsz,
                            }
                            continue
                    except Exception:
                        pass
                missing[salt_hex] = p1

            if missing:
                scanned = _scan_qq_memory_for_salts(missing)
                if scanned:
                    valid.update(scanned)
                    merged = dict(cached)
                    merged.update(valid)
                    _dpapi_save_keys(self.cache_path, merged)
            self._keys = valid
            return len(valid)

    def _db_stamp(self, db_path: str) -> Tuple[int, int, int, int]:
        try:
            st = os.stat(db_path)
            dsz, dm = st.st_size, st.st_mtime_ns
        except OSError:
            dsz, dm = 0, 0
        wal_path = db_path + "-wal"
        try:
            wst = os.stat(wal_path)
            wsz, wm = wst.st_size, wst.st_mtime_ns
        except OSError:
            wsz, wm = 0, 0
        return (dsz, dm, wsz, wm)

    def open_db(self, db_name: str) -> sqlite3.Connection:
        src_path = os.path.join(self.nt_db_dir, db_name)
        if not os.path.isfile(src_path):
            raise FileNotFoundError(f"NTQQ database not found: {db_name}")
        lk = self._lock_for_db(db_name)
        with lk:
            info = _read_db_header_and_p1(src_path)
            if info is None:
                raise RuntimeError(f"NTQQ database header invalid: {db_name}")
            salt_hex, p1 = info
            entry = self._keys.get(salt_hex)
            if entry is None:
                self._load_or_extract_keys()
                entry = self._keys.get(salt_hex)
            if entry is None:
                raise RuntimeError(
                    f"QQ database keys could not be extracted for {db_name}. "
                    "Ensure QQ for Windows (NTQQ) is open and logged in."
                )
            stamp = self._db_stamp(src_path)
            dst_path = os.path.join(self.decrypt_dir, f"{db_name}.sqlite")
            stamp_file = dst_path + ".stamp"
            cached_path = self._active_paths.get(db_name, dst_path)
            need_decrypt = True
            if self._stamps.get(db_name) == stamp and os.path.isfile(cached_path):
                need_decrypt = False
            elif os.path.isfile(dst_path) and os.path.isfile(stamp_file):
                try:
                    with open(stamp_file, "r", encoding="utf-8") as sfp:
                        if json.load(sfp) == list(stamp):
                            self._stamps[db_name] = stamp
                            self._active_paths[db_name] = dst_path
                            cached_path = dst_path
                            need_decrypt = False
                except Exception:
                    pass

            if need_decrypt:
                ek = bytes.fromhex(str(entry["enc_key"]))
                rsz = int(entry["reserve_sz"])
                # Re-verify HMAC in case salt stayed cached across a key rotation.
                hk = bytes.fromhex(str(entry["hmac_key"]))
                hsz = int(entry["hmac_sz"])
                if not _verify_page1_hmac(p1, hk, rsz, hsz):
                    self._load_or_extract_keys(force_scan=True)
                    entry = self._keys.get(salt_hex)
                    if entry is None:
                        raise RuntimeError("QQ database keys could not be verified. Ensure QQ for Windows is open and logged in.")
                    ek = bytes.fromhex(str(entry["enc_key"]))
                    rsz = int(entry["reserve_sz"])
                written = _decrypt_sqlite_with_wal(src_path, dst_path, ek, rsz)
                self._stamps[db_name] = stamp
                self._active_paths[db_name] = written
                cached_path = written
                if written == dst_path:
                    try:
                        with open(stamp_file, "w", encoding="utf-8") as sfp:
                            json.dump(list(stamp), sfp)
                    except OSError:
                        pass
            conn = sqlite3.connect(f"file:{cached_path}?mode=ro", uri=True)
            conn.row_factory = sqlite3.Row
            return conn

    def _refresh_self_identity(self) -> None:
        try:
            conn = self.open_db("profile_info.db")
            try:
                row = conn.execute(
                    "SELECT [1000], [20002], [20009] FROM profile_info_v6 WHERE [1002] = ? LIMIT 1",
                    (int(self.uin),),
                ).fetchone()
                if row is not None:
                    self.uid = _safe_str(row[0]).strip()
                    self.nickname = _safe_str(row[1]).strip() or _safe_str(row[2]).strip()
            finally:
                conn.close()
        except Exception:
            pass

    @property
    def display(self) -> str:
        if self.nickname and self.nickname != self.uin:
            return f"{self.nickname} ({self.uin})"
        return self.uin

    def _profile_maps(self) -> Tuple[Dict[str, Tuple[str, str, str]], Dict[str, Tuple[str, str, str]]]:
        """Return (by_uid, by_uin) mapping to (uin_str, remark, nick)."""
        by_uid: Dict[str, Tuple[str, str, str]] = {}
        by_uin: Dict[str, Tuple[str, str, str]] = {}
        try:
            conn = self.open_db("profile_info.db")
            try:
                rows = conn.execute(
                    "SELECT [1000], [1002], [20002], [20009] FROM profile_info_v6"
                ).fetchall()
                for r in rows:
                    uid = _safe_str(r[0]).strip()
                    uin_s = str(r[1]) if r[1] else ""
                    nick = _safe_str(r[2]).strip()
                    remark = _safe_str(r[3]).strip()
                    if uid:
                        by_uid[uid] = (uin_s, remark, nick)
                    if uin_s:
                        by_uin[uin_s] = (uid, remark, nick)
            finally:
                conn.close()
        except Exception:
            pass
        return by_uid, by_uin

    def _group_map(self) -> Dict[str, Tuple[str, str, int]]:
        """Return gid_str -> (remark, group_name, member_count)."""
        out: Dict[str, Tuple[str, str, int]] = {}
        try:
            conn = self.open_db("group_info.db")
            try:
                rows = conn.execute(
                    "SELECT [60001], [60007], [60026], [60006] FROM group_list"
                ).fetchall()
                for r in rows:
                    gid = str(r[0]) if r[0] else ""
                    if not gid:
                        continue
                    gname = _safe_str(r[1]).strip()
                    gremark = _safe_str(r[2]).strip()
                    mcnt = int(r[3] or 0)
                    out[gid] = (gremark, gname, mcnt)
            finally:
                conn.close()
        except Exception:
            pass
        return out

    def status_payload(self) -> Dict[str, Any]:
        self._load_or_extract_keys()
        dbs = self._all_encrypted_dbs()
        keys_loaded = len(self._keys)
        if keys_loaded == 0:
            raise RuntimeError(
                "QQ database keys could not be extracted. Ensure QQ for Windows (NTQQ) is open and logged in."
            )
        if not self.nickname:
            self._refresh_self_identity()
        _, all_pids = _find_qq_pids()
        latest_at: Optional[str] = None
        try:
            conn = self.open_db("nt_msg.db")
            try:
                row = conn.execute("SELECT MAX([40050]) FROM recent_contact_v3_table").fetchone()
                if row and row[0]:
                    latest_at = _iso_utc(row[0]) or None
            finally:
                conn.close()
        except Exception:
            pass
        return {
            "account": self.display,
            "uin": self.uin,
            "uid": self.uid,
            "nickname": self.nickname,
            "display": self.display,
            "qqRunning": len(all_pids) > 0,
            "keysLoaded": keys_loaded,
            "dbTotal": len(dbs),
            "listening": self._listening,
            "liveSync": "active",
            "latestMessageAt": latest_at,
        }

    def list_contacts(self, search: Optional[str], limit: int) -> List[Dict[str, Any]]:
        conn = self.open_db("profile_info.db")
        try:
            rows = conn.execute(
                "SELECT b.[1000], COALESCE(b.[1002], p.[1002]), p.[20002], p.[20009] "
                "FROM buddy_list b "
                "LEFT JOIN profile_info_v6 p ON p.[1000] = b.[1000]"
            ).fetchall()
        finally:
            conn.close()
        q = (search or "").strip().lower()
        items: List[Dict[str, Any]] = []
        seen = set()
        for r in rows:
            uid = _safe_str(r[0]).strip()
            uin_s = str(r[1]) if r[1] else ""
            if not uin_s or uin_s in seen:
                continue
            seen.add(uin_s)
            nick = _safe_str(r[2]).strip()
            remark = _safe_str(r[3]).strip()
            display_name = remark or nick or uin_s
            orig_nick = nick if (remark and nick and nick != remark) else ""
            if q and q not in display_name.lower() and q not in nick.lower() and q not in remark.lower() and q not in uin_s:
                continue
            items.append({
                "id": f"private:{uin_s}",
                "userId": uin_s,
                "uid": uid,
                "name": display_name,
                "remark": remark,
                "nickname": nick,
                "origNickname": orig_nick,
            })
        items.sort(key=lambda x: (not bool(x["remark"]), x["name"].strip().lower(), x["userId"]))
        return items[:limit]

    def list_groups(self, search: Optional[str], limit: int) -> List[Dict[str, Any]]:
        gmap = self._group_map()
        q = (search or "").strip().lower()
        items: List[Dict[str, Any]] = []
        for gid, (remark, gname, mcnt) in gmap.items():
            display_name = remark or gname or f"Group {gid}"
            if q and q not in display_name.lower() and q not in gname.lower() and q not in gid:
                continue
            items.append({
                "id": f"group:{gid}",
                "groupId": gid,
                "name": display_name,
                "groupName": gname,
                "remark": remark,
                "memberCount": mcnt,
            })
        items.sort(key=lambda x: (not bool(x["remark"]), x["name"].strip().lower(), x["groupId"]))
        return items[:limit]

    def _resolve_group_id(self, raw_chat: str) -> str:
        t = (raw_chat or "").strip()
        if not t:
            raise ValueError("QQ group target is required")
        stripped = re.sub(r"^(?:qq:)?group:", "", t)
        if stripped.isdigit():
            return stripped
        gmap = self._group_map()
        tl = stripped.lower()
        for gid, (remark, gname, _) in gmap.items():
            if remark.lower() == tl or gname.lower() == tl:
                return gid
        for gid, (remark, gname, _) in gmap.items():
            if tl in remark.lower() or tl in gname.lower():
                return gid
        raise ValueError(f"Unknown QQ group: {raw_chat}")

    def list_group_members(self, raw_chat: str, limit: int) -> List[Dict[str, Any]]:
        gid = self._resolve_group_id(raw_chat)
        by_uid, by_uin = self._profile_maps()
        conn = self.open_db("group_info.db")
        try:
            rows = conn.execute(
                "SELECT [1000], [1002], [64003], [20002], [64017] "
                "FROM group_member3 WHERE [60001] = ?",
                (int(gid),),
            ).fetchall()
        finally:
            conn.close()
        role_rank = {"owner": 0, "admin": 1, "member": 2}
        items: List[Dict[str, Any]] = []
        seen = set()
        for r in rows:
            uid = _safe_str(r[0]).strip()
            uin_s = str(r[1]) if r[1] else ""
            if not uin_s and uid in by_uid:
                uin_s = by_uid[uid][0]
            key = uin_s or uid
            if not key or key in seen:
                continue
            seen.add(key)
            card = _safe_str(r[2]).strip()
            nick = _safe_str(r[3]).strip()
            role_code = int(r[4] or 0)
            role = "owner" if role_code == 1 else ("admin" if role_code == 2 else "member")
            friend_remark = ""
            if uid in by_uid:
                _, friend_remark, prof_nick = by_uid[uid]
                if not nick and prof_nick:
                    nick = prof_nick
            if not friend_remark and uin_s in by_uin:
                _, friend_remark, prof_nick = by_uin[uin_s]
                if not nick and prof_nick:
                    nick = prof_nick
            display_name = friend_remark or card or nick or key
            orig_nick = nick if (nick and nick != display_name) else ""
            items.append({
                "id": key,
                "userId": uin_s or key,
                "name": display_name,
                "remark": friend_remark,
                "card": card,
                "nickname": nick,
                "origNickname": orig_nick,
                "role": role,
            })
        items.sort(key=lambda m: (role_rank.get(m["role"], 2), not bool(m["remark"]), m["name"].strip().lower(), m["id"]))
        return items[:limit]

    def list_chats(self, limit: int) -> List[Dict[str, Any]]:
        by_uid, by_uin = self._profile_maps()
        gmap = self._group_map()
        conn = self.open_db("nt_msg.db")
        try:
            rows = conn.execute(
                "SELECT [40010], [40021], [40030], [40033], [40050], [40051], "
                "[40090], [40093], [40094], [41106], [41107], [41114] "
                "FROM recent_contact_v3_table ORDER BY [40050] DESC LIMIT ?",
                (max(limit * 2, limit + 20),),
            ).fetchall()
        finally:
            conn.close()

        items: List[Dict[str, Any]] = []
        seen = set()
        for r in rows:
            chat_type = int(r[0] or 0)
            peer_uid = _safe_str(r[1]).strip()
            peer_uin = str(r[2]) if r[2] else ""
            sender_uin = str(r[3]) if r[3] else ""
            msg_time = r[4]
            summary_blob = r[5]
            send_nick = _safe_str(r[6]).strip()
            send_member_name = _safe_str(r[7]).strip()
            peer_name = _safe_str(r[8]).strip()
            unread = int(r[9] or r[10] or r[11] or 0)

            if chat_type == 2:
                gid = peer_uid if peer_uid.isdigit() else (peer_uin or peer_uid)
                if not gid:
                    continue
                chat_id = f"group:{gid}"
                g_remark, g_name, _ = gmap.get(gid, ("", "", 0))
                display_name = g_remark or g_name or peer_name or f"Group {gid}"
                kind = "group"
            elif chat_type == 1:
                resolved_uin = peer_uin
                f_remark = ""
                f_nick = ""
                if peer_uid in by_uid:
                    u_s, f_remark, f_nick = by_uid[peer_uid]
                    if not resolved_uin and u_s:
                        resolved_uin = u_s
                if resolved_uin and resolved_uin in by_uin:
                    _, r2, n2 = by_uin[resolved_uin]
                    f_remark = f_remark or r2
                    f_nick = f_nick or n2
                target_id = resolved_uin or peer_uid
                if not target_id:
                    continue
                chat_id = f"private:{target_id}"
                display_name = f_remark or f_nick or peer_name or target_id
                kind = "friend"
            elif chat_type == 8:
                target_id = peer_uin or self.uin
                chat_id = f"private:{target_id}"
                display_name = peer_name or "我的设备 / 文件传输助手"
                kind = "dataline"
            elif chat_type == 103:
                target_id = peer_uin or peer_uid
                if not target_id:
                    continue
                f_remark = ""
                f_nick = ""
                if peer_uid in by_uid:
                    _, f_remark, f_nick = by_uid[peer_uid]
                elif peer_uin in by_uin:
                    _, f_remark, f_nick = by_uin[peer_uin]
                chat_id = f"private:{target_id}"
                display_name = f_remark or peer_name or f_nick or target_id
                kind = "official"
            else:
                # Skip non-chat folder/helper buckets (e.g. chat_type == 7).
                continue

            if chat_id in seen:
                continue
            seen.add(chat_id)

            s_remark = ""
            s_nick = ""
            if sender_uin and sender_uin in by_uin:
                _, s_remark, s_nick = by_uin[sender_uin]
            sender_label = s_remark or send_member_name or send_nick or s_nick or sender_uin

            preview_body = decode_summary_blob(summary_blob)
            preview = preview_body
            if chat_type == 2 and sender_label and sender_uin != self.uin:
                replaced = False
                for raw_prefix in (send_member_name, send_nick, s_nick, sender_uin):
                    if raw_prefix and raw_prefix != sender_label and preview_body.startswith(f"{raw_prefix}: "):
                        preview = f"{sender_label}: {preview_body[len(raw_prefix) + 2:]}"
                        replaced = True
                        break
                if not replaced and not preview_body.startswith(f"{sender_label}:"):
                    preview = f"{sender_label}: {preview_body}" if preview_body else sender_label

            items.append({
                "id": chat_id,
                "name": display_name,
                "kind": kind,
                "unread": unread,
                "preview": preview,
                "lastSender": sender_label,
                "at": _iso_utc(msg_time),
            })
            if len(items) >= limit:
                break
        return items

    def _resolve_chat_target(
        self,
        raw_chat: str,
        by_uid: Dict[str, Tuple[str, str, str]],
        by_uin: Dict[str, Tuple[str, str, str]],
        gmap: Dict[str, Tuple[str, str, int]],
    ) -> Tuple[str, str, str, str]:
        """Return (mode, canonical_id, lookup_key, chat_name) where mode in ('group', 'c2c', 'dataline')."""
        t = (raw_chat or "").strip()
        if not t:
            raise ValueError("QQ chat target is required")

        if t.startswith(("group:", "qq:group:")):
            gid = re.sub(r"^(?:qq:)?group:", "", t)
            g_rem, g_name, _ = gmap.get(gid, ("", "", 0))
            return "group", f"group:{gid}", gid, (g_rem or g_name or f"Group {gid}")

        if t.startswith(("private:", "qq:private:")):
            pid = re.sub(r"^(?:qq:)?private:", "", t)
            if pid == self.uin:
                return "dataline", f"private:{self.uin}", self.uin, "我的设备 / 文件传输助手"
            if pid in by_uin:
                _, rem, nick = by_uin[pid]
                return "c2c", f"private:{pid}", pid, (rem or nick or pid)
            if pid in by_uid:
                uin_s, rem, nick = by_uid[pid]
                cid = uin_s or pid
                return "c2c", f"private:{cid}", pid, (rem or nick or cid)
            return "c2c", f"private:{pid}", pid, pid

        if t in ("我的设备", "文件传输助手", "我的设备 / 文件传输助手", "dataline"):
            return "dataline", f"private:{self.uin}", self.uin, "我的设备 / 文件传输助手"

        if t.isdigit():
            if t in gmap:
                g_rem, g_name, _ = gmap[t]
                return "group", f"group:{t}", t, (g_rem or g_name or f"Group {t}")
            if t == self.uin:
                return "dataline", f"private:{self.uin}", self.uin, "我的设备 / 文件传输助手"
            if t in by_uin:
                _, rem, nick = by_uin[t]
                return "c2c", f"private:{t}", t, (rem or nick or t)
            return "c2c", f"private:{t}", t, t

        # Name / remark match: check groups then friends.
        tl = t.lower()
        for gid, (g_rem, g_name, _) in gmap.items():
            if g_rem.lower() == tl or g_name.lower() == tl:
                return "group", f"group:{gid}", gid, (g_rem or g_name)
        for uin_s, (_, rem, nick) in by_uin.items():
            if rem.lower() == tl or nick.lower() == tl:
                return "c2c", f"private:{uin_s}", uin_s, (rem or nick or uin_s)
        for gid, (g_rem, g_name, _) in gmap.items():
            if tl in g_rem.lower() or tl in g_name.lower():
                return "group", f"group:{gid}", gid, (g_rem or g_name)
        for uin_s, (_, rem, nick) in by_uin.items():
            if tl in rem.lower() or tl in nick.lower():
                return "c2c", f"private:{uin_s}", uin_s, (rem or nick or uin_s)
        raise ValueError(f"Unknown QQ conversation target: {raw_chat}")

    def _format_msg_row(
        self,
        row: Any,
        canonical_chat: str,
        chat_name: str,
        is_group: bool,
        by_uid: Dict[str, Tuple[str, str, str]],
        by_uin: Dict[str, Tuple[str, str, str]],
        name_lookup: Dict[str, str],
        row_lookup: Optional[Callable[[Optional[str], Optional[int]], Optional[bytes]]] = None,
    ) -> Dict[str, Any]:
        msg_id = str(row["c40001"])
        msg_seq = int(row["c40003"] or 0)
        sender_uid = _safe_str(row["c40020"]).strip()
        sender_uin = str(row["c40033"]) if row["c40033"] else ""
        if not sender_uin and sender_uid in by_uid:
            sender_uin = by_uid[sender_uid][0]
        send_nick = _safe_str(row["c40090"]).strip()
        send_member_name = _safe_str(row["c40093"]).strip()
        msg_time = row["c40050"]
        elem_blob = row["c40800"]

        own = (sender_uin == self.uin) or (bool(self.uid) and sender_uid == self.uid)
        friend_remark = ""
        prof_nick = ""
        if sender_uid in by_uid:
            _, friend_remark, prof_nick = by_uid[sender_uid]
        if not friend_remark and sender_uin in by_uin:
            _, r2, n2 = by_uin[sender_uin]
            friend_remark = friend_remark or r2
            prof_nick = prof_nick or n2

        if own:
            author = self.nickname or send_member_name or send_nick or self.uin
        else:
            author = friend_remark or send_member_name or send_nick or prof_nick or sender_uin or sender_uid or "QQ"

        text, msg_type, attachments, quoted_id, extra = decode_msg_elements_rich(
            elem_blob, name_lookup, self.media_idx, row_lookup
        )
        out: Dict[str, Any] = {
            "id": msg_id,
            "seq": msg_seq,
            "chat": canonical_chat,
            "chatName": chat_name,
            "group": is_group,
            "senderId": sender_uin or sender_uid,
            "author": author,
            "own": own,
            "text": text,
            "messageType": msg_type,
            "attachments": attachments,
            "at": _iso_utc(msg_time),
        }
        if quoted_id:
            out["quotedMessageId"] = quoted_id
        for key in (
            "filePath", "fileName", "fileSize", "url", "title",
            "description", "card", "location", "quotedMessage", "forwardedMessages",
        ):
            val = extra.get(key)
            if val is not None and val != "" and val != []:
                out[key] = val
        return out

    def list_messages(self, raw_chat: str, limit: int, offset: int = 0) -> Dict[str, Any]:
        by_uid, by_uin = self._profile_maps()
        gmap = self._group_map()
        name_lookup: Dict[str, str] = {}
        for uin_s, (uid, rem, nick) in by_uin.items():
            label = rem or nick or uin_s
            name_lookup[uin_s] = label
            if uid:
                name_lookup[uid] = label

        mode, canonical_id, lookup_key, chat_name = self._resolve_chat_target(raw_chat, by_uid, by_uin, gmap)
        select_cols = (
            "[40001] AS c40001, [40003] AS c40003, [40020] AS c40020, "
            "[40021] AS c40021, [40030] AS c40030, [40033] AS c40033, "
            "[40050] AS c40050, [40090] AS c40090, [40093] AS c40093, [40800] AS c40800"
        )
        conn = self.open_db("nt_msg.db")
        try:
            tbl = "group_msg_table" if mode == "group" else ("dataline_msg_table" if mode == "dataline" else "c2c_msg_table")
            if mode == "group":
                gid_int = int(lookup_key) if lookup_key.isdigit() else -1
                rows = conn.execute(
                    f"SELECT {select_cols} FROM group_msg_table "
                    f"WHERE [40027] = ? OR [40021] = ? "
                    f"ORDER BY [40050] DESC, [40001] DESC LIMIT ? OFFSET ?",
                    (gid_int, lookup_key, limit, offset),
                ).fetchall()
            elif mode == "dataline":
                rows = conn.execute(
                    f"SELECT {select_cols} FROM dataline_msg_table "
                    f"ORDER BY [40050] DESC, [40001] DESC LIMIT ? OFFSET ?",
                    (limit, offset),
                ).fetchall()
            else:
                uid_cand = ""
                uin_int = -1
                if lookup_key.isdigit():
                    uin_int = int(lookup_key)
                    if lookup_key in by_uin:
                        uid_cand = by_uin[lookup_key][0]
                else:
                    uid_cand = lookup_key
                    if lookup_key in by_uid and by_uid[lookup_key][0].isdigit():
                        uin_int = int(by_uid[lookup_key][0])
                rows = conn.execute(
                    f"SELECT {select_cols} FROM c2c_msg_table "
                    f"WHERE ([40030] = ? AND ? > 0) OR ([40021] = ? AND ? != '') "
                    f"ORDER BY [40050] DESC, [40001] DESC LIMIT ? OFFSET ?",
                    (uin_int, uin_int, uid_cand, uid_cand, limit, offset),
                ).fetchall()

            def _lookup_quoted(q_id: Optional[str], q_seq: Optional[int]) -> Optional[bytes]:
                if q_id and q_id.isdigit():
                    qr = conn.execute(f"SELECT [40800] FROM [{tbl}] WHERE [40001] = ? LIMIT 1", (int(q_id),)).fetchone()
                    if qr and qr[0]:
                        return qr[0]
                if q_seq and q_seq > 0:
                    if mode == "group":
                        qr = conn.execute(
                            f"SELECT [40800] FROM [{tbl}] WHERE ([40027] = ? OR [40021] = ?) AND [40003] = ? LIMIT 1",
                            (int(lookup_key) if lookup_key.isdigit() else -1, lookup_key, q_seq),
                        ).fetchone()
                    else:
                        qr = conn.execute(f"SELECT [40800] FROM [{tbl}] WHERE [40003] = ? LIMIT 1", (q_seq,)).fetchone()
                    if qr and qr[0]:
                        return qr[0]
                return None

            # Chronological order (oldest -> newest)
            rows_chrono = list(reversed(rows))
            items = [
                self._format_msg_row(r, canonical_id, chat_name, mode == "group", by_uid, by_uin, name_lookup, _lookup_quoted)
                for r in rows_chrono
            ]
        finally:
            conn.close()
        return {"chat": canonical_id, "items": items}

    def download_media(self, raw_chat: str, message_id: str, save_dir: Optional[str] = None) -> Dict[str, Any]:
        by_uid, by_uin = self._profile_maps()
        gmap = self._group_map()
        name_lookup: Dict[str, str] = {}
        for uin_s, (uid, rem, nick) in by_uin.items():
            label = rem or nick or uin_s
            name_lookup[uin_s] = label
            if uid:
                name_lookup[uid] = label
        mode, _, _, _ = self._resolve_chat_target(raw_chat, by_uid, by_uin, gmap)
        tbl = "group_msg_table" if mode == "group" else ("dataline_msg_table" if mode == "dataline" else "c2c_msg_table")
        mid_s = (message_id or "").strip()
        if not mid_s:
            raise ValueError("messageId is required")
        conn = self.open_db("nt_msg.db")
        try:
            row = None
            if mid_s.isdigit():
                row = conn.execute(
                    f"SELECT [40800] FROM [{tbl}] WHERE [40001] = ? OR [40003] = ? LIMIT 1",
                    (int(mid_s), int(mid_s)),
                ).fetchone()
            if row is None or not row[0]:
                raise ValueError(f"QQ message {mid_s} was not found in {raw_chat}")
            blob = row[0]
        finally:
            conn.close()

        _, msg_type, attachments, _, _ = decode_msg_elements_rich(blob, name_lookup, self.media_idx, None)
        if not attachments:
            return {"path": None, "exists": False, "bytes": 0, "kind": msg_type, "name": None, "url": None}
        att = attachments[0]
        p = _safe_str(att.get("path")).strip()
        url = _safe_str(att.get("url")).strip()
        kind = _safe_str(att.get("kind")) or msg_type
        name = _safe_str(att.get("name")).strip() or f"qq_{mid_s}"
        if p and os.path.isfile(p):
            return {
                "path": p,
                "exists": True,
                "bytes": os.path.getsize(p),
                "kind": kind,
                "name": name,
                "url": url or None,
            }
        if url.startswith(("http://", "https://")):
            target_dir = save_dir or self.media_dir
            os.makedirs(target_dir, exist_ok=True)
            safe_name = re.sub(r'[<>:"/\\|?*]+', "_", name)[:120]
            if "." not in safe_name:
                safe_name += ".jpg" if kind in ("image", "sticker") else ".bin"
            dest = os.path.join(target_dir, f"{mid_s}_{safe_name}")
            if not os.path.isfile(dest):
                req = urllib.request.Request(url, headers={"User-Agent": "QQ/9.9"})
                with urllib.request.urlopen(req, timeout=20) as resp:
                    data = resp.read(50 * 1024 * 1024)
                with open(dest, "wb") as fp:
                    fp.write(data)
            return {
                "path": dest,
                "exists": os.path.isfile(dest),
                "bytes": os.path.getsize(dest) if os.path.isfile(dest) else 0,
                "kind": kind,
                "name": name,
                "url": url,
            }
        return {"path": None, "exists": False, "bytes": 0, "kind": kind, "name": name, "url": None}

    def directory_snapshot(self) -> Tuple[str, int, int]:
        groups = self.list_groups(None, 500)
        contacts = self.list_contacts(None, 500)
        parts = sorted(
            [f"g:{g['groupId']}:{g['name']}" for g in groups]
            + [f"f:{c['userId']}:{c['name']}" for c in contacts]
        )
        digest = hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()[:16]
        return digest, len(groups), len(contacts)

    def _seed_high_water_marks(self) -> None:
        conn = self.open_db("nt_msg.db")
        try:
            for tbl in ("group_msg_table", "c2c_msg_table", "dataline_msg_table"):
                row = conn.execute(
                    f"SELECT [40050], [40001] FROM [{tbl}] ORDER BY [40050] DESC, [40001] DESC LIMIT 1"
                ).fetchone()
                if row and row[0] is not None and row[1] is not None:
                    self._hw_marks[tbl] = (int(row[0]), int(row[1]))
                else:
                    self._hw_marks[tbl] = (0, 0)
        finally:
            conn.close()
        self._last_msg_stamp = self._db_stamp(os.path.join(self.nt_db_dir, "nt_msg.db"))

    def start_listening(self) -> Dict[str, Any]:
        if not self._listening:
            self._seed_high_water_marks()
            self._listening = True
            self._watch_thread = threading.Thread(
                target=self._watch_loop,
                name=f"orsus-qqauto-watch-{self.uin}",
                daemon=True,
            )
            self._watch_thread.start()
        with self._events_lock:
            seq = self._event_seq
        return {"listening": True, "seq": seq}

    def _watch_loop(self) -> None:
        msg_db_path = os.path.join(self.nt_db_dir, "nt_msg.db")
        while not self._stop_event.wait(1.0):
            try:
                cur_stamp = self._db_stamp(msg_db_path)
                if cur_stamp == self._last_msg_stamp:
                    continue
                self._last_msg_stamp = cur_stamp
                self._check_new_messages()
            except Exception as exc:
                print(f"[orsus-qqauto] watcher tick note: {exc}", file=sys.stderr)

    def _check_new_messages(self) -> None:
        by_uid, by_uin = self._profile_maps()
        gmap = self._group_map()
        name_lookup: Dict[str, str] = {}
        for uin_s, (uid, rem, nick) in by_uin.items():
            label = rem or nick or uin_s
            name_lookup[uin_s] = label
            if uid:
                name_lookup[uid] = label

        select_cols = (
            "[40001] AS c40001, [40003] AS c40003, [40020] AS c40020, "
            "[40021] AS c40021, [40027] AS c40027, [40030] AS c40030, [40033] AS c40033, "
            "[40050] AS c40050, [40090] AS c40090, [40093] AS c40093, [40800] AS c40800"
        )
        new_items: List[Dict[str, Any]] = []
        conn = self.open_db("nt_msg.db")
        try:
            for tbl in ("group_msg_table", "c2c_msg_table", "dataline_msg_table"):
                hw_t, hw_id = self._hw_marks.get(tbl, (0, 0))
                rows = conn.execute(
                    f"SELECT {select_cols} FROM [{tbl}] "
                    f"WHERE [40050] > ? OR ([40050] = ? AND [40001] > ?) "
                    f"ORDER BY [40050] ASC, [40001] ASC LIMIT 100",
                    (hw_t, hw_t, hw_id),
                ).fetchall()
                for r in rows:
                    rt = int(r["c40050"] or 0)
                    rid = int(r["c40001"] or 0)
                    if (rt, rid) > (hw_t, hw_id):
                        hw_t, hw_id = rt, rid
                    if tbl == "group_msg_table":
                        gid = str(r["c40027"] or r["c40021"] or "")
                        g_rem, g_name, _ = gmap.get(gid, ("", "", 0))
                        canon = f"group:{gid}"
                        cname = g_rem or g_name or f"Group {gid}"
                        is_grp = True
                    elif tbl == "dataline_msg_table":
                        canon = f"private:{self.uin}"
                        cname = "我的设备 / 文件传输助手"
                        is_grp = False
                    else:
                        peer_uin = str(r["c40030"]) if r["c40030"] else ""
                        peer_uid = _safe_str(r["c40021"]).strip()
                        f_rem, f_nick = "", ""
                        if peer_uid in by_uid:
                            u_s, f_rem, f_nick = by_uid[peer_uid]
                            if not peer_uin and u_s:
                                peer_uin = u_s
                        if peer_uin in by_uin:
                            _, r2, n2 = by_uin[peer_uin]
                            f_rem = f_rem or r2
                            f_nick = f_nick or n2
                        tid = peer_uin or peer_uid
                        canon = f"private:{tid}"
                        cname = f_rem or f_nick or tid
                        is_grp = False
                    new_items.append(self._format_msg_row(r, canon, cname, is_grp, by_uid, by_uin, name_lookup))
                self._hw_marks[tbl] = (hw_t, hw_id)
        finally:
            conn.close()

        for msg in new_items:
            with self._events_lock:
                self._event_seq += 1
                entry = {"seq": self._event_seq, "kind": "message", "data": msg}
                self._events.append(entry)
                if len(self._events) > 2000:
                    self._events = self._events[-2000:]
            _emit({"jsonrpc": "2.0", "method": "event.message", "params": entry})

    def poll_events(self, since_seq: Optional[int]) -> Dict[str, Any]:
        if not self._listening:
            self.start_listening()
        with self._events_lock:
            current_seq = self._event_seq
            if since_seq is None:
                batch: List[Dict[str, Any]] = []
            else:
                batch = [e for e in self._events if e["seq"] > since_seq]
        digest, group_count, friend_count = self.directory_snapshot()
        return {
            "seq": current_seq,
            "events": batch,
            "directory": {"digest": digest, "groupCount": group_count, "friendCount": friend_count},
        }

    def close(self) -> None:
        self._stop_event.set()
        self._listening = False


class _QqWorkerApp:
    def __init__(self, state_dir: str) -> None:
        self._state_dir = state_dir
        self._runtimes: Dict[str, _QqAccountRuntime] = {}
        self._lock = threading.Lock()

    def _runtime(self, account: Optional[str] = None) -> _QqAccountRuntime:
        req = (account or "").strip()
        req_num = re.sub(r"^(?:QQ\s*)?", "", req)
        discovered = _discover_nt_accounts()
        if not discovered:
            raise RuntimeError(
                "No local NTQQ account database was found under Documents/Tencent Files. "
                "Open and sign in to QQ for Windows first."
            )
        chosen: Optional[Tuple[str, str, int]] = None
        if req_num:
            for item in discovered:
                if item[0] == req_num:
                    chosen = item
                    break
            if chosen is None:
                raise RuntimeError(f"Local QQ account {req_num} was not found under Tencent Files.")
        else:
            chosen = discovered[0]

        uin, nt_db, _ = chosen
        with self._lock:
            rt = self._runtimes.get(uin)
            if rt is None:
                rt = _QqAccountRuntime(uin, nt_db, self._state_dir)
                self._runtimes[uin] = rt
            return rt

    def handle(self, method: str, params: Dict[str, Any]) -> Any:
        account = _safe_str(params.get("account")).strip() or None

        if method == "discover":
            discovered = _discover_nt_accounts()
            _, all_pids = _find_qq_pids()
            qq_running = len(all_pids) > 0
            accounts_out: List[Dict[str, Any]] = []
            active_account: Optional[str] = None
            keys_loaded = 0
            db_total = 0
            for idx, (uin, nt_db, _) in enumerate(discovered):
                item: Dict[str, Any] = {
                    "uin": uin,
                    "uid": "",
                    "nickname": "",
                    "display": uin,
                    "dbDir": nt_db,
                    "qqRunning": qq_running,
                    "keysLoaded": 0,
                    "liveSync": "locked",
                }
                if idx == 0 or (account and uin == account):
                    try:
                        rt = self._runtime(uin)
                        dbs = rt._all_encrypted_dbs()
                        kl = len(rt._keys)
                        item["uid"] = rt.uid
                        item["nickname"] = rt.nickname
                        item["display"] = rt.display
                        item["keysLoaded"] = kl
                        item["liveSync"] = "active" if kl > 0 else "locked"
                        if active_account is None:
                            active_account = uin
                            keys_loaded = kl
                            db_total = len(dbs)
                    except Exception as exc:
                        print(f"[orsus-qqauto] discover runtime note ({uin}): {exc}", file=sys.stderr)
                accounts_out.append(item)
            return {
                "accounts": accounts_out,
                "activeAccount": active_account,
                "qqRunning": qq_running,
                "qqPids": all_pids,
                "keysLoaded": keys_loaded,
                "dbTotal": db_total,
            }

        rt = self._runtime(account)

        if method == "status":
            return rt.status_payload()

        if method == "contacts.list":
            limit = max(1, min(int(params.get("limit") or 200), 500))
            search = _safe_str(params.get("search")).strip() or None
            return {"items": rt.list_contacts(search, limit)}

        if method == "groups.list":
            limit = max(1, min(int(params.get("limit") or 200), 500))
            search = _safe_str(params.get("search")).strip() or None
            return {"items": rt.list_groups(search, limit)}

        if method == "groups.members":
            chat = _safe_str(params.get("chat"))
            limit = max(1, min(int(params.get("limit") or 200), 500))
            return {"items": rt.list_group_members(chat, limit)}

        if method == "chats.list":
            limit = max(1, min(int(params.get("limit") or 100), 200))
            return {"items": rt.list_chats(limit)}

        if method == "messages.list":
            chat = _safe_str(params.get("chat"))
            limit = max(1, min(int(params.get("limit") or 50), 200))
            offset = max(0, int(params.get("offset") or 0))
            return rt.list_messages(chat, limit, offset)

        if method == "media.download":
            chat = _safe_str(params.get("chat"))
            message_id = _safe_str(params.get("messageId"))
            save_dir = _safe_str(params.get("saveDir")).strip() or None
            return rt.download_media(chat, message_id, save_dir)

        if method == "listen.start":
            return rt.start_listening()

        if method == "events.poll":
            since_raw = params.get("sinceSeq")
            since_seq = int(since_raw) if isinstance(since_raw, (int, float)) else None
            return rt.poll_events(since_seq)

        raise ValueError(f"Unknown qqauto method: {method}")

    def close(self) -> None:
        with self._lock:
            runtimes = list(self._runtimes.values())
            self._runtimes.clear()
        for rt in runtimes:
            rt.close()


def main() -> int:
    parser = argparse.ArgumentParser(description="Orsus Windows NTQQ (qqauto) read-only worker")
    parser.add_argument("--packages", default=os.environ.get("ORSUS_QQAUTO_PACKAGES", ""))
    parser.add_argument("--state-dir", required=True)
    args = parser.parse_args()

    os.makedirs(args.state_dir, exist_ok=True)
    os.chdir(args.state_dir)
    _bootstrap_packages(args.packages)
    app = _QqWorkerApp(args.state_dir)
    _emit({"jsonrpc": "2.0", "method": "worker.ready", "params": {"pid": os.getpid()}})

    try:
        for raw_line in sys.stdin:
            line = raw_line.strip()
            if not line:
                continue
            req_id = None
            try:
                req = json.loads(line)
                req_id = req.get("id")
                method = str(req.get("method") or "")
                params = req.get("params") if isinstance(req.get("params"), dict) else {}
                if method == "shutdown":
                    _emit({"jsonrpc": "2.0", "id": req_id, "result": {"ok": True}})
                    break
                result = app.handle(method, params)
                _emit({"jsonrpc": "2.0", "id": req_id, "result": result})
            except Exception as exc:
                tb = traceback.format_exc()
                print(f"[orsus-qqauto] error in {line[:120]}:\n{tb}", file=sys.stderr)
                _emit({
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {"code": -32000, "message": str(exc)},
                })
    finally:
        app.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
`
