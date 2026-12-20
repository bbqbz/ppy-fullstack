/* 盘盘羊官网脚本。改合约地址请编辑 js/config.js，不要改这个文件。 */
(function (window, document) {
  "use strict";

  var PENDING_FALLBACK = "敬请期待";

  function clean(value) {
    return String(value == null ? "" : value).replace(/^\s+|\s+$/g, "");
  }

  function pendingText() {
    var text = clean(typeof CA_PENDING_TEXT === "string" ? CA_PENDING_TEXT : "");
    return text || PENDING_FALLBACK;
  }

  function isAnnounced(value) {
    var text = clean(value);
    if (!text) return false;
    var blocked = [
      pendingText(),
      PENDING_FALLBACK,
      "待定",
      "TBD",
      "TODO",
      "YOUR_CA",
      "在这里粘贴真实合约地址"
    ];
    for (var i = 0; i < blocked.length; i++) {
      if (text === blocked[i]) return false;
    }
    return true;
  }

  function selectElement(el) {
    var selection = window.getSelection();
    if (!selection || !document.createRange) return;
    var range = document.createRange();
    range.selectNodeContents(el);
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function copyText(text) {
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text);
    }
    return new Promise(function (resolve, reject) {
      var area = document.createElement("textarea");
      area.value = text;
      area.setAttribute("readonly", "");
      area.style.position = "fixed";
      area.style.top = "0";
      area.style.left = "-9999px";
      document.body.appendChild(area);
      area.focus();
      area.select();
      var ok = false;
      try {
        ok = document.execCommand("copy");
      } catch (err) {
        ok = false;
      }
      document.body.removeChild(area);
      if (ok) resolve();
      else reject(new Error("copy"));
    });
  }

  function renderContract(address) {
    var valueEl = document.getElementById("ca-value");
    var copyBtn = document.getElementById("ca-copy");
    var toast = document.getElementById("ca-toast");
    if (!valueEl || !copyBtn) return;

    var announced = isAnnounced(address);
    var shown = announced ? clean(address) : pendingText();
    valueEl.textContent = "CA：" + shown;
    var heroCa = document.getElementById("hero-ca");
    if (heroCa) heroCa.textContent = "CA：" + shown;
    if (announced) valueEl.className = "ca-value is-address";
    else valueEl.className = "ca-value";
    copyBtn.hidden = !announced;
    copyBtn.className = "copy-btn";
    if (toast) toast.textContent = "";

    copyBtn.onclick = function () {
      var toCopy = clean(address);
      copyText(toCopy).then(
        function () {
          if (toast) toast.textContent = "已复制";
          window.setTimeout(function () {
            if (toast && toast.textContent === "已复制") toast.textContent = "";
          }, 1800);
        },
        function () {
          selectElement(valueEl);
          if (toast) toast.textContent = "复制失败，请长按选择文字";
        }
      );
    };
  }

  function updateSpy() {
    var ids = ["top", "game", "tasks", "poem", "project", "ca", "about"];
    var current = "top";
    for (var i = 0; i < ids.length; i++) {
      var el = document.getElementById(ids[i]);
      if (!el) continue;
      if (el.getBoundingClientRect().top <= 150) current = ids[i];
    }
    var group = "home";
    if (current === "game") group = "game";
    else if (current === "tasks") group = "airdrop";
    var links = document.querySelectorAll("[data-nav]");
    for (var j = 0; j < links.length; j++) {
      var on = links[j].getAttribute("data-nav-group") === group;
      if (on) {
        links[j].classList.add("is-active");
        links[j].setAttribute("aria-current", "true");
      } else {
        links[j].classList.remove("is-active");
        links[j].removeAttribute("aria-current");
      }
    }
  }

  var frame = 0;
  function onScroll() {
    if (frame) return;
    frame = window.requestAnimationFrame(function () {
      frame = 0;
      updateSpy();
    });
  }

  renderContract(typeof CONTRACT_ADDRESS === "string" ? CONTRACT_ADDRESS : "");
  document.addEventListener("scroll", onScroll, { passive: true });
  window.addEventListener("resize", onScroll);
  updateSpy();

  window.PanguSite = {
    renderContract: renderContract,
    isAnnounced: isAnnounced
  };
})(window, document);
