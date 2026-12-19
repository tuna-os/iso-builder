// The bare URL opens the one-click download view, and so does a link that
// names only a TunaOS image (?image=tuna-os/<variant>:<flavor>, optionally
// with the amd64 ?platform=), as tunaos.org sends: the view opens on that
// desktop and base (TBOX_QUICK_IMAGE, read by app.js and quick-start.js).
// Any other query parameter (a share link, ?customize=1, a preset) opens
// the full builder. Loaded synchronously in <head> before first paint so
// the full builder never flashes, without needing an inline script under CSP.
// quick-start.js removes the class when this deployment cannot offer the
// quick view or does not offer that image in it.
(function () {
  'use strict';
  const q = new URLSearchParams(location.search);
  const keys = [...q.keys()];
  const amd64 = (p) => p === "linux/amd64" || p === "x86_64";
  if (keys.length && keys.every((k) => k === "image" || k === "platform") && q.getAll("image").length === 1 &&
      q.getAll("platform").length <= 1 && (!q.has("platform") || amd64(q.get("platform")))) {
    const m = /^(?:(?:ghcr\.io\/)?tuna-os\/)?([a-z0-9-]+):([a-z0-9-]+)$/.exec(q.get("image").trim());
    if (m) globalThis.TBOX_QUICK_IMAGE = { variant: m[1], flavor: m[2] };
  }
  if (!location.search || globalThis.TBOX_QUICK_IMAGE) document.documentElement.classList.add("quick");
})();
