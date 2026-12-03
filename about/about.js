// Talkwave-PTT site page: menu, header line, reveal on scroll, the hero demo on the real app screen, and the feature explorer.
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

  // Hero demo: the real app screen. Hold the orange button like in the app: talk-permit chirps, the screen goes
  // on air with a timer, the roger beep on release, then a teammate answers. Sounds are the app's own default
  // beeps, made with Web Audio the way the app makes them. It never opens the microphone.
  var SND = {
    press: [[1200, 0.045, 0.03], [1200, 0.045, 0.03], [1600, 0.07, 0]],  // Talk-permit chirps
    release: [[1800, 0.06, 0], [1150, 0.11, 0]],                          // High-low two-tone
    rxStart: [[0, 0.07, 0], [1000, 0.05, 0]],                             // Static burst + click
    rxEnd: [[0, 0.22, 0]]                                                 // Static tail
  };
  var actx = null, noise = null, soundOn = false;
  function play(steps) {
    if (!soundOn) return;
    try {
      actx = actx || new (window.AudioContext || window.webkitAudioContext)();
      if (actx.state !== "running") actx.resume();
      if (!noise) {
        noise = actx.createBuffer(1, actx.sampleRate * 0.4, actx.sampleRate);
        var d = noise.getChannelData(0);
        for (var n = 0; n < d.length; n++) d[n] = Math.random() * 2 - 1;
      }
      var t = actx.currentTime + 0.01;
      steps.forEach(function (st) {
        var f = st[0], len = st[1], gap = st[2], g = actx.createGain(), src;
        if (f) {
          src = actx.createOscillator(); src.type = "square"; src.frequency.value = f;
          g.gain.setValueAtTime(0.0001, t);
          g.gain.linearRampToValueAtTime(0.07, t + 0.004);
          g.gain.setValueAtTime(0.07, t + len - 0.008);
          g.gain.linearRampToValueAtTime(0.0001, t + len);
          src.connect(g);
        } else {
          src = actx.createBufferSource(); src.buffer = noise;
          var band = actx.createBiquadFilter(); band.type = "bandpass"; band.frequency.value = 2500; band.Q.value = 0.6;
          src.connect(band); band.connect(g);
          g.gain.setValueAtTime(0.09, t);
          g.gain.exponentialRampToValueAtTime(0.0001, t + len);
        }
        g.connect(actx.destination);
        src.start(t); src.stop(t + len + 0.01);
        t += len + gap;
      });
    } catch (e) { /* no audio here */ }
  }
  var soundBtn = document.getElementById("demo-sound");
  function setSound(on) {
    soundOn = on;
    if (soundBtn) { soundBtn.setAttribute("aria-pressed", on ? "true" : "false"); soundBtn.querySelector("span").textContent = on ? "Sound on" : "Sound off"; }
  }
  if (soundBtn) soundBtn.addEventListener("click", function () { setSound(!soundOn); if (soundOn) play(SND.press); });

  var demo = document.getElementById("demo"), talk = document.getElementById("talk");
  if (demo && talk) {
    var live = document.getElementById("lcd-live"), st = document.getElementById("lcd-st"), sub = document.getElementById("lcd-sub");
    var time = document.getElementById("lcd-time"), say = document.getElementById("lcd-say"), meter = live.querySelector(".meter");
    var label = talk.querySelector(".air b"), cells = [], down = false, started = 0, raf = 0, later = [];
    for (var c = 0; c < 26; c++) { var i = document.createElement("i"); meter.appendChild(i); cells.push(i); }
    function lcd(a, b, tm) { live.hidden = false; st.textContent = a; sub.textContent = b; time.textContent = tm || ""; }
    function level(now) {
      var lv = Math.round((0.35 + 0.55 * Math.abs(Math.sin(now / 170)) * (0.6 + Math.random() * 0.4)) * cells.length);
      cells.forEach(function (el, k) { el.classList.toggle("lit", k < lv); });
    }
    function quiet() { cells.forEach(function (el) { el.classList.remove("lit"); }); }
    function tick(now) {
      var s = Math.floor((now - started) / 1000);
      time.textContent = "0:" + (s < 10 ? "0" : "") + s;
      if (!reduce) level(now);
      raf = requestAnimationFrame(tick);
    }
    function clearLater() { later.forEach(clearTimeout); later = []; cancelAnimationFrame(raf); }
    function press(e) {
      if (e) e.preventDefault();
      if (down) return;
      down = true; clearLater();
      if (!soundOn) setSound(true); // a press is a tap, so the browser lets the sound play
      demo.classList.remove("rx"); label.textContent = "ON AIR";
      talk.classList.add("down"); talk.setAttribute("aria-pressed", "true"); demo.classList.add("live");
      lcd("TX ▸ YOU", "ON CH 01 · FAMILY", "0:00"); say.textContent = "On air";
      play(SND.press);
      started = performance.now(); raf = requestAnimationFrame(tick);
    }
    function release() {
      if (!down) return;
      down = false; clearLater();
      talk.classList.remove("down"); talk.setAttribute("aria-pressed", "false"); demo.classList.remove("live");
      play(SND.release);
      lcd("READY", "HOLD PTT TO TALK", ""); quiet();
      // Maya answers a moment later, then the radio goes back to ready
      later.push(setTimeout(function () {
        play(SND.rxStart);
        demo.classList.add("rx"); label.textContent = "BUSY";
        lcd("RX ◂ MAYA", "CHANNEL BUSY", ""); say.textContent = "Maya is talking";
        var t0 = performance.now();
        (function rx(now) { if (!reduce) level(now); if (now - t0 < 1500) raf = requestAnimationFrame(rx); })(t0);
      }, 650));
      later.push(setTimeout(function () { cancelAnimationFrame(raf); quiet(); play(SND.rxEnd); demo.classList.remove("rx"); label.textContent = "ON AIR"; }, 2200));
      later.push(setTimeout(function () { live.hidden = true; say.textContent = ""; }, 2500));
    }
    talk.addEventListener("pointerdown", function (e) { press(e); try { talk.setPointerCapture(e.pointerId); } catch (err) { /* pointerup still lets go */ } });
    talk.addEventListener("pointerup", release);
    talk.addEventListener("pointercancel", release);
    talk.addEventListener("lostpointercapture", release);
    talk.addEventListener("keydown", function (e) { if ((e.key === " " || e.key === "Enter") && !e.repeat) press(e); });
    talk.addEventListener("keyup", function (e) { if (e.key === " " || e.key === "Enter") release(); });
    talk.addEventListener("blur", release);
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
