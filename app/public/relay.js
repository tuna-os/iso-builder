// Pure relay-transport helpers (no DOM). Browser globals via classic script;
// guarded module.exports lets Node unit-test them (tuna-os/iso-builder#195).
// Depends on DEFAULT_RELAY from image-ref.js (loaded first).

var _relayDefault = typeof DEFAULT_RELAY === "string" ? DEFAULT_RELAY : require("./image-ref.js").DEFAULT_RELAY;

// Trimmed input with trailing slashes stripped; the default relay when empty.
function resolveRelay(inputValue) {
  const v = String(inputValue ?? "").trim();
  return v ? v.replace(/\/+$/, "") : _relayDefault;
}

function flathubSearchUrl(relay) {
  return relay + "/flathub/search";
}

function pkgSearchUrl(relay, q, family) {
  return `${relay}/pkgsearch?q=${encodeURIComponent(q)}&family=${family}`;
}

function ddiBaseUrl(relay, id) {
  return `${relay}/ddi/${id}`;
}

if (typeof module === "object" && module.exports) {
  module.exports = { resolveRelay, flathubSearchUrl, pkgSearchUrl, ddiBaseUrl };
}
