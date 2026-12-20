#!/usr/bin/env node
/**
 * 盘盘羊小游戏 — 轻量实时对战 + 钱包积分
 * 监听 8787，零依赖。
 *
 * 接口：
 *   GET  /health
 *   POST /join       { room, playerId, wallet? }
 *   POST /bind       { room, playerId, wallet }
 *   POST /progress   { room, playerId, remaining, total, status, tray? }
 *   POST /leave      { room, playerId }
 *   GET  /points?wallet=
 *   GET  /stream?room=&playerId=
 *
 * 积分数据文件：DATA_DIR/points.json（默认 /workspace/pangu/battle-data）
 * 房间结算记录：同目录 settled-rooms.json
 */
"use strict";

const http = require("http");
const fs = require("fs");
const path = require("path");
const { URL } = require("url");

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || "127.0.0.1";
const ROOM_TTL_MS = Number(process.env.ROOM_TTL_MS || 30 * 60 * 1000);
const MAX_PLAYERS = 2;
const PATH_PREFIX = String(process.env.PATH_PREFIX || "").replace(/\/$/, "");
const DATA_DIR = process.env.DATA_DIR || "/workspace/pangu/battle-data";
const POINTS_FILE = path.join(DATA_DIR, "points.json");
const SETTLED_FILE = path.join(DATA_DIR, "settled-rooms.json");

const WIN_POINTS = 10000;
const LOSE_POINTS = 1000;

/** @type {Map<string, { players: Map<string, any>, updatedAt: number, settled: boolean }>} */
const rooms = new Map();

function now() { return Date.now(); }

function ensureDataDir() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

function loadJSON(file, fallback) {
  try {
    if (!fs.existsSync(file)) return fallback;
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return fallback;
  }
}

function saveJSON(file, obj) {
  ensureDataDir();
  const tmp = file + ".tmp";
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

function loadPoints() {
  const data = loadJSON(POINTS_FILE, { wallets: {} });
  if (!data.wallets || typeof data.wallets !== "object") data.wallets = {};
  return data;
}

function loadSettled() {
  const data = loadJSON(SETTLED_FILE, { rooms: {} });
  if (!data.rooms || typeof data.rooms !== "object") data.rooms = {};
  return data;
}

function cors(res) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");
}

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store"
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > 65536) {
        reject(new Error("body too large"));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try { resolve(JSON.parse(raw)); }
      catch (e) { reject(new Error("invalid json")); }
    });
    req.on("error", reject);
  });
}

function normalizeRoom(room) {
  return String(room || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
}

function normalizePlayer(id) {
  return String(id || "").replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24);
}

/** EVM 0x + 40 hex；可选 Solana base58 32–44 */
function normalizeWallet(raw) {
  const s = String(raw || "").trim();
  if (!s) return { ok: false, error: "请填写钱包地址" };
  if (/^0x[a-fA-F0-9]{40}$/.test(s)) {
    return { ok: true, wallet: "0x" + s.slice(2).toLowerCase(), kind: "evm" };
  }
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && !/^0x/i.test(s)) {
    return { ok: true, wallet: s, kind: "solana" };
  }
  return { ok: false, error: "地址格式不对：请填 EVM 地址（0x 开头 40 位十六进制），也可填 Solana 地址" };
}

function getRoom(roomId, create) {
  let room = rooms.get(roomId);
  if (!room && create) {
    const settledStore = loadSettled();
    room = {
      players: new Map(),
      updatedAt: now(),
      settled: !!settledStore.rooms[roomId]
    };
    rooms.set(roomId, room);
  }
  if (room) room.updatedAt = now();
  return room;
}

function shortWallet(w) {
  if (!w) return "";
  if (w.length <= 12) return w;
  return w.slice(0, 6) + "…" + w.slice(-4);
}

function playerPublic(p) {
  return {
    playerId: p.playerId,
    remaining: p.remaining,
    total: p.total,
    status: p.status,
    tray: p.tray,
    wallet: p.wallet || "",
    walletShort: p.wallet ? shortWallet(p.wallet) : "",
    finishedAt: p.finishedAt || null,
    updatedAt: p.updatedAt
  };
}

