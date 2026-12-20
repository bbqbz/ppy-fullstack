/* 盘盘羊小游戏：纯前端小游戏 + 可选实时对战与钱包积分。牌面是加密 meme 项目原图标。支持观战席。 */
(function (window, document) {
  "use strict";

  var TYPES = [
    { id: "dogecoin", name: "Dogecoin", src: "assets/memes/dogecoin.png" },
    { id: "shib", name: "Shiba Inu", src: "assets/memes/shib.png" },
    { id: "pepe", name: "Pepe", src: "assets/memes/pepe-token.jpeg" },
    { id: "floki", name: "FLOKI", src: "assets/memes/floki.png" },
    { id: "bonk", name: "Bonk", src: "assets/memes/bonk.jpg" },
    { id: "wif", name: "dogwifhat", src: "assets/memes/wif.jpg" },
    { id: "brett", name: "Brett", src: "assets/memes/brett.png" },
    { id: "popcat", name: "Popcat", src: "assets/memes/popcat.jpg" },
    { id: "mog", name: "Mog Coin", src: "assets/memes/mog.png" },
    { id: "bome", name: "Book of Meme", src: "assets/memes/bome.png" }
  ];

  var TYPE_BY_ID = {};
  TYPES.forEach(function (t) { TYPE_BY_ID[t.id] = t; });

  var TOTAL_TILES = 30;
  var TYPES_PER_GAME = 5;
  var TRAY_MAX = 7;
  var SPAN_X = 5.2;
  var SPAN_Y = 4.4;
  var WALLET_KEY = "pangu_wallet_address";

  var boardEl = document.getElementById("game-board");
  var trayEl = document.getElementById("game-tray");
  var statusEl = document.getElementById("game-status");
  var restartBtn = document.getElementById("game-restart");
  var inviteBtn = document.getElementById("battle-invite");
  var copyLinkBtn = document.getElementById("battle-copy");
  var battleBar = document.getElementById("battle-bar");
  var selfBar = document.getElementById("battle-self-bar");
  var peerBar = document.getElementById("battle-peer-bar");
  var selfMeta = document.getElementById("battle-self-meta");
  var peerMeta = document.getElementById("battle-peer-meta");
  var battleNote = document.getElementById("battle-note");
  var walletInput = document.getElementById("wallet-input");
  var walletBindBtn = document.getElementById("wallet-bind");
  var walletPointsEl = document.getElementById("wallet-points");
  var walletMsgEl = document.getElementById("wallet-msg");
  var walletClaimBtn = document.getElementById("wallet-claim");
  var claimModal = document.getElementById("claim-modal");
  var claimModalClaimed = document.getElementById("claim-modal-claimed");
  var claimModalPending = document.getElementById("claim-modal-pending");
  var claimModalTotal = document.getElementById("claim-modal-total");
  var claimModalClose = document.getElementById("claim-modal-close");
  var claimModalBackdrop = document.getElementById("claim-modal-backdrop");
  var claimBusy = false;
  var playerView = document.getElementById("player-view");
  var spectatorView = document.getElementById("spectator-view");
  var gameShell = document.querySelector(".game-shell");
  var spectLeftBoard = document.getElementById("spectator-left-board");
  var spectRightBoard = document.getElementById("spectator-right-board");
  var spectLeftTray = document.getElementById("spectator-left-tray");
  var spectRightTray = document.getElementById("spectator-right-tray");
  var spectLeftLabel = document.getElementById("spectator-left-label");
  var spectRightLabel = document.getElementById("spectator-right-label");
  var spectLeftMeta = document.getElementById("spectator-left-meta");
  var spectRightMeta = document.getElementById("spectator-right-meta");
  var duelSelfHead = document.getElementById("duel-self-head");
  var duelSelfMeta = document.getElementById("duel-self-meta");
  var duelVs = document.getElementById("duel-vs");
  var peerLive = document.getElementById("peer-live");
  var peerLiveLabel = document.getElementById("peer-live-label");
  var peerLiveMeta = document.getElementById("peer-live-meta");
  var peerLiveBoard = document.getElementById("peer-live-board");
  var peerLiveTray = document.getElementById("peer-live-tray");
  var peerLiveStatus = document.getElementById("peer-live-status");
  if (!boardEl || !trayEl || !restartBtn) return;

  var tiles = [];
  var tray = [];
  var locked = false;
  var nextId = 1;
  var totalTiles = TOTAL_TILES;
  var gameStatus = "playing";

  var battle = {
    active: false,
    room: "",
    playerId: "",
    role: "player",
    es: null,
    lastSent: 0,
    pendingProgressTimer: null,
    peer: null,
    players: [],
    spectatorCount: 0,
    wallet: "",
    points: null,
    settled: false,
    roomFull: false
  };

  function battleBase() {
    var cfg = window.PANGU_BATTLE_URL;
    if (cfg) return String(cfg).replace(/\/$/, "");
    var host = location.hostname;
    if (location.protocol === "file:" || host === "127.0.0.1" || host === "localhost") {
      return "http://127.0.0.1:8787";
    }
    return location.origin + "/battle";
  }

  function randomId(len) {
    var alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    var out = "";
    var arr = new Uint8Array(len || 6);
    if (window.crypto && crypto.getRandomValues) crypto.getRandomValues(arr);
    else for (var i = 0; i < arr.length; i++) arr[i] = Math.floor(Math.random() * 256);
    for (var j = 0; j < arr.length; j++) out += alphabet[arr[j] % alphabet.length];
    return out;
  }

  function queryRoom() {
    try {
      var q = new URLSearchParams(location.search);
      var room = (q.get("room") || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      return room.slice(0, 8);
    } catch (e) {
      return "";
    }
  }

  function inviteUrl(room) {
    var u = new URL(location.href);
    u.searchParams.set("room", room);
    u.hash = "game";
    return u.toString();
  }

  function setBattleNote(text) {
    if (battleNote) battleNote.textContent = text || "";
  }

  function setWalletMsg(text, isError) {
    if (!walletMsgEl) return;
    walletMsgEl.textContent = text || "";
    walletMsgEl.classList.toggle("is-error", !!isError);
  }

  function validateWalletClient(raw) {
    var s = String(raw || "").trim();
    if (!s) return { ok: false, error: "请填写钱包地址" };
    if (/^0x[a-fA-F0-9]{40}$/.test(s)) {
      return { ok: true, wallet: "0x" + s.slice(2).toLowerCase() };
    }
    return { ok: false, error: "地址格式不对：请填写 0x 开头的 40 位钱包地址" };
  }

  function shortWallet(w) {
    if (!w) return "";
    if (w.length <= 12) return w;
    return w.slice(0, 6) + "…" + w.slice(-4);
  }

  function notifyWalletChange() {
    try {
      document.dispatchEvent(new CustomEvent("pangu-wallet-change", {
        detail: { wallet: battle.wallet || "", points: battle.points }
      }));
    } catch (e) {}
  }

  function renderPoints() {
    notifyWalletChange();
    if (!walletPointsEl) return;
    if (!battle.wallet) {
      walletPointsEl.textContent = "当前积分：未绑定";
      return;
    }
    var pts = battle.points == null ? "…" : String(battle.points);
    walletPointsEl.textContent = "当前积分：" + pts + "（" + shortWallet(battle.wallet) + "）";
  }

  function saveWalletLocal(wallet) {
    try { localStorage.setItem(WALLET_KEY, wallet); } catch (e) {}
  }

  function loadWalletLocal() {
    try { return localStorage.getItem(WALLET_KEY) || ""; } catch (e) { return ""; }
  }

  function statusLabel(st, remaining, total) {
    if (st === "won") return "已过关";
    if (st === "lost") return "失败了";
    var left = typeof remaining === "number" ? remaining : total;
    var pct = total ? Math.round(((total - left) / total) * 100) : 0;
    return "剩 " + left + " · " + pct + "%";
  }

  function fillMeter(el, remaining, total, st) {
    if (!el) return;
    var pct = 0;
    if (st === "won") pct = 100;
    else if (total > 0) pct = Math.max(0, Math.min(100, Math.round(((total - remaining) / total) * 100)));
    el.style.width = pct + "%";
    el.classList.toggle("is-won", st === "won");
    el.classList.toggle("is-lost", st === "lost");
  }

  function isSpectating() {
    return battle.active && battle.role === "spectator";
  }

  function isDueling() {
    // 首页（未进房）也显示左右对战布局；观战用观战布局
    return !isSpectating();
  }

  function applyModeUI() {
    var spectating = isSpectating();
    var dueling = isDueling();
    if (gameShell) {
      gameShell.classList.toggle("is-spectating", spectating);
      gameShell.classList.toggle("is-dueling", dueling);
    }
    if (spectatorView) spectatorView.hidden = !spectating;
    if (playerView) playerView.hidden = spectating;
    if (duelSelfHead) duelSelfHead.hidden = !dueling;
    if (duelVs) duelVs.hidden = !dueling;
    if (peerLive) peerLive.hidden = !dueling;
    if (restartBtn) restartBtn.hidden = spectating;
  }

  function renderPeerLive() {
    if (!isDueling() || !peerLive) return;
    var peer = battle.peer;
    if (duelSelfMeta) duelSelfMeta.textContent = statusLabel(gameStatus, remaining(), totalTiles) + " · 槽 " + tray.length;
    if (!peer) {
      if (peerLiveLabel) peerLiveLabel.textContent = "对手（右边）";
      if (peerLiveMeta) peerLiveMeta.textContent = "等待加入…";
      if (peerLiveStatus) peerLiveStatus.textContent = "";
      renderRemoteBoard(peerLiveBoard, null);
      renderRemoteTray(peerLiveTray, null);
      return;
    }
    if (peerLiveLabel) peerLiveLabel.textContent = "对手（右边）" + (peer.walletShort ? " · " + peer.walletShort : "");
    if (peerLiveMeta) {
      peerLiveMeta.textContent = statusLabel(peer.status, peer.remaining, peer.total || totalTiles) + " · 槽 " + (peer.tray || 0);
    }
    if (peerLiveStatus) {
      peerLiveStatus.textContent = peer.status === "won" ? "对手已过关" : (peer.status === "lost" ? "对手失败了" : (peer.left ? "对手已离开" : ""));
    }
    renderRemoteBoard(peerLiveBoard, peer.board);
    renderRemoteTray(peerLiveTray, peer.trayTypes);
  }

  function stablePlayerOrder(players) {
    var list = (players || []).slice();
    list.sort(function (a, b) {
      return String(a.playerId).localeCompare(String(b.playerId));
    });
    return list;
  }

  function faceByType(typeId) {
    return TYPE_BY_ID[typeId] || { id: typeId || "unknown", name: typeId || "?", src: "assets/memes/dogecoin.png" };
  }

  function overlapsSpot(a, b) {
    return Math.abs(a.x - b.x) < 0.82 && Math.abs(a.y - b.y) < 0.82;
  }

  function coveredInList(tile, list) {
    if (tile.gone) return false;
    for (var i = 0; i < list.length; i++) {
      var other = list[i];
      if (other.gone || other.layer <= tile.layer) continue;
      if (overlapsSpot(tile, other)) return true;
    }
    return false;
  }

  function renderRemoteBoard(boardElTarget, boardTiles) {
    if (!boardElTarget) return;
    boardElTarget.innerHTML = "";
    var list = Array.isArray(boardTiles) ? boardTiles : [];
    list.forEach(function (raw) {
      if (!raw || raw.gone) return;
      var tile = {
        id: raw.id,
        x: raw.x,
        y: raw.y,
        layer: raw.layer || 0,
        gone: !!raw.gone,
        face: faceByType(raw.type)
      };
      var btn = document.createElement("div");
      btn.className = "tile" + (coveredInList(tile, list) ? " is-covered" : "");
      btn.style.left = (tile.x / SPAN_X) * 100 + "%";
      btn.style.top = (tile.y / SPAN_Y) * 100 + "%";
      btn.style.zIndex = String(10 + tile.layer);
      var img = document.createElement("img");
      img.src = tile.face.src;
      img.alt = "";
      btn.appendChild(img);
      boardElTarget.appendChild(btn);
    });
  }

  function renderRemoteTray(trayElTarget, trayTypes) {
    if (!trayElTarget) return;
    trayElTarget.innerHTML = "";
    var types = Array.isArray(trayTypes) ? trayTypes : [];
    for (var i = 0; i < TRAY_MAX; i++) {
      var slot = document.createElement("div");
      slot.className = "slot";
      if (types[i]) {
        var face = faceByType(types[i]);
        var img = document.createElement("img");
        img.src = face.src;
        img.alt = face.name;
        slot.appendChild(img);
        slot.classList.add("is-filled");
      }
      trayElTarget.appendChild(slot);
    }
  }

  function playerSideLabel(p, fallback) {
    if (!p) return fallback;
    if (p.walletShort) return p.walletShort;
    var id = String(p.playerId || "");
    return "玩家 " + (id.length <= 6 ? id : id.slice(0, 6));
  }

  function renderSpectatorUI() {
    if (!isSpectating()) return;
    var ordered = stablePlayerOrder(battle.players);
    var left = ordered[0] || null;
    var right = ordered[1] || null;
    if (spectLeftLabel) spectLeftLabel.textContent = playerSideLabel(left, "左侧 · 等待");
    if (spectRightLabel) spectRightLabel.textContent = playerSideLabel(right, "右侧 · 等待");
    if (spectLeftMeta) {
      spectLeftMeta.textContent = left
        ? statusLabel(left.status, left.remaining, left.total || totalTiles) + " · 槽 " + (left.tray || 0)
        : "等待加入…";
    }
    if (spectRightMeta) {
      spectRightMeta.textContent = right
        ? statusLabel(right.status, right.remaining, right.total || totalTiles) + " · 槽 " + (right.tray || 0)
        : "等待加入…";
    }
    renderRemoteBoard(spectLeftBoard, left && left.board);
    renderRemoteBoard(spectRightBoard, right && right.board);
    renderRemoteTray(spectLeftTray, left && left.trayTypes);
    renderRemoteTray(spectRightTray, right && right.trayTypes);
  }

  function renderBattleUI() {
    if (!battleBar) return;
    if (!battle.active) {
      battleBar.hidden = true;
      applyModeUI();
      renderPeerLive();
      return;
    }
    battleBar.hidden = false;
    applyModeUI();

    if (isSpectating()) {
      var ordered = stablePlayerOrder(battle.players);
      var left = ordered[0];
      var right = ordered[1];
      if (left) {
        fillMeter(selfBar, left.remaining, left.total || totalTiles, left.status);
        if (selfMeta) selfMeta.textContent = playerSideLabel(left, "左") + " · " + statusLabel(left.status, left.remaining, left.total || totalTiles);
      } else {
        fillMeter(selfBar, totalTiles, totalTiles, "playing");
        if (selfMeta) selfMeta.textContent = "左侧等待…";
      }
      if (right) {
        fillMeter(peerBar, right.remaining, right.total || totalTiles, right.status);
        if (peerMeta) peerMeta.textContent = playerSideLabel(right, "右") + " · " + statusLabel(right.status, right.remaining, right.total || totalTiles);
      } else {
        fillMeter(peerBar, totalTiles, totalTiles, "playing");
        if (peerMeta) peerMeta.textContent = "右侧等待…";
      }
      var leftLabelEl = document.querySelector("#battle-self .battle-label");
      var rightLabelEl = document.querySelector("#battle-peer .battle-label");
      if (leftLabelEl) leftLabelEl.textContent = "左";
      if (rightLabelEl) rightLabelEl.textContent = "右";
      renderSpectatorUI();
      return;
    }

    var leftLabelEl2 = document.querySelector("#battle-self .battle-label");
    var rightLabelEl2 = document.querySelector("#battle-peer .battle-label");
    if (leftLabelEl2) leftLabelEl2.textContent = "我";
    if (rightLabelEl2) rightLabelEl2.textContent = "对手";

    var mineLeft = remaining();
    fillMeter(selfBar, mineLeft, totalTiles, gameStatus);
    if (selfMeta) selfMeta.textContent = statusLabel(gameStatus, mineLeft, totalTiles);
    if (battle.peer) {
      fillMeter(peerBar, battle.peer.remaining, battle.peer.total || totalTiles, battle.peer.status);
      if (peerMeta) {
        var peerText = statusLabel(battle.peer.status, battle.peer.remaining, battle.peer.total || totalTiles);
        if (battle.peer.walletShort) peerText += " · " + battle.peer.walletShort;
        peerMeta.textContent = peerText;
      }
    } else {
      fillMeter(peerBar, totalTiles, totalTiles, "playing");
      if (peerMeta) peerMeta.textContent = "等待加入…";
    }
    renderPeerLive();
  }

  function postJSON(path, body) {
    return fetch(battleBase() + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ("HTTP " + res.status));
        return data;
      });
    });
  }

  function fetchPoints(wallet) {
    return fetch(battleBase() + "/points?wallet=" + encodeURIComponent(wallet))
      .then(function (res) {
        return res.json().catch(function () { return {}; }).then(function (data) {
          if (!res.ok) throw new Error((data && data.error) || ("HTTP " + res.status));
          return data;
        });
      });
  }

  function boardSnapshot() {
    return tiles.map(function (tile) {
      return {
        id: tile.id,
        type: tile.face.id,
        x: tile.x,
        y: tile.y,
        layer: tile.layer,
        gone: !!tile.gone
      };
    });
  }

  function trayTypesSnapshot() {
    return tray.map(function (item) { return item.face.id; });
  }

  function flushProgress() {
    if (!battle.active || !battle.room || isSpectating()) return;
    battle.lastSent = Date.now();
    battle.pendingProgressTimer = null;
    var payload = {
      room: battle.room,
      playerId: battle.playerId,
      remaining: remaining(),
      total: totalTiles,
      status: gameStatus,
      tray: tray.length,
      trayTypes: trayTypesSnapshot(),
      board: boardSnapshot()
    };
    postJSON("/progress", payload).then(function (data) {
      if (data && data.settle && data.settle.awards) {
        applySettle(data.settle);
      }
    }).catch(function () {});
    renderBattleUI();
  }

  function sendProgress(force) {
    if (!battle.active || !battle.room || isSpectating()) return;
    if (force) {
      if (battle.pendingProgressTimer) {
        clearTimeout(battle.pendingProgressTimer);
        battle.pendingProgressTimer = null;
      }
      flushProgress();
      return;
    }
    var tnow = Date.now();
    var wait = Math.max(0, 150 - (tnow - battle.lastSent));
    if (battle.pendingProgressTimer) clearTimeout(battle.pendingProgressTimer);
    battle.pendingProgressTimer = setTimeout(flushProgress, wait);
    renderBattleUI();
  }

  function applySettle(settle) {
    if (!settle || !settle.awards) return;
    battle.settled = true;
    if (isSpectating()) {
      setBattleNote("本局已结算（观战）");
      return;
    }
    var mine = null;
    for (var i = 0; i < settle.awards.length; i++) {
      if (settle.awards[i].playerId === battle.playerId) mine = settle.awards[i];
    }
    if (mine) {
      if (typeof mine.points === "number") battle.points = mine.points;
      renderPoints();
      if (!mine.bound) {
        setBattleNote("本局已结算：未绑定钱包，不加分");
      } else if (mine.delta > 0) {
        var bonus = mine.shared ? "，含分享加 20%" : "";
        var kind = mine.result === "fail" ? "（未过关）" : "";
        setBattleNote("本局已结算：+" + mine.delta + " 分" + kind + bonus + "（累计 " + mine.points + "）");
      } else {
        setBattleNote("本局已结算：未完成过关，0 分");
      }
    } else {
      setBattleNote("本局已结算");
    }
  }

  function onBattleEvent(data) {
    if (!data || typeof data !== "object") return;
    if (data.type === "settled") {
      applySettle(data);
      return;
    }
    if (data.type === "state" && data.players) {
      battle.players = data.players.slice();
      if (typeof data.spectatorCount === "number") battle.spectatorCount = data.spectatorCount;
      var peer = null;
      for (var i = 0; i < data.players.length; i++) {
        var p = data.players[i];
        if (p.playerId !== battle.playerId) peer = p;
      }
      battle.peer = peer;
      if (data.settled) battle.settled = true;

      if (isSpectating()) {
        if (battle.settled) {
          /* settle note handled elsewhere */
        } else if (data.players.length < 2) {
          setBattleNote("观战中 · 房间 " + battle.room + " · 等待双方入座（可点「邀请对战」开新房）");
        } else {
          var sc = battle.spectatorCount ? " · 观战 " + battle.spectatorCount + " 人" : "";
          setBattleNote("观战中 · 房间 " + battle.room + " · 左右实时画面" + sc + "（可点「邀请对战」开新房）");
        }
        renderBattleUI();
        return;
      }

      if (battle.settled) {
        /* 结算文案由 applySettle 负责 */
      } else if (peer && peer.status === "won" && gameStatus === "playing") {
        setBattleNote("对手先过关了。");
      } else if (peer && peer.status === "lost" && gameStatus === "playing") {
        setBattleNote("对手失败了，继续冲。");
      } else if (peer && gameStatus === "won") {
        setBattleNote(peer.status === "won" ? "都过关了。" : "你先过关！");
      } else if (data.players.length < 2) {
        setBattleNote("房间 " + battle.room + " · 把链接发给对手");
      } else {
        var note = "房间 " + battle.room + " · 实时对战中";
        if (battle.spectatorCount > 0) note += " · 观战 " + battle.spectatorCount + " 人";
        setBattleNote(note);
      }
      renderBattleUI();
    } else if (data.type === "error") {
      setBattleNote(data.message || "对战连接出错");
    }
  }

  function closeBattleStream() {
    if (battle.es) {
      try { battle.es.close(); } catch (e) {}
      battle.es = null;
    }
  }

  function openBattleStream() {
    closeBattleStream();
    var url = battleBase() + "/stream?room=" + encodeURIComponent(battle.room) +
      "&playerId=" + encodeURIComponent(battle.playerId) +
      "&role=" + encodeURIComponent(battle.role || "player");
    var es = new EventSource(url);
    battle.es = es;
    es.onmessage = function (ev) {
      try { onBattleEvent(JSON.parse(ev.data)); } catch (e) {}
    };
    es.addEventListener("state", function (ev) {
      try { onBattleEvent(JSON.parse(ev.data)); } catch (e) {}
    });
    es.addEventListener("settled", function (ev) {
      try { onBattleEvent(JSON.parse(ev.data)); } catch (e) {}
    });
    es.onerror = function () {
      if (!battle.settled) setBattleNote("对战连接中断，正在重试…");
    };
  }

  function playerStoreKey(room) {
    return "panpan-battle-player-" + room;
  }

  function loadPlayerId(room) {
    try {
      var id = localStorage.getItem(playerStoreKey(room)) || "";
      return id.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 24);
    } catch (e) {
      return "";
    }
  }

  function savePlayerId(room, id) {
    try { localStorage.setItem(playerStoreKey(room), id); } catch (e) {}
  }

  function inviteRoleKey(room) {
    return "panpan-battle-invited-" + room;
  }

  function markInvited(room, invited) {
    try {
      if (invited) localStorage.setItem(inviteRoleKey(room), "1");
      else localStorage.removeItem(inviteRoleKey(room));
    } catch (e) {}
  }

  function isInvitedIn(room) {
    try { return localStorage.getItem(inviteRoleKey(room)) === "1"; } catch (e) { return false; }
  }

  function leaveRoomBeacon(room, playerId) {
    if (!room || !playerId) return;
    try {
      fetch(battleBase() + "/leave", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ room: room, playerId: playerId }),
        keepalive: true
      }).catch(function () {});
    } catch (e) {}
  }

  // 被邀请人开自己的新房间并成为房主；离开原房间
  function openOwnRoom(copyAfter) {
    var prevRoom = battle.room;
    var prevId = battle.playerId;
    closeBattleStream();
    if (battle.active && prevRoom) leaveRoomBeacon(prevRoom, prevId);
    battle.playerId = "";
    battle.roomFull = false;
    battle.room = "";
    battle.role = "player";
    battle.invited = false;
    battle.peer = null;
    battle.players = [];
    battle.pendingCopy = !!copyAfter;
    locked = false;
    var room = randomId(6);
    markInvited(room, false);
    enterBattle(room, "host");
    start();
  }

  function enterBattle(room, entry) {
    battle.active = true;
    battle.room = room;
    battle.settled = false;
    battle.roomFull = false;
    battle.role = "player";
    if (entry === "invited") {
      battle.invited = true;
      markInvited(room, true);
    } else if (entry === "host") {
      battle.invited = false;
      markInvited(room, false);
    } else {
      battle.invited = isInvitedIn(room);
    }
    battle.players = [];
    battle.spectatorCount = 0;
    if (!battle.playerId) battle.playerId = loadPlayerId(room) || randomId(8);
    savePlayerId(room, battle.playerId);
    battle.peer = null;
    if (battleBar) battleBar.hidden = false;
    applyModeUI();
    setBattleNote("正在进入房间 " + room + "…");
    renderBattleUI();
    var joinBody = { room: room, playerId: battle.playerId };
    if (battle.wallet) joinBody.wallet = battle.wallet;
    postJSON("/join", joinBody).then(function (data) {
      battle.role = (data && data.role === "spectator") ? "spectator" : "player";
      if (typeof data.spectatorCount === "number") battle.spectatorCount = data.spectatorCount;
      if (data && data.players) battle.players = data.players.slice();
      applyModeUI();
      openBattleStream();
      if (battle.role === "player") {
        sendProgress(true);
        setBattleNote("房间 " + room + " · 把链接发给对手");
      } else {
        locked = true;
        setBattleNote("观战中 · 房间 " + room + " · 左右实时画面（可点「邀请对战」开新房）");
        if (data && data.players) onBattleEvent({ type: "state", players: data.players, spectatorCount: data.spectatorCount || 0, settled: !!data.settled });
      }
      if (data && data.wallet && typeof data.wallet.points === "number") {
        battle.points = data.wallet.points;
        renderPoints();
      }
      try {
        var u = new URL(location.href);
        u.searchParams.set("room", room);
        u.hash = "game";
        history.replaceState(null, "", u.toString());
      } catch (e) {}
      renderBattleUI();
      if (battle.pendingCopy) {
        battle.pendingCopy = false;
        copyRoomLink(room, "已创建你的新邀请房间 " + room + "，新邀请链接已复制");
      }
    }).catch(function (err) {
      battle.pendingCopy = false;
      var msg = err && err.message ? err.message : "未知错误";
      if (msg.indexOf("房间已满") !== -1) {
        battle.roomFull = true;
        setBattleNote("房间已满。请被邀请人点「邀请对战」，去邀请其他人对战。");
        return;
      }
      battle.roomFull = false;
      setBattleNote("无法连接对战服务：" + msg);
    });
  }


  function claimModalEls() {
    return {
      modal: document.getElementById("claim-modal"),
      claimed: document.getElementById("claim-modal-claimed"),
      pending: document.getElementById("claim-modal-pending"),
      total: document.getElementById("claim-modal-total"),
      close: document.getElementById("claim-modal-close"),
      backdrop: document.getElementById("claim-modal-backdrop")
    };
  }

  function showClaimModal(data) {
    var els = claimModalEls();
    if (!els.modal) return;
    var claimed = data && typeof data.claimed === "number" ? data.claimed : 0;
    var pending = data && typeof data.pending === "number" ? data.pending : 0;
    var total = (data && data.totalSupplyDisplay) || "8.61亿枚";
    if (els.claimed) els.claimed.textContent = "已领取 " + claimed + " PPY";
    if (els.pending) els.pending.textContent = "待领取 " + pending + " PPY";
    if (els.total) els.total.textContent = "PPY总量 " + total;
    els.modal.hidden = false;
    els.modal.classList.add("is-open");
  }

  function hideClaimModal() {
    var els = claimModalEls();
    if (!els.modal) return;
    els.modal.classList.remove("is-open");
    els.modal.hidden = true;
  }

  function claimToPpy() {
    if (claimBusy) return;
    if (!battle.wallet) {
      setWalletMsg("请先绑定钱包", true);
      return;
    }
    claimBusy = true;
    if (walletClaimBtn) walletClaimBtn.disabled = true;
    setWalletMsg("正在领取到 PPY 抗量子公链…", false);
    postJSON("/claim", { wallet: battle.wallet }).then(function (data) {
      claimBusy = false;
      if (walletClaimBtn) walletClaimBtn.disabled = false;
      if (typeof data.points === "number") {
        battle.points = data.points;
        renderPoints();
      }
      showClaimModal(data);
      if (data.justClaimed > 0) {
        setWalletMsg("已领取 " + data.justClaimed + " PPY 到链上", false);
      } else {
        setWalletMsg(data.message || "暂无待领取积分", false);
      }
    }).catch(function (err) {
      claimBusy = false;
      if (walletClaimBtn) walletClaimBtn.disabled = false;
      setWalletMsg(err.message || "领取失败", true);
    });
  }

  function bindWallet() {
    var raw = walletInput ? walletInput.value : "";
    var checked = validateWalletClient(raw);
    if (!checked.ok) {
      setWalletMsg(checked.error, true);
      return;
    }
    battle.wallet = checked.wallet;
    if (walletInput) walletInput.value = checked.wallet;
    saveWalletLocal(checked.wallet);
    setWalletMsg("正在绑定…", false);

    var after = function (points) {
      battle.points = points;
      renderPoints();
      setWalletMsg("已绑定 " + shortWallet(checked.wallet), false);
    };

    if (battle.active && battle.room && battle.role === "player") {
      postJSON("/bind", {
        room: battle.room,
        playerId: battle.playerId,
        wallet: checked.wallet
      }).then(function (data) {
        after(data.points);
      }).catch(function (err) {
        setWalletMsg(err.message || "绑定失败", true);
      });
    } else {
      fetchPoints(checked.wallet).then(function (data) {
        after(data.points);
      }).catch(function (err) {
        setWalletMsg(err.message || "查询积分失败", true);
      });
    }
  }

  function shuffle(list) {
    for (var i = list.length - 1; i > 0; i--) {
      var j = Math.floor(Math.random() * (i + 1));
      var tmp = list[i];
      list[i] = list[j];
      list[j] = tmp;
    }
    return list;
  }

  function overlaps(a, b) {
    return Math.abs(a.x - b.x) < 0.82 && Math.abs(a.y - b.y) < 0.82;
  }

  function isCovered(tile) {
    if (tile.gone) return false;
    for (var i = 0; i < tiles.length; i++) {
      var other = tiles[i];
      if (other.gone || other.layer <= tile.layer) continue;
      if (overlaps(tile, other)) return true;
    }
    return false;
  }

  function buildLayout() {
    var spots = [];
    var c, r;
    for (r = 0; r < 4; r++) {
      for (c = 0; c < 4; c++) spots.push({ x: c + 0.4, y: r + 0.15, layer: 0 });
    }
    for (r = 0; r < 3; r++) {
      for (c = 0; c < 3; c++) spots.push({ x: c + 0.9, y: r + 0.55, layer: 1 });
    }
    spots.push({ x: 1.9, y: 1.35, layer: 2 });
    spots.push({ x: 1.4, y: 1.85, layer: 2 });
    spots.push({ x: 1.9, y: 1.85, layer: 2 });
    spots.push({ x: 2.4, y: 1.85, layer: 2 });
    spots.push({ x: 1.9, y: 2.35, layer: 2 });

    totalTiles = spots.length;
    var pool = TYPES.slice();
    shuffle(pool);
    var chosen = pool.slice(0, TYPES_PER_GAME);
    var faces = [];
    var groupsNeeded = spots.length / 3;
    for (var g = 0; g < groupsNeeded; g++) {
      var face = chosen[g % chosen.length];
      faces.push(face, face, face);
    }
    shuffle(faces);
    tiles = spots.map(function (spot, i) {
      return { id: nextId++, x: spot.x, y: spot.y, layer: spot.layer, face: faces[i], gone: false };
    });
  }

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text || "";
  }

  function renderBoard() {
    boardEl.innerHTML = "";
    tiles.forEach(function (tile) {
      if (tile.gone) return;
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tile" + (isCovered(tile) ? " is-covered" : "");
      btn.style.left = (tile.x / SPAN_X) * 100 + "%";
      btn.style.top = (tile.y / SPAN_Y) * 100 + "%";
      btn.style.zIndex = String(10 + tile.layer);
      var img = document.createElement("img");
      img.src = tile.face.src;
      img.alt = "";
      btn.appendChild(img);
      btn.setAttribute("aria-label", isCovered(tile) ? "被压住的牌" : "可选的牌 " + tile.face.name);
      btn.disabled = locked || isCovered(tile) || isSpectating();
      btn.addEventListener("click", function () { pick(tile.id); });
      boardEl.appendChild(btn);
    });
  }

  function renderTray() {
    trayEl.innerHTML = "";
    for (var i = 0; i < TRAY_MAX; i++) {
      var slot = document.createElement("div");
      slot.className = "slot";
      if (tray[i]) {
        var img = document.createElement("img");
        img.src = tray[i].face.src;
        img.alt = tray[i].face.name;
        slot.appendChild(img);
        slot.classList.add("is-filled");
      }
      trayEl.appendChild(slot);
    }
  }

  function removeTriples() {
    var counts = {};
    tray.forEach(function (item) {
      counts[item.face.id] = (counts[item.face.id] || 0) + 1;
    });
    var face = null;
    Object.keys(counts).forEach(function (key) {
      if (counts[key] >= 3) face = key;
    });
    if (!face) return false;
    var removed = 0;
    tray = tray.filter(function (item) {
      if (item.face.id === face && removed < 3) {
        removed++;
        return false;
      }
      return true;
    });
    return true;
  }

  function remaining() {
    return tiles.filter(function (tile) { return !tile.gone; }).length;
  }

  function pick(id) {
    if (locked || isSpectating()) return;
    var tile = null;
    for (var i = 0; i < tiles.length; i++) {
      if (tiles[i].id === id) tile = tiles[i];
    }
    if (!tile || tile.gone || isCovered(tile)) return;
    tile.gone = true;
    var insertAt = tray.length;
    for (var j = tray.length - 1; j >= 0; j--) {
      if (tray[j].face.id === tile.face.id) {
        insertAt = j + 1;
        break;
      }
    }
    tray.splice(insertAt, 0, tile);
    while (removeTriples()) {}
    renderBoard();
    renderTray();
    renderPeerLive();
    if (remaining() === 0 && tray.length === 0) {
      locked = true;
      gameStatus = "won";
      setStatus("过关了，盘盘羊称王。");
      if (battle.active && !battle.settled) {
        setBattleNote(battle.peer && battle.peer.status === "won" ? "都过关了。" : "你先过关！");
      }
      sendProgress(true);
      renderBoard();
      renderBattleUI();
      return;
    }
    if (tray.length >= TRAY_MAX) {
      locked = true;
      gameStatus = "lost";
      setStatus("槽满了，再来一局。");
      if (battle.active && !battle.settled) setBattleNote("你这局失败了。");
      sendProgress(true);
      renderBoard();
      renderBattleUI();
    } else {
      setStatus("");
      sendProgress(false);
      renderBattleUI();
    }
  }

  function start() {
    if (isSpectating()) {
      setBattleNote("观战中不能自己开局。点「邀请对战」可开新房间。");
      return;
    }
    locked = false;
    tray = [];
    gameStatus = "playing";
    buildLayout();
    setStatus("");
    renderBoard();
    renderTray();
    sendProgress(true);
    renderBattleUI();
  }

  function markShared() {
    if (!battle.room || !battle.playerId || isSpectating()) return;
    postJSON("/share", { room: battle.room, playerId: battle.playerId }).catch(function () {});
  }

  function copyRoomLink(room, note) {
    if (!room) return;
    var link = inviteUrl(room);
    var done = function () {
      setBattleNote(note || "邀请链接已复制。复制后本局过关积分多 20%");
      if (inviteBtn) {
        var old = inviteBtn.textContent;
        inviteBtn.textContent = "已复制";
        setTimeout(function () { inviteBtn.textContent = old; }, 1200);
      }
      markShared();
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(link).then(done).catch(function () {
        window.prompt("复制邀请链接", link);
        done();
      });
    } else {
      window.prompt("复制邀请链接", link);
      done();
    }
  }

  function copyInvite() {
    if (battle.active && battle.room && battle.invited) {
      // 被邀请人（被邀请的玩家或观战者）复制 → 生成新房间，自己当房主
      openOwnRoom(true);
      return;
    }
    copyRoomLink(battle.room);
  }

  restartBtn.addEventListener("click", start);
  if (inviteBtn) {
    inviteBtn.addEventListener("click", function () {
      // 被邀请人 / 观战 / 房间满：开新房，自己当房主，复制新链接
      var needNew = battle.roomFull || isSpectating() || battle.invited;
      if (needNew && battle.active) {
        openOwnRoom(true);
        return;
      }
      if (!battle.room) {
        var room = randomId(6);
        markInvited(room, false);
        enterBattle(room, "host");
        setTimeout(function () { copyRoomLink(room); }, 250);
        return;
      }
      // 房主：保持当前房间
      setTimeout(function () { copyRoomLink(battle.room); }, 250);
    });
  }
  if (walletBindBtn) walletBindBtn.addEventListener("click", bindWallet);
  if (walletClaimBtn) walletClaimBtn.addEventListener("click", claimToPpy);
  document.addEventListener("click", function (ev) {
    var t = ev.target;
    if (!t || !t.id) return;
    if (t.id === "claim-modal-close" || t.id === "claim-modal-backdrop") hideClaimModal();
  });
  if (walletInput) {
    walletInput.addEventListener("keydown", function (ev) {
      if (ev.key === "Enter") {
        ev.preventDefault();
        bindWallet();
      }
    });
  }

  window.addEventListener("beforeunload", function () {
    if (!battle.active || !battle.room) return;
    try {
      if (navigator.sendBeacon) {
        navigator.sendBeacon(
          battleBase() + "/leave",
          new Blob([JSON.stringify({ room: battle.room, playerId: battle.playerId })], { type: "application/json" })
        );
      }
    } catch (e) {}
    closeBattleStream();
  });

  var saved = loadWalletLocal();
  if (saved && walletInput) {
    walletInput.value = saved;
    var checked = validateWalletClient(saved);
    if (checked.ok) {
      battle.wallet = checked.wallet;
      fetchPoints(checked.wallet).then(function (data) {
        battle.points = data.points;
        renderPoints();
        setWalletMsg("已恢复本地地址 " + shortWallet(checked.wallet), false);
      }).catch(function () {
        renderPoints();
      });
    }
  }
  renderPoints();

  window.PanguWallet = {
    getWallet: function () { return battle.wallet || ""; },
    getPoints: function () { return battle.points; },
    setPoints: function (points) {
      if (!battle.wallet || typeof points !== "number") return;
      if (battle.points === points) return;
      battle.points = points;
      renderPoints();
    },
    refresh: function () {
      if (!battle.wallet) return;
      var w = battle.wallet;
      fetchPoints(w).then(function (data) {
        if (battle.wallet === w && typeof data.points === "number") {
          battle.points = data.points;
          renderPoints();
        }
      }).catch(function () {});
    }
  };

  start();

  var bootRoom = queryRoom();
  if (bootRoom) {
    enterBattle(bootRoom, isInvitedIn(bootRoom) ? "invited" : (loadPlayerId(bootRoom) ? undefined : "invited"));
    var gameSec = document.getElementById("game");
    if (gameSec && gameSec.scrollIntoView) {
      setTimeout(function () { gameSec.scrollIntoView({ behavior: "smooth", block: "start" }); }, 50);
    }
  }
})(window, document);
