#!/usr/bin/env python3
"""盘盘羊小游戏实时对战与钱包积分。兼容原 Node 接口；支持观战席。"""
import hashlib
import json
import os
import random
import re
import secrets
import shutil
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import parse_qs, unquote, urlparse
import urllib.error
import urllib.request

PORT = int(os.environ.get("PORT", "8787"))
HOST = os.environ.get("HOST", "127.0.0.1")
DATA_DIR = os.environ.get("DATA_DIR", "/workspace/pangu/battle-data")
ROOM_TTL_MS = int(os.environ.get("ROOM_TTL_MS", str(30 * 60 * 1000)))
POINTS_FILE = os.path.join(DATA_DIR, "points.json")
SETTLED_FILE = os.path.join(DATA_DIR, "settled-rooms.json")
CLAIMS_FILE = os.environ.get("CLAIMS_FILE", os.path.join(DATA_DIR, "claims.json"))
PPY_CLAIM_CAP = int(os.environ.get("PPY_CLAIM_CAP", "861000000"))
PPY_TOTAL_DISPLAY = os.environ.get("PPY_TOTAL_DISPLAY", "8.61亿枚")
PPY_RPC_URL = os.environ.get("PPY_RPC_URL", "http://127.0.0.1:8545")
PPY_CREDIT_SECRET = os.environ.get("PPY_CREDIT_SECRET", "")
TASKS_FILE = os.path.join(DATA_DIR, "tasks.json")
# 任务板块：提交后随机等待 1-5 分钟自动审核通过。仅本地测试可用环境变量缩短。
TASK_REVIEW_MIN_SEC = int(os.environ.get("TASK_REVIEW_MIN_SEC", "60"))
TASK_REVIEW_MAX_SEC = int(os.environ.get("TASK_REVIEW_MAX_SEC", "300"))
TASKS = {
    "share": {"title": "分享到推特", "points": 6000, "result": "task_share"},
    "video": {"title": "推特上传盘盘羊喊口号视频", "points": 15000, "result": "task_video"},
}
VIDEOS_FILE = os.path.join(DATA_DIR, "videos.json")
VIDEOS_DIR = os.path.join(DATA_DIR, "videos")
VIDEO_POSTERS_DIR = os.path.join(DATA_DIR, "posters")
VIDEO_MAX_BYTES = int(os.environ.get("VIDEO_MAX_BYTES", str(30 * 1024 * 1024)))
# 上传后磁盘至少保留的空间；空间不够时拒绝上传，避免把磁盘写满
VIDEO_DISK_RESERVE_BYTES = int(os.environ.get("VIDEO_DISK_RESERVE_BYTES", str(512 * 1024 * 1024)))
# 超过这个大小的视频不再做转封装/转码（会再生成一份，且耗时长），直接保留原文件
VIDEO_OPTIMIZE_MAX_BYTES = int(os.environ.get("VIDEO_OPTIMIZE_MAX_BYTES", str(200 * 1024 * 1024)))
VIDEO_TOO_LARGE_MSG = "文件太大，请上传不超过 30MB 的视频"
# 短视频板块整体容量：已保存视频文件总大小 + 本次上传不能超过 2GiB
VIDEO_TOTAL_QUOTA_BYTES = int(os.environ.get("VIDEO_TOTAL_QUOTA_BYTES", str(2 * 1024 * 1024 * 1024)))
VIDEO_QUOTA_FULL_MSG = "短视频总容量已满：所有短视频合计最多 2G，剩余空间不足以保存这个视频"
VIDEO_STORE_EXTS = (".mp4", ".webm", ".mov", ".m4v")
# 同一时间只处理一个上传，避免多个大文件同时写入把磁盘写满
VIDEO_UPLOAD_LOCK = threading.Lock()


def video_disk_free():
    try:
        return shutil.disk_usage(VIDEOS_DIR).free
    except Exception:
        return 0


def video_total_used():
    """短视频板块已保存视频的总大小（字节）。
    只统计 videos/ 目录里的视频文件（.mp4/.webm/.mov/.m4v）；
    上传中的临时文件 vpart-*.bin、转码临时文件 *.tmp.mp4 不算，封面图在单独的 posters/ 目录，也不算。"""
    ensure_videos_dir()
    total = 0
    try:
        names = os.listdir(VIDEOS_DIR)
    except Exception:
        return 0
    for name in names:
        if name.startswith("vpart-") or name.startswith("upload-") or ".tmp." in name:
            continue
        if not name.lower().endswith(VIDEO_STORE_EXTS):
            continue
        path = os.path.join(VIDEOS_DIR, name)
        try:
            if os.path.isfile(path):
                total += os.path.getsize(path)
        except Exception:
            pass
    return total


def video_quota_ok(extra_bytes):
    return video_total_used() + int(extra_bytes) <= VIDEO_TOTAL_QUOTA_BYTES


def video_space_ok(extra_bytes):
    ensure_videos_dir()
    return video_disk_free() >= int(extra_bytes) + VIDEO_DISK_RESERVE_BYTES

