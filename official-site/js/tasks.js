/* 盘盘羊任务板块：分享到推特 / 录制喊口号视频，提交推文链接后等待审核，自动通过后发放积分。 */
(function (window, document) {
  "use strict";

  var WALLET_KEY = "pangu_wallet_address";
  var POLL_MS = 5000;
  var TASK_IDS = ["share", "video"];
  var REWARDS = { share: 6000, video: 15000 };
  var TWEET_RE = /^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/(?:[A-Za-z0-9_]{1,20}|i(?:\/web)?)\/status(?:es)?\/\d{1,25}(?:[/?#].*)?$/i;

  var walletEl = document.getElementById("tasks-wallet");
  var shareOpen = document.getElementById("task-share-open");
  var pollTimer = 0;
  var lastWallet = null;
  var statusCache = {};
  var inflight = false;

  function battleBase() {
    var cfg = window.PANGU_BATTLE_URL;
    if (cfg) return String(cfg).replace(/\/$/, "");
    var host = location.hostname;
    if (location.protocol === "file:" || host === "127.0.0.1" || host === "localhost") {
      return "http://127.0.0.1:8787";
    }
    return location.origin + "/battle";
  }

  function currentWallet() {
    if (window.PanguWallet && window.PanguWallet.getWallet) {
      var w = window.PanguWallet.getWallet();
      if (w) return w;
    }
    var raw = "";
    try { raw = localStorage.getItem(WALLET_KEY) || ""; } catch (e) {}
    raw = String(raw).trim();
    return /^0x[a-fA-F0-9]{40}$/.test(raw) ? "0x" + raw.slice(2).toLowerCase() : "";
  }

  function shortWallet(w) {
    if (!w || w.length <= 12) return w || "";
    return w.slice(0, 6) + "…" + w.slice(-4);
  }

  function card(task) {
    return document.querySelector('.task-card[data-task="' + task + '"]');
  }

  function statusEl(task) {
    return document.getElementById("task-" + task + "-status");
  }

  function setStatus(task, text, kind) {
    var el = statusEl(task);
    if (!el) return;
    el.textContent = text || "";
    el.className = "task-status" + (kind ? " is-" + kind : "");
  }

  function setLocked(task, locked) {
    var c = card(task);
    if (!c) return;
    var input = c.querySelector(".task-input");
    var btn = c.querySelector('button[type="submit"]');
    if (input) input.disabled = !!locked;
    if (btn) {
      btn.disabled = !!locked;
      btn.textContent = locked ? "已提交" : "提交";
    }
    c.classList.toggle("is-locked", !!locked);
  }

  function renderWallet() {
    if (!walletEl) return;
    var w = currentWallet();
    if (w) {
      walletEl.textContent = "当前钱包：" + shortWallet(w);
      walletEl.classList.remove("is-unbound");
    } else {
      walletEl.textContent = "当前钱包：未绑定（请先在上方游戏区绑定钱包）";
      walletEl.classList.add("is-unbound");
    }
  }

  function applyTask(task, row) {
    row = row || { status: "none" };
    statusCache[task] = row.status;
    var c = card(task);
    if (c) {
      c.classList.toggle("is-pending", row.status === "pending");
      c.classList.toggle("is-approved", row.status === "approved");
    }
    if (row.status === "pending") {
      setLocked(task, true);
      setStatus(task, "等待审核", "pending");
      if (c && row.link) {
        var input = c.querySelector(".task-input");
        if (input) input.value = row.link;
      }
    } else if (row.status === "approved") {
      setLocked(task, true);
      setStatus(task, "审核通过，+" + (row.awarded || REWARDS[task]), "approved");
      if (c && row.link) {
        var input2 = c.querySelector(".task-input");
        if (input2) input2.value = row.link;
      }
    } else {
      setLocked(task, false);
      var el = statusEl(task);
      if (el && el.classList.contains("is-error")) return;
      setStatus(task, "", "");
    }
  }

  function anyPending() {
    for (var i = 0; i < TASK_IDS.length; i++) {
      if (statusCache[TASK_IDS[i]] === "pending") return true;
    }
    return false;
  }

  function schedulePoll() {
    if (pollTimer) {
      window.clearTimeout(pollTimer);
      pollTimer = 0;
    }
    if (!anyPending() || !currentWallet()) return;
    pollTimer = window.setTimeout(function () {
      pollTimer = 0;
      loadStatus();
    }, POLL_MS);
  }

  function syncPoints(points) {
    if (typeof points !== "number") return;
    if (window.PanguWallet && window.PanguWallet.setPoints) {
      window.PanguWallet.setPoints(points);
    } else {
      var el = document.getElementById("wallet-points");
      var w = currentWallet();
      if (el && w) el.textContent = "当前积分：" + points + "（" + shortWallet(w) + "）";
    }
  }

  function applyAll(data) {
    var tasks = (data && data.tasks) || {};
    for (var i = 0; i < TASK_IDS.length; i++) {
      applyTask(TASK_IDS[i], tasks[TASK_IDS[i]]);
    }
    if (data && typeof data.points === "number") syncPoints(data.points);
    schedulePoll();
  }

  function resetAll() {
    statusCache = {};
    for (var i = 0; i < TASK_IDS.length; i++) {
      applyTask(TASK_IDS[i], { status: "none" });
      var c = card(TASK_IDS[i]);
      var input = c && c.querySelector(".task-input");
      if (input) input.value = "";
    }
    schedulePoll();
  }

  function loadStatus() {
    var w = currentWallet();
    renderWallet();
    if (!w) {
      resetAll();
      return;
    }
    if (inflight) return;
    inflight = true;
    fetch(battleBase() + "/tasks?wallet=" + encodeURIComponent(w), { cache: "no-store" })
      .then(function (res) { return res.json().catch(function () { return {}; }); })
      .then(function (data) {
        inflight = false;
        if (currentWallet() !== w) { loadStatus(); return; }
        if (data && data.ok) applyAll(data);
        else schedulePoll();
      })
      .catch(function () {
        inflight = false;
        schedulePoll();
      });
  }

  function submit(task, form) {
    var input = form.querySelector(".task-input");
    var link = input ? String(input.value || "").replace(/^\s+|\s+$/g, "") : "";
    var w = currentWallet();
    if (!w) {
      setStatus(task, "请先在上方绑定钱包地址，再提交任务", "error");
      var box = document.getElementById("wallet-box");
      if (box && box.scrollIntoView) box.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    if (!link) {
      setStatus(task, "请填写推文链接", "error");
      return;
    }
    if (!TWEET_RE.test(link)) {
      setStatus(task, "链接格式不对：请填写 x.com 或 twitter.com 的推文链接", "error");
      return;
    }
    var btn = form.querySelector('button[type="submit"]');
    if (btn) btn.disabled = true;
    setStatus(task, "提交中…", "");
    fetch(battleBase() + "/tasks/submit", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ wallet: w, task: task, link: link })
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ("HTTP " + res.status));
        return data;
      });
    }).then(function (data) {
      applyAll(data);
    }).catch(function (err) {
      if (btn) btn.disabled = false;
      setStatus(task, (err && err.message) || "提交失败，请稍后再试", "error");
    });
  }

  var forms = document.querySelectorAll(".task-form");
  for (var i = 0; i < forms.length; i++) {
    (function (form) {
      form.addEventListener("submit", function (ev) {
        ev.preventDefault();
        submit(form.getAttribute("data-task"), form);
      });
    })(forms[i]);
  }

  if (shareOpen) {
    var setShareHref = function () {
      var origin = location.origin;
      if (!/^https?:/.test(location.protocol) || !origin || origin === "null") origin = "https://ppy.pw";
      var site = origin.replace(/\/$/, "") + "/";
      shareOpen.href = "https://x.com/intent/tweet?text=" + encodeURIComponent("盘盘羊做大标地") +
        "&url=" + encodeURIComponent(site);
    };
    setShareHref();
  }

  function onWalletMaybeChanged() {
    var w = currentWallet();
    if (w === lastWallet) return;
    lastWallet = w;
    statusCache = {};
    loadStatus();
  }

  document.addEventListener("pangu-wallet-change", onWalletMaybeChanged);
  window.addEventListener("storage", function (ev) {
    if (!ev.key || ev.key === WALLET_KEY) onWalletMaybeChanged();
  });
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && anyPending()) loadStatus();
  });

  lastWallet = currentWallet();
  loadStatus();
})(window, document);
