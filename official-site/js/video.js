/* 盘盘羊短视频：抖音风格竖屏流 / 上传 / 点赞 / 排行 */
(function (window, document) {
  "use strict";

  var WALLET_KEY = "pangu_wallet_address";
  var BROWSER_KEY = "pangu_video_browser_id";
  var MAX_BYTES = 30 * 1024 * 1024;
  var ALLOWED_EXT = { mp4: 1, webm: 1, mov: 1 };
  var ALLOWED_MIME = {
    "video/mp4": 1,
    "video/webm": 1,
    "video/quicktime": 1
  };
  var feed = document.getElementById("feed");
  var feedEmpty = document.getElementById("feed-empty");
  var feedHint = document.getElementById("feed-hint");
  var rankList = document.getElementById("rank-list");
  var rankEmpty = document.getElementById("rank-empty");
  var form = document.getElementById("upload-form");
  var statusEl = document.getElementById("upload-status");
  var uploadBtn = document.getElementById("upload-btn");
  var communityInput = document.getElementById("vf-community");
  var walletInput = document.getElementById("vf-wallet");
  var fileInput = document.getElementById("vf-file");

  var videos = [];
  var likedMap = {};
  var observer = null;
  var currentPlaying = null;

  function battleBase() {
    var cfg = window.PANGU_BATTLE_URL;
    if (cfg) return String(cfg).replace(/\/$/, "");
    var host = location.hostname;
    if (location.protocol === "file:" || host === "127.0.0.1" || host === "localhost") {
      return "http://127.0.0.1:8787";
    }
    return location.origin + "/battle";
  }

  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "b-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 10);
  }

  function browserId() {
    var id = "";
    try { id = localStorage.getItem(BROWSER_KEY) || ""; } catch (e) {}
    if (!id || id.length < 8) {
      id = uuid();
      try { localStorage.setItem(BROWSER_KEY, id); } catch (e2) {}
    }
    return id;
  }

  function normalizeWallet(raw) {
    var s = String(raw || "").trim();
    if (/^0x[a-fA-F0-9]{40}$/.test(s)) return "0x" + s.slice(2).toLowerCase();
    return "";
  }

  function currentWallet() {
    if (window.PanguWallet && window.PanguWallet.getWallet) {
      var w = window.PanguWallet.getWallet();
      if (w) return w;
    }
    var raw = "";
    try { raw = localStorage.getItem(WALLET_KEY) || ""; } catch (e) {}
    return normalizeWallet(raw);
  }

  function shortWallet(w) {
    if (!w || w.length <= 12) return w || "";
    return w.slice(0, 6) + "…" + w.slice(-4);
  }

  function setUploadStatus(text, kind) {
    if (!statusEl) return;
    statusEl.textContent = text || "";
    statusEl.className = "vf-status" + (kind ? " is-" + kind : "");
  }

  function videoUrl(id) {
    return battleBase() + "/videos/" + encodeURIComponent(id) + "/file";
  }

  function posterUrl(id) {
    return battleBase() + "/videos/" + encodeURIComponent(id) + "/poster";
  }

  function feedItems() {
    if (!feed) return [];
    return Array.prototype.slice.call(feed.querySelectorAll(".feed-item"));
  }

  function attachVideoSource(video, mode) {
    if (!video) return;
    var id = video.getAttribute("data-id") || "";
    var url = videoUrl(id);
    var want = mode || "metadata";
    if (video.getAttribute("data-src-attached") !== "1") {
      video.src = url;
      video.setAttribute("data-src-attached", "1");
    }
    if (video.preload !== want) video.preload = want;
  }

  function detachFarVideos(activeIndex) {
    var items = feedItems();
    for (var i = 0; i < items.length; i++) {
      var video = items[i].querySelector("video");
      if (!video) continue;
      var dist = Math.abs(i - activeIndex);
      if (dist <= 1) continue;
      if (video.getAttribute("data-src-attached") === "1") {
        try { video.pause(); } catch (e) {}
        try {
          video.removeAttribute("src");
          video.load();
        } catch (e2) {}
        video.setAttribute("data-src-attached", "0");
        video.preload = "none";
      }
    }
  }

  function warmNeighbors(activeIndex) {
    var items = feedItems();
    if (!items.length) return;
    var cur = items[activeIndex] && items[activeIndex].querySelector("video");
    attachVideoSource(cur, "auto");
    var next = items[activeIndex + 1] && items[activeIndex + 1].querySelector("video");
    if (next) attachVideoSource(next, "auto");
    var prev = items[activeIndex - 1] && items[activeIndex - 1].querySelector("video");
    if (prev) attachVideoSource(prev, "metadata");
    detachFarVideos(activeIndex);
  }

  function heartSvg() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21s-6.7-4.35-9.33-8.1C.7 9.9 1.5 6.4 4.4 5.1 6.2 4.3 8.3 4.7 9.7 6.1L12 8.4l2.3-2.3c1.4-1.4 3.5-1.8 5.3-1 2.9 1.3 3.7 4.8 1.73 7.8C18.7 16.65 12 21 12 21z"/></svg>';
  }

  function clearFeed() {
    if (!feed) return;
    var nodes = feed.querySelectorAll(".feed-item");
    for (var i = 0; i < nodes.length; i++) nodes[i].remove();
  }

  function renderRank() {
    if (!rankList) return;
    rankList.innerHTML = "";
    if (!videos.length) {
      if (rankEmpty) rankEmpty.hidden = false;
      return;
    }
    if (rankEmpty) rankEmpty.hidden = true;
    for (var i = 0; i < videos.length; i++) {
      var v = videos[i];
      var rank = i + 1;
      var li = document.createElement("li");
      li.dataset.id = v.id;
      li.innerHTML =
        '<span class="rank-name"></span>' +
        '<span class="rank-likes"></span>';
      li.querySelector(".rank-name").textContent = v.community || "未命名社区";
      li.querySelector(".rank-likes").textContent = (v.likes || 0) + " 赞";
      li.addEventListener("click", (function (id) {
        return function () { scrollToVideo(id); };
      })(v.id));
      rankList.appendChild(li);
    }
  }

  function makeItem(v, rank) {
    var item = document.createElement("article");
    item.className = "feed-item";
    item.dataset.id = v.id;

    var video = document.createElement("video");
    video.className = "feed-video";
    video.setAttribute("playsinline", "");
    video.setAttribute("webkit-playsinline", "");
    video.setAttribute("preload", "none");
    video.setAttribute("data-id", v.id);
    video.setAttribute("data-src-attached", "0");
    video.loop = true;
    video.muted = true;
    if (v.hasPoster) {
      video.setAttribute("poster", posterUrl(v.id));
    }
    video.addEventListener("click", function () {
      attachVideoSource(video, "auto");
      if (video.paused) {
        video.muted = false;
        video.play().catch(function () {});
      } else {
        video.pause();
      }
    });

    var grad = document.createElement("div");
    grad.className = "feed-gradient";
    grad.setAttribute("aria-hidden", "true");

    var meta = document.createElement("div");
    meta.className = "feed-meta";
    var community = document.createElement("p");
    community.className = "feed-community";
    community.textContent = "@" + (v.community || "社区");
    var wallet = document.createElement("p");
    wallet.className = "feed-wallet";
    wallet.textContent = shortWallet(v.wallet);
    meta.appendChild(community);
    meta.appendChild(wallet);
    if (rank <= 20) {
      var tag2 = document.createElement("span");
      tag2.className = "feed-rank-tag";
      tag2.textContent = "第 " + rank + " 名";
      meta.appendChild(tag2);
    }

    var actions = document.createElement("div");
    actions.className = "feed-actions";
    var likeBtn = document.createElement("button");
    likeBtn.type = "button";
    likeBtn.className = "like-btn" + (likedMap[v.id] ? " is-liked" : "");
    likeBtn.setAttribute("aria-label", "点赞");
    likeBtn.innerHTML = heartSvg();
    var likeCount = document.createElement("div");
    likeCount.className = "like-count";
    likeCount.textContent = String(v.likes || 0);
    likeBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      toggleLike(v.id, likeBtn, likeCount);
    });
    actions.appendChild(likeBtn);
    actions.appendChild(likeCount);

    var shareBtn = document.createElement("button");
    shareBtn.type = "button";
    shareBtn.className = "share-btn";
    shareBtn.setAttribute("aria-label", "复制视频分享链接");
    shareBtn.innerHTML = shareSvg();
    var shareLabel = document.createElement("div");
    shareLabel.className = "share-label";
    shareLabel.textContent = "分享";
    shareBtn.addEventListener("click", function (ev) {
      ev.stopPropagation();
      copyVideoLink(v.id, shareLabel);
    });
    actions.appendChild(shareBtn);
    actions.appendChild(shareLabel);

    item.appendChild(video);
    item.appendChild(grad);
    item.appendChild(meta);
    item.appendChild(actions);
    return item;
  }

  function renderFeed() {
    clearFeed();
    if (!videos.length) {
      if (feedEmpty) feedEmpty.hidden = false;
      if (feedHint) feedHint.hidden = true;
      return;
    }
    if (feedEmpty) feedEmpty.hidden = true;
    if (feedHint) feedHint.hidden = false;
    for (var i = 0; i < videos.length; i++) {
      feed.appendChild(makeItem(videos[i], i + 1));
    }
    setupObserver();
    window.setTimeout(function () {
      if (feedHint) feedHint.hidden = true;
    }, 3500);
  }

  function setupObserver() {
    if (observer) observer.disconnect();
    if (!("IntersectionObserver" in window)) {
      var first = feed && feed.querySelector("video");
      if (first) playVideo(first);
      return;
    }
    observer = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        var item = entry.target;
        var video = item.querySelector("video");
        if (!video) return;
        if (entry.isIntersecting && entry.intersectionRatio >= 0.65) {
          var items = feedItems();
          var idx = items.indexOf(item);
          if (idx < 0) idx = 0;
          warmNeighbors(idx);
          playVideo(video);
        } else {
          video.pause();
        }
      });
    }, { root: feed, threshold: [0.65] });
    var items = feed.querySelectorAll(".feed-item");
    for (var i = 0; i < items.length; i++) observer.observe(items[i]);
    if (items.length) {
      warmNeighbors(0);
      var firstVid = items[0].querySelector("video");
      if (firstVid) playVideo(firstVid);
    }
  }

  function playVideo(video) {
    if (!video) return;
    attachVideoSource(video, "auto");
    if (currentPlaying && currentPlaying !== video) {
      try { currentPlaying.pause(); } catch (e) {}
    }
    currentPlaying = video;
    var p = video.play();
    if (p && p.catch) p.catch(function () {});
  }


  function shareSvg() {
    return '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12v7a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-7"/><path d="M12 16V4"/><path d="M7 8l5-5 5 5"/></svg>';
  }

  function videoShareUrl(id) {
    var code = id;
    for (var i = 0; i < videos.length; i++) {
      if (videos[i].id === id && videos[i].short) {
        code = videos[i].short;
        break;
      }
    }
    var origin = location.origin;
    if (location.protocol === "file:") origin = "https://ppy.pw";
    return origin + "/v/" + encodeURIComponent(code);
  }

  function copyVideoLink(id, labelEl) {
    var link = videoShareUrl(id);
    var done = function () {
      if (!labelEl) return;
      var old = labelEl.textContent;
      labelEl.textContent = "已复制";
      setTimeout(function () { labelEl.textContent = old; }, 1400);
    };
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(link).then(done).catch(function () {
        window.prompt("复制视频分享链接", link);
        done();
      });
    } else {
      window.prompt("复制视频分享链接", link);
      done();
    }
  }

  function sharedVideoId() {
    try {
      var q = new URL(location.href).searchParams.get("v") || "";
      if (q) return q;
      var m = String(location.pathname || "").match(/\/v\/([A-Za-z0-9_-]+)\/?$/);
      return m ? m[1] : "";
    } catch (e) {
      return "";
    }
  }

  function findSharedVideo(code) {
    if (!code) return null;
    var want = String(code).toLowerCase();
    for (var i = 0; i < videos.length; i++) {
      if (String(videos[i].id || "").toLowerCase() === want) return videos[i];
      if (String(videos[i].short || "").toLowerCase() === want) return videos[i];
    }
    return null;
  }

  function scrollToVideo(id) {
    var item = feed && feed.querySelector('.feed-item[data-id="' + id + '"]');
    if (item && item.scrollIntoView) {
      var items = feedItems();
      var idx = items.indexOf(item);
      if (idx >= 0) warmNeighbors(idx);
      item.scrollIntoView({ behavior: "smooth", block: "start" });
      var video = item.querySelector("video");
      if (video) {
        video.muted = false;
        playVideo(video);
      }
    }
  }

  function applyLikeLocal(id, liked, likes) {
    likedMap[id] = !!liked;
    for (var i = 0; i < videos.length; i++) {
      if (videos[i].id === id) {
        videos[i].likes = likes;
        videos[i].liked = liked;
        break;
      }
    }
    // keep rank order live
    videos.sort(function (a, b) {
      var la = a.likes || 0, lb = b.likes || 0;
      if (lb !== la) return lb - la;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });
    renderRank();
    var item = feed && feed.querySelector('.feed-item[data-id="' + id + '"]');
    if (item) {
      var btn = item.querySelector(".like-btn");
      var count = item.querySelector(".like-count");
      if (btn) btn.classList.toggle("is-liked", !!liked);
      if (count) count.textContent = String(likes || 0);
    }
  }

  function toggleLike(id, btn, countEl) {
    if (btn) btn.disabled = true;
    var body = {
      videoId: id,
      browserId: browserId()
    };
    var w = currentWallet() || normalizeWallet(walletInput && walletInput.value);
    if (w) body.wallet = w;
    fetch(battleBase() + "/videos/like", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ("HTTP " + res.status));
        return data;
      });
    }).then(function (data) {
      applyLikeLocal(id, data.liked, data.likes);
      if (Array.isArray(data.videos)) {
        videos = data.videos;
        likedMap = {};
        for (var i = 0; i < videos.length; i++) {
          if (videos[i].liked) likedMap[videos[i].id] = true;
        }
        renderRank();
      }
    }).catch(function (err) {
      window.alert((err && err.message) || "点赞失败，请稍后再试");
    }).then(function () {
      if (btn) btn.disabled = false;
    });
  }

  function loadVideos() {
    var q = "?browserId=" + encodeURIComponent(browserId());
    var w = currentWallet() || normalizeWallet(walletInput && walletInput.value);
    if (w) q += "&wallet=" + encodeURIComponent(w);
    return fetch(battleBase() + "/videos" + q, { cache: "no-store" })
      .then(function (res) { return res.json().catch(function () { return {}; }); })
      .then(function (data) {
        if (!data || !data.ok) throw new Error((data && data.error) || "加载失败");
        videos = Array.isArray(data.videos) ? data.videos : [];
        likedMap = {};
        for (var i = 0; i < videos.length; i++) {
          if (videos[i].liked) likedMap[videos[i].id] = true;
        }
        renderFeed();
        renderRank();
        var shared = findSharedVideo(sharedVideoId());
        if (shared) {
          window.setTimeout(function () { scrollToVideo(shared.id); }, 80);
        }
      })
      .catch(function (err) {
        if (feedEmpty) {
          feedEmpty.hidden = false;
          feedEmpty.innerHTML = "<p>加载失败</p><p class=\"feed-empty-sub\">" +
            ((err && err.message) || "请稍后刷新") + "</p>";
        }
      });
  }

  function validateFile(file) {
    if (!file) return "请选择视频文件";
    if (file.size > MAX_BYTES) return "文件太大，请上传不超过 30MB 的视频";
    var name = String(file.name || "").toLowerCase();
    var ext = name.indexOf(".") >= 0 ? name.split(".").pop() : "";
    var mime = String(file.type || "").toLowerCase();
    if (!(ALLOWED_EXT[ext] || ALLOWED_MIME[mime])) {
      return "格式不支持：请上传 mp4、webm 或 mov";
    }
    return "";
  }

  function onSubmit(ev) {
    ev.preventDefault();
    var community = String(communityInput.value || "").replace(/^\s+|\s+$/g, "");
    var wallet = normalizeWallet(walletInput.value);
    var file = fileInput.files && fileInput.files[0];
    if (!community) {
      setUploadStatus("请填写社区名字", "error");
      return;
    }
    if (community.length > 40) {
      setUploadStatus("社区名字太长（最多 40 字）", "error");
      return;
    }
    if (!wallet) {
      setUploadStatus("地址格式不对：请填写 0x 开头的 40 位钱包地址", "error");
      return;
    }
    var ferr = validateFile(file);
    if (ferr) {
      setUploadStatus(ferr, "error");
      return;
    }
    var fd = new FormData();
    fd.append("community", community);
    fd.append("wallet", wallet);
    fd.append("browserId", browserId());
    fd.append("video", file, file.name);

    if (uploadBtn) {
      uploadBtn.disabled = true;
      uploadBtn.textContent = "上传中…";
    }
    setUploadStatus("正在上传，请稍候…", "");

    fetch(battleBase() + "/videos/upload", {
      method: "POST",
      body: fd
    }).then(function (res) {
      return res.json().catch(function () { return {}; }).then(function (data) {
        if (!res.ok) throw new Error((data && data.error) || ("HTTP " + res.status));
        return data;
      });
    }).then(function (data) {
      try { localStorage.setItem(WALLET_KEY, wallet); } catch (e) {}
      setUploadStatus("上传成功", "ok");
      form.reset();
      walletInput.value = wallet;
      communityInput.value = community;
      if (Array.isArray(data.videos)) {
        videos = data.videos;
        likedMap = {};
        for (var i = 0; i < videos.length; i++) {
          if (videos[i].liked) likedMap[videos[i].id] = true;
        }
        renderFeed();
        renderRank();
        if (data.video && data.video.id) {
          window.setTimeout(function () { scrollToVideo(data.video.id); }, 120);
        }
      } else {
        loadVideos();
      }
    }).catch(function (err) {
      setUploadStatus((err && err.message) || "上传失败，请稍后再试", "error");
    }).then(function () {
      if (uploadBtn) {
        uploadBtn.disabled = false;
        syncUploadLabels();
      }
    });
  }

  var jumpBtn = document.getElementById("jump-upload");
  var fileNameEl = document.getElementById("vf-file-name");

  function selectedFile() {
    return fileInput && fileInput.files && fileInput.files[0];
  }

  function syncUploadLabels() {
    var file = selectedFile();
    var label = file ? "点击上传" : "上传短视频";
    if (uploadBtn && !uploadBtn.disabled) uploadBtn.textContent = label;
    if (jumpBtn) jumpBtn.textContent = label;
    if (fileNameEl) fileNameEl.textContent = file ? ("已选择：" + file.name) : "还没有选择视频";
  }

  function openVideoPicker() {
    if (!fileInput) return;
    fileInput.click();
  }

  function onUploadAction() {
    if (selectedFile()) {
      if (form) {
        if (typeof form.requestSubmit === "function") form.requestSubmit();
        else onSubmit({ preventDefault: function () {} });
      }
      return;
    }
    openVideoPicker();
  }

  if (uploadBtn) uploadBtn.addEventListener("click", onUploadAction);
  if (jumpBtn) jumpBtn.addEventListener("click", onUploadAction);
  if (fileInput) fileInput.addEventListener("change", syncUploadLabels);
  if (form) form.addEventListener("reset", function () {
    window.setTimeout(syncUploadLabels, 0);
  });

  if (form) form.addEventListener("submit", onSubmit);
  syncUploadLabels();

  var bound = currentWallet();
  if (bound && walletInput && !walletInput.value) walletInput.value = bound;

  loadVideos();
})(window, document);