function roomState(room) {
  const players = [];
  for (const p of room.players.values()) players.push(playerPublic(p));
  return { type: "state", players, settled: !!room.settled };
}

function broadcast(room, payload) {
  const data = JSON.stringify(payload);
  const ev = (payload && payload.type) ? String(payload.type) : "state";
  for (const p of room.players.values()) {
    if (!p.res || p.res.writableEnded) continue;
    try {
      p.res.write("event: " + ev + "\n");
      p.res.write("data: " + data + "\n\n");
    } catch (e) {}
  }
}

function getPoints(wallet) {
  const data = loadPoints();
  const row = data.wallets[wallet];
  return row ? Number(row.points) || 0 : 0;
}

function addPoints(wallet, delta, meta) {
  if (!wallet || !delta) return getPoints(wallet);
  const data = loadPoints();
  const row = data.wallets[wallet] || { points: 0, updatedAt: 0, history: [] };
  row.points = (Number(row.points) || 0) + delta;
  row.updatedAt = now();
  if (!Array.isArray(row.history)) row.history = [];
  row.history.push({
    at: row.updatedAt,
    delta,
    room: meta && meta.room,
    result: meta && meta.result
  });
  if (row.history.length > 50) row.history = row.history.slice(-50);
  data.wallets[wallet] = row;
  saveJSON(POINTS_FILE, data);
  return row.points;
}

/**
 * 结算规则：
 * - 只有 status===won（清空全部牌）才算完成，才可能得分
 * - 双方都完成：先 finishedAt 的赢 10000，后完成的输 1000
 * - 仅一方完成：完成方 10000，未完成 0
 * - 双方都未完成：都是 0
 * - 未绑定钱包不加分
 * - 同一房间只结算一次
 */
function trySettle(room, roomId) {
  if (!room || room.settled) return null;
  const players = [...room.players.values()];
  if (players.length < 2) return null;

  const bothTerminal = players.every((p) => p.status === "won" || p.status === "lost");
  // 也允许：一方 won，另一方仍 playing 但长时间？按需求：一方过关另一方没过关就结束
  // 触发条件：至少一方 won，且另一方也是 won/lost；或者双方都 lost
  const anyWon = players.some((p) => p.status === "won");
  const anyLost = players.some((p) => p.status === "lost");
  const ready =
    (anyWon && players.every((p) => p.status === "won" || p.status === "lost")) ||
    (players.length === 2 && players.every((p) => p.status === "lost"));

  if (!ready) return null;

  room.settled = true;
  const settledStore = loadSettled();
  if (settledStore.rooms[roomId]) {
    return { already: true, awards: [] };
  }

  const finished = players
    .filter((p) => p.status === "won")
    .sort((a, b) => (a.finishedAt || 0) - (b.finishedAt || 0));

  const awards = [];
  let winnerId = null;
  let loserId = null;

  if (finished.length === 2) {
    winnerId = finished[0].playerId;
    loserId = finished[1].playerId;
  } else if (finished.length === 1) {
    winnerId = finished[0].playerId;
  }

  for (const p of players) {
    let delta = 0;
    let result = "none";
    if (p.playerId === winnerId) {
      delta = WIN_POINTS;
      result = "win";
    } else if (p.playerId === loserId) {
      delta = LOSE_POINTS;
      result = "lose";
    } else {
      delta = 0;
      result = p.status === "lost" ? "incomplete" : "incomplete";
    }
    let points = 0;
    if (p.wallet && delta > 0) {
      points = addPoints(p.wallet, delta, { room: roomId, result });
    } else if (p.wallet) {
      points = getPoints(p.wallet);
    }
    awards.push({
      playerId: p.playerId,
      wallet: p.wallet || "",
      delta: p.wallet ? delta : 0,
      result,
      points,
      bound: !!p.wallet
    });
  }

  settledStore.rooms[roomId] = {
    at: now(),
    awards: awards.map((a) => ({
      wallet: a.wallet,
      delta: a.delta,
      result: a.result
    }))
  };
  saveJSON(SETTLED_FILE, settledStore);

  const payload = { type: "settled", room: roomId, awards };
  broadcast(room, payload);
  broadcast(room, roomState(room));
  return { already: false, awards };
}

