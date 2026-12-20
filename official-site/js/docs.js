(function () {
  var docs = Array.prototype.slice.call(document.querySelectorAll(".doc"));
  var ids = docs.map(function (d) { return d.getAttribute("data-doc"); });
  var links = Array.prototype.slice.call(document.querySelectorAll(".docs-toc a"));
  var sidebar = document.getElementById("docs-sidebar");
  var btn = document.getElementById("docs-menu-btn");
  var currentLabel = document.getElementById("docs-menu-current");
  var prev = document.getElementById("docs-prev");
  var next = document.getElementById("docs-next");

  function titleOf(id) {
    var a = document.querySelector('.docs-toc a[data-doc="' + id + '"]');
    return a ? a.textContent.replace(/^\s*\d+\s*/, "").trim() : "";
  }
  function setPager(a, id) {
    if (!id) { a.classList.add("is-empty"); a.removeAttribute("href"); return; }
    a.classList.remove("is-empty");
    a.setAttribute("href", "#" + id);
    a.querySelector("b").textContent = titleOf(id);
  }
  function show(scroll) {
    var raw = (location.hash || "").replace(/^#/, "");
    var id = raw.split("-")[0];
    if (ids.indexOf(id) === -1) { id = ids[0]; raw = id; }
    docs.forEach(function (d) { d.hidden = d.getAttribute("data-doc") !== id; });
    links.forEach(function (l) {
      var on = l.getAttribute("data-doc") === id;
      l.classList.toggle("on", on);
      if (on) l.setAttribute("aria-current", "page"); else l.removeAttribute("aria-current");
    });
    var i = ids.indexOf(id);
    setPager(prev, i > 0 ? ids[i - 1] : null);
    setPager(next, i < ids.length - 1 ? ids[i + 1] : null);
    if (currentLabel) currentLabel.textContent = titleOf(id);
    document.title = titleOf(id) + " · 技术文档 · 盘盘羊";
    if (scroll) {
      var target = raw !== id ? document.getElementById(raw) : null;
      if (target) target.scrollIntoView(); else window.scrollTo(0, 0);
    }
  }
  links.forEach(function (l) {
    l.addEventListener("click", function () {
      if (sidebar) sidebar.classList.remove("open");
      if (btn) btn.setAttribute("aria-expanded", "false");
    });
  });
  if (btn) btn.addEventListener("click", function () {
    var open = sidebar.classList.toggle("open");
    btn.setAttribute("aria-expanded", open ? "true" : "false");
  });
  window.addEventListener("hashchange", function () { show(true); });
  show(false);
})();
