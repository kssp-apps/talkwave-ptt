// Cloudflare Web Analytics for the public website only (cookieless, no personal data).
// Not loaded inside the installed Android/iOS apps.
(() => {
  if (window.Capacitor?.isNativePlatform?.() || !/\.github\.io$/.test(location.hostname)) return;
  const s = document.createElement("script");
  s.defer = true;
  s.src = "https://static.cloudflareinsights.com/beacon.min.js";
  s.setAttribute("data-cf-beacon", '{"token": "d7985c942b804a40a8244e4f758ff517"}');
  document.head.append(s);
})();