function cleanupRooms() {
  const t = now();
  for (const [id, room] of rooms.entries()) {
    if (t - room.updatedAt > ROOM_TTL_MS) {
      for (const p of room.players.values()) {
        try { if (p.res && !p.res.writableEnded) p.res.end(); } catch (e) {}
      }
      rooms.delete(id);
    }
  }
}
setInterval(cleanupRooms, 60 * 1000).unref();

function stripPrefix(pathname) {
  if (PATH_PREFIX && pathname.startsWith(PATH_PREFIX)) {
    const rest = pathname.slice(PATH_PREFIX.length);
    return rest || "/";
  }
  if (pathname.startsWith("/battle")) {
    const rest = pathname.slice("/battle".length);
    return rest || "/";
  }
  return pathname;
}

function ensurePlayer(room, playerId) {
  let p = room.players.get(playerId);
  if (!p) {
    p = {
      playerId,
      remaining: 30,
      total: 30,
      status: "playing",
      tray: 0,
      wallet: "",
      finishedAt: null,
      updatedAt: now(),
      res: null
    };
    room.players.set(playerId, p);
  }
  return p;
}

async function handleJoin(req, res) {
  const body = await readBody(req);
  const roomId = normalizeRoom(body.room);
  const playerId = normalizePlayer(body.playerId);
  if (!roomId || !playerId) return sendJSON(res, 400, { error: "room and playerId required" });
  const room = getRoom(roomId, true);
  if (!room.players.has(playerId) && room.players.size >= MAX_PLAYERS) {
    return sendJSON(res, 409, { error: "房间已满" });
  }
  const p = ensurePlayer(room, playerId);
  p.updatedAt = now();

  let walletInfo = null;
  if (body.wallet) {
    const nw = normalizeWallet(body.wallet);
    if (!nw.ok) return sendJSON(res, 400, { error: nw.error });
    p.wallet = nw.wallet;
    walletInfo = { wallet: nw.wallet, points: getPoints(nw.wallet) };
  }

  broadcast(room, roomState(room));
  sendJSON(res, 200, {
    ok: true,
    room: roomId,
    players: roomState(room).players,
    settled: !!room.settled,
    wallet: walletInfo
  });
}

async function handleBind(req, res) {
  const body = await readBody(req);
  const roomId = normalizeRoom(body.room);
  const playerId = normalizePlayer(body.playerId);
  const nw = normalizeWallet(body.wallet);
  if (!nw.ok) return sendJSON(res, 400, { error: nw.error });
  if (!roomId || !playerId) return sendJSON(res, 400, { error: "room and playerId required" });
  const room = getRoom(roomId, false);
  if (!room || !room.players.has(playerId)) return sendJSON(res, 404, { error: "不在房间内" });
  const p = room.players.get(playerId);
  p.wallet = nw.wallet;
  p.updatedAt = now();
  room.updatedAt = now();
  broadcast(room, roomState(room));
  sendJSON(res, 200, {
    ok: true,
    wallet: nw.wallet,
    kind: nw.kind,
    points: getPoints(nw.wallet)
  });
}

async function handleProgress(req, res) {
  const body = await readBody(req);
  const roomId = normalizeRoom(body.room);
  const playerId = normalizePlayer(body.playerId);
  if (!roomId || !playerId) return sendJSON(res, 400, { error: "room and playerId required" });
  const room = getRoom(roomId, false);
  if (!room || !room.players.has(playerId)) return sendJSON(res, 404, { error: "不在房间内" });
  const p = room.players.get(playerId);
  const prev = p.status;
  p.remaining = Math.max(0, Number(body.remaining) || 0);
  p.total = Math.max(1, Number(body.total) || 30);
  p.status = ["playing", "won", "lost"].includes(body.status) ? body.status : "playing";
  p.tray = Math.max(0, Number(body.tray) || 0);
  if (p.status === "won" && prev !== "won") {
    p.finishedAt = now();
    p.remaining = 0;
  }
  if (p.status === "lost" && prev !== "lost") {
    p.finishedAt = p.finishedAt || now();
  }
  p.updatedAt = now();
  room.updatedAt = now();
  broadcast(room, roomState(room));
  const settle = trySettle(room, roomId);
  sendJSON(res, 200, { ok: true, settled: !!room.settled, settle });
}

