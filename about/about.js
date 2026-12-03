// Talkwave-PTT site page: menu, header line, reveal on scroll, the demo radio, and the feature explorer.
// The demo radio is only a picture: it plays no sound and never opens the microphone.
(function () {
  var reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;

  var menu = document.getElementById("menu"), nav = document.getElementById("nav");
  if (menu && nav) {
    menu.addEventListener("click", function () {
      var open = nav.classList.toggle("open");
      menu.setAttribute("aria-expanded", open ? "true" : "false");
    });
    nav.addEventListener("click", function (e) {
      if (e.target.tagName === "A") { nav.classList.remove("open"); menu.setAttribute("aria-expanded", "false"); }
    });
  }

  var top = document.querySelector(".top");
  function onScroll() { if (top) top.classList.toggle("scrolled", scrollY > 8); }
  addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  var items = document.querySelectorAll(".reveal");
  if ("IntersectionObserver" in window && !reduce) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) { if (en.isIntersecting) { en.target.classList.add("in"); io.unobserve(en.target); } });
    }, { rootMargin: "0px 0px -8% 0px" });
    items.forEach(function (el) { io.observe(el); });
  } else items.forEach(function (el) { el.classList.add("in"); });

  // Demo radio: hold the button (mouse, touch, or Space/Enter when focused) to see it go on air.
  var wrap = document.getElementById("radio"), talk = document.getElementById("talk");
  var state = document.getElementById("lcd-state"), big = document.getElementById("lcd-big"), timer = document.getElementById("lcd-time");
  var bars = document.querySelectorAll(".bars i"), live = false, started = 0, raf = 0, idle = 0;
  function draw(now) {
    if (!live) return;
    var s = Math.floor((now - started) / 1000);
    timer.textContent = "0:" + (s < 10 ? "0" : "") + s;
    bars.forEach(function (b, i) { b.style.height = (3 + Math.abs(Math.sin(now / 120 + i * 0.7)) * 15 * (0.4 + Math.random() * 0.6)) + "px"; b.style.opacity = ".8"; });
    raf = requestAnimationFrame(draw);
  }
  function down(e) {
    if (e) e.preventDefault();
    if (live) return;
    live = true; started = performance.now();
    clearTimeout(idle);
    talk.classList.add("down"); wrap.classList.add("live");
    talk.setAttribute("aria-pressed", "true");
    state.textContent = "● TX ON AIR"; big.textContent = "YOU TALK";
    if (!reduce) raf = requestAnimationFrame(draw);
  }
  function up() {
    if (!live) return;
    live = false; cancelAnimationFrame(raf);
    talk.classList.remove("down"); wrap.classList.remove("live");
    talk.setAttribute("aria-pressed", "false");
    bars.forEach(function (b) { b.style.height = "3px"; b.style.opacity = ".35"; });
    state.textContent = "RX · 4 IN CHANNEL"; big.textContent = "TEAM ALPHA"; timer.textContent = "0:00";
    // A teammate answers a moment later.
    idle = setTimeout(function () {
      if (live) return;
      state.textContent = "◀ RX · MAYA"; big.textContent = "COPY THAT";
      idle = setTimeout(function () { if (!live) { state.textContent = "RX · 4 IN CHANNEL"; big.textContent = "TEAM ALPHA"; } }, 1800);
    }, 700);
  }
  if (talk) {
    talk.addEventListener("pointerdown", function (e) { talk.setPointerCapture && talk.setPointerCapture(e.pointerId); down(e); });
    talk.addEventListener("pointerup", up);
    talk.addEventListener("pointercancel", up);
    talk.addEventListener("lostpointercapture", up);
    talk.addEventListener("keydown", function (e) { if ((e.key === " " || e.key === "Enter") && !e.repeat) down(e); });
    talk.addEventListener("keyup", function (e) { if (e.key === " " || e.key === "Enter") up(); });
    talk.addEventListener("contextmenu", function (e) { e.preventDefault(); });
  }

  // Feature explorer: tabs on the left, details on the right (arrow keys move between tabs).
  var tabs = Array.prototype.slice.call(document.querySelectorAll(".tab"));
  function select(tab, focus) {
    tabs.forEach(function (t) {
      var on = t === tab;
      t.setAttribute("aria-selected", on ? "true" : "false");
      t.tabIndex = on ? 0 : -1;
      var panel = document.getElementById(t.getAttribute("aria-controls"));
      if (panel) panel.hidden = !on;
    });
    if (focus) tab.focus();
  }
  tabs.forEach(function (tab, i) {
    tab.addEventListener("click", function () { select(tab); });
    tab.addEventListener("keydown", function (e) {
      var next = null;
      if (e.key === "ArrowDown" || e.key === "ArrowRight") next = tabs[(i + 1) % tabs.length];
      if (e.key === "ArrowUp" || e.key === "ArrowLeft") next = tabs[(i - 1 + tabs.length) % tabs.length];
      if (e.key === "Home") next = tabs[0];
      if (e.key === "End") next = tabs[tabs.length - 1];
      if (next) { e.preventDefault(); select(next, true); }
    });
  });

  var year = document.getElementById("year");
  if (year) year.textContent = new Date().getFullYear();
})();