VIDEO_ALLOWED_EXT = {".mp4": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime"}
VIDEO_ALLOWED_MIME = set(VIDEO_ALLOWED_EXT.values()) | {"application/octet-stream"}
# Nginx internal alias for zero-copy video/poster serving (see X-Accel-Redirect).
VIDEO_X_ACCEL = os.environ.get("VIDEO_X_ACCEL", "/internal-videos/")
VIDEO_POSTER_X_ACCEL = os.environ.get("VIDEO_POSTER_X_ACCEL", "/internal-posters/")
FFMPEG_BIN = os.environ.get("FFMPEG_BIN", "ffmpeg")
FFPROBE_BIN = os.environ.get("FFPROBE_BIN", "ffprobe")
COMMUNITY_RE = re.compile(r"^[一-鿿A-Za-z0-9_\-·\s]{1,40}$")
BROWSER_ID_RE = re.compile(r"^[A-Za-z0-9_\-:]{8,80}$")
TWEET_LINK_RE = re.compile(
    r"^(?:https?://)?(?:www\.|mobile\.)?(?:x|twitter)\.com/(?:[A-Za-z0-9_]{1,20}|i(?:/web)?)/status(?:es)?/(\d{1,25})(?:[/?#].*)?$",
    re.I,
)
WIN_POINTS = 10000
LOSE_POINTS = 1000
SHARE_BONUS = 0.20
MAX_PLAYERS = 2
MAX_SPECTATORS = 50
MAX_BOARD_TILES = 48
MAX_TRAY = 7

lock = threading.RLock()
rooms = {}


def now():
    return int(time.time() * 1000)


def ensure_dir():
    os.makedirs(DATA_DIR, exist_ok=True)


def load_json(path, fallback):
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return fallback


def save_json(path, obj):
    ensure_dir()
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def load_points():
    data = load_json(POINTS_FILE, {"wallets": {}})
    if not isinstance(data.get("wallets"), dict):
        data["wallets"] = {}
    return data


def load_settled():
    data = load_json(SETTLED_FILE, {"rooms": {}})
    if not isinstance(data.get("rooms"), dict):
        data["rooms"] = {}
    return data


def get_points(wallet):
    row = load_points()["wallets"].get(wallet)
    if not row:
        return 0
    try:
        return int(row.get("points") or 0)
    except Exception:
        return 0


def add_points(wallet, delta, meta):
    if not wallet or not delta:
        return get_points(wallet)
    data = load_points()
    row = data["wallets"].get(wallet) or {"points": 0, "updatedAt": 0, "history": []}
    row["points"] = int(row.get("points") or 0) + delta
    row["updatedAt"] = now()
    if not isinstance(row.get("history"), list):
        row["history"] = []
    row["history"].append({
        "at": row["updatedAt"],
        "delta": delta,
        "room": (meta or {}).get("room"),
        "result": (meta or {}).get("result"),
    })
    row["history"] = row["history"][-50:]
    data["wallets"][wallet] = row
    save_json(POINTS_FILE, data)
    return row["points"]


def load_tasks():
    data = load_json(TASKS_FILE, {"wallets": {}})
    if not isinstance(data.get("wallets"), dict):
        data["wallets"] = {}
    return data


def task_public(task_id, row):
    spec = TASKS[task_id]
    out = {
        "task": task_id,
        "title": spec["title"],
        "reward": spec["points"],
        "status": "none",
    }
    if row:
        out["status"] = "approved" if row.get("status") == "approved" else "pending"
        out["link"] = row.get("link") or ""
        out["submittedAt"] = row.get("submittedAt")
        out["reviewAt"] = row.get("reviewAt")
        out["approvedAt"] = row.get("approvedAt")
        if out["status"] == "approved":
            out["awarded"] = int(row.get("awarded") or spec["points"])
    return out


def credit_task_points(wallet, task_id, row):
    """Credit a task award exactly once. points.json keeps a tasksCredited marker per wallet."""
    spec = TASKS[task_id]
    data = load_points()
    wrow = data["wallets"].get(wallet) or {"points": 0, "updatedAt": 0, "history": []}
    credited = wrow.get("tasksCredited")
    if not isinstance(credited, list):
        credited = []
    if task_id in credited:
        row["awarded"] = spec["points"]
        return int(wrow.get("points") or 0)
    wrow["points"] = int(wrow.get("points") or 0) + spec["points"]
    wrow["updatedAt"] = now()
    if not isinstance(wrow.get("history"), list):
        wrow["history"] = []
    wrow["history"].append({
        "at": wrow["updatedAt"],
        "delta": spec["points"],
        "room": None,
        "result": spec["result"],
        "task": task_id,
    })
    wrow["history"] = wrow["history"][-50:]
    credited.append(task_id)
    wrow["tasksCredited"] = credited
    data["wallets"][wallet] = wrow
    save_json(POINTS_FILE, data)
    row["awarded"] = spec["points"]
    return wrow["points"]


def settle_due_tasks():
    """Approve pending task submissions whose reviewAt has passed and credit points once."""
    data = load_tasks()
    t = now()
    changed = False
    for wallet, rows in data["wallets"].items():
        if not isinstance(rows, dict):
            continue
        for task_id, row in rows.items():
            if task_id not in TASKS or not isinstance(row, dict):
                continue
            if row.get("credited"):
                continue
            try:
                review_at = int(row.get("reviewAt") or 0)
            except Exception:
                review_at = 0
            if t < review_at:
                continue
            credit_task_points(wallet, task_id, row)
            row["status"] = "approved"
            row["approvedAt"] = row.get("approvedAt") or t
            row["credited"] = True
            changed = True
    if changed:
        save_json(TASKS_FILE, data)
    return data


def tasks_status(wallet):
    data = settle_due_tasks()
    rows = data["wallets"].get(wallet) or {}
    return {
        "ok": True,
        "wallet": wallet,
        "points": get_points(wallet),
        "tasks": {tid: task_public(tid, rows.get(tid)) for tid in TASKS},
    }


def normalize_tweet_link(raw):
    s = str(raw or "").strip()
    if not s or len(s) > 500 or not TWEET_LINK_RE.match(s):
        return None
    return s


def normalize_room(room):
    return re.sub(r"[^A-Z0-9]", "", str(room or "").upper())[:8]


def normalize_player(pid):
    return re.sub(r"[^A-Za-z0-9_-]", "", str(pid or ""))[:24]


def normalize_wallet(raw):
    s = str(raw or "").strip()
    if not s:
        return {"ok": False, "error": "请填写钱包地址"}
    if re.fullmatch(r"0x[a-fA-F0-9]{40}", s):
        return {"ok": True, "wallet": "0x" + s[2:].lower(), "kind": "evm"}
    return {"ok": False, "error": "地址格式不对：请填写 0x 开头的 40 位钱包地址"}


def short_wallet(w):
    if not w:
        return ""
    if len(w) <= 12:
        return w
    return w[:6] + "…" + w[-4:]


def get_room(room_id, create):
    room = rooms.get(room_id)
    if not room and create:
        settled = load_settled()
        room = {
            "players": {},
            "spectators": {},
            "updatedAt": now(),
            "settled": room_id in settled["rooms"],
        }
        rooms[room_id] = room
    if room is not None and "spectators" not in room:
        room["spectators"] = {}
    if room:
        room["updatedAt"] = now()
    return room


def ensure_player(room, player_id):
    p = room["players"].get(player_id)
    if not p:
        p = {
            "playerId": player_id,
            "remaining": 30,
            "total": 30,
            "status": "playing",
            "tray": 0,
            "trayTypes": [],
            "board": None,
            "wallet": "",
            "shared": False,
            "finishedAt": None,
            "updatedAt": now(),
            "stream": None,
        }
        room["players"][player_id] = p
    return p


def ensure_spectator(room, spectator_id):
    s = room["spectators"].get(spectator_id)
    if not s:
        s = {
            "spectatorId": spectator_id,
            "updatedAt": now(),
            "stream": None,
        }
        room["spectators"][spectator_id] = s
    return s


def sanitize_board(raw):
    if raw is None:
        return None
    if not isinstance(raw, list):
        return None
    out = []
    for item in raw[:MAX_BOARD_TILES]:
        if not isinstance(item, dict):
            continue
        try:
            tid = int(item.get("id"))
        except Exception:
            continue
        typ = re.sub(r"[^a-z0-9_-]", "", str(item.get("type") or "").lower())[:24]
        if not typ:
            continue
        try:
            x = float(item.get("x"))
            y = float(item.get("y"))
            layer = int(item.get("layer") or 0)
        except Exception:
            continue
        gone = bool(item.get("gone"))
        out.append({
            "id": tid,
            "type": typ,
            "x": round(x, 3),
            "y": round(y, 3),
            "layer": max(0, min(8, layer)),
            "gone": gone,
        })
    return out


def sanitize_tray_types(raw, tray_count):
    types = []
    if isinstance(raw, list):
        for item in raw[:MAX_TRAY]:
            typ = re.sub(r"[^a-z0-9_-]", "", str(item or "").lower())[:24]
            if typ:
                types.append(typ)
    if not types and isinstance(tray_count, int) and tray_count > 0:
        # keep count-only fallback for older clients
        return []
    return types[:MAX_TRAY]


def player_public(p, include_board=False):
    row = {
        "playerId": p["playerId"],
        "remaining": p["remaining"],
        "total": p["total"],
        "status": p["status"],
        "tray": p["tray"],
        "trayTypes": list(p.get("trayTypes") or []),
        "wallet": p.get("wallet") or "",
        "walletShort": short_wallet(p.get("wallet") or ""),
        "finishedAt": p.get("finishedAt"),
        "updatedAt": p.get("updatedAt"),
    }
    if include_board:
        row["board"] = p.get("board")
    return row


def room_state(room, include_board=False):
    return {
        "type": "state",
        "players": [player_public(p, include_board=include_board) for p in room["players"].values()],
        "spectatorCount": len(room.get("spectators") or {}),
        "settled": bool(room.get("settled")),
    }


def send_sse(stream, event, payload):
    if not stream or stream.get("closed"):
        return
    data = json.dumps(payload, ensure_ascii=False)
    try:
        stream["wfile"].write(("event: %s\ndata: %s\n\n" % (event, data)).encode("utf-8"))
        stream["wfile"].flush()
    except Exception:
        stream["closed"] = True


def broadcast(room, payload, board_payload=None):
    """Send light state to players; board-rich state to spectators when provided."""
    ev = str(payload.get("type") or "state")
    for p in room["players"].values():
        send_sse(p.get("stream"), ev, payload)
    spect_payload = board_payload if board_payload is not None else payload
    spect_ev = str(spect_payload.get("type") or "state")
    for s in (room.get("spectators") or {}).values():
        send_sse(s.get("stream"), spect_ev, spect_payload)


def broadcast_room(room):
    # 玩家与观战都需要双方实时棋盘
    rich = room_state(room, include_board=True)
    broadcast(room, rich, board_payload=rich)


def try_settle(room, room_id):
    if not room or room.get("settled"):
        return None
    players = list(room["players"].values())
    if len(players) < 2:
        return None
    any_won = any(p["status"] == "won" for p in players)
    ready = (
        (any_won and all(p["status"] in ("won", "lost") for p in players))
        or (len(players) == 2 and all(p["status"] == "lost" for p in players))
    )
    if not ready:
        return None
    room["settled"] = True
    settled = load_settled()
    if room_id in settled["rooms"]:
        return {"already": True, "awards": []}

    finished = sorted(
        [p for p in players if p["status"] == "won"],
        key=lambda p: p.get("finishedAt") or 0,
    )
    any_cleared = len(finished) > 0
    winner_id = finished[0]["playerId"] if any_cleared else None

    awards = []
    for p in players:
        if not any_cleared:
            delta, result = 0, "incomplete"
        elif p["status"] == "won":
            if p["playerId"] == winner_id:
                delta, result = WIN_POINTS, "win"
            else:
                delta, result = LOSE_POINTS, "lose"
        else:
            # 任意一方完成：未过关一方也得 1000，算失败
            delta, result = LOSE_POINTS, "fail"
        shared = bool(p.get("shared"))
        # 20% 仅给「分享过」且「本局过关完成」的玩家；未完成的 1000 不加
        apply_share = shared and delta > 0 and p["status"] == "won"
        if apply_share:
            delta = int(round(delta * (1 + SHARE_BONUS)))
        points = 0
        if p.get("wallet") and delta > 0:
            points = add_points(p["wallet"], delta, {
                "room": room_id,
                "result": result,
                "shared": apply_share,
            })
        elif p.get("wallet"):
            points = get_points(p["wallet"])
        awards.append({
            "playerId": p["playerId"],
            "wallet": p.get("wallet") or "",
            "delta": delta if p.get("wallet") else 0,
            "result": result,
            "shared": apply_share and bool(p.get("wallet")),
            "points": points,
            "bound": bool(p.get("wallet")),
        })

    settled["rooms"][room_id] = {
        "at": now(),
        "awards": [{"wallet": a["wallet"], "delta": a["delta"], "result": a["result"]} for a in awards],
    }
    save_json(SETTLED_FILE, settled)
    settle_msg = {"type": "settled", "room": room_id, "awards": awards}
    broadcast(room, settle_msg, board_payload=settle_msg)
    broadcast_room(room)
    return {"already": False, "awards": awards}


def load_claims():
    data = load_json(CLAIMS_FILE, {
        "version": 1,
        "cap": PPY_CLAIM_CAP,
        "totalClaimed": 0,
        "wallets": {},
        "byId": {},
    })
    if not isinstance(data.get("wallets"), dict):
        data["wallets"] = {}
    if not isinstance(data.get("byId"), dict):
        data["byId"] = {}
    try:
        data["cap"] = int(data.get("cap") or PPY_CLAIM_CAP)
    except Exception:
        data["cap"] = PPY_CLAIM_CAP
    try:
        data["totalClaimed"] = int(data.get("totalClaimed") or 0)
    except Exception:
        data["totalClaimed"] = 0
    return data


def save_claims(data):
    save_json(CLAIMS_FILE, data)


def get_claimed(wallet):
    row = load_claims()["wallets"].get(wallet) or {}
    try:
        return int(row.get("claimed") or 0)
    except Exception:
        return 0


def claim_status(wallet):
    points = get_points(wallet)
    claimed = get_claimed(wallet)
    pending = max(0, points - claimed)
    data = load_claims()
    return {
        "ok": True,
        "wallet": wallet,
        "points": points,
        "claimed": claimed,
        "pending": pending,
        "cap": int(data.get("cap") or PPY_CLAIM_CAP),
        "totalClaimed": int(data.get("totalClaimed") or 0),
        "totalSupplyDisplay": PPY_TOTAL_DISPLAY,
    }


def ppy_rpc(method, params):
    payload = json.dumps({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}).encode("utf-8")
    req = urllib.request.Request(
        PPY_RPC_URL,
        data=payload,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            body = resp.read().decode("utf-8")
    except urllib.error.HTTPError as e:
        raise RuntimeError("链上服务 HTTP %s" % e.code)
    except Exception as e:
        raise RuntimeError("链上服务不可用: %s" % e)
    try:
        msg = json.loads(body)
    except Exception:
        raise RuntimeError("链上返回无效 JSON")
    if msg.get("error"):
        err = msg["error"]
        raise RuntimeError(err.get("message") or str(err))
    return msg.get("result")


def credit_on_chain(wallet, amount, claim_id):
    if not PPY_CREDIT_SECRET or len(PPY_CREDIT_SECRET) < 24:
        raise RuntimeError("领取通道未配置")
    result = ppy_rpc("ppy_creditNative", [
        PPY_CREDIT_SECRET,
        {"to": wallet, "amount": int(amount), "claimId": claim_id},
    ])
    if not isinstance(result, dict) or not result.get("hash"):
        raise RuntimeError("链上铸币失败")
    return result


def new_claim_id():
    return "clm_" + secrets.token_hex(16)


def perform_claim(wallet):
    if not wallet:
        return {"ok": False, "error": "请先绑定钱包"}
    status = claim_status(wallet)
    points = status["points"]
    claimed = status["claimed"]
    pending = status["pending"]
    data = load_claims()
    cap = int(data.get("cap") or PPY_CLAIM_CAP)
    total_claimed = int(data.get("totalClaimed") or 0)
    remaining_cap = max(0, cap - total_claimed)

    if pending <= 0:
        return {
            "ok": True,
            "claimed": claimed,
            "pending": 0,
            "justClaimed": 0,
            "points": points,
            "totalSupplyDisplay": PPY_TOTAL_DISPLAY,
            "txHash": None,
            "message": "暂无待领取积分",
        }

    if remaining_cap <= 0:
        return {"ok": False, "error": "PPY 领取总量已达上限（8.61亿枚）"}

    amount = min(pending, remaining_cap)
    claim_id = new_claim_id()
    wrow = data["wallets"].get(wallet) or {"claimed": 0, "history": []}
    try:
        wrow["claimed"] = int(wrow.get("claimed") or 0)
    except Exception:
        wrow["claimed"] = 0
    if not isinstance(wrow.get("history"), list):
        wrow["history"] = []

    entry = {
        "id": claim_id,
        "wallet": wallet,
        "amount": amount,
        "at": now(),
        "status": "pending_credit",
        "txHash": None,
    }
    wrow["claimed"] = wrow["claimed"] + amount
    wrow["history"].append(entry)
    wrow["history"] = wrow["history"][-100:]
    data["wallets"][wallet] = wrow
    data["byId"][claim_id] = dict(entry)
    data["totalClaimed"] = total_claimed + amount
    save_claims(data)

    try:
        result = credit_on_chain(wallet, amount, claim_id)
        tx_hash = result.get("hash")
        already = bool(result.get("already"))
    except Exception as e:
        data = load_claims()
        entry = data["byId"].get(claim_id)
        if entry:
            entry["status"] = "failed"
            entry["error"] = str(e)[:200]
            data["byId"][claim_id] = entry
        wrow = data["wallets"].get(wallet) or {"claimed": 0, "history": []}
        try:
            wrow["claimed"] = max(0, int(wrow.get("claimed") or 0) - amount)
        except Exception:
            pass
        hist = wrow.get("history") if isinstance(wrow.get("history"), list) else []
        for h in hist:
            if isinstance(h, dict) and h.get("id") == claim_id:
                h["status"] = "failed"
                h["error"] = str(e)[:200]
        data["wallets"][wallet] = wrow
        try:
            data["totalClaimed"] = max(0, int(data.get("totalClaimed") or 0) - amount)
        except Exception:
            pass
        save_claims(data)
        return {"ok": False, "error": "链上领取失败：" + str(e)}

    data = load_claims()
    entry = data["byId"].get(claim_id) or {}
    entry["status"] = "credited"
    entry["txHash"] = tx_hash
    entry["already"] = already
    data["byId"][claim_id] = entry
    wrow = data["wallets"].get(wallet) or {"claimed": 0, "history": []}
    hist = wrow.get("history") if isinstance(wrow.get("history"), list) else []
    for h in hist:
        if isinstance(h, dict) and h.get("id") == claim_id:
            h["status"] = "credited"
            h["txHash"] = tx_hash
    data["wallets"][wallet] = wrow
    save_claims(data)

    new_claimed = get_claimed(wallet)
    new_pending = max(0, get_points(wallet) - new_claimed)
    return {
        "ok": True,
        "claimed": new_claimed,
        "pending": new_pending,
        "justClaimed": amount,
        "points": get_points(wallet),
        "totalSupplyDisplay": PPY_TOTAL_DISPLAY,
        "txHash": tx_hash,
        "claimId": claim_id,
        "message": "已领取到 PPY 抗量子公链",
    }


def retry_pending_credits():
    data = load_claims()
    changed = False
    for claim_id, entry in list((data.get("byId") or {}).items()):
        if not isinstance(entry, dict):
            continue
        if entry.get("status") != "pending_credit":
            continue
        wallet = entry.get("wallet")
        amount = int(entry.get("amount") or 0)
        if not wallet or amount <= 0:
            continue
        try:
            result = credit_on_chain(wallet, amount, claim_id)
            entry["status"] = "credited"
            entry["txHash"] = result.get("hash")
            entry["already"] = bool(result.get("already"))
            data["byId"][claim_id] = entry
            wrow = data["wallets"].get(wallet) or {}
            hist = wrow.get("history") if isinstance(wrow.get("history"), list) else []
            for h in hist:
                if isinstance(h, dict) and h.get("id") == claim_id:
                    h["status"] = "credited"
                    h["txHash"] = entry["txHash"]
            data["wallets"][wallet] = wrow
            changed = True
        except Exception as e:
            entry["lastError"] = str(e)[:200]
            data["byId"][claim_id] = entry
            changed = True
    if changed:
        save_claims(data)

def strip_prefix(path):
    if path.startswith("/battle"):
        rest = path[len("/battle"):]
        return rest or "/"
    return path


def cleanup_loop():
    while True:
        time.sleep(30)
        try:
            with lock:
                settle_due_tasks()
        except Exception:
            pass
        cutoff = now() - ROOM_TTL_MS
        with lock:
            dead = [rid for rid, room in rooms.items() if room.get("updatedAt", 0) < cutoff]
            for rid in dead:
                room = rooms[rid]
                for p in room["players"].values():
                    stream = p.get("stream")
                    if stream:
                        stream["closed"] = True
                for s in (room.get("spectators") or {}).values():
                    stream = s.get("stream")
                    if stream:
                        stream["closed"] = True
                rooms.pop(rid, None)



def ensure_videos_dir():
    ensure_dir()
    os.makedirs(VIDEOS_DIR, exist_ok=True)
    os.makedirs(VIDEO_POSTERS_DIR, exist_ok=True)


def _which(bin_name):
    return shutil.which(bin_name) or ""


def _ffprobe_json(path):
    bin_path = _which(FFPROBE_BIN)
    if not bin_path:
        return None
    try:
        out = subprocess.check_output(
            [
                bin_path,
                "-v",
                "error",
                "-show_entries",
                "format=duration,size,bit_rate,format_name",
                "-show_entries",
                "stream=codec_type,codec_name,width,height,bit_rate",
                "-of",
                "json",
                path,
            ],
            stderr=subprocess.STDOUT,
            timeout=60,
        )
        return json.loads(out.decode("utf-8", errors="replace"))
    except Exception:
        return None


def _moov_before_mdat(path):
    """Return True if moov appears before mdat (web-friendly). None if unknown."""
    try:
        import struct

        size = os.path.getsize(path)
        with open(path, "rb") as fh:
            data = fh.read(min(size, 8 * 1024 * 1024))
        pos = 0
        moov = mdat = None
        while pos + 8 <= len(data):
            sz = struct.unpack(">I", data[pos : pos + 4])[0]
            typ = data[pos + 4 : pos + 8]
            if sz == 1 and pos + 16 <= len(data):
                sz = struct.unpack(">Q", data[pos + 8 : pos + 16])[0]
            elif sz == 0:
                sz = len(data) - pos
            if sz < 8:
                break
            name = typ.decode("latin1", errors="replace")
            if name == "moov":
                moov = pos
            if name == "mdat":
                mdat = pos
            if moov is not None and mdat is not None:
                break
            if pos + sz > len(data):
                break
            pos += sz
        if moov is None or mdat is None:
            return None
        return moov < mdat
    except Exception:
        return None


def make_video_poster(src_path, video_id):
    """Write JPEG poster next to video id. Returns poster filename or ''."""
    ensure_videos_dir()
    bin_path = _which(FFMPEG_BIN)
    if not bin_path or not os.path.isfile(src_path):
        return ""
    dest = os.path.join(VIDEO_POSTERS_DIR, "%s.jpg" % video_id)
    tmp = dest + ".tmp.jpg"
    try:
        subprocess.check_call(
            [
                bin_path,
                "-nostdin",
                "-y",
                "-ss",
                "0.15",
                "-i",
                src_path,
                "-frames:v",
                "1",
                "-q:v",
                "4",
                tmp,
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            timeout=90,
        )
        if os.path.isfile(tmp) and os.path.getsize(tmp) > 32:
            os.replace(tmp, dest)
            try:
                os.chmod(dest, 0o644)
            except Exception:
                pass
            return os.path.basename(dest)
    except Exception:
        pass
    try:
        if os.path.isfile(tmp):
            os.remove(tmp)
    except Exception:
        pass
    return ""


def optimize_uploaded_video(src_path, video_id):
    """
    上传后默认转成网页友好 MP4：H.264 + AAC，moov 在前。
    顺序：先尝试转封装成 mp4；不行再转码成 H.264 MP4。
    只有转换彻底失败才返回 None（调用方保留原文件）。
    成功返回 {file, mime, size, poster, optimized, method}。
    """
    ensure_videos_dir()
    if not os.path.isfile(src_path):
        return None
    bin_path = _which(FFMPEG_BIN)
    if not bin_path:
        return None
    try:
        _src_size = os.path.getsize(src_path)
    except Exception:
        return None
    if _src_size > VIDEO_OPTIMIZE_MAX_BYTES:
        return None
    if not video_space_ok(_src_size + 16 * 1024 * 1024):
        return None

    info = _ffprobe_json(src_path)
    vcodec = acodec = None
    width = height = 0
    if info:
        for s in info.get("streams") or []:
            if s.get("codec_type") == "video" and not vcodec:
                vcodec = (s.get("codec_name") or "").lower()
                try:
                    width = int(s.get("width") or 0)
                    height = int(s.get("height") or 0)
                except Exception:
                    width = height = 0
            elif s.get("codec_type") == "audio" and not acodec:
                acodec = (s.get("codec_name") or "").lower()

    dest_name = "%s.mp4" % video_id
    dest_path = os.path.join(VIDEOS_DIR, dest_name)
    tmp_path = dest_path + ".tmp.mp4"
    src_ext = os.path.splitext(str(src_path).lower())[1]
    audio_ok_for_mp4_copy = (not acodec) or acodec in ("aac", "mp3")
    can_remux = (
        vcodec in ("h264", "avc1")
        and audio_ok_for_mp4_copy
        and src_ext in (".mp4", ".mov", ".m4v")
        and max(width, height) <= 1280
    )

    def _cleanup_tmp():
        try:
            if os.path.isfile(tmp_path):
                os.remove(tmp_path)
        except Exception:
            pass

    def _transcode(crf, max_edge):
        vf = (
            "scale=%d:%d:force_original_aspect_ratio=decrease,"
            "scale=trunc(iw/2)*2:trunc(ih/2)*2" % (max_edge, max_edge)
        )
        cmd = [
            bin_path,
            "-nostdin",
            "-y",
            "-i",
            src_path,
            "-c:v",
            "libx264",
            "-preset",
            "veryfast",
            "-crf",
            str(crf),
            "-pix_fmt",
            "yuv420p",
            "-vf",
            vf,
            "-c:a",
            "aac",
            "-b:a",
            "96k",
            "-ac",
            "2",
            "-movflags",
            "+faststart",
            tmp_path,
        ]
        subprocess.check_call(
            cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300
        )

    def _remux():
        cmd = [
            bin_path,
            "-nostdin",
            "-y",
            "-i",
            src_path,
            "-c",
            "copy",
            "-movflags",
            "+faststart",
            tmp_path,
        ]
        subprocess.check_call(
            cmd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120
        )

    method = None
    try:
        _cleanup_tmp()
        if can_remux:
            try:
                _remux()
                method = "remux"
            except Exception:
                _cleanup_tmp()
                method = None

        if method is None:
            _transcode(28, 1280)
            method = "transcode"
            try:
                src_size0 = os.path.getsize(src_path)
                new_size0 = os.path.getsize(tmp_path) if os.path.isfile(tmp_path) else 0
                if new_size0 > src_size0:
                    _transcode(30, 720)
                    method = "transcode-tight"
            except Exception:
                pass

        if not os.path.isfile(tmp_path) or os.path.getsize(tmp_path) < 64:
            raise RuntimeError("optimize produced empty file")

        src_size = os.path.getsize(src_path)
        new_size = os.path.getsize(tmp_path)
        fast = _moov_before_mdat(src_path)

        # 原文件已是带 faststart 的 H.264 MP4，且 remux 反而变大：保留原 MP4（仍对外提供 mp4）
        if (
            method == "remux"
            and fast is True
            and vcodec in ("h264", "avc1")
            and src_path.lower().endswith(".mp4")
            and new_size > src_size * 1.05
        ):
            _cleanup_tmp()
            if os.path.abspath(src_path) != os.path.abspath(dest_path):
                try:
                    os.replace(src_path, dest_path)
                except Exception:
                    poster = make_video_poster(src_path, video_id)
                    return {
                        "file": os.path.basename(src_path),
                        "mime": "video/mp4",
                        "size": src_size,
                        "poster": poster,
                        "optimized": False,
                        "method": "keep-mp4",
                    }
            try:
                os.chmod(dest_path, 0o644)
            except Exception:
                pass
            poster = make_video_poster(dest_path, video_id)
            return {
                "file": dest_name,
                "mime": "video/mp4",
                "size": os.path.getsize(dest_path),
                "poster": poster,
                "optimized": False,
                "method": "keep-mp4",
            }

        os.replace(tmp_path, dest_path)
        try:
            os.chmod(dest_path, 0o644)
        except Exception:
            pass
        try:
            if os.path.abspath(src_path) != os.path.abspath(dest_path) and os.path.isfile(src_path):
                os.remove(src_path)
        except Exception:
            pass
        poster = make_video_poster(dest_path, video_id)
        return {
            "file": dest_name,
            "mime": "video/mp4",
            "size": os.path.getsize(dest_path),
            "poster": poster,
            "optimized": True,
            "method": method or "mp4",
        }
    except Exception:
        _cleanup_tmp()
        return None


def load_videos():
    data = load_json(VIDEOS_FILE, {"videos": []})
    if not isinstance(data.get("videos"), list):
        data["videos"] = []
    return data


def save_videos(data):
    ensure_videos_dir()
    save_json(VIDEOS_FILE, data)


def normalize_community(raw):
    s = str(raw or "").strip()
    s = re.sub(r"\s+", " ", s)
    if not s or len(s) > 40:
        return None
    if not COMMUNITY_RE.match(s):
        # allow broader unicode letters/numbers with a soft filter
        if re.search(r"[\r\n\0<>]", s):
            return None
    return s


def normalize_browser_id(raw):
    s = str(raw or "").strip()
    if not BROWSER_ID_RE.match(s):
        return None
    return s


def video_ext_and_mime(filename, content_type):
    name = str(filename or "").lower()
    ext = os.path.splitext(name)[1]
    ctype = str(content_type or "").split(";")[0].strip().lower()
    if ext in VIDEO_ALLOWED_EXT:
        return ext, VIDEO_ALLOWED_EXT[ext]
    if ctype in VIDEO_ALLOWED_EXT.values():
        for e, m in VIDEO_ALLOWED_EXT.items():
            if m == ctype:
                return e, m
    return None, None


def sort_videos(videos):
    return sorted(
        videos,
        key=lambda v: (-int(v.get("likes") or 0), int(v.get("createdAt") or 0)),
    )


SHORT_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"


def new_short_code(existing):
    used = set(existing)
    for _ in range(80):
        code = "".join(SHORT_ALPHABET[secrets.randbelow(len(SHORT_ALPHABET))] for _ in range(3))
        if code not in used:
            return code
    # extremely unlikely fallback
    n = 4
    while True:
        code = "".join(SHORT_ALPHABET[secrets.randbelow(len(SHORT_ALPHABET))] for _ in range(n))
        if code not in used:
            return code
        n += 1


def ensure_short_codes(data):
    changed = False
    used = []
    for v in data.get("videos") or []:
        code = str(v.get("short") or "").strip().lower()
        if code:
            used.append(code)
    for v in data.get("videos") or []:
        code = str(v.get("short") or "").strip().lower()
        if code:
            v["short"] = code
            continue
        code = new_short_code(used)
        v["short"] = code
        used.append(code)
        changed = True
    if changed:
        save_videos(data)
    return data


def video_public(v, liked=False):
    poster = str(v.get("poster") or "").strip()
    has_poster = bool(poster) and os.path.isfile(os.path.join(VIDEO_POSTERS_DIR, poster))
    return {
        "id": v.get("id"),
        "short": v.get("short") or "",
        "community": v.get("community") or "",
        "wallet": v.get("wallet") or "",
        "likes": int(v.get("likes") or 0),
        "createdAt": v.get("createdAt"),
        "liked": bool(liked),
        "mime": v.get("mime") or "video/mp4",
        "hasPoster": has_poster,
    }


def viewer_liked(v, browser_id, wallet):
    browsers = v.get("likeBrowsers") or []
    wallets = v.get("likeWallets") or []
    if browser_id and browser_id in browsers:
        return True
    if wallet and wallet in wallets:
        return True
    return False


def list_videos_public(browser_id=None, wallet=None):
    data = ensure_short_codes(load_videos())
    rows = sort_videos(list(data.get("videos") or []))
    out = []
    for v in rows:
        if v.get("deleted"):
            continue
        liked = viewer_liked(v, browser_id, wallet)
        out.append(video_public(v, liked=liked))
    return out


def find_video(data, video_id):
    for v in data.get("videos") or []:
        if v.get("id") == video_id and not v.get("deleted"):
            return v
    return None


def new_video_id():
    return secrets.token_hex(8)


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        return

    def cors(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Access-Control-Allow-Methods", "GET,POST,OPTIONS")
        self.send_header("Access-Control-Allow-Headers", "Content-Type")
        self.send_header("Access-Control-Max-Age", "86400")

    def send_json(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.cors()
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_body(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 262144:
            raise ValueError("body too large")
        raw = self.rfile.read(length) if length else b""
        if not raw:
            return {}
        return json.loads(raw.decode("utf-8"))

    def do_OPTIONS(self):
        self.send_response(204)
        self.cors()
        self.send_header("Content-Length", "0")
        self.end_headers()

    def do_GET(self):
        parsed = urlparse(self.path)
        path = strip_prefix(parsed.path)
        query = parse_qs(parsed.query)
        try:
            if path in ("/health", "/"):
                with lock:
                    return self.send_json(200, {"ok": True, "rooms": len(rooms)})
            if path == "/tasks":
                nw = normalize_wallet((query.get("wallet") or [""])[0])
                if not nw["ok"]:
                    return self.send_json(400, {"error": nw["error"]})
                with lock:
                    return self.send_json(200, tasks_status(nw["wallet"]))
            if path == "/points":
                nw = normalize_wallet((query.get("wallet") or [""])[0])
                if not nw["ok"]:
                    return self.send_json(400, {"error": nw["error"]})
                with lock:
                    pts = get_points(nw["wallet"])
                return self.send_json(200, {"ok": True, "wallet": nw["wallet"], "points": pts})
            if path in ("/claim/status", "/claim"):
                nw = normalize_wallet((query.get("wallet") or [""])[0])
                if not nw["ok"]:
                    return self.send_json(400, {"error": nw["error"]})
                with lock:
                    return self.send_json(200, claim_status(nw["wallet"]))
            if path == "/videos":
                return self.handle_videos_list(query)
            m = re.fullmatch(r"/videos/([A-Za-z0-9_-]{8,32})/file", path or "")
            if m:
                return self.handle_video_file(m.group(1))
            m = re.fullmatch(r"/videos/([A-Za-z0-9_-]{8,32})/poster", path or "")
            if m:
                return self.handle_video_poster(m.group(1))
            if path == "/stream":
                return self.handle_stream(query)
            return self.send_json(404, {"error": "not found"})
        except Exception as e:
            return self.send_json(500, {"error": str(e)})

    def do_POST(self):
        parsed = urlparse(self.path)
        path = strip_prefix(parsed.path)
        # 视频上传走 multipart，不走小 JSON body 限制
        if path == "/videos/upload":
            try:
                return self.handle_video_upload()
            except Exception as e:
                return self.send_json(500, {"error": str(e)})
        try:
            body = self.read_body()
        except Exception:
            return self.send_json(400, {"error": "invalid json"})
        try:
            if path == "/join":
                return self.handle_join(body)
            if path == "/bind":
                return self.handle_bind(body)
            if path == "/progress":
                return self.handle_progress(body)
            if path == "/leave":
                return self.handle_leave(body)
            if path == "/share":
                return self.handle_share(body)
            if path in ("/tasks/submit", "/tasks"):
                return self.handle_task_submit(body)
            if path == "/videos/like":
                return self.handle_video_like(body)
            if path == "/claim":
                return self.handle_claim(body)
            return self.send_json(404, {"error": "not found"})
        except Exception as e:
            return self.send_json(500, {"error": str(e)})


    def handle_claim(self, body):
        if not isinstance(body, dict):
            return self.send_json(400, {"error": "invalid json"})
        nw = normalize_wallet(body.get("wallet"))
        if not nw["ok"]:
            return self.send_json(400, {"error": nw["error"]})
        with lock:
            claiming = getattr(Handler, "_claiming", None)
            if claiming is None:
                Handler._claiming = set()
                claiming = Handler._claiming
            if nw["wallet"] in claiming:
                return self.send_json(429, {"error": "领取处理中，请稍候"})
            claiming.add(nw["wallet"])
            try:
                result = perform_claim(nw["wallet"])
            finally:
                claiming.discard(nw["wallet"])
        if not result.get("ok"):
            return self.send_json(400, result)
        return self.send_json(200, result)

    def handle_videos_list(self, query):
        browser_id = normalize_browser_id((query.get("browserId") or [""])[0])
        wallet = ""
        raw_wallet = (query.get("wallet") or [""])[0]
        if str(raw_wallet or "").strip():
            nw = normalize_wallet(raw_wallet)
            if not nw["ok"]:
                return self.send_json(400, {"error": nw["error"]})
            wallet = nw["wallet"]
        with lock:
            videos = list_videos_public(browser_id=browser_id, wallet=wallet or None)
        return self.send_json(200, {"ok": True, "videos": videos})

    def handle_video_like(self, body):
        if not isinstance(body, dict):
            return self.send_json(400, {"error": "invalid json"})
        video_id = re.sub(r"[^A-Za-z0-9_-]", "", str(body.get("videoId") or ""))[:32]
        browser_id = normalize_browser_id(body.get("browserId"))
        if not video_id:
            return self.send_json(400, {"error": "缺少视频"})
        if not browser_id:
            return self.send_json(400, {"error": "缺少浏览器标识"})
        wallet = ""
        if str(body.get("wallet") or "").strip():
            nw = normalize_wallet(body.get("wallet"))
            if not nw["ok"]:
                return self.send_json(400, {"error": nw["error"]})
            wallet = nw["wallet"]
        with lock:
            data = load_videos()
            v = find_video(data, video_id)
            if not v:
                return self.send_json(404, {"error": "视频不存在"})
            browsers = v.get("likeBrowsers")
            wallets = v.get("likeWallets")
            if not isinstance(browsers, list):
                browsers = []
            if not isinstance(wallets, list):
                wallets = []
            liked_now = browser_id in browsers or (wallet and wallet in wallets)
            if liked_now:
                # 再点取消赞
                browsers = [b for b in browsers if b != browser_id]
                if wallet:
                    wallets = [w for w in wallets if w != wallet]
                liked = False
            else:
                if browser_id not in browsers:
                    browsers.append(browser_id)
                if wallet and wallet not in wallets:
                    wallets.append(wallet)
                liked = True
            # 以浏览器集合为主计数，同时并入仅钱包赞（兼容）
            like_set = set(browsers)
            # 不把钱包单独加成额外赞，避免双计；钱包只用于防重复
            v["likeBrowsers"] = browsers[-5000:]
            v["likeWallets"] = wallets[-5000:]
            v["likes"] = len(set(v["likeBrowsers"]))
            save_videos(data)
            videos = list_videos_public(browser_id=browser_id, wallet=wallet or None)
            return self.send_json(200, {
                "ok": True,
                "videoId": video_id,
                "liked": liked,
                "likes": int(v["likes"]),
                "videos": videos,
            })


    def _parse_multipart_stream(self, content_type, max_total):
        """Stream multipart/form-data from the socket, writing the video part straight
        to ONE temp file (no raw-body copy, nothing loaded fully into memory).
        Returns (fields, file_info)."""
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except Exception:
            length = 0
        if length <= 0:
            raise ValueError("缺少上传内容")
        if length > max_total:
            raise ValueError(VIDEO_TOO_LARGE_MSG)
        ensure_videos_dir()
        if not video_space_ok(length):
            raise ValueError("服务器剩余空间不足，暂时无法接收这个视频，请稍后再试")
        # 请求体 = 视频 + 表单字段，只会比视频本身大；已用 + 请求体 仍不超配额时一定放得下
        # 整体配额已满时直接拒绝；否则收到视频后按实际大小精确判断（请求体比视频本身略大）
        if video_total_used() >= VIDEO_TOTAL_QUOTA_BYTES:
            raise ValueError(VIDEO_QUOTA_FULL_MSG)
        ctype = str(content_type or "")
        m = re.search(r'boundary=([^;]+)', ctype, flags=re.I)
        if not m:
            raise ValueError("上传解析失败")
        boundary = m.group(1).strip().strip('"')
        if not boundary:
            raise ValueError("上传解析失败")
        dash = ("--" + boundary).encode("utf-8")
        delim = b"\r\n" + dash

        src = self.rfile
        remaining = [length]
        buf = bytearray()

        def fill():
            if remaining[0] <= 0:
                return False
            chunk = src.read(min(256 * 1024, remaining[0]))
            if not chunk:
                remaining[0] = 0
                return False
            remaining[0] -= len(chunk)
            buf.extend(chunk)
            return True

        def drain():
            while remaining[0] > 0:
                if not fill():
                    break

        fields = {}
        file_info = None
        fpath = None
        keep = len(delim) - 1
        try:
            # preamble: find first boundary line
            while True:
                i = buf.find(dash)
                if i >= 0:
                    del buf[: i + len(dash)]
                    break
                if len(buf) > 64 * 1024:
                    raise ValueError("上传解析失败")
                if not fill():
                    raise ValueError("上传解析失败")
            while True:
                # after boundary: "--" ends, otherwise CRLF then headers
                while len(buf) < 2:
                    if not fill():
                        raise ValueError("上传解析失败")
                if buf[:2] == b"--":
                    break
                if buf[:2] == b"\r\n":
                    del buf[:2]
                elif buf[:1] == b"\n":
                    del buf[:1]
                else:
                    raise ValueError("上传解析失败")
                while True:
                    h = buf.find(b"\r\n\r\n")
                    if h >= 0:
                        header_blob = bytes(buf[:h]).decode("utf-8", errors="replace")
                        del buf[: h + 4]
                        break
                    if len(buf) > 64 * 1024:
                        raise ValueError("上传解析失败")
                    if not fill():
                        raise ValueError("上传解析失败")
                disp = ""
                part_ctype = ""
                for line in header_blob.split("\r\n"):
                    if line.lower().startswith("content-disposition:"):
                        disp = line.split(":", 1)[1].strip()
                    elif line.lower().startswith("content-type:"):
                        part_ctype = line.split(":", 1)[1].strip()
                name_m = re.search(r'name="([^"]+)"', disp)
                filename_m = re.search(r'filename="([^"]*)"', disp)
                is_file = bool(name_m) and filename_m is not None
                out = None
                if is_file:
                    if fpath:
                        try:
                            os.remove(fpath)
                        except Exception:
                            pass
                    fd, fpath = tempfile.mkstemp(prefix="vpart-", suffix=".bin", dir=VIDEOS_DIR)
                    out = os.fdopen(fd, "wb")
                field_data = bytearray()
                size = 0
                try:
                    while True:
                        i = buf.find(delim)
                        if i >= 0:
                            piece = bytes(buf[:i])
                            del buf[: i + len(delim)]
                            done = True
                        else:
                            cut = max(0, len(buf) - keep)
                            piece = bytes(buf[:cut])
                            del buf[:cut]
                            done = False
                        if piece:
                            if out is not None:
                                out.write(piece)
                                size += len(piece)
                                if size > VIDEO_MAX_BYTES:
                                    raise ValueError(VIDEO_TOO_LARGE_MSG)
                            elif len(field_data) + len(piece) <= 64 * 1024:
                                field_data.extend(piece)
                        if done:
                            break
                        if not fill():
                            raise ValueError("上传解析失败")
                finally:
                    if out is not None:
                        out.close()
                if not name_m:
                    continue
                name = name_m.group(1)
                if is_file:
                    file_info = {
                        "field": name,
                        "filename": filename_m.group(1),
                        "content_type": part_ctype,
                        "path": fpath,
                        "size": size,
                    }
                else:
                    fields[name] = bytes(field_data).decode("utf-8", errors="replace")
            drain()
            return fields, file_info
        except Exception:
            if fpath:
                try:
                    os.remove(fpath)
                except Exception:
                    pass
            try:
                drain()
            except Exception:
                pass
            raise

    def handle_video_upload(self):
        ctype = self.headers.get("Content-Type") or ""
        if "multipart/form-data" not in ctype.lower():
            return self.send_json(400, {"error": "请使用表单上传视频"})
        raw_path = None
        file_path = None
        if not VIDEO_UPLOAD_LOCK.acquire(blocking=False):
            return self.send_json(429, {"error": "有其他视频正在上传，请稍后再试"})
        try:
            return self._handle_video_upload_locked(ctype)
        finally:
            VIDEO_UPLOAD_LOCK.release()

    def _handle_video_upload_locked(self, ctype):
        file_path = None
        try:
            fields, file_info = self._parse_multipart_stream(ctype, VIDEO_MAX_BYTES + 1024 * 1024)
        except ValueError as e:
            return self.send_json(400, {"error": str(e)})
        except Exception:
            return self.send_json(400, {"error": "上传解析失败"})

        community = normalize_community(fields.get("community"))
        if not community:
            if file_info:
                try:
                    os.remove(file_info["path"])
                except Exception:
                    pass
            return self.send_json(400, {"error": "请填写有效的社区名字（最多 40 字）"})
        nw = normalize_wallet(fields.get("wallet"))
        if not nw["ok"]:
            if file_info:
                try:
                    os.remove(file_info["path"])
                except Exception:
                    pass
            return self.send_json(400, {"error": nw["error"]})
        browser_id = normalize_browser_id(fields.get("browserId")) or ""

        if not file_info or file_info.get("field") not in ("video", "file"):
            return self.send_json(400, {"error": "请选择视频文件"})
        filename = file_info.get("filename") or ""
        if not filename:
            try:
                os.remove(file_info["path"])
            except Exception:
                pass
            return self.send_json(400, {"error": "请选择视频文件"})
        ext, mime = video_ext_and_mime(filename, file_info.get("content_type") or "")
        if not ext:
            try:
                os.remove(file_info["path"])
            except Exception:
                pass
            return self.send_json(400, {"error": "格式不支持：请上传 mp4、webm 或 mov"})
        written = int(file_info.get("size") or 0)
        if written <= 0:
            try:
                os.remove(file_info["path"])
            except Exception:
                pass
            return self.send_json(400, {"error": "视频文件是空的"})
        if written > VIDEO_MAX_BYTES:
            try:
                os.remove(file_info["path"])
            except Exception:
                pass
            return self.send_json(400, {"error": VIDEO_TOO_LARGE_MSG})
        if not video_quota_ok(written):
            try:
                os.remove(file_info["path"])
            except Exception:
                pass
            return self.send_json(400, {"error": VIDEO_QUOTA_FULL_MSG})

        ensure_videos_dir()
        video_id = new_video_id()
        dest_name = video_id + ext
        dest_path = os.path.join(VIDEOS_DIR, dest_name)
        try:
            os.replace(file_info["path"], dest_path)
            file_path = None
        except Exception:
            try:
                os.remove(file_info["path"])
            except Exception:
                pass
            return self.send_json(500, {"error": "保存视频失败"})

        try:
            os.chmod(dest_path, 0o644)
        except Exception:
            pass
        # Best-effort web optimize (H.264/AAC + faststart + poster). Keep original on failure.
        opt = optimize_uploaded_video(dest_path, video_id)
        poster_name = ""
        if opt:
            dest_name = opt["file"]
            mime = opt["mime"]
            written = int(opt["size"] or written)
            poster_name = opt.get("poster") or ""
            dest_path = os.path.join(VIDEOS_DIR, dest_name)
        else:
            poster_name = make_video_poster(dest_path, video_id)

        # 转封装后文件可能略微变大，保存后再核对一次整体配额
        if video_total_used() > VIDEO_TOTAL_QUOTA_BYTES:
            for p in (dest_path, os.path.join(VIDEO_POSTERS_DIR, poster_name) if poster_name else None):
                try:
                    if p and os.path.isfile(p):
                        os.remove(p)
                except Exception:
                    pass
            return self.send_json(400, {"error": VIDEO_QUOTA_FULL_MSG})

        row = {
            "id": video_id,
            "short": "",
            "community": community,
            "wallet": nw["wallet"],
            "file": dest_name,
            "mime": mime,
            "size": written,
            "poster": poster_name,
            "likes": 0,
            "likeBrowsers": [],
            "likeWallets": [],
            "createdAt": now(),
            "browserId": browser_id,
        }
        with lock:
            data = load_videos()
            used = [str(v.get("short") or "") for v in data.get("videos") or []]
            row["short"] = new_short_code(used)
            data["videos"].append(row)
            save_videos(data)
            videos = list_videos_public(browser_id=browser_id or None, wallet=nw["wallet"])
        return self.send_json(200, {
            "ok": True,
            "video": video_public(row, liked=False),
            "videos": videos,
        })

    def handle_video_file(self, video_id):
        video_id = re.sub(r"[^A-Za-z0-9_-]", "", str(video_id or ""))[:32]
        with lock:
            data = load_videos()
            v = find_video(data, video_id)
            if not v:
                return self.send_json(404, {"error": "视频不存在"})
            fname = v.get("file") or ""
            mime = v.get("mime") or "video/mp4"
        if not fname or "/" in fname or "\\" in fname or ".." in fname:
            return self.send_json(404, {"error": "视频不存在"})
        path = os.path.join(VIDEOS_DIR, fname)
        if not os.path.isfile(path):
            return self.send_json(404, {"error": "视频文件缺失"})
        try:
            size = os.path.getsize(path)
        except Exception:
            return self.send_json(500, {"error": "读取视频失败"})

        # Prefer Nginx X-Accel-Redirect so Range / sendfile are handled by nginx.
        accel = (VIDEO_X_ACCEL or "").strip()
        if accel:
            if not accel.endswith("/"):
                accel += "/"
            self.send_response(200)
            self.cors()
            self.send_header("Content-Type", mime)
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("X-Accel-Redirect", accel + fname)
            self.end_headers()
            return

        range_header = self.headers.get("Range")
        start = 0
        end = size - 1
        status = 200
        if range_header and range_header.startswith("bytes=") and size > 0:
            spec = range_header[6:].split(",")[0].strip()
            if "-" in spec:
                a, b = spec.split("-", 1)
                try:
                    if a == "":
                        suffix = int(b)
                        start = max(0, size - suffix)
                        end = size - 1
                    else:
                        start = int(a)
                        end = int(b) if b else size - 1
                    if start < 0 or end < start or start >= size:
                        self.send_response(416)
                        self.cors()
                        self.send_header("Content-Range", "bytes */%d" % size)
                        self.send_header("Content-Length", "0")
                        self.end_headers()
                        return
                    end = min(end, size - 1)
                    status = 206
                except Exception:
                    start = 0
                    end = size - 1
                    status = 200

        length = end - start + 1
        self.send_response(status)
        self.cors()
        self.send_header("Content-Type", mime)
        self.send_header("Accept-Ranges", "bytes")
        self.send_header("Content-Length", str(length))
        if status == 206:
            self.send_header("Content-Range", "bytes %d-%d/%d" % (start, end, size))
        self.send_header("Cache-Control", "public, max-age=86400")
        self.end_headers()
        try:
            with open(path, "rb") as f:
                f.seek(start)
                remaining = length
                while remaining > 0:
                    chunk = f.read(min(1024 * 256, remaining))
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    remaining -= len(chunk)
        except Exception:
            return

    def handle_video_poster(self, video_id):
        video_id = re.sub(r"[^A-Za-z0-9_-]", "", str(video_id or ""))[:32]
        with lock:
            data = load_videos()
            v = find_video(data, video_id)
            if not v:
                return self.send_json(404, {"error": "视频不存在"})
            poster = str(v.get("poster") or "").strip()
        if not poster:
            poster = "%s.jpg" % video_id
        if "/" in poster or "\\" in poster or ".." in poster:
            return self.send_json(404, {"error": "封面不存在"})
        path = os.path.join(VIDEO_POSTERS_DIR, poster)
        if not os.path.isfile(path):
            return self.send_json(404, {"error": "封面不存在"})
        try:
            size = os.path.getsize(path)
        except Exception:
            return self.send_json(500, {"error": "读取封面失败"})
        accel = (VIDEO_POSTER_X_ACCEL or "").strip()
        if accel:
            if not accel.endswith("/"):
                accel += "/"
            self.send_response(200)
            self.cors()
            self.send_header("Content-Type", "image/jpeg")
            self.send_header("Cache-Control", "public, max-age=86400")
            self.send_header("X-Accel-Redirect", accel + poster)
            self.end_headers()
            return
        self.send_response(200)
        self.cors()
        self.send_header("Content-Type", "image/jpeg")
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "public, max-age=86400")
        self.end_headers()
        try:
            with open(path, "rb") as f:
                shutil.copyfileobj(f, self.wfile, length=1024 * 256)
        except Exception:
            return

    def handle_join(self, body):

        room_id = normalize_room(body.get("room"))
        player_id = normalize_player(body.get("playerId"))
        if not room_id or not player_id:
            return self.send_json(400, {"error": "room and playerId required"})
        with lock:
            room = get_room(room_id, True)
            # Returning player always rejoins as player, never spectator.
            if player_id in room["players"]:
                role = "player"
            elif len(room["players"]) >= MAX_PLAYERS:
                stale = [
                    pid for pid, item in room["players"].items()
                    if item.get("left") and not item.get("stream")
                ]
                if stale:
                    room["players"].pop(stale[0], None)
                    role = "player"
                else:
                    role = "spectator"
            else:
                role = "player"

            wallet_info = None
            if role == "spectator":
                # Drop from players if somehow present; keep spectator seat.
                room["players"].pop(player_id, None)
                if player_id not in room["spectators"] and len(room["spectators"]) >= MAX_SPECTATORS:
                    return self.send_json(409, {
                        "error": "房间已满。请被邀请人点「邀请对战」，去邀请其他人对战。"
                    })
                s = ensure_spectator(room, player_id)
                s["updatedAt"] = now()
                if body.get("wallet"):
                    nw = normalize_wallet(body.get("wallet"))
                    if not nw["ok"]:
                        return self.send_json(400, {"error": nw["error"]})
                    wallet_info = {"wallet": nw["wallet"], "points": get_points(nw["wallet"])}
                broadcast_room(room)
                return self.send_json(200, {
                    "ok": True,
                    "room": room_id,
                    "role": "spectator",
                    "players": room_state(room, include_board=True)["players"],
                    "spectatorCount": len(room["spectators"]),
                    "settled": bool(room.get("settled")),
                    "wallet": wallet_info,
                })

            # Player path: leave spectator seat if previously watching.
            if player_id in room["spectators"]:
                old = room["spectators"].pop(player_id)
                if old and old.get("stream"):
                    old["stream"]["closed"] = True

            p = ensure_player(room, player_id)
            p["left"] = False
            if p.get("status") == "lost" and not room.get("settled"):
                p["status"] = "playing"
            p["updatedAt"] = now()
            if body.get("wallet"):
                nw = normalize_wallet(body.get("wallet"))
                if not nw["ok"]:
                    return self.send_json(400, {"error": nw["error"]})
                p["wallet"] = nw["wallet"]
                wallet_info = {"wallet": nw["wallet"], "points": get_points(nw["wallet"])}
            broadcast_room(room)
            return self.send_json(200, {
                "ok": True,
                "room": room_id,
                "role": "player",
                "players": room_state(room, include_board=True)["players"],
                "spectatorCount": len(room.get("spectators") or {}),
                "settled": bool(room.get("settled")),
                "wallet": wallet_info,
            })

    def handle_bind(self, body):
        room_id = normalize_room(body.get("room"))
        player_id = normalize_player(body.get("playerId"))
        nw = normalize_wallet(body.get("wallet"))
        if not nw["ok"]:
            return self.send_json(400, {"error": nw["error"]})
        if not room_id or not player_id:
            return self.send_json(400, {"error": "room and playerId required"})
        with lock:
            room = get_room(room_id, False)
            if not room or player_id not in room["players"]:
                return self.send_json(404, {"error": "不在房间内"})
            p = room["players"][player_id]
            p["wallet"] = nw["wallet"]
            p["updatedAt"] = now()
            room["updatedAt"] = now()
            broadcast_room(room)
            return self.send_json(200, {
                "ok": True,
                "wallet": nw["wallet"],
                "kind": nw["kind"],
                "points": get_points(nw["wallet"]),
            })

    def handle_progress(self, body):
        room_id = normalize_room(body.get("room"))
        player_id = normalize_player(body.get("playerId"))
        if not room_id or not player_id:
            return self.send_json(400, {"error": "room and playerId required"})
        with lock:
            room = get_room(room_id, False)
            if not room or player_id not in room["players"]:
                return self.send_json(404, {"error": "不在房间内"})
            p = room["players"][player_id]
            prev = p["status"]
            try:
                p["remaining"] = max(0, int(body.get("remaining") or 0))
            except Exception:
                p["remaining"] = 0
            try:
                p["total"] = max(1, int(body.get("total") or 30))
            except Exception:
                p["total"] = 30
            status = body.get("status")
            p["status"] = status if status in ("playing", "won", "lost") else "playing"
            try:
                tray_count = max(0, int(body.get("tray") or 0))
            except Exception:
                tray_count = 0
            tray_types = sanitize_tray_types(body.get("trayTypes"), tray_count)
            if tray_types:
                p["tray"] = len(tray_types)
                p["trayTypes"] = tray_types
            else:
                p["tray"] = tray_count
            board = sanitize_board(body.get("board"))
            if board is not None:
                p["board"] = board
            if p["status"] == "won" and prev != "won":
                p["finishedAt"] = now()
                p["remaining"] = 0
            if p["status"] == "lost" and prev != "lost":
                p["finishedAt"] = p.get("finishedAt") or now()
            p["updatedAt"] = now()
            room["updatedAt"] = now()
            broadcast_room(room)
            settle = try_settle(room, room_id)
            return self.send_json(200, {"ok": True, "settled": bool(room.get("settled")), "settle": settle})


    def handle_share(self, body):
        room_id = normalize_room(body.get("room"))
        player_id = normalize_player(body.get("playerId"))
        if not room_id or not player_id:
            return self.send_json(400, {"error": "room and playerId required"})
        with lock:
            room = get_room(room_id, False)
            if not room or player_id not in room["players"]:
                return self.send_json(404, {"error": "不在房间内"})
            p = room["players"][player_id]
            p["shared"] = True
            p["updatedAt"] = now()
            room["updatedAt"] = now()
            return self.send_json(200, {"ok": True, "shared": True, "bonus": SHARE_BONUS})

    def handle_task_submit(self, body):
        if not isinstance(body, dict):
            return self.send_json(400, {"error": "invalid json"})
        if not str(body.get("wallet") or "").strip():
            return self.send_json(400, {"error": "请先在上方绑定钱包地址"})
        nw = normalize_wallet(body.get("wallet"))
        if not nw["ok"]:
            return self.send_json(400, {"error": nw["error"]})
        wallet = nw["wallet"]
        task_id = str(body.get("task") or "").strip().lower()
        if task_id not in TASKS:
            return self.send_json(400, {"error": "任务不存在"})
        with lock:
            data = settle_due_tasks()
            rows = data["wallets"].get(wallet)
            if not isinstance(rows, dict):
                rows = {}
            existing = rows.get(task_id)
            if isinstance(existing, dict):
                # 每个钱包每项任务只能完成一次：返回已有状态，不重置计时、不重复加分
                out = tasks_status(wallet)
                out["task"] = task_id
                out["existing"] = True
                return self.send_json(200, out)
            link = normalize_tweet_link(body.get("link"))
            if not link:
                return self.send_json(400, {"error": "请填写有效的推文链接（x.com 或 twitter.com 的推文地址）"})
            t = now()
            lo = min(TASK_REVIEW_MIN_SEC, TASK_REVIEW_MAX_SEC)
            hi = max(TASK_REVIEW_MIN_SEC, TASK_REVIEW_MAX_SEC)
            delay = random.randint(lo, hi)
            rows[task_id] = {
                "task": task_id,
                "link": link,
                "status": "pending",
                "submittedAt": t,
                "reviewAt": t + delay * 1000,
                "approvedAt": None,
                "credited": False,
            }
            data["wallets"][wallet] = rows
            save_json(TASKS_FILE, data)
            out = tasks_status(wallet)
            out["task"] = task_id
            out["existing"] = False
            return self.send_json(200, out)

    def handle_leave(self, body):
        room_id = normalize_room(body.get("room"))
        player_id = normalize_player(body.get("playerId"))
        with lock:
            room = rooms.get(room_id) if room_id else None
            if room and player_id:
                if player_id in room.get("spectators", {}):
                    s = room["spectators"].pop(player_id, None)
                    if s and s.get("stream"):
                        s["stream"]["closed"] = True
                    room["updatedAt"] = now()
                    broadcast_room(room)
                elif player_id in room["players"]:
                    p = room["players"][player_id]
                    p["left"] = True
                    if p["status"] == "playing":
                        p["status"] = "lost"
                        p["finishedAt"] = p.get("finishedAt") or now()
                        try_settle(room, room_id)
                    stream = p.get("stream")
                    if stream:
                        stream["closed"] = True
                    p["stream"] = None
                    room["updatedAt"] = now()
                    broadcast_room(room)
        return self.send_json(200, {"ok": True})

    def handle_stream(self, query):
        room_id = normalize_room((query.get("room") or [""])[0])
        player_id = normalize_player((query.get("playerId") or [""])[0])
        role_hint = str((query.get("role") or [""])[0] or "").lower()
        if not room_id or not player_id:
            body = "room and playerId required".encode("utf-8")
            self.send_response(400)
            self.cors()
            self.send_header("Content-Type", "text/plain; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        with lock:
            room = get_room(room_id, True)
            is_player = player_id in room["players"]
            is_spectator = player_id in room.get("spectators", {})

            if not is_player and not is_spectator:
                # Allow stream after join; infer role like join.
                if role_hint == "spectator" or len(room["players"]) >= MAX_PLAYERS:
                    if len(room["spectators"]) >= MAX_SPECTATORS:
                        body = "房间已满。请被邀请人点「邀请对战」，去邀请其他人对战。".encode("utf-8")
                        self.send_response(409)
                        self.cors()
                        self.send_header("Content-Type", "text/plain; charset=utf-8")
                        self.send_header("Content-Length", str(len(body)))
                        self.end_headers()
                        self.wfile.write(body)
                        return
                    ensure_spectator(room, player_id)
                    is_spectator = True
                else:
                    stale = [
                        pid for pid, item in room["players"].items()
                        if item.get("left") and not item.get("stream")
                    ]
                    if stale and len(room["players"]) >= MAX_PLAYERS:
                        room["players"].pop(stale[0], None)
                    if len(room["players"]) >= MAX_PLAYERS:
                        if len(room["spectators"]) >= MAX_SPECTATORS:
                            body = "房间已满。请被邀请人点「邀请对战」，去邀请其他人对战。".encode("utf-8")
                            self.send_response(409)
                            self.cors()
                            self.send_header("Content-Type", "text/plain; charset=utf-8")
                            self.send_header("Content-Length", str(len(body)))
                            self.end_headers()
                            self.wfile.write(body)
                            return
                        ensure_spectator(room, player_id)
                        is_spectator = True
                    else:
                        ensure_player(room, player_id)
                        is_player = True

            if is_player:
                holder = room["players"][player_id]
                include_board = True
            else:
                holder = room["spectators"][player_id]
                include_board = True

            old = holder.get("stream")
            if old:
                old["closed"] = True
            self.send_response(200)
            self.cors()
            self.send_header("Content-Type", "text/event-stream; charset=utf-8")
            self.send_header("Cache-Control", "no-cache, no-transform")
            self.send_header("Connection", "keep-alive")
            self.send_header("X-Accel-Buffering", "no")
            self.end_headers()
            stream = {"wfile": self.wfile, "closed": False}
            holder["stream"] = stream
            holder["updatedAt"] = now()
            room["updatedAt"] = now()
            try:
                self.wfile.write(b"retry: 2000\n\n")
                self.wfile.flush()
            except Exception:
                stream["closed"] = True
                return
            send_sse(stream, "state", room_state(room, include_board=include_board))
            broadcast_room(room)

        while not stream["closed"]:
            time.sleep(15)
            if stream["closed"]:
                break
            try:
                self.wfile.write(b": ping\n\n")
                self.wfile.flush()
            except Exception:
                stream["closed"] = True
                break
        with lock:
            if holder.get("stream") is stream:
                holder["stream"] = None


def main():
    ensure_dir()
    ensure_videos_dir()
    try:
        with lock:
            settle_due_tasks()
    except Exception:
        pass
    threading.Thread(target=cleanup_loop, daemon=True).start()
    server = ThreadingHTTPServer((HOST, PORT), Handler)
    print("[panpan-battle] python listening on http://%s:%s data=%s" % (HOST, PORT, DATA_DIR), flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
