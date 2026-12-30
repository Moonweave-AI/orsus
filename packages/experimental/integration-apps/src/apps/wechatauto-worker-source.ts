/**
 * Embedded Python 3 worker source driving `wechatauto-replica` (`v1.3.0.14+`) over
 * newline-delimited UTF-8 JSON-RPC on stdin/stdout.
 *
 * Kept as a TypeScript module string so single-file `tsdown` Host bundles always carry the exact
 * worker script without external asset-copy drift; {@link WechatautoSupervisor} materializes it by
 * SHA-256 hash into `<stateDir>/wechatauto_worker_<hash>.py`.
 * @module @moonweaveai/orsus-experimental-integration-apps/wechatauto-worker-source
 */

/** Complete UTF-8 Python source of Orsus's `wechatauto-replica` JSON-RPC daemon worker. */
export const WECHATAUTO_WORKER_PY = String.raw`# -*- coding: utf-8 -*-
"""Orsus dedicated WeChat 4.x worker powered strictly by wechatauto-replica."""

from __future__ import annotations

import argparse
import ctypes
import hashlib
import html
import json
import os
import queue
import re
import site
import sys
import threading
import time
import traceback
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional, Tuple
import xml.etree.ElementTree as ET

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


def _strip_tags(text: str) -> str:
    return html.unescape(re.sub(r"<[^>]+>", "", text)).strip()


_SYSTEM_CONTACTS = {
    "weixin", "notifymessage", "floatbottle", "medianote", "fmessage",
    "qqmail", "qmessage", "tmessage", "qqsync", "feedsapp", "masssendapp",
    "readerapp", "newsapp", "blogapp", "voicevoipapp", "officialaccounts",
    "helper_entry", "brandsessionholder", "brandservicesessionholder",
    "brandsessionholder_weixingoutong", "opencustomerservicemsg",
    "weixinreminder", "mphelper", "exmail_tool",
    "chatroom_session_box", "service_officialaccounts",
    "@placeholder_foldgroup",
}


def _classify_chat_kind(username: str) -> str:
    if not username:
        return "other"
    if username.endswith("@chatroom") or "@im.chatroom" in username:
        return "group"
    if username.startswith("gh_"):
        return "official"
    return "friend"


_GROUP_PREFIX_RE = re.compile(r"^([A-Za-z0-9_@-]{1,64}):\r?\n(.*)$", re.S)
_URL_SCHEMES = {"http", "https", "ftp", "mailto", "file", "weixin"}
_XML_HINT_RE = re.compile(
    r"(?:<\?xml|<(?:msg|appmsg|img|emoji|voicemsg|videomsg|location|voipmsg|VoIPBubbleMsg|sysmsg|revokemsg)\b)",
    re.I,
)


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


def _int_or_zero(val: Any) -> int:
    try:
        return int(str(val).strip())
    except Exception:
        return 0


def _is_placeholder_title(title: str) -> bool:
    t = (title or "").strip()
    if not t:
        return True
    for marker in ("当前版本不支持", "当前微信版本不支持", "请在手机上查看", "当前微信版本过低", "不支持展示该内容"):
        if marker in t:
            return True
    return False


def _is_placeholder_url(url: str) -> bool:
    u = (url or "").strip().lower()
    if not u:
        return True
    if "support.weixin.qq.com/cgi-bin/mmsupport-bin/readtemplate" in u:
        return True
    return False


def _clean_url(url: str) -> str:
    u = html.unescape((url or "").strip())
    if not u or _is_placeholder_url(u):
        return ""
    if u.startswith(("http://", "https://")):
        return u
    return ""


def _xml_text(parent: Optional[ET.Element], path: str) -> str:
    if parent is None:
        return ""
    node = parent.find(path)
    if node is None or node.text is None:
        return ""
    return html.unescape(node.text).strip()


def _attr_val(text: str, name: str) -> str:
    m = re.search(rf'\b{re.escape(name)}="([^"]*)"', text)
    return html.unescape(m.group(1)).strip() if m else ""


def _looks_like_xml(text: str) -> bool:
    return bool(text and _XML_HINT_RE.search(text))


def _refer_type_label(raw_code: str) -> str:
    code = _int_or_zero(raw_code)
    low = code & 0xFFFFFFFF
    if low == 1:
        return "文本"
    if low == 3:
        return "图片"
    if low == 34:
        return "语音"
    if low == 42:
        return "名片"
    if low == 43:
        return "视频"
    if low in (47, 11000):
        return "动画表情"
    if low == 48:
        return "位置"
    if low == 50:
        return "音视频通话"
    return str(code) if code else ""


def _split_group_sender_prefix(raw_content: str) -> Tuple[str, str]:
    """Strip WeChat group sender_wxid + newline prefix before text or XML payloads."""
    if not raw_content:
        return "", ""
    m = _GROUP_PREFIX_RE.match(raw_content)
    if m and m.group(1).lower() not in _URL_SCHEMES:
        return m.group(1), m.group(2)
    return "", raw_content


def _parse_recorditem_xml(record_raw: str) -> Tuple[str, str, List[Dict[str, Any]]]:
    """Unpack WeChat merged-forward <recorditem> XML into (title, desc, forwarded_items)."""
    text = html.unescape((record_raw or "").strip())
    if not text:
        return "", "", []
    start = text.find("<recordinfo")
    if start >= 0:
        text = text[start:]
    items: List[Dict[str, Any]] = []
    rec_title = ""
    rec_desc = ""
    try:
        root = ET.fromstring(text)
        rec_title = _xml_text(root, "title")
        rec_desc = _xml_text(root, "desc")
        dt_map = {
            "1": "text", "2": "image", "3": "audio", "4": "video", "5": "link",
            "6": "location", "8": "file", "17": "forward", "19": "miniapp", "22": "channel",
        }
        for di in root.findall(".//datalist/dataitem"):
            dtype = (di.attrib.get("datatype") or "").strip()
            kind = dt_map.get(dtype, "other")
            sname = _xml_text(di, "sourcename")
            stime = _xml_text(di, "sourcetime")
            dtitle = _xml_text(di, "datatitle")
            ddesc = _xml_text(di, "datadesc")
            dlink = _clean_url(_xml_text(di, "link"))
            dsize = _int_or_zero(_xml_text(di, "datasize"))
            if kind == "file":
                sz = _format_bytes(dsize)
                body = f"[文件] {dtitle or ddesc}" + (f" ({sz})" if sz else "")
            elif kind == "image":
                body = f"[图片] {dtitle or ddesc}".strip()
            elif kind == "video":
                body = f"[视频] {dtitle or ddesc}".strip()
            elif kind == "audio":
                body = f"[语音] {ddesc or dtitle}".strip()
            elif kind == "link":
                body = f"[链接] {dtitle or ddesc}" + (f" — {dlink}" if dlink else "")
            elif kind == "location":
                loc = di.find("locitem")
                lname = _xml_text(loc, "poiname") or _xml_text(loc, "label") or ddesc or dtitle
                body = f"[位置] {lname}".strip()
            elif kind == "miniapp":
                body = f"[小程序] {dtitle or ddesc}".strip()
            elif kind == "channel":
                body = f"[视频号] {dtitle or ddesc}".strip()
            elif kind == "forward":
                body = f"[聊天记录] {dtitle or ddesc}".strip()
            else:
                body = ddesc or dtitle or f"[{kind}]"
            items.append({
                "sender": sname,
                "time": stime,
                "text": body,
                "kind": kind,
                **({"url": dlink} if dlink else {}),
            })
            if len(items) >= 40:
                break
    except Exception:
        pass
    return rec_title, rec_desc, items


def _parse_rich_content(raw_content: str, raw_type: str, depth: int = 0) -> Tuple[str, str, Dict[str, Any]]:
    """Classify every WeChat 4.x message type and return (messageType, cleanText, extraMetadata)."""
    text = (raw_content or "").strip()
    rtype = (raw_type or "").strip()
    extra: Dict[str, Any] = {}

    if rtype in ("文本", "1"):
        if "<revokemsg>" in text:
            m = re.search(r"<replacemsg><!\[CDATA\[(.*?)\]\]></replacemsg>", text, re.S)
            return "recall", (m.group(1).strip() if m else "[撤回了一条消息]"), extra
        return "text", text, extra

    if rtype in ("图片", "3") or ("<img " in text and "<appmsg" not in text):
        md5 = _attr_val(text, "md5")
        sz = _int_or_zero(_attr_val(text, "hdlength") or _attr_val(text, "length"))
        w = _int_or_zero(_attr_val(text, "cdnthumbwidth"))
        h = _int_or_zero(_attr_val(text, "cdnthumbheight"))
        dims = f"{w}x{h}" if (w > 0 and h > 0) else ""
        sz_s = _format_bytes(sz)
        meta_bits = [b for b in (dims, sz_s) if b]
        label = f"[图片 ({', '.join(meta_bits)})]" if meta_bits else "[图片]"
        att: Dict[str, Any] = {
            "kind": "image",
            "name": f"{md5[:12]}.jpg" if md5 else "image.jpg",
            "state": "reference",
        }
        if sz > 0:
            att["bytes"] = sz
        if w > 0:
            att["width"] = w
        if h > 0:
            att["height"] = h
        if md5:
            att["md5"] = md5.lower()
        extra["attachments"] = [att]
        return "image", label, extra

    if rtype in ("动画表情", "47", "11000") or ("<emoji " in text and "<appmsg" not in text):
        md5 = _attr_val(text, "md5") or _attr_val(text, "androidmd5")
        desc = _attr_val(text, "desc") or _attr_val(text, "text")
        cdn_url = _clean_url(_attr_val(text, "cdnurl") or _attr_val(text, "thumburl") or _attr_val(text, "externurl"))
        sz = _int_or_zero(_attr_val(text, "len") or _attr_val(text, "externlen"))
        w = _int_or_zero(_attr_val(text, "width"))
        h = _int_or_zero(_attr_val(text, "height"))
        att = {
            "kind": "sticker",
            "name": desc or (f"{md5[:12]}.gif" if md5 else "sticker.gif"),
            "state": "remote" if cdn_url else "reference",
        }
        if sz > 0:
            att["bytes"] = sz
        if w > 0:
            att["width"] = w
        if h > 0:
            att["height"] = h
        if md5:
            att["md5"] = md5.lower()
        if cdn_url:
            att["url"] = cdn_url
            extra["url"] = cdn_url
        extra["attachments"] = [att]
        label = f"[动画表情: {desc}]" if desc else "[动画表情]"
        return "sticker", label, extra

    if rtype in ("语音", "34") or "<voicemsg " in text:
        ms = _int_or_zero(_attr_val(text, "voicelength"))
        sz = _int_or_zero(_attr_val(text, "length"))
        md5 = _attr_val(text, "voicemd5") or _attr_val(text, "md5")
        trantext = _attr_val(text, "trantext")
        sec = round(ms / 1000.0, 1) if ms > 0 else 0
        sec_str = f"{int(sec) if sec == int(sec) else sec}秒" if sec > 0 else ""
        att = {
            "kind": "audio",
            "name": f"voice_{md5[:8]}.wav" if md5 else "voice.wav",
            "state": "reference",
        }
        if sz > 0:
            att["bytes"] = sz
        if sec > 0:
            att["durationSec"] = sec
        if md5:
            att["md5"] = md5.lower()
        extra["attachments"] = [att]
        base = f"[语音 {sec_str}]" if sec_str else "[语音]"
        return "voice", (f"{base} {trantext}" if trantext else base), extra

    if rtype in ("视频", "43") or "<videomsg " in text:
        dur = _int_or_zero(_attr_val(text, "playlength"))
        sz = _int_or_zero(_attr_val(text, "rawlength") or _attr_val(text, "length"))
        md5 = _attr_val(text, "rawmd5") or _attr_val(text, "md5")
        w = _int_or_zero(_attr_val(text, "cdnthumbwidth"))
        h = _int_or_zero(_attr_val(text, "cdnthumbheight"))
        meta_bits = []
        if dur > 0:
            meta_bits.append(f"{dur}秒")
        if w > 0 and h > 0:
            meta_bits.append(f"{w}x{h}")
        sz_s = _format_bytes(sz)
        if sz_s:
            meta_bits.append(sz_s)
        att = {
            "kind": "video",
            "name": f"{md5[:12]}.mp4" if md5 else "video.mp4",
            "state": "reference",
        }
        if sz > 0:
            att["bytes"] = sz
        if dur > 0:
            att["durationSec"] = dur
        if w > 0:
            att["width"] = w
        if h > 0:
            att["height"] = h
        if md5:
            att["md5"] = md5.lower()
        extra["attachments"] = [att]
        label = f"[视频 ({', '.join(meta_bits)})]" if meta_bits else "[视频]"
        return "video", label, extra

    if rtype in ("位置", "48") or "<location " in text:
        poiname = _attr_val(text, "poiname")
        label_s = _attr_val(text, "label")
        city = _attr_val(text, "cityname")
        lat = _attr_val(text, "x")
        lng = _attr_val(text, "y")
        category = _attr_val(text, "poiCategoryTips")
        phone = _attr_val(text, "poiPhone")
        loc: Dict[str, Any] = {}
        if poiname:
            loc["name"] = poiname
        if label_s:
            loc["address"] = label_s
        if city:
            loc["city"] = city
        if lat:
            loc["latitude"] = lat
        if lng:
            loc["longitude"] = lng
        if category:
            loc["category"] = category
        if phone:
            loc["phone"] = phone
        if loc:
            extra["location"] = loc
        parts = []
        if poiname:
            parts.append(poiname)
        if label_s and label_s not in parts:
            parts.append(label_s)
        coord = f" ({lat}, {lng})" if (lat and lng) else ""
        detail = " — ".join(parts)
        return "location", f"[位置] {detail}{coord}".strip(), extra

    if rtype in ("音视频通话", "50") or "<VoIPBubbleMsg>" in text or "<voipmsg" in text:
        m_msg = re.search(r"<msg><!\[CDATA\[(.*?)\]\]></msg>|<msg>([^<]+)</msg>", text, re.S)
        m_room = re.search(r"<room_type><!\[CDATA\[(.*?)\]\]></room_type>|<room_type>([^<]+)</room_type>", text, re.S)
        v_msg = html.unescape((m_msg.group(1) or m_msg.group(2) or "").strip()) if m_msg else ""
        v_room = (m_room.group(1) or m_room.group(2) or "").strip() if m_room else ""
        kind_lbl = "语音通话" if v_room in ("1", "voice") else ("视频通话" if v_room in ("0", "video") else "音视频通话")
        if v_msg:
            return "voip", f"[{kind_lbl}] {v_msg}", extra
        return "voip", (text if text and not text.startswith("<") else f"[{kind_lbl}]"), extra

    if rtype == "红包":
        return "redpacket", (text if text and not text.startswith("<") else "[红包]"), extra

    if rtype in ("系统消息", "10000", "10002") or "<sysmsg" in text or "<revokemsg>" in text:
        if "<revokemsg>" in text or "撤回了一条消息" in text:
            m = re.search(r"<replacemsg><!\[CDATA\[(.*?)\]\]></replacemsg>", text, re.S)
            return "recall", (m.group(1).strip() if m else _strip_tags(text) or "[撤回了一条消息]"), extra
        if "<pat>" in text or "拍了拍" in text:
            tpl = re.search(r"<template><!\[CDATA\[(.*?)\]\]></template>", text, re.S)
            cleaned = _strip_tags(tpl.group(1)) if tpl else _strip_tags(text)
            return "pat", cleaned or "[拍一拍]", extra
        return "system", _strip_tags(text) or "[系统消息]", extra

    # Personal or Official Account contact card (local_type == 42)
    if (
        rtype in ("名片", "42")
        or ("<msg" in text and "<appmsg" not in text and "nickname=" in text and ("username=" in text or "bigheadimgurl=" in text or "certflag=" in text))
    ):
        nick = _attr_val(text, "nickname")
        uname = _attr_val(text, "username")
        alias = _attr_val(text, "alias")
        prov = _attr_val(text, "province")
        city = _attr_val(text, "city")
        sign = _attr_val(text, "sign")
        certflag = _attr_val(text, "certflag")
        certinfo = _attr_val(text, "certinfo")
        official = (certflag not in ("", "0")) or uname.startswith("gh_")
        region = " ".join(p for p in (prov, city) if p)
        card: Dict[str, Any] = {
            "nickname": nick,
            "wxid": uname,
            "official": official,
        }
        if alias:
            card["alias"] = alias
        if region:
            card["region"] = region
        if certinfo:
            card["certInfo"] = certinfo
        if sign:
            card["bio"] = sign
        extra["card"] = card
        tag = "公众号名片" if official else "个人名片"
        handle = alias or uname
        bits = [b for b in (f"{nick} ({handle})" if (nick and handle) else (nick or handle), region, certinfo or sign) if b]
        return "card", f"[{tag}] {' · '.join(bits)}".strip(), extra

    # Composite AppMsg XML (local_type low32 == 49: file, link, mini-program, channel, quote, merged forward, group notice, gift, transfer, redpacket, music, solitaire)
    if "<appmsg" in text:
        xml_start = text.find("<msg")
        if xml_start < 0:
            xml_start = text.find("<appmsg")
        xml_blob = text[xml_start:] if xml_start >= 0 else text
        try:
            root = ET.fromstring(xml_blob)
            appmsg = root if root.tag == "appmsg" else root.find(".//appmsg")
            if appmsg is not None:
                atype_s = _xml_text(appmsg, "type")
                atype = int(atype_s) if atype_s.isdigit() else 0
                raw_title = _xml_text(appmsg, "title")
                title = "" if _is_placeholder_title(raw_title) else raw_title
                des = _xml_text(appmsg, "des")
                url = _clean_url(_xml_text(appmsg, "url") or _xml_text(appmsg, "dataurl"))
                source_name = (
                    _xml_text(appmsg, "sourcedisplayname")
                    or _xml_text(root, ".//appinfo/appname")
                    or _xml_text(appmsg, "weappinfo/sourcedisplayname")
                )

                # File (subtype 6, 74)
                if atype in (6, 74):
                    fname = raw_title or _xml_text(appmsg, "appattach/filename")
                    fsize = _int_or_zero(_xml_text(appmsg, "appattach/totallen"))
                    fext = _xml_text(appmsg, "appattach/fileext")
                    fmd5 = _xml_text(appmsg, "md5") or _xml_text(appmsg, "appattach/md5")
                    sz_s = _format_bytes(fsize)
                    att = {
                        "kind": "file",
                        "name": fname or (f"file.{fext}" if fext else "file"),
                        "state": "reference",
                    }
                    if fsize > 0:
                        att["bytes"] = fsize
                    if fmd5:
                        att["md5"] = fmd5.lower()
                    extra["attachments"] = [att]
                    if fname:
                        extra["fileName"] = fname
                    if fsize > 0:
                        extra["fileSize"] = fsize
                    label = f"[文件] {fname}" + (f" ({sz_s})" if sz_s else "") if fname else "[文件]"
                    return "file", label, extra

                # Custom sticker attachment (subtype 8)
                if atype == 8:
                    emd5 = _xml_text(appmsg, "appattach/emoticonmd5") or _xml_text(appmsg, "md5")
                    esz = _int_or_zero(_xml_text(appmsg, "appattach/totallen"))
                    att = {"kind": "sticker", "name": f"{emd5[:12]}.gif" if emd5 else "sticker.gif", "state": "reference"}
                    if esz > 0:
                        att["bytes"] = esz
                    if emd5:
                        att["md5"] = emd5.lower()
                    extra["attachments"] = [att]
                    return "sticker", "[动画表情]", extra

                # Real-time location sharing (subtype 17)
                if atype == 17:
                    return "location", f"[位置共享] {title or des or '发起了位置共享'}", extra

                # Merged forward chat history / WeChat Note (subtype 19, 24, 135)
                if atype in (19, 24, 135):
                    rec_raw = _xml_text(appmsg, "recorditem")
                    rec_title, rec_desc, fwd_items = _parse_recorditem_xml(rec_raw)
                    head_title = title or rec_title or ("微信笔记" if atype == 24 else "聊天记录")
                    if head_title:
                        extra["title"] = head_title
                    if fwd_items:
                        extra["forwardedMessages"] = fwd_items
                        lines = [f"[合并转发] {head_title}"]
                        for fi in fwd_items[:15]:
                            who = fi.get("sender") or ""
                            when = fi.get("time") or ""
                            prefix = f"{who} ({when})" if (who and when) else (who or when)
                            lines.append(f"  · {prefix}: {fi.get('text', '')}" if prefix else f"  · {fi.get('text', '')}")
                        if len(fwd_items) > 15:
                            lines.append(f"  … 等共 {len(fwd_items)} 条")
                        return "forward", "\n".join(lines), extra
                    summary = f"{head_title}\n{des or rec_desc}".strip() if (des or rec_desc) else head_title
                    return "forward", f"[合并转发] {summary}", extra

                # Quote / Reply (subtype 57)
                if atype == 57:
                    refer = appmsg.find(".//refermsg")
                    r_name = _xml_text(refer, "displayname")
                    r_type = _xml_text(refer, "type")
                    r_svrid = _xml_text(refer, "svrid")
                    r_raw = _xml_text(refer, "content")
                    r_kind = "text"
                    r_clean = ""
                    if r_raw:
                        if depth < 2 and (_looks_like_xml(r_raw) or r_type not in ("", "1")):
                            r_kind, r_clean, _ = _parse_rich_content(r_raw, _refer_type_label(r_type), depth=depth + 1)
                        else:
                            r_clean = _strip_tags(r_raw)
                    if r_clean or r_name:
                        extra["quotedMessage"] = {
                            "sender": r_name,
                            "text": r_clean,
                            "messageType": r_kind,
                            **({"id": r_svrid} if r_svrid else {}),
                        }
                    reply_body = raw_title or des
                    if r_clean:
                        r_short = r_clean[:160] + ("…" if len(r_clean) > 160 else "")
                        quote_line = f"> 引用 {r_name}: {r_short}" if r_name else f"> 引用: {r_short}"
                        return "quote", f"{reply_body}\n{quote_line}".strip(), extra
                    return "quote", reply_body or "[引用消息]", extra

                # Mini-program (subtype 33, 36, 44, 48, 138)
                if atype in (33, 36, 44, 48, 138) or appmsg.find(".//weappinfo") is not None:
                    weapp = appmsg.find(".//weappinfo")
                    app_label = source_name or _xml_text(weapp, "sourcedisplayname") or _xml_text(weapp, "username")
                    appid = _xml_text(weapp, "appid")
                    pagepath = _xml_text(weapp, "pagepath")
                    if title:
                        extra["title"] = title
                    if des:
                        extra["description"] = des
                    if url:
                        extra["url"] = url
                    if appid or pagepath:
                        extra["card"] = {
                            "appName": app_label,
                            **({"appId": appid} if appid else {}),
                            **({"pagePath": pagepath} if pagepath else {}),
                        }
                    tag = f"小程序 · {app_label}" if app_label else "小程序"
                    body = " — ".join(p for p in (title, des) if p and p != app_label)
                    return "miniapp", f"[{tag}] {body}".strip() if body else f"[{tag}]", extra

                # WeChat Channels / Live / MegaVideo (subtype 50, 51, 52, 54, 63, 77, 82, 113)
                finder_feed = appmsg.find(".//finderFeed") or appmsg.find(".//finderMegaVideo")
                finder_live = appmsg.find(".//finderLive")
                finder_card = appmsg.find(".//finderNameCard")
                if (
                    atype in (50, 51, 52, 54, 63, 77, 82, 113)
                    or finder_feed is not None
                    or finder_live is not None
                    or finder_card is not None
                ):
                    if finder_live is not None:
                        f_nick = _xml_text(finder_live, "nickname")
                        f_desc = _xml_text(finder_live, "desc")
                        f_url = _clean_url(_xml_text(finder_live, "coverUrl") or url)
                        if f_nick:
                            extra["title"] = f_nick
                        if f_desc:
                            extra["description"] = f_desc
                        if f_url:
                            extra["url"] = f_url
                        body = f"@{f_nick}: {f_desc}".strip(": @") if (f_nick or f_desc) else (title or des)
                        return "channel", f"[视频号直播] {body}".strip() if body else "[视频号直播]", extra
                    if finder_card is not None:
                        f_nick = _xml_text(finder_card, "nickname")
                        f_auth = _xml_text(finder_card, "authJob")
                        extra["card"] = {"nickname": f_nick, "auth": f_auth}
                        body = f"{f_nick} · {f_auth}".strip(" ·") if (f_nick or f_auth) else title
                        return "channel", f"[视频号名片] {body}".strip(), extra
                    f_nick = _xml_text(finder_feed, "nickname")
                    f_desc = _xml_text(finder_feed, "desc")
                    f_url = _clean_url(
                        _xml_text(finder_feed, "mediaList/media/url")
                        or _xml_text(finder_feed, "mediaList/media/thumbUrl")
                        or url
                    )
                    if f_nick:
                        extra["title"] = f_nick
                    if f_desc:
                        extra["description"] = f_desc
                    if f_url:
                        extra["url"] = f_url
                    body = f"@{f_nick}: {f_desc}".strip(": @") if (f_nick or f_desc) else (title or des)
                    return "channel", f"[视频号] {body}".strip() if body else "[视频号]", extra

                # Group Solitaire (subtype 53)
                if atype == 53:
                    return "solitaire", f"[群接龙]\n{raw_title or des}".strip(), extra

                # Pat / Status (subtype 62)
                if atype == 62:
                    return "pat", raw_title or des or "[拍一拍]", extra

                # Group Announcement (subtype 87)
                if atype == 87:
                    ann = (
                        _xml_text(appmsg, "textannouncement")
                        or _xml_text(appmsg, "announcement")
                        or _xml_text(appmsg, ".//group_notice_item/content")
                        or title
                        or des
                    )
                    return "announcement", f"[群公告] {ann}".strip(), extra

                # Music / WeChat Listen (subtype 3, 92, 93)
                if atype in (3, 92, 93) or appmsg.find(".//tingListenItem") is not None:
                    singer = _xml_text(appmsg, ".//tingListenItem/musicInfo/singerName") or des
                    music_title = title or _xml_text(appmsg, ".//tingListenItem/musicInfo/songName")
                    if music_title:
                        extra["title"] = music_title
                    if singer:
                        extra["description"] = singer
                    if url:
                        extra["url"] = url
                    body = " — ".join(p for p in (music_title, singer) if p)
                    return "audio", f"[音频/音乐] {body}".strip() if body else "[音频/音乐]", extra

                # WeChat Gift (subtype 124)
                if atype == 124 or appmsg.find(".//ecsgift") is not None:
                    gtitle = _xml_text(appmsg, ".//ecsgift/gifttitle") or _xml_text(appmsg, ".//ecsgift/producttitle") or title
                    gwish = _xml_text(appmsg, ".//ecsgift/wishmessage") or des
                    body = " · ".join(p for p in (gtitle, gwish) if p)
                    return "gift", f"[微信礼物] {body}".strip() if body else "[微信礼物]", extra

                # Transfer (subtype 2000)
                if atype == 2000:
                    fee = _xml_text(appmsg, ".//wcpayinfo/feedesc")
                    memo = _xml_text(appmsg, ".//wcpayinfo/pay_memo")
                    body = " ".join(p for p in (fee, memo) if p) or des or title
                    return "transfer", f"[微信转账] {body}".strip(), extra

                # Red Packet (subtype 2001)
                if atype == 2001:
                    rp = _xml_text(appmsg, ".//wcpayinfo/receivertitle") or _xml_text(appmsg, ".//wcpayinfo/sendertitle") or des or title
                    return "redpacket", f"[微信红包] {rp}".strip(), extra

                # Web Link / Article / Video Share / Generic Card
                if title:
                    extra["title"] = title
                if des:
                    extra["description"] = des
                if url:
                    extra["url"] = url
                tag = f"链接 · {source_name}" if source_name else "链接"
                parts = [p for p in (title, des) if p]
                body = " — ".join(parts)
                if url:
                    return "link", (f"[{tag}] {body}\n{url}" if body else f"[{tag}] {url}"), extra
                if body:
                    return "card", f"[{source_name or '卡片'}] {body}", extra
        except Exception:
            pass

    if text and not text.startswith("<"):
        return ("text" if rtype in ("", "文本", "1") else "other"), text, extra
    return "other", f"[{rtype or '消息'}]", extra


class _GuiExecutor:
    """Single dedicated COM/UIA worker thread for all WeChat GUI operations."""

    def __init__(self) -> None:
        self._q: "queue.Queue[Tuple[Any, queue.Queue]]" = queue.Queue()
        self._stop = threading.Event()
        self._wx = None
        self._thread = threading.Thread(target=self._loop, name="orsus-wechatauto-gui", daemon=True)
        self._thread.start()

    def _loop(self) -> None:
        import uiautomation as auto  # type: ignore

        with auto.UIAutomationInitializerInThread():
            while not self._stop.is_set():
                try:
                    fn, reply_q = self._q.get(timeout=0.5)
                except queue.Empty:
                    continue
                try:
                    res = fn(self)
                    reply_q.put((True, res))
                except Exception as exc:
                    reply_q.put((False, exc))

    def get_wx(self):
        if self._wx is None:
            from wechatauto import WeChat  # type: ignore

            self._wx = WeChat()
        return self._wx

    def call(self, fn, timeout: float = 90.0):
        reply_q: "queue.Queue[Tuple[bool, Any]]" = queue.Queue(maxsize=1)
        self._q.put((fn, reply_q))
        ok, val = reply_q.get(timeout=timeout)
        if not ok:
            raise val
        return val

    def stop(self) -> None:
        self._stop.set()


class _AccountRuntime:
    """Owns WeChatDB, MediaDownloader, MomentDB, Listener, and RecallGuard for one account."""

    def __init__(self, account: Optional[str], state_dir: str) -> None:
        from wechatauto import MediaDownloader, MomentDB, RecallGuard, WeChatDB  # type: ignore
        from wechatauto.db import Listener  # type: ignore

        self._state_dir = state_dir
        os.makedirs(state_dir, exist_ok=True)
        self._requested = (account or "").strip() or None
        workdir = os.path.join(state_dir, "db", self._requested) if self._requested else None
        if workdir:
            os.makedirs(workdir, exist_ok=True)
        self.db = WeChatDB(account=self._requested, workdir=workdir)
        self.account = self.db.account
        self.wxid = self.db.wxid
        self.media_dir = os.path.join(state_dir, "media", self.account)
        os.makedirs(self.media_dir, exist_ok=True)
        self.downloader = MediaDownloader(
            self.db,
            save_dir=self.media_dir,
            image_key_scan_timeout=15.0,
        )
        self.moments_db = MomentDB(self.db)
        self._recall_dir = os.path.join(state_dir, "recall", self.account)
        recall_mirror_dir = os.path.join(self._recall_dir, "mirror")
        recall_media_dir = os.path.join(self._recall_dir, "media")
        os.makedirs(recall_mirror_dir, exist_ok=True)
        os.makedirs(recall_media_dir, exist_ok=True)
        self.recall_guard = RecallGuard(
            self.db,
            mirror_dir=recall_mirror_dir,
            media_dir=recall_media_dir,
            downloader=self.downloader,
            scan=True,
        )
        wm_dir = os.path.join(state_dir, "watermarks")
        os.makedirs(wm_dir, exist_ok=True)
        self.listener = Listener(
            self.db,
            interval=1.0,
            watermark_file=os.path.join(wm_dir, f"{self.account}.json"),
        )
        self._events_lock = threading.Lock()
        self._event_seq = 0
        self._events: List[Dict[str, Any]] = []
        self._listening = False
        self._closing = threading.Event()
        self._listener_init_thread = threading.Thread(
            target=self._init_listener_bg,
            name=f"orsus-wechatauto-listen-init-{self.account}",
            daemon=True,
        )
        self._listener_init_thread.start()

    def _init_listener_bg(self) -> None:
        if self._closing.is_set() or self._listening:
            return
        try:
            orig_on_revoke = self.recall_guard._on_revoke

            def _wrapped_on_revoke(msg: Dict[str, Any]) -> None:
                orig_on_revoke(msg)
                try:
                    chat = _safe_str(msg.get("username") or msg.get("_chat") or msg.get("chat"))
                    if not chat:
                        return
                    norm = self.normalize_message(chat, msg)
                    recalled = self.recall_guard.get_recalled(chat=chat, limit=1)
                    if recalled:
                        orig = _safe_str(recalled[0].get("original_content"))
                        if orig:
                            norm["originalText"] = orig
                    self._push_event("recalled", norm)
                except Exception as exc:
                    print(f"[orsus-wechatauto] recall event notify error: {exc}", file=sys.stderr)

            self.recall_guard._on_revoke = _wrapped_on_revoke  # type: ignore[method-assign]
            self.listener.add_all(self._on_listener_message, discover=True)
            if self._closing.is_set():
                return
            recent_users = [
                _safe_str(s.get("username"))
                for s in self.db.get_sessions(limit=25)
                if _safe_str(s.get("username"))
            ]
            self.recall_guard.start_scan(recent_users)
            self.listener.start()
            self._listening = True
        except Exception as exc:
            print(f"[orsus-wechatauto] background listener init note: {exc}", file=sys.stderr)

    def _push_event(self, kind: str, payload: Dict[str, Any]) -> None:
        with self._events_lock:
            self._event_seq += 1
            entry = {"seq": self._event_seq, "kind": kind, "data": payload}
            self._events.append(entry)
            if len(self._events) > 2000:
                self._events = self._events[-2000:]
        _emit({"jsonrpc": "2.0", "method": f"event.{kind}", "params": entry})

    def _on_listener_message(self, msg: Dict[str, Any], listener: Any) -> None:
        chat = _safe_str(msg.get("_chat") or msg.get("chat") or msg.get("username"))
        if not chat:
            return
        try:
            self.recall_guard.on_msg(msg, listener)
            if chat not in self.recall_guard._scan_users:
                self.recall_guard._scan_users.append(chat)
                if len(self.recall_guard._scan_users) > 60:
                    self.recall_guard._scan_users = self.recall_guard._scan_users[-60:]
        except Exception as exc:
            print(f"[orsus-wechatauto] recall_guard.on_msg note: {exc}", file=sys.stderr)
        norm = self.normalize_message(chat, msg, resolve_media=True)
        self._push_event("message", norm)

    def _find_cached_media(self, chat: str, local_id: int, msg_type: str, extra: Dict[str, Any]) -> Optional[str]:
        safe_prefix = f"{chat}_{local_id}"
        if msg_type == "file":
            fname = _safe_str(extra.get("fileName")).strip()
            atts = extra.get("attachments") or []
            md5 = _safe_str(atts[0].get("md5")) if atts and isinstance(atts[0], dict) else ""
            if fname:
                cands = []
                if md5:
                    cands.append(os.path.join(self.media_dir, md5, f"{safe_prefix}_{fname}"))
                cands.append(os.path.join(self.media_dir, f"{safe_prefix}_{fname}"))
                for p in cands:
                    if os.path.isfile(p):
                        return p
            return None
        exts = {
            "image": ("_h.jpg", "_h.png", ".jpg", ".png", ".gif", ".webp", "_thumb.jpg", "_thumb.png"),
            "voice": (".wav", ".silk"),
            "video": (".mp4",),
        }.get(msg_type, ())
        for ext in exts:
            p = os.path.join(self.media_dir, safe_prefix + ext)
            if os.path.isfile(p):
                return p
        return None

    def _resolve_local_media(self, chat: str, local_id: int, shard: str, msg_type: str, extra: Dict[str, Any]) -> Optional[str]:
        if local_id <= 0 or msg_type not in ("image", "voice", "video", "file"):
            return None
        cached = self._find_cached_media(chat, local_id, msg_type, extra)
        if cached:
            return cached
        try:
            if msg_type == "image":
                out = self.downloader.download_image(chat, local_id, save_dir=self.media_dir, tier="best", shard=shard or None)
            elif msg_type == "voice":
                out = self.downloader.download_voice(chat, local_id, save_dir=self.media_dir, shard=shard or None, to_wav=True)
            elif msg_type == "video":
                out = self.downloader.download_video(chat, local_id, save_dir=self.media_dir, shard=shard or None)
            elif msg_type == "file":
                out = self.downloader.download_file(chat, local_id, save_dir=self.media_dir, shard=shard or None)
            else:
                out = None
            p = _safe_str(out) if out else ""
            return p if (p and os.path.isfile(p)) else None
        except Exception:
            return None

    def normalize_message(
        self,
        chat: str,
        row: Dict[str, Any],
        resolve_media: bool = False,
        media_deadline: Optional[float] = None,
    ) -> Dict[str, Any]:
        nicks = self.db.nickname_map()
        raw_type = _safe_str(row.get("type"))
        raw_content = _safe_str(row.get("content"))
        is_group = _classify_chat_kind(chat) == "group"
        prefix_sender, body_content = _split_group_sender_prefix(raw_content) if is_group else ("", raw_content)
        msg_type, clean_text, extra = _parse_rich_content(body_content, raw_type)

        sender_username = _safe_str(row.get("sender_username")) or prefix_sender
        sender_id = row.get("sender_id")
        from_self = False
        if sender_username:
            from_self = sender_username == self.wxid
        elif sender_id == 2 and not is_group:
            from_self = True

        if from_self:
            self_info = self.db.get_self_info()
            sender_id_str = self.wxid
            sender_name = self_info.get("nick_name") or self_info.get("remark") or self.wxid
        else:
            sender_id_str = sender_username or (chat if not chat.endswith("@chatroom") else str(sender_id or ""))
            sender_name = nicks.get(sender_id_str) or sender_id_str

        chat_name = self.display_name_for(chat, nicks)
        local_id = int(row.get("local_id") or 0)
        shard = _safe_str(row.get("shard"))
        sort_seq = int(row.get("sort_seq") or 0)
        occurred_at = _iso_utc(row.get("create_time"))
        msg_id = f"{chat}:{shard}:{local_id}:{sort_seq}" if shard else f"{chat}:{local_id}:{sort_seq}"

        if resolve_media and msg_type in ("image", "voice", "video", "file"):
            if media_deadline is None or time.monotonic() < media_deadline:
                resolved_path = self._resolve_local_media(chat, local_id, shard, msg_type, extra)
                if resolved_path:
                    extra["filePath"] = resolved_path
                    try:
                        fsize = os.path.getsize(resolved_path)
                    except OSError:
                        fsize = 0
                    atts = extra.get("attachments")
                    if isinstance(atts, list) and atts and isinstance(atts[0], dict):
                        atts[0]["path"] = resolved_path
                        atts[0]["state"] = "local"
                        if fsize > 0 and not atts[0].get("bytes"):
                            atts[0]["bytes"] = fsize
                    else:
                        extra["attachments"] = [{
                            "kind": "audio" if msg_type == "voice" else msg_type,
                            "name": os.path.basename(resolved_path),
                            "path": resolved_path,
                            "bytes": fsize,
                            "state": "local",
                        }]

        payload: Dict[str, Any] = {
            "id": msg_id,
            "localId": local_id,
            "shard": shard,
            "chat": chat,
            "chatName": chat_name,
            "group": _classify_chat_kind(chat) == "group",
            "senderId": sender_id_str,
            "senderName": sender_name,
            "fromSelf": from_self,
            "text": clean_text,
            "rawType": raw_type,
            "messageType": msg_type,
            "occurredAt": occurred_at,
            "sortSeq": sort_seq,
        }
        for key in (
            "attachments", "filePath", "fileName", "fileSize", "url", "title",
            "description", "card", "location", "quotedMessage", "forwardedMessages",
        ):
            val = extra.get(key)
            if val is not None and val != "" and val != []:
                payload[key] = val
        return payload

    def display_name_for(self, username: str, nicks: Optional[Dict[str, str]] = None) -> str:
        if username == "filehelper":
            return "文件传输助手"
        lookup = nicks if nicks is not None else self.db.nickname_map()
        if username in lookup and lookup[username]:
            return lookup[username]
        if username.endswith("@chatroom"):
            g = self.db.group_id_to_name(username)
            if g:
                return g
        return self.db.get_nickname(username) or username

    def resolve_db_target(self, target: str) -> str:
        t = (target or "").strip()
        if not t:
            raise ValueError("WeChat chat target is required")
        if t in ("filehelper", "文件传输助手"):
            return "filehelper"
        if t.startswith("wxid_") or t.endswith("@chatroom") or "@im.chatroom" in t or t.startswith("gh_"):
            return t
        gid = self.db.group_name_to_id(t)
        if gid:
            return gid
        exact_hits = [
            c for c in self.db.search_contact(t)
            if (c.get("remark") or "").strip() == t or (c.get("nick_name") or "").strip() == t or (c.get("username") or "").strip() == t
        ]
        if len(exact_hits) == 1:
            return exact_hits[0]["username"]
        if len(exact_hits) > 1:
            choices = ", ".join(f"{c.get('remark') or c.get('nick_name')} ({c.get('username')})" for c in exact_hits[:5])
            raise ValueError(f"Ambiguous WeChat contact '{t}'; specify exact wxid: {choices}")
        by_nick = self.db.username_by_nickname(t)
        if by_nick:
            return by_nick
        fuzzy = self.db.search_contact(t)
        if len(fuzzy) == 1:
            return fuzzy[0]["username"]
        if len(fuzzy) > 1:
            choices = ", ".join(f"{c.get('remark') or c.get('nick_name')} ({c.get('username')})" for c in fuzzy[:5])
            raise ValueError(f"Multiple contacts match '{t}'; specify exact wxid: {choices}")
        return t

    def resolve_gui_target(self, target: str) -> str:
        db_user = self.resolve_db_target(target)
        if db_user == "filehelper":
            return "文件传输助手"
        return self.display_name_for(db_user)

    def list_contacts(self, search: Optional[str], limit: int) -> List[Dict[str, Any]]:
        conn = self.db._contact_conn()
        if conn is None:
            return []
        try:
            q = (search or "").strip()
            base_where = (
                "local_type IN (1, 5) AND delete_flag = 0 AND verify_flag = 0 "
                "AND username NOT LIKE '%@chatroom' AND username NOT LIKE 'gh_%'"
            )
            order_by = (
                "CASE WHEN TRIM(COALESCE(remark, '')) != '' THEN 0 ELSE 1 END ASC, "
                "TRIM(CASE WHEN TRIM(COALESCE(remark, '')) != '' THEN remark ELSE nick_name END) COLLATE NOCASE ASC, "
                "username ASC"
            )
            fetch_limit = max(limit * 2, limit + 50)
            if q:
                like = f"%{q}%"
                rows = conn.execute(
                    f"SELECT username, nick_name, remark, alias FROM contact "
                    f"WHERE {base_where} "
                    f"AND (nick_name LIKE ? OR remark LIKE ? OR username LIKE ? OR alias LIKE ?) "
                    f"ORDER BY {order_by} LIMIT ?",
                    (like, like, like, like, fetch_limit),
                ).fetchall()
            else:
                rows = conn.execute(
                    f"SELECT username, nick_name, remark, alias FROM contact "
                    f"WHERE {base_where} "
                    f"ORDER BY {order_by} LIMIT ?",
                    (fetch_limit,),
                ).fetchall()
        finally:
            conn.close()
        items: List[Dict[str, Any]] = []
        for r in rows:
            uname = _safe_str(r[0]).strip()
            if not uname or uname in _SYSTEM_CONTACTS or uname.startswith("fake_"):
                continue
            nick = _safe_str(r[1]).strip()
            remark = _safe_str(r[2]).strip()
            alias = _safe_str(r[3]).strip()
            display_name = remark or nick or uname
            orig_nick = nick if (remark and nick and nick != remark) else ""
            items.append({
                "id": uname,
                "wxid": uname,
                "alias": alias,
                "name": display_name,
                "remark": remark,
                "nickname": nick,
                "origNickname": orig_nick,
                "kind": "friend",
            })
            if len(items) >= limit:
                break
        return items

    def contact_remark_maps(self) -> Tuple[Dict[str, str], Dict[str, str]]:
        """Return (nick_to_remark, wxid_to_orig_nick) from contact.db for group preview remark resolution."""
        conn = self.db._contact_conn()
        if conn is None:
            return {}, {}
        nick_to_remark: Dict[str, str] = {}
        ambiguous_nicks = set()
        wxid_to_orig_nick: Dict[str, str] = {}
        try:
            rows = conn.execute(
                "SELECT username, nick_name, remark FROM contact "
                "WHERE delete_flag = 0 AND username NOT LIKE '%@chatroom' AND username NOT LIKE 'gh_%'"
            ).fetchall()
            for r in rows:
                uname = _safe_str(r[0]).strip()
                nick = _safe_str(r[1]).strip()
                remark = _safe_str(r[2]).strip()
                if uname and nick:
                    wxid_to_orig_nick[uname] = nick
                if remark and nick and nick != remark:
                    if nick in nick_to_remark and nick_to_remark[nick] != remark:
                        ambiguous_nicks.add(nick)
                    else:
                        nick_to_remark[nick] = remark
            for dup in ambiguous_nicks:
                nick_to_remark.pop(dup, None)
        except Exception:
            pass
        finally:
            conn.close()
        return nick_to_remark, wxid_to_orig_nick

    def session_sender_wxids(self) -> Dict[str, str]:
        """Return session username -> raw last_msg_sender wxid from session.db."""
        out: Dict[str, str] = {}
        try:
            for rel, path, _ in self.db._db_files:
                if os.path.basename(path) != "session.db":
                    continue
                conn = self.db._open(rel)
                try:
                    rows = conn.execute(
                        "SELECT username, last_msg_sender FROM SessionTable WHERE is_hidden=0"
                    ).fetchall()
                    for r in rows:
                        u = _safe_str(r[0]).strip()
                        snd = _safe_str(r[1]).strip()
                        if u and snd:
                            out[u] = snd
                finally:
                    conn.close()
                break
        except Exception:
            pass
        return out

    def directory_snapshot(self) -> Tuple[str, int, int]:
        groups = self.db.get_groups()
        contacts = self.list_contacts(None, 500)
        parts = sorted(
            [f"g:{g['username']}:{g.get('name', '')}" for g in groups]
            + [f"f:{c['id']}:{c.get('name', '')}" for c in contacts]
        )
        digest = hashlib.sha256("\n".join(parts).encode("utf-8")).hexdigest()[:16]
        return digest, len(groups), len(contacts)

    def poll_events(self, since_seq: Optional[int]) -> Dict[str, Any]:
        with self._events_lock:
            current_seq = self._event_seq
            if since_seq is None:
                # Seed without replaying historical messages.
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
        self._closing.set()
        try:
            if self._listening:
                self.listener.stop()
        except Exception:
            pass
        try:
            self.recall_guard.close()
        except Exception:
            pass


class _WorkerApp:
    def __init__(self, state_dir: str) -> None:
        self._state_dir = state_dir
        self._runtimes: Dict[str, _AccountRuntime] = {}
        self._default_account: Optional[str] = None
        self._gui: Optional[_GuiExecutor] = None
        self._lock = threading.Lock()

    def _gui_exec(self) -> _GuiExecutor:
        if self._gui is None:
            self._gui = _GuiExecutor()
        return self._gui

    def _runtime(self, account: Optional[str] = None) -> _AccountRuntime:
        req = (account or "").strip() or None
        with self._lock:
            if req and req in self._runtimes:
                return self._runtimes[req]
            if req is None and self._default_account and self._default_account in self._runtimes:
                return self._runtimes[self._default_account]
            rt = _AccountRuntime(req, self._state_dir)
            self._runtimes[rt.account] = rt
            if rt.wxid:
                self._runtimes[rt.wxid] = rt
            if req is None:
                self._default_account = rt.account
            return rt

    def handle(self, method: str, params: Dict[str, Any]) -> Any:
        from wechatauto import auto_detect_db_dir, list_accounts  # type: ignore

        account = _safe_str(params.get("account")).strip() or None

        if method == "discover":
            db_dir = auto_detect_db_dir()
            raw_accounts = list(list_accounts() or [])
            accounts = [
                _safe_str(a.get("account") or a.get("wxid")) if isinstance(a, dict) else _safe_str(a)
                for a in raw_accounts
            ]
            accounts = [a for a in accounts if a]
            weixin_pids: List[int] = []
            active_account: Optional[str] = None
            self_info: Dict[str, Any] = {}
            keys_loaded = 0
            db_total = 0
            try:
                rt = self._runtime(account)
                weixin_pids = list(rt.db._find_weixin_pids() or [])
                active_account = rt.account
                self_info = rt.db.get_self_info() or {}
                keys_loaded = len(rt.db._keys)
                db_total = len(rt.db._db_files)
            except Exception as exc:
                print(f"[orsus-wechatauto] discover init note: {exc}", file=sys.stderr)
            return {
                "dbDir": db_dir,
                "accounts": accounts,
                "activeAccount": active_account,
                "selfInfo": self_info,
                "weixinRunning": len(weixin_pids) > 0,
                "weixinPids": weixin_pids,
                "keysLoaded": keys_loaded,
                "dbTotal": db_total,
            }

        rt = self._runtime(account)

        if method == "status":
            pids = list(rt.db._find_weixin_pids() or [])
            info = rt.db.get_self_info() or {}
            keys_loaded = len(rt.db._keys)
            db_total = len(rt.db._db_files)
            if keys_loaded == 0:
                raise RuntimeError(
                    "WeChat database keys could not be extracted. Ensure WeChat for Windows (4.1.12+) is open and logged in."
                )
            sessions = rt.db.get_sessions(limit=1)
            latest_at = _iso_utc(sessions[0].get("last_time")) if sessions else ""
            nick = _safe_str(info.get("nick_name") or info.get("remark")).strip()
            label = f"{nick} ({rt.wxid})" if (nick and nick != rt.wxid) else (rt.wxid or rt.account)
            return {
                "account": label,
                "accountDir": rt.account,
                "wxid": rt.wxid,
                "nickname": nick,
                "keysLoaded": keys_loaded,
                "dbTotal": db_total,
                "unkeyed": list(rt.db.unkeyed or []),
                "weixinRunning": len(pids) > 0,
                "listening": rt._listening,
                "latestMessageAt": latest_at or None,
            }

        if method == "chats.list":
            limit = max(1, min(int(params.get("limit") or 100), 200))
            nicks = rt.db.nickname_map()
            nick_to_remark, wxid_to_orig_nick = rt.contact_remark_maps()
            session_wxids = rt.session_sender_wxids()
            sessions = rt.db.get_sessions(limit=limit)
            rows = []
            for s in sessions:
                uname = _safe_str(s.get("username")).strip()
                if not uname or uname in _SYSTEM_CONTACTS:
                    continue
                is_group = _classify_chat_kind(uname) == "group"
                last_sender_raw = _safe_str(s.get("last_sender")).strip()
                last_sender_wxid = session_wxids.get(uname, "")
                if last_sender_wxid and last_sender_wxid in nicks:
                    resolved_sender = nicks[last_sender_wxid]
                elif last_sender_raw in nicks:
                    resolved_sender = nicks[last_sender_raw]
                elif last_sender_raw in nick_to_remark:
                    resolved_sender = nick_to_remark[last_sender_raw]
                else:
                    resolved_sender = last_sender_raw

                summary = _safe_str(s.get("summary")).strip()
                if summary:
                    s_prefix, s_body = _split_group_sender_prefix(summary)
                    if s_prefix:
                        s_clean = s_body.strip()
                        if _looks_like_xml(s_clean):
                            _, s_clean, _ = _parse_rich_content(s_clean, "")
                        if is_group and s_prefix != rt.wxid:
                            sender_label = nicks.get(s_prefix) or resolved_sender or s_prefix
                            summary = f"{sender_label}: {s_clean}" if s_clean else sender_label
                        else:
                            summary = s_clean
                    elif is_group and ": " in summary:
                        head, rest = summary.split(": ", 1)
                        head_s = head.strip()
                        rest_clean = rest.strip()
                        if _looks_like_xml(rest_clean):
                            _, rest_clean, _ = _parse_rich_content(rest_clean, "")
                        if head_s == rt.wxid:
                            summary = rest_clean
                        else:
                            if head_s in nicks:
                                head_label = nicks[head_s]
                            elif (
                                last_sender_wxid
                                and last_sender_wxid in nicks
                                and last_sender_wxid != rt.wxid
                                and head_s in (last_sender_raw, wxid_to_orig_nick.get(last_sender_wxid, ""))
                            ):
                                head_label = nicks[last_sender_wxid]
                            elif head_s in nick_to_remark:
                                head_label = nick_to_remark[head_s]
                            else:
                                head_label = head_s
                            summary = f"{head_label}: {rest_clean}" if rest_clean else head_label
                    else:
                        if _looks_like_xml(summary):
                            _, summary, _ = _parse_rich_content(summary, "")
                rows.append({
                    "id": uname,
                    "name": rt.display_name_for(uname, nicks),
                    "kind": _classify_chat_kind(uname),
                    "unread": int(s.get("unread") or 0),
                    "preview": summary,
                    "lastSender": resolved_sender,
                    "at": _iso_utc(s.get("last_time")),
                })
            return {"items": rows}

        if method == "groups.list":
            limit = max(1, min(int(params.get("limit") or 200), 500))
            search = _safe_str(params.get("search")).strip().lower()
            groups = rt.db.get_groups()
            rows = []
            for g in groups:
                gid = _safe_str(g.get("username"))
                name = _safe_str(g.get("name")) or gid
                if search and search not in name.lower() and search not in gid.lower():
                    continue
                rows.append({
                    "id": gid,
                    "name": name,
                    "owner": _safe_str(g.get("owner")),
                    "memberCount": int(g.get("member_count") or 0),
                    "kind": "group",
                })
                if len(rows) >= limit:
                    break
            return {"items": rows}

        if method == "contacts.list":
            limit = max(1, min(int(params.get("limit") or 200), 500))
            search = _safe_str(params.get("search")).strip() or None
            return {"items": rt.list_contacts(search, limit)}

        if method == "groups.read":
            chat = rt.resolve_db_target(_safe_str(params.get("chat")))
            limit = max(1, min(int(params.get("limit") or 200), 500))
            members = rt.db.get_group_members(chat)
            rows = []
            for m in members:
                uid = _safe_str(m.get("username")).strip()
                nick = _safe_str(m.get("nick_name")).strip()
                remark = _safe_str(m.get("remark")).strip()
                display_name = remark or nick or uid
                orig_nick = nick if (remark and nick and nick != remark) else ""
                is_owner = bool(m.get("is_owner"))
                rows.append({
                    "id": uid,
                    "name": display_name,
                    "nickname": nick,
                    "remark": remark,
                    "origNickname": orig_nick,
                    "owner": is_owner,
                })
            rows.sort(key=lambda r: (not r["owner"], not bool(r["remark"]), r["name"].strip().lower(), r["id"]))
            return {"items": rows[:limit]}

        if method == "messages.list":
            chat = rt.resolve_db_target(_safe_str(params.get("chat")))
            limit = max(1, min(int(params.get("limit") or 50), 200))
            offset = max(0, int(params.get("offset") or 0))
            raw_rows = rt.db.get_messages(chat, limit=limit, offset=offset)
            deadline = time.monotonic() + 1.5
            items = [rt.normalize_message(chat, r, resolve_media=True, media_deadline=deadline) for r in raw_rows]
            return {"chat": chat, "items": items}

        if method == "media.download":
            chat = rt.resolve_db_target(_safe_str(params.get("chat")))
            local_id = int(params.get("localId") or 0)
            if local_id <= 0:
                raise ValueError("localId must be a positive integer")
            kind = _safe_str(params.get("kind")).strip().lower()
            shard = _safe_str(params.get("shard")).strip() or None
            save_dir = _safe_str(params.get("saveDir")).strip() or rt.media_dir
            os.makedirs(save_dir, exist_ok=True)
            original = bool(params.get("original"))
            if kind == "image":
                if original:
                    out = self._gui_exec().call(
                        lambda _g: rt.downloader.download_image_original(chat, local_id, save_dir=save_dir, shard=shard)
                    )
                else:
                    out = rt.downloader.download_image(chat, local_id, save_dir=save_dir, tier="best", shard=shard)
            elif kind in ("voice", "audio"):
                out = rt.downloader.download_voice(chat, local_id, save_dir=save_dir, to_wav=True)
            elif kind == "video":
                out = rt.downloader.download_video(chat, local_id, save_dir=save_dir)
            elif kind == "file":
                out = rt.downloader.download_file(chat, local_id, save_dir=save_dir)
            elif kind == "forward":
                manifest = rt.downloader.download_forward_files(chat, local_id, save_dir=save_dir, shard=shard)
                return {"manifest": manifest}
            else:
                out = rt.downloader.download_media(chat, local_id, save_dir=save_dir)
            path_str = _safe_str(out) if out else ""
            size = os.path.getsize(path_str) if path_str and os.path.isfile(path_str) else 0
            return {"path": path_str or None, "exists": bool(path_str and os.path.isfile(path_str)), "bytes": size}

        if method == "recalled.list":
            raw_chat = _safe_str(params.get("chat")).strip()
            chat = rt.resolve_db_target(raw_chat) if raw_chat else None
            limit = max(1, min(int(params.get("limit") or 50), 200))
            rows = rt.recall_guard.get_recalled(chat=chat, limit=limit)
            return {"items": rows}

        if method == "moments.list":
            limit = max(1, min(int(params.get("limit") or 20), 100))
            download_media = bool(params.get("downloadMedia"))
            feeds = rt.moments_db.get_moments(limit=limit)
            out_items = []
            for f in feeds:
                saved = []
                if download_media:
                    try:
                        saved = rt.moments_db.download_moment_media(f, save_dir=os.path.join(rt.media_dir, "moments")) or []
                    except Exception:
                        saved = []
                out_items.append({
                    "id": _safe_str(f.get("tid") or f.get("id")),
                    "publisher": _safe_str(f.get("nickname") or f.get("username")),
                    "username": _safe_str(f.get("username")),
                    "text": _safe_str(f.get("text")),
                    "at": _iso_utc(f.get("create_time")),
                    "images": [i.get("md5") or i.get("url") for i in (f.get("images") or [])],
                    "likes": [l.get("nickname") or l.get("username") for l in (f.get("likes") or [])],
                    "comments": [
                        {"author": c.get("nickname") or c.get("username"), "text": c.get("content")}
                        for c in (f.get("comments") or [])
                    ],
                    **({"savedMedia": saved} if saved else {}),
                })
            return {"items": out_items}

        if method == "labels.list":
            label_name = _safe_str(params.get("label")).strip()
            if label_name:
                res = self._gui_exec().call(lambda g: g.get_wx().LabelMembers(label_name))
                return {"label": label_name, "result": getattr(res, "data", res)}
            labels = rt.db.list_labels()
            return {"items": labels}

        if method == "messages.send":
            gui_target = rt.resolve_gui_target(_safe_str(params.get("chat")))
            text = _safe_str(params.get("text"))
            at_list = params.get("at")
            if isinstance(at_list, str) and at_list.strip():
                at_norm = [rt.resolve_gui_target(at_list.strip())]
            elif isinstance(at_list, list) and at_list:
                at_norm = [rt.resolve_gui_target(_safe_str(x)) for x in at_list if _safe_str(x).strip()]
            else:
                at_norm = None
            reply_to = _safe_str(params.get("replyTo")).strip() or None

            def _do_send(g: _GuiExecutor):
                if reply_to:
                    from wechatauto.guia import quick_reply  # type: ignore

                    return quick_reply(text, who=gui_target, target_text=reply_to)
                wx = g.get_wx()
                return wx.SendMsg(text, who=gui_target, at=at_norm)

            res = self._gui_exec().call(_do_send)
            ok = bool(res) if res is not None else True
            if not ok:
                msg = getattr(res, "message", None) or "WeChat send failed"
                raise RuntimeError(str(msg))
            return {"chat": _safe_str(params.get("chat")), "target": gui_target, "receipt": "sent"}

        if method == "messages.media":
            gui_target = rt.resolve_gui_target(_safe_str(params.get("chat")))
            paths = params.get("paths")
            if isinstance(paths, str):
                file_list = [paths]
            elif isinstance(paths, list):
                file_list = [str(p) for p in paths if str(p).strip()]
            else:
                file_list = []
            if not file_list:
                raise ValueError("At least one local file path is required")
            for fp in file_list:
                if not os.path.isfile(fp):
                    raise FileNotFoundError(f"Attachment file does not exist: {fp}")

            def _do_media(g: _GuiExecutor):
                wx = g.get_wx()
                return wx.SendFiles(filepath=file_list, who=gui_target)

            res = self._gui_exec().call(_do_media)
            ok = bool(res) if res is not None else True
            if not ok:
                raise RuntimeError(str(getattr(res, "message", None) or "WeChat SendFiles failed"))
            return {"chat": _safe_str(params.get("chat")), "target": gui_target, "files": file_list, "receipt": "sent"}

        if method == "messages.forward":
            to_raw = params.get("to")
            to_list = [rt.resolve_gui_target(_safe_str(x)) for x in (to_raw if isinstance(to_raw, list) else [to_raw]) if _safe_str(x).strip()]
            if not to_list:
                raise ValueError("At least one recipient is required")
            favorite = bool(params.get("favorite"))
            match_text = _safe_str(params.get("match")).strip() or None
            source_chat = rt.resolve_gui_target(_safe_str(params.get("chat"))) if _safe_str(params.get("chat")).strip() else None

            def _do_forward(g: _GuiExecutor):
                wx = g.get_wx()
                if favorite:
                    return wx.ForwardFavorite(to_list, match=match_text, dry_run=False)
                return wx.ForwardMessage(to_list, chat=source_chat, match=match_text, dry_run=False)

            res = self._gui_exec().call(_do_forward)
            if not bool(res):
                raise RuntimeError(str(getattr(res, "message", None) or "WeChat forward failed"))
            return {"to": to_list, "receipt": "forwarded"}

        if method == "messages.pat":
            gui_target = rt.resolve_gui_target(_safe_str(params.get("chat")))

            def _do_pat(g: _GuiExecutor):
                wx = g.get_wx()
                wx.ChatWith(gui_target)
                return wx.Poke()

            res = self._gui_exec().call(_do_pat)
            if not bool(res):
                raise RuntimeError(str(getattr(res, "message", None) or "WeChat pat failed"))
            return {"chat": _safe_str(params.get("chat")), "target": gui_target, "receipt": "patted"}

        if method == "messages.recall":
            gui_target = rt.resolve_gui_target(_safe_str(params.get("chat")))

            def _do_recall(g: _GuiExecutor):
                wx = g.get_wx()
                wx.ChatWith(gui_target)
                return wx.RecallLastMessage()

            res = self._gui_exec().call(_do_recall)
            if not bool(res):
                raise RuntimeError(str(getattr(res, "message", None) or "WeChat recall failed"))
            return {"chat": _safe_str(params.get("chat")), "target": gui_target, "receipt": "recalled"}

        if method == "moments.interact":
            action = _safe_str(params.get("action")).strip().lower()
            publisher = _safe_str(params.get("publisher")).strip() or None
            keyword = _safe_str(params.get("keyword")).strip() or None
            text = _safe_str(params.get("text")).strip()
            reply_to = _safe_str(params.get("replyTo")).strip() or None

            def _do_moment(g: _GuiExecutor):
                wx = g.get_wx()
                moments = wx.Moment
                if moments is None:
                    raise RuntimeError("WeChat UIA tree is unavailable for Moments interaction")
                wx.SwitchToMoments()
                item = moments.find_moment(publisher=publisher, keyword=keyword, db=rt.db)
                if item is None:
                    raise RuntimeError("Matching Moment post was not found")
                if action == "like":
                    return moments.Like(item)
                if action == "unlike":
                    return moments.Like(item, cancel=True)
                if action == "comment":
                    if not text:
                        raise ValueError("Comment text is required")
                    return moments.Comment(item, text, reply_to=reply_to)
                raise ValueError(f"Unsupported moments action: {action}")

            res = self._gui_exec().call(_do_moment)
            if res is False:
                raise RuntimeError(f"Moments {action} failed")
            return {"action": action, "receipt": "ok"}

        if method == "contacts.remark":
            gui_target = rt.resolve_gui_target(_safe_str(params.get("who")))
            remark = _safe_str(params.get("remark"))
            allow_empty = bool(params.get("allowEmpty"))

            def _do_remark(g: _GuiExecutor):
                return g.get_wx().RenameMember(gui_target, remark, allow_empty=allow_empty)

            res = self._gui_exec().call(_do_remark)
            if not bool(res):
                raise RuntimeError(str(getattr(res, "message", None) or "WeChat RenameMember failed"))
            return {"who": gui_target, "remark": remark, "receipt": "updated"}

        if method == "events.poll":
            since_raw = params.get("sinceSeq")
            since_seq = int(since_raw) if isinstance(since_raw, (int, float)) else None
            return rt.poll_events(since_seq)

        raise ValueError(f"Unknown wechatauto method: {method}")

    def close(self) -> None:
        with self._lock:
            runtimes = list(set(self._runtimes.values()))
            self._runtimes.clear()
        for rt in runtimes:
            rt.close()
        if self._gui is not None:
            self._gui.stop()


def main() -> int:
    parser = argparse.ArgumentParser(description="Orsus wechatauto-replica worker")
    parser.add_argument("--packages", default=os.environ.get("ORSUS_WECHATAUTO_PACKAGES", ""))
    parser.add_argument("--state-dir", required=True)
    args = parser.parse_args()

    os.makedirs(args.state_dir, exist_ok=True)
    os.chdir(args.state_dir)
    _bootstrap_packages(args.packages)
    app = _WorkerApp(args.state_dir)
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
                print(f"[orsus-wechatauto] error in {line[:120]}:\n{tb}", file=sys.stderr)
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