async function handleLeave(req, res) {
  const body = await readBody(req);
  const roomId = normalizeRoom(body.room);
  const playerId = normalizePlayer(body.playerId);
  const room = roomId ? rooms.get(roomId) : null;
  if (room && playerId && room.players.has(playerId)) {
    const p = room.players.get(playerId);
    // 中途离开且未完成：标为 lost，便于另一方已过关时结算
    if (p.status === "playing") {
      p.status = "lost";
      p.finishedAt = p.finishedAt || now();
      trySettle(room, roomId);
    }
    try { if (p.res && !p.res.writableEnded) p.res.end(); } catch (e) {}
    // 结算后再删连接，但保留玩家记录直到房间过期，避免结算丢钱包
    p.res = null;
    room.updatedAt = now();
    broadcast(room, roomState(room));
  }
  sendJSON(res, 200, { ok: true });
}

function handlePoints(req, res, query) {
  const nw = normalizeWallet(query.get("wallet") || "");
  if (!nw.ok) return sendJSON(res, 400, { error: nw.error });
  sendJSON(res, 200, { ok: true, wallet: nw.wallet, points: getPoints(nw.wallet) });
}

function handleStream(req, res, query) {
  const roomId = normalizeRoom(query.get("room"));
  const playerId = normalizePlayer(query.get("playerId"));
  if (!roomId || !playerId) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("room and playerId required");
    return;
  }
  const room = getRoom(roomId, true);
  if (!room.players.has(playerId) && room.players.size >= MAX_PLAYERS) {
    res.writeHead(409, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("房间已满");
    return;
  }
  const p = ensurePlayer(room, playerId);
  if (p.res && !p.res.writableEnded) {
    try { p.res.end(); } catch (e) {}
  }

  cors(res);
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    Connection: "keep-alive",
    "X-Accel-Buffering": "no"
  });
  res.write("retry: 2000\n\n");
  p.res = res;
  p.updatedAt = now();
  room.updatedAt = now();

  const data = JSON.stringify(roomState(room));
  res.write("event: state\n");
  res.write("data: " + data + "\n\n");
  broadcast(room, roomState(room));

  const heartbeat = setInterval(() => {
    if (res.writableEnded) return;
    try { res.write(": ping\n\n"); } catch (e) {}
  }, 15000);

  req.on("close", () => {
    clearInterval(heartbeat);
    if (p.res === res) p.res = null;
  });
}

ensureDataDir();

const server = http.createServer(async (req, res) => {
  cors(res);
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  let url;
  try {
    url = new URL(req.url || "/", "http://" + HOST + ":" + PORT);
  } catch (e) {
    sendJSON(res, 400, { error: "bad url" });
    return;
  }
  const pathName = stripPrefix(url.pathname);

  try {
    if (req.method === "GET" && (pathName === "/health" || pathName === "/")) {
      return sendJSON(res, 200, { ok: true, rooms: rooms.size, dataDir: DATA_DIR });
    }
    if (req.method === "GET" && pathName === "/points") {
      return handlePoints(req, res, url.searchParams);
    }
    if (req.method === "GET" && pathName === "/stream") {
      return handleStream(req, res, url.searchParams);
    }
    if (req.method === "POST" && pathName === "/join") {
      return await handleJoin(req, res);
    }
    if (req.method === "POST" && pathName === "/bind") {
      return await handleBind(req, res);
    }
    if (req.method === "POST" && pathName === "/progress") {
      return await handleProgress(req, res);
    }
    if (req.method === "POST" && pathName === "/leave") {
      return await handleLeave(req, res);
    }
    sendJSON(res, 404, { error: "not found" });
  } catch (e) {
    sendJSON(res, 500, { error: e.message || "error" });
  }
});

server.listen(PORT, HOST, () => {
  console.log("[panpan-battle] listening on http://" + HOST + ":" + PORT + " data=" + DATA_DIR);
});
