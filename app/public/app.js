/* TunaOS ISO Builder GUI — drives the tacklebox WASM engine (tbox.wasm).
 *
 * URL params (shareable presets, tunaOS#667):
 *   ?image=<repo:tag | host/repo:tag>   pre-fill + auto-inspect
 *   ?variant=<id>&flavor=<de>&platform=<linux/amd64|linux/amd64/v2|linux/arm64>
 *   ?flatpaks=<comma-separated ids>     override the per-DE default list
 *   ?packages=<comma-separated pkgs>    system packages via remora
 *   ?label=<VOLID>                      volume label
 *
 * A link carrying only a TunaOS ?image= (and optionally the amd64 platform),
 * as tunaos.org sends, opens the one-click view on that desktop and base
 * instead (index.html, quick-start.js).
 *
 * ?shim= and ?initrd= are NOT accepted from URLs (iso-builder#114): they
 * would let a shared link swap the registry every layer is pulled from and
 * the embedded initramfs, so a link could build a weaponized "official"
 * ISO. Non-default shim/initrd must be typed by hand.
 *
 * ?image= is held to the same rule for the same reason (iso-builder#167). A
 * host-qualified reference is dialled directly by parseImage, bypassing the
 * relay and its org allowlist, so the host inside the image value is a
 * registry swap wearing a different parameter name. Only refs that resolve
 * to the default relay are applied from a URL; ?packages= and ?flatpaks=
 * are character-checked before they reach the engine.
 */

// Deployment-owned, validated presentation policy. Never fall back to another brand.
let BUILDER_CONFIG;
try {
  if (!globalThis.TboxFlatpakDefaults) throw new Error("App defaults support is missing");
  if (document.querySelector && !globalThis.TboxExperiences) throw new Error("Deployment experiences are missing or invalid");
  BUILDER_CONFIG = globalThis.TboxBuilderConfig.validate(globalThis.TBOX_BUILDER_CONFIG);
} catch (error) {
  const main = document.querySelector?.("main");
  if (main) { main.textContent = "This builder’s configuration is missing or invalid. Contact its maintainer."; main.setAttribute("role", "alert"); }
  throw error;
}
const validFlatpakId = globalThis.TboxBuilderConfig.validFlatpakId;

function applyBuilderBranding() {
  if (!document.querySelector) return; // the catalog parity VM has no visual DOM
  const config = BUILDER_CONFIG, brand = config.brand;
  document.title = `${brand.name} ISO Builder`;
  const link = document.querySelector(".site-header .brand");
  link.textContent = ""; link.href = brand.homepage_url;
  // logo_url is the brand wordmark: it carries the name, so it replaces the text.
  if (brand.logo_url) {
    const img = document.createElement("img"); img.src = brand.logo_url; img.alt = brand.name;
    link.appendChild(img);
  } else link.appendChild(document.createTextNode(brand.name));
  const favicon = document.querySelector('link[rel="icon"]');
  if (brand.favicon_url) favicon.href = brand.favicon_url; else favicon.remove();
  const nav = document.querySelector(".site-header nav"); nav.textContent = "";
  for (const [name, url] of [["Home",brand.homepage_url],["Docs",brand.documentation_url],["Support",brand.support_url]]) {
    if (!url) continue;
    const a=document.createElement("a"); a.textContent=name; a.href=url; nav.appendChild(a);
  }
  document.querySelector("#builder-headline").textContent = config.presentation.headline;
  document.querySelector("#builder-intro").textContent = config.presentation.intro;
  const guide=document.querySelector("#installation-guide");
  guide.href=brand.documentation_url || brand.homepage_url;
  guide.textContent=`${brand.name} installation documentation`;
  if (globalThis.TboxExperiences?.id === "bluefin") {
    guide.href="https://docs.projectbluefin.io/installation/";
    document.querySelector("#writer-policy").textContent="Bluefin recommends Fedora Media Writer; Ventoy is unsupported. This experience is a preview and does not create Bluefin installation media.";
  }
  document.querySelector("#postcard-guide").href=guide.href;
  const disclaimer=document.querySelector("#builder-disclaimer");
  disclaimer.textContent=brand.disclaimer || ""; disclaimer.hidden=!brand.disclaimer;
  document.querySelector("#label").value=config.output.volume_label;
  if (config.schema_version === 1 && !config.variants.length && !config.ddi_channels?.length) {
    document.querySelector("#choose-heading").textContent="Review your image";
    document.querySelector("#desktop-help").textContent="This deployment starts from a configured container image. Check its reference and computer type before continuing.";
    document.querySelector("#variant").parentElement.hidden=true;
  }
  document.documentElement.style.setProperty("--accent",config.presentation.accent_color);
  document.documentElement.style.setProperty("--accent-soft","var(--fg)");
  const rgb=config.presentation.accent_color.slice(1).match(/../g).map(v=>parseInt(v,16)/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4);
  const luminance=rgb[0]*.2126+rgb[1]*.7152+rgb[2]*.0722;
  document.documentElement.style.setProperty("--accent-ink",luminance>.179?"#000":"#fff");
  document.documentElement.dataset.choiceStyle=config.presentation.choice_style || "illustrated";
  document.documentElement.dataset.fontFamily=config.presentation.font_family || "system";
  if(config.presentation.colors) {
    const names={background:"--bg",surface:"--panel",text:"--fg",muted:"--dim",accent:"--accent",accent_text:"--accent-ink",border:"--border",hover_surface:"--choice-hover",focus:"--choice-focus",selected_surface:"--choice-selected"};
    for(const [key,value] of Object.entries(config.presentation.colors)) document.documentElement.style.setProperty(names[key],value);
  }
  if(config.preview_only) {
    document.querySelector("#introspect").disabled=true;
    document.querySelector("#introspect").textContent="Preview only";
    document.querySelector("#preview-note").textContent="This example does not inspect, download or build images.";
  }
}
applyBuilderBranding();
if(document.querySelector && globalThis.TboxExperiences) {
  const picker=document.querySelector("#experience");
  for(const item of globalThis.TboxExperiences.entries) {const option=document.createElement("option");option.value=item.id;option.textContent=item.name + (item.previewOnly ? " — preview only" : "");picker.appendChild(option);}
  picker.value=globalThis.TboxExperiences.id;
  picker.addEventListener("change",()=>{
    if(isOperationBusy()){picker.value=globalThis.TboxExperiences.id;return;}
    const target=globalThis.TboxExperiences.target(picker.value);
    if(target) location.assign(target);
  });
  window.addEventListener("pageshow",event=>{if(event.persisted) location.reload();});
}


let SHIM = "https://relay.tunaos.org";

function updateShim() {
  const input = $("shimurl");
  if (input && input.value.trim()) {
    SHIM = input.value.trim().replace(/\/+$/, "");
  } else {
    SHIM = "https://relay.tunaos.org";
  }
}

const DEFAULT_CATALOG_SNAPSHOT = {"coverageDigest":"sha256:c62fab738313dbce8bd7aec45c64d43a7f0fc1de27ea3fd7860ac49eecfe3df2","generatedAt":"2026-12-05T15:13:56Z","kind":"catalog-snapshot","producerRevision":"060652466436eb8b17dcd49e3cbbe4f531c244be","schemaVersion":1,"snapshotDigest":"sha256:8495f22690703c8e02340e50a655d0ed8fc82c37962aab4bf272e50fd0dd9860","targets":[{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1526611959,"desktop":"","digest":"sha256:f87321d13ec1cc4fd39312644728db03fe4283fabc71c8e1b06c4018a8c301ec","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:base-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:c887a95e8d26a2e5e6d19a5dd022b2184940b2a66715e48357272d91acde34af","engineRevision":null,"indexDigest":"sha256:202ba22ffbbbdab79adbb5d1eee415e619444a6a668c859edb2431dc8a7147ab","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:f87321d13ec1cc4fd39312644728db03fe4283fabc71c8e1b06c4018a8c301ec"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:base-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1522189477,"desktop":"","digest":"sha256:d2c3b726f4230188787694a773cb8a2d0252a961fb94df2c0ef761d9ceb16d18","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:base-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:eed3ed24f9f1413219307a5b774a6ea5e05707900702deda08d91c0a8b82f30e","engineRevision":null,"indexDigest":"sha256:202ba22ffbbbdab79adbb5d1eee415e619444a6a668c859edb2431dc8a7147ab","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:d2c3b726f4230188787694a773cb8a2d0252a961fb94df2c0ef761d9ceb16d18"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:base-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1428515154,"desktop":"","digest":"sha256:1d00badca1b0be8581f158e00e641ea9208ff9aa3495d2839642a67db68daba9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:base-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:17c3ae17382925c63f5ccbfb5459bbb86f86cdee13681756b04467fd9e694c50","engineRevision":null,"indexDigest":"sha256:202ba22ffbbbdab79adbb5d1eee415e619444a6a668c859edb2431dc8a7147ab","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:1d00badca1b0be8581f158e00e641ea9208ff9aa3495d2839642a67db68daba9"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"albacore"},"targetKey":"albacore:base-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2150494419,"desktop":"","digest":"sha256:ea59dfaa52f941316a1ea7bea0d2c823bd31eb628fea30816435af30aaf2e9a0","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:base-nvidia","repository":"ghcr.io/tuna-os/albacore","tag":"base-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:c8f74577c557501656a76a9d96b46c1314479587d6716668efaa635529f28fdd","engineRevision":null,"indexDigest":"sha256:140c9070921c38b51a1ba5cf279a9650a94fef49c98c5e26c7b455a0181f448e","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:ea59dfaa52f941316a1ea7bea0d2c823bd31eb628fea30816435af30aaf2e9a0"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:base-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1496533220,"desktop":"","digest":"sha256:235bee0342668a57150e2d1d56eb546343531c059abf52a7dfc1378c9ba829c9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:base","repository":"ghcr.io/tuna-os/albacore","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:6f4e33dc091b653191bfa840601d3db6c134f57ab607258f45b522604bb9143f","engineRevision":null,"indexDigest":"sha256:39ecbd9e3b14132764e67c5ba0d9888c7d6ea7b94c679596b4f866aa030c899c","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:235bee0342668a57150e2d1d56eb546343531c059abf52a7dfc1378c9ba829c9"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1495094486,"desktop":"","digest":"sha256:53b7f10094a02de4caa4b03d076e1995e6dc1865d01fb320664da393fd6d32d6","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:base","repository":"ghcr.io/tuna-os/albacore","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:07e6a61300c319c1ee0e636e852342458cae6423b86e26229adbe6a3ce44bbd7","engineRevision":null,"indexDigest":"sha256:39ecbd9e3b14132764e67c5ba0d9888c7d6ea7b94c679596b4f866aa030c899c","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:53b7f10094a02de4caa4b03d076e1995e6dc1865d01fb320664da393fd6d32d6"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"base","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:base:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1395671484,"desktop":"","digest":"sha256:d204298bf6b96f236abe85885117532327ae658b733a9205b3be350f70a1e926","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:base","repository":"ghcr.io/tuna-os/albacore","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:95dee2822d5734e8cae350cd38b414eb8890fa5e258817ea7dff06b1319afd47","engineRevision":null,"indexDigest":"sha256:39ecbd9e3b14132764e67c5ba0d9888c7d6ea7b94c679596b4f866aa030c899c","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:d204298bf6b96f236abe85885117532327ae658b733a9205b3be350f70a1e926"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"albacore"},"targetKey":"albacore:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1902042430,"desktop":"cosmic","digest":"sha256:636cb0e01ffb327a695e3561f53a174ef822b27aab447575d0e6876af5305a51","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:cosmic-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"cosmic-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:4d6ce6600b82d72b6484e42f9ce8e9d69df9ce74410acd10985e27fda0239396","engineRevision":null,"indexDigest":"sha256:2cd8f4ed9c378b96636a5f81a0aae363f9ab6768195bb4e12e7b24f23bf6cd00","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:636cb0e01ffb327a695e3561f53a174ef822b27aab447575d0e6876af5305a51"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:cosmic-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2527950173,"desktop":"cosmic","digest":"sha256:3e713e9e2790d63ad825fb5da62632264f8f7467320e1989c3ac245c70c6d546","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:cosmic-nvidia","repository":"ghcr.io/tuna-os/albacore","tag":"cosmic-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"albacore:cosmic:linux/amd64","isoDigest":"sha256:994f789137166820e0e6bc0454d37ea185b920f502983a4985e12ec13e56bdaf","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43790912405,"sha":"699749353bfab186ac9f490d29755681fed8757a","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T04:16:14Z","reason":null,"receiptDigest":"sha256:563ed0f865c2fae50390c24cd398c540610496a2dc558460c4b1ab335353dd25","receiptImageDigest":"sha256:2f7cf514a53b7ed1b6a5006e8b83243bf9d9577f73d00792a2bafc646968a993","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:668f91959ab43086e7a0e8472caf80a2564e79db1805fd2675b42fcbcaf94c23","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:5595d170c46f7762d5b27c38d662e5af5b75316dd614aa38f3135024d30be2f9","installerRevision":"sha256:2657f7ba97947edc1cbeeebb240a37c35e0bfc1a3b5945a31676954c0abed4ab","liveOverlayBaseDigest":"sha256:3e713e9e2790d63ad825fb5da62632264f8f7467320e1989c3ac245c70c6d546","liveOverlayDigest":"sha256:9e2fb148e60ef5d6e4635bb86609e86350aa0f7a4e800e95d709e8c0611203c3","platformManifestDigest":"sha256:3e713e9e2790d63ad825fb5da62632264f8f7467320e1989c3ac245c70c6d546"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:cosmic-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1975017249,"desktop":"cosmic","digest":"sha256:7bc2c74d22b21ae3cb7c1b567e34f88979f5d1d3438480d3b623b569dcc7e3f5","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:cosmic","repository":"ghcr.io/tuna-os/albacore","tag":"cosmic"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:994f789137166820e0e6bc0454d37ea185b920f502983a4985e12ec13e56bdaf","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43790912405,"sha":"699749353bfab186ac9f490d29755681fed8757a","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T04:16:14Z","reason":null,"receiptDigest":"sha256:563ed0f865c2fae50390c24cd398c540610496a2dc558460c4b1ab335353dd25","receiptImageDigest":"sha256:2f7cf514a53b7ed1b6a5006e8b83243bf9d9577f73d00792a2bafc646968a993","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:22b357aa9098f0372f76c9dcfd1e85187c0a4bce6de97d1f684fdbb646f02376","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:4809c95621b4ecb5f0e3b702bbce9fb9eeb64084256210e46d89aa61713f9c47","installerRevision":"sha256:2657f7ba97947edc1cbeeebb240a37c35e0bfc1a3b5945a31676954c0abed4ab","liveOverlayBaseDigest":"sha256:2f7cf514a53b7ed1b6a5006e8b83243bf9d9577f73d00792a2bafc646968a993","liveOverlayDigest":"sha256:ee3ee18e787ff6d1a731e4fd45efcf2674a24c46ccc2338b7840373c50e47ad7","platformManifestDigest":"sha256:2f7cf514a53b7ed1b6a5006e8b83243bf9d9577f73d00792a2bafc646968a993"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2370639808,"desktop":"gnome","digest":"sha256:7c93d6415330f9ec09e087f16f3a4e4ea849f839cf943ddfb0a4a1339a73d490","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:gnome-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"gnome-hwe"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:ac338771766efd61aa9521318dd2f014def5fc6a77667ef0786de148bd0d1d0b","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43674618171,"sha":"ead4c817dde6c7bdd2f2efae7ca1f32bef168978","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-15T05:50:49Z","reason":null,"receiptDigest":"sha256:21ef419ab304b44b9d797b1a5c10ad91d8234af3b0323c77250db96538d730a1","receiptImageDigest":"sha256:2baebd1f49974e0f14aa23c6037c5e7bbb5445dcec216231aee8a44870906013","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:5e08c3d22a29458132848c9b0e444987ab1dc0784abda39dc17b9ffc0d968952","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:0567f3e45afa18ea6715b64825230bea65f1f727d03b75cf00ba59c70e905dee","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:2baebd1f49974e0f14aa23c6037c5e7bbb5445dcec216231aee8a44870906013","liveOverlayDigest":"sha256:10da8af7e92100bc9a25b5ac4963df12a93dbeccc39efb1275356080837415dc","platformManifestDigest":"sha256:2baebd1f49974e0f14aa23c6037c5e7bbb5445dcec216231aee8a44870906013"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:gnome-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2366622831,"desktop":"gnome","digest":"sha256:497bf85084958adea2c87c01d3bca4c0cf7128dbe5a99825d7be205365a3f2fa","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:gnome-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"gnome-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6d1f1b1ae8c1489d218c39db764bd8871f3d526dc0aa65b23bd81016de42e564","engineRevision":null,"indexDigest":"sha256:aa0af98899e2600df118d1f73b19c7f5373ea84f7e39094dc4bccf21ab65197b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:497bf85084958adea2c87c01d3bca4c0cf7128dbe5a99825d7be205365a3f2fa"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:gnome-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2995593223,"desktop":"gnome","digest":"sha256:235a987f639a1cd73d8d0944d8cd52e18729e32ef2a799cf89ff5f832c555df6","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:gnome-nvidia","repository":"ghcr.io/tuna-os/albacore","tag":"gnome-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"albacore:gnome:linux/amd64","isoDigest":"sha256:908220ccbbfba16476295fbc1b84adc2b095ed3c32514469953a8a59a322523c","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43670624774,"sha":"ead4c817dde6c7bdd2f2efae7ca1f32bef168978","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-15T04:38:54Z","reason":null,"receiptDigest":"sha256:a209a7af9028514c7163da046c37143c7f50ff7fbe3bb486036f7c9a800597e0","receiptImageDigest":"sha256:78f440ed6ac6646e2c9f957f1b808f642f18a4d3fdf3b48a74597c607c32585b","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6cdf0989ff730394862dfa5d7754efb58f51466fb75adabadc9d344c5b342e36","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:913e015edc7c1b62c62abfae0cdeaa9bc8dcf014ccc3ea63616e39e37fffdf86","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:235a987f639a1cd73d8d0944d8cd52e18729e32ef2a799cf89ff5f832c555df6","liveOverlayDigest":"sha256:22ad2261d19ed3da643ca2f6f8e1448a50126de834e99d5be0ec40d098060ed7","platformManifestDigest":"sha256:235a987f639a1cd73d8d0944d8cd52e18729e32ef2a799cf89ff5f832c555df6"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:gnome-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2376577188,"desktop":"gnome","digest":"sha256:80ba4f0a215b1e1ae9e7dcac1f7dfe7a0062cd02e771d2bd131c5e3a85633810","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:gnome","repository":"ghcr.io/tuna-os/albacore","tag":"gnome"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:908220ccbbfba16476295fbc1b84adc2b095ed3c32514469953a8a59a322523c","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43670624774,"sha":"ead4c817dde6c7bdd2f2efae7ca1f32bef168978","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-15T04:38:54Z","reason":null,"receiptDigest":"sha256:a209a7af9028514c7163da046c37143c7f50ff7fbe3bb486036f7c9a800597e0","receiptImageDigest":"sha256:78f440ed6ac6646e2c9f957f1b808f642f18a4d3fdf3b48a74597c607c32585b","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f1aee71cefa0d8f6f12ae000ec9539f0bacaabb9f1eaf462a6e4cf0afc0f8e5f","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:e138e22fa4c36662fea3fa0faa0bb20de9adfb962f85eaeec73ddf2e8db2191f","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:78f440ed6ac6646e2c9f957f1b808f642f18a4d3fdf3b48a74597c607c32585b","liveOverlayDigest":"sha256:cc0c93a606729617215a6bc5e8326ae30c93bdeb7c3df7b7a2e86d5eaa8fb5a9","platformManifestDigest":"sha256:78f440ed6ac6646e2c9f957f1b808f642f18a4d3fdf3b48a74597c607c32585b"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2372685652,"desktop":"gnome","digest":"sha256:d835203d7163cda119da7b3c00891e01eb6015005a359099f38034cfaa462fba","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:gnome","repository":"ghcr.io/tuna-os/albacore","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:54c14f9be8c9c352074dc8c4d8f3d6faed5094d3b316ecef160c9f5be642a0c8","engineRevision":null,"indexDigest":"sha256:01689372b67b48d8c95e9c1020834229a1f2539fc39c07e7733c562fbefddb95","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:d835203d7163cda119da7b3c00891e01eb6015005a359099f38034cfaa462fba"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:gnome:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3029485597,"desktop":"kde","digest":"sha256:afdbb84291e391a6d8b62a3df46335d8fdcc64fd8919e95b0c536ba2fd9301a3","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:kde-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"kde-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:18c45533b279fd68c513d2018d9517b62752eea7f6c70769f6868f1569b517c0","engineRevision":null,"indexDigest":"sha256:dead55dce5a7de501101584150b2a02aef2f681002f48079f18b6d72660c3a13","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:afdbb84291e391a6d8b62a3df46335d8fdcc64fd8919e95b0c536ba2fd9301a3"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:kde-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2297757779,"desktop":"kde","digest":"sha256:fb5440d2e7cde4fdef1bdb6a97b4cd4ae588c692bd28b326d2b9aeafa0cb752e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:kde-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"kde-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:7e5576e98c26240249c88be42634a65504a715e4be029b9192ee8f8d9d3e9932","engineRevision":null,"indexDigest":"sha256:dead55dce5a7de501101584150b2a02aef2f681002f48079f18b6d72660c3a13","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:fb5440d2e7cde4fdef1bdb6a97b4cd4ae588c692bd28b326d2b9aeafa0cb752e"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"kde-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:kde-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2901292140,"desktop":"kde","digest":"sha256:cebbcf3b11d06283592a0fb40be3cf9e8041da13c43135922d11eeb027e1efbe","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:kde-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"kde-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:dbb05c19b1e75f8ab914599c153af4c33090f6661f49eab463240213dd4bd0e3","engineRevision":null,"indexDigest":"sha256:dead55dce5a7de501101584150b2a02aef2f681002f48079f18b6d72660c3a13","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:cebbcf3b11d06283592a0fb40be3cf9e8041da13c43135922d11eeb027e1efbe"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"albacore"},"targetKey":"albacore:kde-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3653683650,"desktop":"kde","digest":"sha256:a6a408dc94848e82e8229fbc1a262e86f1be728b95408d38ca225c0ed381436b","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:kde-nvidia","repository":"ghcr.io/tuna-os/albacore","tag":"kde-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"albacore:kde:linux/amd64","isoDigest":"sha256:22a7439a9a160ba427891a9296357068b3e53e409f9e5e9025f3d20baa2d8682","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43818923838,"sha":"f717d34deeb325d2c850ba7db1d0ee526acfde4c","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T09:23:56Z","reason":null,"receiptDigest":"sha256:47708befd4adf6fc0b92522dbf4f8fe05b0cc206a75368533f77ed0a0ee204ec","receiptImageDigest":"sha256:0bb18acbd4bbf5c40a25581331b0c681ea0ca00569dd826ec72d8a9975ee6038","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c6aaa1b4eb9062289ed2464af4970f3ecf610a2149f5c5ffa3195dd992cf298e","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:69b7141c91fb5c788a6f2217653d89bc36a4913c81d41a4337bb239a7090a955","installerRevision":"sha256:4c76e9ca635c52693ee432fffb17573fe05dd5bf7f136761c2749b6a57788a16","liveOverlayBaseDigest":"sha256:a6a408dc94848e82e8229fbc1a262e86f1be728b95408d38ca225c0ed381436b","liveOverlayDigest":"sha256:c2aed544ca26c86ac7c4b2ec3eea3fd144d2584e5b2a59f1ee4af1e4235d2569","platformManifestDigest":"sha256:a6a408dc94848e82e8229fbc1a262e86f1be728b95408d38ca225c0ed381436b"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:kde-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3035883068,"desktop":"kde","digest":"sha256:2a28d5784939f56bef967b894fd0fae4e17b31442c548d6237e0f33d8444464d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:kde","repository":"ghcr.io/tuna-os/albacore","tag":"kde"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:22a7439a9a160ba427891a9296357068b3e53e409f9e5e9025f3d20baa2d8682","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43818923838,"sha":"f717d34deeb325d2c850ba7db1d0ee526acfde4c","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T09:23:56Z","reason":null,"receiptDigest":"sha256:47708befd4adf6fc0b92522dbf4f8fe05b0cc206a75368533f77ed0a0ee204ec","receiptImageDigest":"sha256:0bb18acbd4bbf5c40a25581331b0c681ea0ca00569dd826ec72d8a9975ee6038","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c6b1a0bb49837068e6e72622f33cc52898cef26e601f81810ad60dc22537160e","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:f97600885e4e26133f866841927d6f25a5f5a17917c192cf7deb9b82858fca7d","installerRevision":"sha256:4c76e9ca635c52693ee432fffb17573fe05dd5bf7f136761c2749b6a57788a16","liveOverlayBaseDigest":"sha256:0bb18acbd4bbf5c40a25581331b0c681ea0ca00569dd826ec72d8a9975ee6038","liveOverlayDigest":"sha256:bc3e70c5f49d54d79f6fcc9d8b0c6ceeab74595a0c3bd20cb81856292584813a","platformManifestDigest":"sha256:0bb18acbd4bbf5c40a25581331b0c681ea0ca00569dd826ec72d8a9975ee6038"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2370953235,"desktop":"kde","digest":"sha256:fda1934295b6a7a88146306ee58f3610b282409a684e845a53043ae9eef39861","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:kde","repository":"ghcr.io/tuna-os/albacore","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c78211e7a18d7afd0bb1822d23163eafafc2527d82e3f15a8981e25b1bf48255","engineRevision":null,"indexDigest":"sha256:b376d88887cead78a5f354c43a5cf46d7e029907f5bd2a7612b7dceb539cc79e","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:fda1934295b6a7a88146306ee58f3610b282409a684e845a53043ae9eef39861"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:kde:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2909376490,"desktop":"kde","digest":"sha256:231732555c1f457549c025d33ab7d90f7853fb052b07f7e67d704830cb45ee83","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:kde","repository":"ghcr.io/tuna-os/albacore","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f58ca69f4c1f196afafbf91e7f324dbf00dfa7e61a1713970b54d53ba0f1e1b1","engineRevision":null,"indexDigest":"sha256:b376d88887cead78a5f354c43a5cf46d7e029907f5bd2a7612b7dceb539cc79e","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:231732555c1f457549c025d33ab7d90f7853fb052b07f7e67d704830cb45ee83"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde","hardwareScope":"generic","platform":"linux/arm64","variant":"albacore"},"targetKey":"albacore:kde:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1768177229,"desktop":"niri","digest":"sha256:9216340b3b120eb876e54277303ed17cb53a033d9c5f381224af5d8a205a27e1","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:niri-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"niri-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:390270907cc7e1bb7823b587428d1648a885addfb0bbd8e61eadb721872408b8","engineRevision":null,"indexDigest":"sha256:fd220b1df01a81be2456ef7b00c47353e85619b7824fe3c41858bd7129ce51ec","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:9216340b3b120eb876e54277303ed17cb53a033d9c5f381224af5d8a205a27e1"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:niri-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1776836022,"desktop":"niri","digest":"sha256:206150a83d7dc6eb7e10bd8db7a4f4969ad2a7576df1ab0438d7e70c65be42e9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:niri-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"niri-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2a9b76a74bd26bcdfbe898a495997d546a5290854069ddfcbd4edc8b24c5b499","engineRevision":null,"indexDigest":"sha256:fd220b1df01a81be2456ef7b00c47353e85619b7824fe3c41858bd7129ce51ec","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:206150a83d7dc6eb7e10bd8db7a4f4969ad2a7576df1ab0438d7e70c65be42e9"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"niri-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:niri-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1657692574,"desktop":"niri","digest":"sha256:d9518fd0df29a52b38fbfd45f9162fdbc341e64fb85a3774e5fe11c323e107d5","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:niri-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"niri-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:96f1351fcbf91cf4a251b41db5545d73a683e0b767cc4bcba871610924ce496c","engineRevision":null,"indexDigest":"sha256:fd220b1df01a81be2456ef7b00c47353e85619b7824fe3c41858bd7129ce51ec","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:d9518fd0df29a52b38fbfd45f9162fdbc341e64fb85a3774e5fe11c323e107d5"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"niri-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"albacore"},"targetKey":"albacore:niri-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2393058001,"desktop":"niri","digest":"sha256:47b8869124bb7289bb27482ed1f65152fa4a42a4beaf6633470d590afbef831e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:niri-nvidia","repository":"ghcr.io/tuna-os/albacore","tag":"niri-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:0aad716a4ccb8094752deeb657b169ad1e9ca7aa448c70d9fa059dcc8823dfac","engineRevision":null,"indexDigest":"sha256:5a00594e436487f56f50a5b4ec12e56303db33068418aeb04b83189d0a7a853e","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:47b8869124bb7289bb27482ed1f65152fa4a42a4beaf6633470d590afbef831e"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:niri-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1841827789,"desktop":"niri","digest":"sha256:f8f5985eadf868b4c4c1ff88ab52785b8366927d7564b146c4e5ea4a2756b55a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:niri","repository":"ghcr.io/tuna-os/albacore","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:fcfabecac12159e0e6b983c9359900bb3525a4cf7e886c84c7884a2854d9c357","engineRevision":null,"indexDigest":"sha256:6abdd5694bec0087c7db58568725f42bdb96b46419e31f81799d725cd0605be3","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:f8f5985eadf868b4c4c1ff88ab52785b8366927d7564b146c4e5ea4a2756b55a"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:niri:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1850555701,"desktop":"niri","digest":"sha256:ab8b019aaaa47c764c92480f6fa35b05d0d7ca69718448d51179e107a2d73610","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:niri","repository":"ghcr.io/tuna-os/albacore","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:3ce45cb8ee3c315761df09a7c125310b077f1f9d87ed6a31a83c4e1b9c5b1475","engineRevision":null,"indexDigest":"sha256:6abdd5694bec0087c7db58568725f42bdb96b46419e31f81799d725cd0605be3","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:ab8b019aaaa47c764c92480f6fa35b05d0d7ca69718448d51179e107a2d73610"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"niri","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:niri:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1731955003,"desktop":"niri","digest":"sha256:e1ba81a36e91155eed5f121aa23102e5d5acd006925bac89dd54a1808d57fc73","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:niri","repository":"ghcr.io/tuna-os/albacore","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:32eed5079dfe4e7d5a66bb6ed0c59b0d5fe2d1863b0b8d37d4640e729fd8561b","engineRevision":null,"indexDigest":"sha256:6abdd5694bec0087c7db58568725f42bdb96b46419e31f81799d725cd0605be3","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:e1ba81a36e91155eed5f121aa23102e5d5acd006925bac89dd54a1808d57fc73"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"niri","hardwareScope":"generic","platform":"linux/arm64","variant":"albacore"},"targetKey":"albacore:niri:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1778635865,"desktop":"tuna","digest":"sha256:676b32d2ca2f8ce60469bf4acbedb211536fcf2e49aa998405cdf23011a6d5c2","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:tuna","repository":"ghcr.io/tuna-os/albacore","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:e3e3dbcdc05fdcca41c186541258dc82a6fb5c4eaf09f3d2f9e55ba7aea2a676","engineRevision":null,"indexDigest":"sha256:326e9490185eb4aee921bac2b788d75078480ebb5fd7ced3321ddd37f87a7a89","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:676b32d2ca2f8ce60469bf4acbedb211536fcf2e49aa998405cdf23011a6d5c2"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1564492231,"desktop":"xfce","digest":"sha256:6935742d944d80f3d23029e2ec50d530071712a598862a0e6e9b9d28fb1a7c64","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:xfce-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"xfce-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:21beccbf0f080e63fc73ba9dc2b645158a90bfbf87ef3805953e007fabf30ff0","engineRevision":null,"indexDigest":"sha256:9990e68bb41a1bbed8a89c84cad875a75c832e57ddee7dbd8bb58660fc4c8629","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:6935742d944d80f3d23029e2ec50d530071712a598862a0e6e9b9d28fb1a7c64"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:xfce-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1565344676,"desktop":"xfce","digest":"sha256:5f1dc6e20f2adccef65614bc7808cf064a9c5fbef2d6d3614192f18bb888215f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:xfce-hwe","repository":"ghcr.io/tuna-os/albacore","tag":"xfce-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6f98a6d91961942142fbfba08a495e3d54b1fe6d3d8ec9f7ec7a0a70aad47831","engineRevision":null,"indexDigest":"sha256:9990e68bb41a1bbed8a89c84cad875a75c832e57ddee7dbd8bb58660fc4c8629","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:5f1dc6e20f2adccef65614bc7808cf064a9c5fbef2d6d3614192f18bb888215f"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"xfce-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:xfce-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2190068691,"desktop":"xfce","digest":"sha256:3e1a6edbd4b3d1a78da65627c1a1aae894ec1c601faf73e9633c6f61a043ad83","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:xfce-nvidia","repository":"ghcr.io/tuna-os/albacore","tag":"xfce-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"albacore:xfce:linux/amd64","isoDigest":"sha256:6aafcef679f0d4e158d1f407d9cf5ba41f1a40aaf828388f347feaf618033199","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44803804116,"sha":"5823657f78d515f3ae5525c4a2b81ad42af9f78b","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-20T22:20:19Z","reason":null,"receiptDigest":"sha256:b21b080b0ea6ef07c63936f1724ea998d68eb34e8393b5e5d6469175b9ec28e0","receiptImageDigest":"sha256:7897c55383f514fd352590d6aab0d940f8ecd83970950e16d0ff8b63e6336727","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:0b1fe0c22b246503d14d24d3b4182437c77943188b82c82a626fa37044fa0602","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":"sha256:f8ad9dfa93e98e6bc3e81b2db7cb0bbea8d408daf606f6c1ccdd227ddbaa408f","installerRevision":"sha256:1333f2fb7c44f20be82cee46cbc23b0eebc19a8be7e3f31f7e8739036ff772a3","liveOverlayBaseDigest":"sha256:3e1a6edbd4b3d1a78da65627c1a1aae894ec1c601faf73e9633c6f61a043ad83","liveOverlayDigest":"sha256:01fb09fb52743a0cfd643bb71fd2af0aa72275221d837aac0f6733ffea997c87","platformManifestDigest":"sha256:3e1a6edbd4b3d1a78da65627c1a1aae894ec1c601faf73e9633c6f61a043ad83"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:xfce-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1636473269,"desktop":"xfce","digest":"sha256:2cdd3727d56848b36cfa3671668d5f3757ebc20041c7e32827f77c98f9b1a3d7","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:xfce","repository":"ghcr.io/tuna-os/albacore","tag":"xfce"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:6aafcef679f0d4e158d1f407d9cf5ba41f1a40aaf828388f347feaf618033199","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44803804116,"sha":"5823657f78d515f3ae5525c4a2b81ad42af9f78b","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-20T22:20:19Z","reason":null,"receiptDigest":"sha256:b21b080b0ea6ef07c63936f1724ea998d68eb34e8393b5e5d6469175b9ec28e0","receiptImageDigest":"sha256:7897c55383f514fd352590d6aab0d940f8ecd83970950e16d0ff8b63e6336727","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:55b1532eba01fbd1cc0f3f542a3262cd1d302d337f4b89bdc035f6ab1ee715af","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":"sha256:3cb7b0ddd17c86fe455afc547b68419c9a3c42a398eb3d493cca2c8c0e0fcbbd","installerRevision":"sha256:1333f2fb7c44f20be82cee46cbc23b0eebc19a8be7e3f31f7e8739036ff772a3","liveOverlayBaseDigest":"sha256:7897c55383f514fd352590d6aab0d940f8ecd83970950e16d0ff8b63e6336727","liveOverlayDigest":"sha256:65f7a810dfdb68a2ddb1a778dde82b09b2ed3cb226bf91ae8c4e7336a2b0102d","platformManifestDigest":"sha256:7897c55383f514fd352590d6aab0d940f8ecd83970950e16d0ff8b63e6336727"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"albacore"},"targetKey":"albacore:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1637562239,"desktop":"xfce","digest":"sha256:50a38534cd5dcdaa40b3c87b43ac00c7a38d138adb5c749886237470c53881ac","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/albacore:xfce","repository":"ghcr.io/tuna-os/albacore","tag":"xfce"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:88584960dd30839c34b1cafab66d7f0692c65f23d8bfbf0655163169514e9627","engineRevision":null,"indexDigest":"sha256:8ab39614ce647b45a83649cd08ca68f7823e2802bf3da56033333f120bc09dfa","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:50a38534cd5dcdaa40b3c87b43ac00c7a38d138adb5c749886237470c53881ac"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"albacore"},"targetKey":"albacore:xfce:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1982054612,"desktop":"","digest":"sha256:77c75e6c105af503307c0c572244037e7457991fa318ceb41185853973c9aff3","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base-hwe-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"base-hwe-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:89a5ed7f12fc68c04e4abbff0a14ffd5f4d6f81af6f1ae9de11a7a2895896446","engineRevision":null,"indexDigest":"sha256:cd2e1e4bdb9931a3c1b5ec780e0b9a46caae035d3b1d3e04c41a4535a748359d","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:77c75e6c105af503307c0c572244037e7457991fa318ceb41185853973c9aff3"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:base-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1866026670,"desktop":"","digest":"sha256:509aca1dc89f9b1db87796ed8ed5b55e110142cbcea4dcfa71b7d60e6ae18561","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base-hwe-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"base-hwe-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:50b7dda8415b68464e370a8e18a3650309e41d766353edb5cd413530723bd2e3","engineRevision":null,"indexDigest":"sha256:cd2e1e4bdb9931a3c1b5ec780e0b9a46caae035d3b1d3e04c41a4535a748359d","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:509aca1dc89f9b1db87796ed8ed5b55e110142cbcea4dcfa71b7d60e6ae18561"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:base-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2610443400,"desktop":"","digest":"sha256:69ad59c8fd33fa0eb408d88f9f5d6235187b3c61d16046b843e7d82fba595ca9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base-nvidia-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"base-nvidia-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:7bb671496fbc1258c9e538e748061a23eedb509da555bcca48b6b36e2bd6860c","engineRevision":null,"indexDigest":"sha256:c197706be51f5655ddc9e03947cc4581639b82f6fa342ece232852dbf70a6137","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:69ad59c8fd33fa0eb408d88f9f5d6235187b3c61d16046b843e7d82fba595ca9"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:base-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1942180335,"desktop":"","digest":"sha256:789f5c2babbcfb91edbb41c68b05a587351d0e3122f95ea9616ea0dfa6f1cabe","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"base-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:653289fa62ebfd0d90a5850b4c914605fa57ab521c6a787cc7499d535ff1db11","engineRevision":null,"indexDigest":"sha256:11fd4f1e7978cef46c6ab37671d9a27cd79ae0bee3b2dd7f2785a131e237ab57","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:789f5c2babbcfb91edbb41c68b05a587351d0e3122f95ea9616ea0dfa6f1cabe"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1828882448,"desktop":"","digest":"sha256:bed004d03de021c8d4d0de018b996fa5b45f53af7f5e5bbb9474399d55eb2d48","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"base-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:6c20b9ed0117b97bd55e5097b6fa905376dadf155d84a68ecf2eeda1a80b46de","engineRevision":null,"indexDigest":"sha256:11fd4f1e7978cef46c6ab37671d9a27cd79ae0bee3b2dd7f2785a131e237ab57","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:bed004d03de021c8d4d0de018b996fa5b45f53af7f5e5bbb9474399d55eb2d48"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3377520106,"desktop":"cosmic","digest":"sha256:ba74f60afae356890a284fcc632b91bb7a44732cb9043be9758ac26c4310ac0e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:cosmic-nvidia-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"cosmic-nvidia-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"inherited-live-overlay-stale","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:143e8d591111eddfa2d0c83e22c2fc8fa99f2a0a720b8506c0d924622e222dbe","engineRevision":null,"indexDigest":"sha256:69b3c4a5e1a716a3a23c873cc2cc516034b5632ac82ce4c3f72bfa6d7aa1df35","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:ba74f60afae356890a284fcc632b91bb7a44732cb9043be9758ac26c4310ac0e"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:cosmic-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2749927673,"desktop":"cosmic","digest":"sha256:da9af050032e0122dab24a3da677b4ab025a8a198d320276302f7a4b51001f36","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:cosmic-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"cosmic-rawhide"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:0e190bac2b9da8f640eef4b3df7a7baa021bf6873a2d307bd2f13937a6b2b23d","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43615891793,"sha":"540e99e4bb93c82ae2499cd3b22d33409981d5fd","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T18:31:17Z","reason":null,"receiptDigest":"sha256:fe24db882a1471a2b5712900a4d947b83957a0c071c59123f2863c8cb2cafb8a","receiptImageDigest":"sha256:c42ee0cf89ed043f1a3848ddc6edb0320afd9585e40f618900c209f672a8083b","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:ea713cd9435494054db53203d4813ec8016c079624491d1159836a19add9de50","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:9883f92a7a8d9ceee03698274473af629b1e0dc105ce54a2fbef3b5a73a7ee36","installerRevision":"sha256:4170e55bcf2ae01ec21ffd2c17a52228e4ffc779f6a4802a498fb3c78a06aa99","liveOverlayBaseDigest":"sha256:c42ee0cf89ed043f1a3848ddc6edb0320afd9585e40f618900c209f672a8083b","liveOverlayDigest":"sha256:0890e6d0fba7e7aac0fecf3120e302ab744ca8e1284664908e6c10f6d728d75e","platformManifestDigest":"sha256:c42ee0cf89ed043f1a3848ddc6edb0320afd9585e40f618900c209f672a8083b"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2613775398,"desktop":"cosmic","digest":"sha256:f1e44f8ce45f69971fd61839c8f22d7152c9560b4e828b4d3d8754c15fc0723e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:cosmic-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"cosmic-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:4cfaa1d43f933d80e9a518963f9150c19799c34c835cb99e6feedb2d46b71723","engineRevision":null,"indexDigest":"sha256:d441f5328abb2857501f5a5839675359448b9d712dbf16cb8abbd7b072a5baa1","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:f1e44f8ce45f69971fd61839c8f22d7152c9560b4e828b4d3d8754c15fc0723e"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"cosmic","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:cosmic:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2691093676,"desktop":"gnome","digest":"sha256:11cf17dd44502303b6ca94dee8d98ee048e253240c594d0eb1518b74cd7a9315","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-hwe-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-hwe-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6ad2a53f02dc6ba683beaa60caf05ff83ae0cda4ae31fae4709654b564fdf7f7","engineRevision":null,"indexDigest":"sha256:33fadf2b66885810db0f066cdd382a5700b1981d854d01455164fb118ab9ab65","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:11cf17dd44502303b6ca94dee8d98ee048e253240c594d0eb1518b74cd7a9315"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:gnome-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2561786147,"desktop":"gnome","digest":"sha256:cc26080ff5c08fbd98e8868357ef866f9f6d23420839d4ec6c1c6a50122de1f6","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-hwe-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-hwe-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:965b6ab3162b9ab76cac5fef3520b77337af14b637c1b1649d3a8f71ccf1a598","engineRevision":null,"indexDigest":"sha256:33fadf2b66885810db0f066cdd382a5700b1981d854d01455164fb118ab9ab65","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:cc26080ff5c08fbd98e8868357ef866f9f6d23420839d4ec6c1c6a50122de1f6"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:gnome-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3320366212,"desktop":"gnome","digest":"sha256:9d50520b63df0cabcf26792cfe353255c90da56af4c8860ea3725fe08bf31247","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-nvidia-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-nvidia-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"inherited-live-overlay-stale","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:260ebc622be06677e23837a577fbabb51e413321a9b5bd372df367ab8827023e","engineRevision":null,"indexDigest":"sha256:879854cbcd62e9a4f015f5056ec16cab448ebb0f291885bf4a539145f6edc197","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:9d50520b63df0cabcf26792cfe353255c90da56af4c8860ea3725fe08bf31247"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:gnome-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2691085818,"desktop":"gnome","digest":"sha256:de3bc8d378d0c8d442ad964ad7a2b609bb58a67f2148b57f60fa07f0af3237ce","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-rawhide"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:6f47af6c4f9b44216897505ea646e6526b4852c2499c408467438a444af3be58","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43584675354,"sha":"45ed4096c85058c31b209c5e454a3fb2961b49fe","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T11:48:51Z","reason":null,"receiptDigest":"sha256:888c426bba0656175af39b65062a248d6390fd29d56af18936e1359ec9497508","receiptImageDigest":"sha256:7acb965e3f090275692e96255a5ba9d2f180840879cfc484a2c8a149f6a20eac","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:fdd19167f3c54f54db509a9711fba31b4986a4578077fc7c27ab432bf0b9ff45","engineRevision":"sha256:c8009911f5b2e75ec33a40811dc047bf9545b91a604356f2b85631e1c323da9d","indexDigest":"sha256:9d0ac62c72b497eab5b42abf3fa26b663e3cef7076e7c3324927ce6957d30a89","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:7acb965e3f090275692e96255a5ba9d2f180840879cfc484a2c8a149f6a20eac","liveOverlayDigest":"sha256:b065a066dabb8790602a9ee70e7c7fd99b311354e7f6592c7a13b0de630479d2","platformManifestDigest":"sha256:7acb965e3f090275692e96255a5ba9d2f180840879cfc484a2c8a149f6a20eac"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2562034562,"desktop":"gnome","digest":"sha256:1e84a60ffe1b5fcded169646c1b20fd599585cff65466a26a54f2d06330ce738","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:66ab6a1fc1430e412004bbcf756a0134801be9c687e148350fde0d674f506401","engineRevision":null,"indexDigest":"sha256:db857080018a63a82a8cde6d055f5ef762e9681c34abbcd3871b53cb23ccc86b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:1e84a60ffe1b5fcded169646c1b20fd599585cff65466a26a54f2d06330ce738"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:gnome:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3977945804,"desktop":"kde","digest":"sha256:6e697fd0f49ce985f2be81cd3ce814971b10fac5d540dedb03a80b5e65dd2c6d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:kde-nvidia-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"kde-nvidia-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"inherited-live-overlay-stale","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6eabafb1e499b50d04dc971a8bb02b44d3ee1d4977be1727e77903534209c633","engineRevision":null,"indexDigest":"sha256:8621f809aca2b0ef951f6a6fa6a5edd507db023e811f5898dc27579a2c468c15","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:6e697fd0f49ce985f2be81cd3ce814971b10fac5d540dedb03a80b5e65dd2c6d"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:kde-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3348957653,"desktop":"kde","digest":"sha256:a23cd854673965730d1314c67546f9d0f2d89d56ef192598329a0484d86e8ed8","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:kde-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"kde-rawhide"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:41ddc28a2439db61c81dcd8f9a3738e2059eb7881c19ea2ff70f4efe8f3a50c8","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44472504555,"sha":"9c623610f9198a1112d7d2f5ba48ad09cb1ee208","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-19T10:32:08Z","reason":null,"receiptDigest":"sha256:cb35301faabfb832a799564c1b43e8fc23917346e24f657e1c23a36c2ab63ae7","receiptImageDigest":"sha256:7989b0b933b632333751b6128c1bc0430d48dae9ae99cfee498102507a4c1065","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:d03991f9d93b320b4b5451c78cafacff22b53780b04508c8d5d11b8d355f914a","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":"sha256:30406822c83a85070b50a9e5af2b0abb06c6b43286a5569ad4073886482efd0d","installerRevision":"sha256:ac048f1a004e04b6f97db92853cd2fe52c5c6bbe07644bba8624449484cfd5e4","liveOverlayBaseDigest":"sha256:7989b0b933b632333751b6128c1bc0430d48dae9ae99cfee498102507a4c1065","liveOverlayDigest":"sha256:e3c2fc14e646014674fbaceffceefc28efbb4d27a7617a54a1cc9a388ab279bc","platformManifestDigest":"sha256:7989b0b933b632333751b6128c1bc0430d48dae9ae99cfee498102507a4c1065"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3194133352,"desktop":"kde","digest":"sha256:b3b7e2bc98a2c84442f2f27c062c7907ce44c9282a668f6730e8a959516102b3","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:kde-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"kde-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2dbf02f26beb5649af0916d941a5959ba9dc08903f282712f6dfcb6ff4847058","engineRevision":null,"indexDigest":"sha256:54e3c80133bd4a826d8233f04af602ec14e26c3488fc51e18e7d0ac2add1d033","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:b3b7e2bc98a2c84442f2f27c062c7907ce44c9282a668f6730e8a959516102b3"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:kde:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2922760237,"desktop":"niri","digest":"sha256:2c8c2e2fce28c29789d1ae18a23692b77b3bf6b7078567606bfa92c29458da59","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:niri-nvidia-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"niri-nvidia-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:ba2aa2a94e69429ea52594712bd39c94fac1cf9f542b4ad5bb09a116c7d74dbe","engineRevision":null,"indexDigest":"sha256:17da948dd1de6de8e8ceac5ba0c562d7e3e26c2bfaae6489c8936e58eb8b0382","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:2c8c2e2fce28c29789d1ae18a23692b77b3bf6b7078567606bfa92c29458da59"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:niri-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2294766984,"desktop":"niri","digest":"sha256:95a18d522982ab9c69da6086f96d44c8022e0237c4488f41ab7ccff951ae112c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:niri-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"niri-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f48e079ceee81c0e07ae2248c4feef4864ad736b9a18640ec04e774aabd5cf6a","engineRevision":null,"indexDigest":"sha256:b7ee3a1575a0ffb37eed3ed24b6c21f91886c2c6ad95f8cbdb5935a329424657","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:95a18d522982ab9c69da6086f96d44c8022e0237c4488f41ab7ccff951ae112c"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:niri:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2169501174,"desktop":"niri","digest":"sha256:bd199c6e9e02f45137e680acb2a686c5d955a82cd676489e33f12db82e587408","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:niri-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"niri-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:669e6da1b19bb0685093d91a23a5c3f670a271e5bf5e37b40400e194ea6d60cf","engineRevision":null,"indexDigest":"sha256:b7ee3a1575a0ffb37eed3ed24b6c21f91886c2c6ad95f8cbdb5935a329424657","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:bd199c6e9e02f45137e680acb2a686c5d955a82cd676489e33f12db82e587408"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"niri","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:niri:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2375377209,"desktop":"tuna","digest":"sha256:5df2f406ac172b5da012d5bfdbf20aac6369c00a28e2a19ce930a4b4cf6b26b5","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:tuna-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"tuna-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:a11992491774ee46a276cabc3761f2ad0090e5121ec801c6db7769949ca98d23","engineRevision":null,"indexDigest":"sha256:754bc191b7f20aa0afff3bdf1e2ba3ae7083931d438a3732f3188e40e7e18cb0","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:5df2f406ac172b5da012d5bfdbf20aac6369c00a28e2a19ce930a4b4cf6b26b5"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3245418768,"desktop":"xfce","digest":"sha256:bffc04b4f71a3058f6191bd19998137010b5e5d3192226e7ac92be3842db4caa","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:xfce-nvidia-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"xfce-nvidia-rawhide"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"bonito-rawhide:xfce:linux/amd64","isoDigest":"sha256:8e0b5ef97498c6a3e7818fb2afcd4a7e6cafcb56d279169956925367f708ae2b","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43615846704,"sha":"540e99e4bb93c82ae2499cd3b22d33409981d5fd","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T18:45:18Z","reason":null,"receiptDigest":"sha256:d33a4598b4fcbba0536616ea2be0e54bc341650800236f0f100df1bd3eee00f4","receiptImageDigest":"sha256:680b5c4df95c13c91e4b02f0575478aa48fefa8ddd7ece9ac6294f03fa07474d","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:54f98bcff987171f6ed34dd993e6ba2d12d0861b2537f25a452a9e63531cf4ad","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:296a019a7401a84983f5447171519e676be4245787ffb2290487cc2199c04df9","installerRevision":"sha256:e9739fcdb39fb32d1ff34c5399391a5613e05e12ee357fdecb802a4349a61b63","liveOverlayBaseDigest":"sha256:bffc04b4f71a3058f6191bd19998137010b5e5d3192226e7ac92be3842db4caa","liveOverlayDigest":"sha256:d51dd98e9e52b8cfc7334022914b245d0cc8fca6ad9dcc5764b254292fcb2f99","platformManifestDigest":"sha256:bffc04b4f71a3058f6191bd19998137010b5e5d3192226e7ac92be3842db4caa"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:xfce-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2613048437,"desktop":"xfce","digest":"sha256:23702df4689027d73f75a9f98550d7a90bf5f70546de1f19fa45cba9b7c122b6","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:xfce-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"xfce-rawhide"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:8e0b5ef97498c6a3e7818fb2afcd4a7e6cafcb56d279169956925367f708ae2b","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43615846704,"sha":"540e99e4bb93c82ae2499cd3b22d33409981d5fd","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T18:45:18Z","reason":null,"receiptDigest":"sha256:d33a4598b4fcbba0536616ea2be0e54bc341650800236f0f100df1bd3eee00f4","receiptImageDigest":"sha256:680b5c4df95c13c91e4b02f0575478aa48fefa8ddd7ece9ac6294f03fa07474d","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:782c9d821b6123ee2cd3919b8ace6f5e8501946fb963fe5fad7792f23b8eeddd","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:1afe66955edef056743d6648d687055874443e524ee12418ebe2d158abebfb72","installerRevision":"sha256:e9739fcdb39fb32d1ff34c5399391a5613e05e12ee357fdecb802a4349a61b63","liveOverlayBaseDigest":"sha256:680b5c4df95c13c91e4b02f0575478aa48fefa8ddd7ece9ac6294f03fa07474d","liveOverlayDigest":"sha256:99d315a1cb11002618ea6ada3c4787f18a65faa95e85307c6b2300ac27a7f47f","platformManifestDigest":"sha256:680b5c4df95c13c91e4b02f0575478aa48fefa8ddd7ece9ac6294f03fa07474d"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2473394667,"desktop":"xfce","digest":"sha256:1e01c7edd9568e44a265db86d218610e7bc7007c9e19627891c3c06b0152477c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:xfce-rawhide","repository":"ghcr.io/tuna-os/bonito","tag":"xfce-rawhide"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:da6c0c66dd69405ed66e3e4e182496c5a5ad89c725e5648aefb05a292a82626d","engineRevision":null,"indexDigest":"sha256:523840cff815166517f02b2fcf257ac504e862a74f92dceecb9665a08248acf3","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:1e01c7edd9568e44a265db86d218610e7bc7007c9e19627891c3c06b0152477c"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"xfce","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito-rawhide"},"targetKey":"bonito-rawhide:xfce:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2016330532,"desktop":"","digest":"sha256:e329595d38de6ca2fe155e6e17b8087002aa2f9b2789ddceb8e3d6013d51c4c5","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base-hwe","repository":"ghcr.io/tuna-os/bonito","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:7df91e8a4bc513b4dcddbe4f74bdc11dea8c7b1a6efe4e7e020d2d7f4239b9bf","engineRevision":null,"indexDigest":"sha256:ad4b3a9b56339b1c0bc35955ee56532dcf78b5c157f14677fbfd7576ab211dab","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:e329595d38de6ca2fe155e6e17b8087002aa2f9b2789ddceb8e3d6013d51c4c5"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:base-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1904593330,"desktop":"","digest":"sha256:cfaca645be19d36a7a5aabee7bd2c3b661cba9dc3e76d1d2991071f2e8d97c1d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base-hwe","repository":"ghcr.io/tuna-os/bonito","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:a937365596601eac91568065bbf314417737489bb56b6c528aaf2b21ce6cfde2","engineRevision":null,"indexDigest":"sha256:ad4b3a9b56339b1c0bc35955ee56532dcf78b5c157f14677fbfd7576ab211dab","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:cfaca645be19d36a7a5aabee7bd2c3b661cba9dc3e76d1d2991071f2e8d97c1d"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:base-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2621899472,"desktop":"","digest":"sha256:52d6b760aadadca4dd0fed13981dcefeec7a2e8a746b496ebc6f877159f63f22","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base-nvidia","repository":"ghcr.io/tuna-os/bonito","tag":"base-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:746213baab9de0442e26664e5530a27a4b2b24c3fa4624860061508be1d94319","engineRevision":null,"indexDigest":"sha256:6cb0141535c29f21fcd5742e295d2f78cacf02945e1bb626fea03ffc8c8c1ace","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:52d6b760aadadca4dd0fed13981dcefeec7a2e8a746b496ebc6f877159f63f22"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:base-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1888552334,"desktop":"","digest":"sha256:31e5de25db44ba9ba4bb14ff0989f10ac56862ff170325731eca29692248a696","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base","repository":"ghcr.io/tuna-os/bonito","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:1d8f7053ecc2fcbe31534d28b82acfb2c8892ca23ac59e6a379ae6b48dac3425","engineRevision":null,"indexDigest":"sha256:ce2c71ece05c805e4ccdec18c1f96a1a0eed12e4236fd37f970fc691cf14c2aa","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:31e5de25db44ba9ba4bb14ff0989f10ac56862ff170325731eca29692248a696"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1770396367,"desktop":"","digest":"sha256:a348fa01762a99679b6383f43f57638f21435c058d6b4bf3d03bac41b8c14f43","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:base","repository":"ghcr.io/tuna-os/bonito","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:b71a795dca7d2338aa3218185087598d931e8b9808535008f075cdaf4f110ff3","engineRevision":null,"indexDigest":"sha256:ce2c71ece05c805e4ccdec18c1f96a1a0eed12e4236fd37f970fc691cf14c2aa","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:a348fa01762a99679b6383f43f57638f21435c058d6b4bf3d03bac41b8c14f43"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3365418156,"desktop":"cosmic","digest":"sha256:69d5ccd79947f906e552887c2ae11c589ed6f73c639c536e2c917220cfac601f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:cosmic-nvidia","repository":"ghcr.io/tuna-os/bonito","tag":"cosmic-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"inherited-live-overlay-stale","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:5546b478f00b9f2b1285b768d9ba84e511ece29e7a5501e02cf8e15a644e4b7d","engineRevision":null,"indexDigest":"sha256:ef346221fa373e81d7455bc97c2769dc5f48e45693067b011ae06673785269eb","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:69d5ccd79947f906e552887c2ae11c589ed6f73c639c536e2c917220cfac601f"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:cosmic-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2774437797,"desktop":"cosmic","digest":"sha256:defba52a69b0a358219e60966ce07c2168b01b189a6f91630711d5a7c1ff02af","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:cosmic","repository":"ghcr.io/tuna-os/bonito","tag":"cosmic"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:d2bca6783f6c0c835030b3e3a746a99191c98be1122cb3942bd50b528d395d81","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43381903797,"sha":"5bf4984607eff86542b65deb7403dd7bb394c6a3","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-13T09:48:25Z","reason":null,"receiptDigest":"sha256:398562bc90211cddd62b8062566f9f25f93c0e5f1523bbdea8d6d3cf7cd94b44","receiptImageDigest":"sha256:91422157d10c8a8f34e0aaa42c0e0e30d8767bebf58547cee8428ae92b2983db","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:b342485320f69e979bf08a3a01e7f5b03c792be0cd8b88da03cee9cbf79a1b96","engineRevision":"sha256:399389ecea74de0b9fe8495766a6e33a3592675e2106600f90ea44ae023a1bdd","indexDigest":"sha256:a1020566bbf6745f07f47e9d02d5778aa322f9509f57fc531a700ced3d2e9016","installerRevision":"sha256:735ea3881ba71bf42d24fdd495f6e31cc6e9c595e024e1f9565fa11fb9e4c22c","liveOverlayBaseDigest":"sha256:91422157d10c8a8f34e0aaa42c0e0e30d8767bebf58547cee8428ae92b2983db","liveOverlayDigest":"sha256:911d03540f7b68a0d60e6ae3bba4063ffa98ff6e79fea0e1e354f8c0f1c73a2d","platformManifestDigest":"sha256:91422157d10c8a8f34e0aaa42c0e0e30d8767bebf58547cee8428ae92b2983db"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2643995976,"desktop":"cosmic","digest":"sha256:d7df5f4872aebd2369145d27ea3e6a7be8faa205a3743c0ec85c23172149ec03","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:cosmic","repository":"ghcr.io/tuna-os/bonito","tag":"cosmic"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c2ec69f7d40e1a6711f86e2b3e49e87a175f2872c3bbf700645206ea0e8e095e","engineRevision":null,"indexDigest":"sha256:6ab256e343c3776e8350803c069f945cd4cbde39fa9340fdeef74661a7048458","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:d7df5f4872aebd2369145d27ea3e6a7be8faa205a3743c0ec85c23172149ec03"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"cosmic","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:cosmic:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2664870822,"desktop":"gnome","digest":"sha256:1408074a49203396c0e886ed0deb2bfccfe4ab0daf21debf4310842b44725b5f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-asahi","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-asahi"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:5ded760183f3bda113f0d9eee435501ac17a58a235dbb36b7342e793febddc7e","engineRevision":null,"indexDigest":"sha256:929f5f1c3dfeabe39e6e68a7cc247e889b1df5c84f0727e95697e3c02f944cfb","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:1408074a49203396c0e886ed0deb2bfccfe4ab0daf21debf4310842b44725b5f"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome-asahi","hardwareScope":"apple-silicon","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:gnome-asahi:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2717600650,"desktop":"gnome","digest":"sha256:70eb73d8340a9772772df2ddfca59d68e9b157c3ae40d5406748e0035d36436f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-hwe","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-hwe"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:3c4d6c8c1cecb65c966e06b0b3de74f3604526e959c4369d0de3bc67aabafbc7","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43356248300,"sha":"6bd608d7067bf42f7c8f8d0f03b44a434d335ce3","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-13T04:56:46Z","reason":null,"receiptDigest":"sha256:457a32f2779daab469c4257cfe466e521906991c88788c8210c91119d410d919","receiptImageDigest":"sha256:a2d5f1c8a8cc42021b79368eddd7e064629fdf33daed9196d4f88721153835f3","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:4f6538360b484607f00a39925d2de24a0cf2c4a52a4a528ffb175a1ea62f9873","engineRevision":"sha256:399389ecea74de0b9fe8495766a6e33a3592675e2106600f90ea44ae023a1bdd","indexDigest":"sha256:b1403d9643374dbd844e3797240d16eab733c708fcef1c257ac419d579c8cf2b","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:a2d5f1c8a8cc42021b79368eddd7e064629fdf33daed9196d4f88721153835f3","liveOverlayDigest":"sha256:5093ff3e17ef842e817ce526230ffbefd3b558a05d5d2ce81ededa1478aee593","platformManifestDigest":"sha256:a2d5f1c8a8cc42021b79368eddd7e064629fdf33daed9196d4f88721153835f3"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:gnome-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2593856032,"desktop":"gnome","digest":"sha256:085f48f7049d22f244cdd8a5cea31a2c9b3572660ff0898c2909d1d64df5b7e2","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-hwe","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6dc226e8f93f5f1d0bee82a538575c89cd704e3ff2a4e2f951b8f8db0eeb1016","engineRevision":null,"indexDigest":"sha256:38c864f3cb9c86c9f4389914073c8e064cc105e8993c9c4c63429ad186b5244a","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:085f48f7049d22f244cdd8a5cea31a2c9b3572660ff0898c2909d1d64df5b7e2"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:gnome-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3323341982,"desktop":"gnome","digest":"sha256:dfa98ead7c5523162c260e9ad948a97f22fa194fac5517825d6c1c20af98629e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-nvidia","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"inherited-live-overlay-stale","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:a9eedb9b99b63276d4e0c39b8d968d81e0cdd143379cc1ccca0757ce03dd7308","engineRevision":null,"indexDigest":"sha256:3863ae4d7dd663ab601d23b86ac650de0b63cb8150595417a2f631090641be84","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:dfa98ead7c5523162c260e9ad948a97f22fa194fac5517825d6c1c20af98629e"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:gnome-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2732086324,"desktop":"gnome","digest":"sha256:a1b3124b72173be6918069d6cae96aae689453018b19026cdcd913c5adb8729e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-t2","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-t2"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:db41818d20c6450cc6505cde2b0abd582fdc942a6666bd72ba66d5699f79b261","engineRevision":null,"indexDigest":"sha256:02a268c2f897d3abd8d8f22eed6582d73f4feb841559f7a8fd5e5343d2046b14","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:a1b3124b72173be6918069d6cae96aae689453018b19026cdcd913c5adb8729e"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-t2","hardwareScope":"apple-t2","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:gnome-t2:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2643253054,"desktop":"gnome","digest":"sha256:a239f216dd7cf1c475721dd76cd4718806ac1e0b51584c54abc4c7bc66fa0fb9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome-x13s","repository":"ghcr.io/tuna-os/bonito","tag":"gnome-x13s"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:ca8ebb999261b4922274d32ca983f2a7a5afe81d3008a4755ad00a5ca36341f1","engineRevision":null,"indexDigest":"sha256:ea8d0190b49764890d7883bdf70e915c44850f5eee87fd469d725feabe30cf88","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:a239f216dd7cf1c475721dd76cd4718806ac1e0b51584c54abc4c7bc66fa0fb9"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome-x13s","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:gnome-x13s:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2723352788,"desktop":"gnome","digest":"sha256:fe01734aa1b171f9b681c51877e85cef53c33ebf8afbfbd6d87eb3d60c4f79cd","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome","repository":"ghcr.io/tuna-os/bonito","tag":"gnome"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:43cfbb779ef84c05671f3fe855cc0492c5d4c3bccb72cb3835503f0a20b03160","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":42255145643,"sha":"5d689907e09034c0fa492f673dc3a718b3a9a3cc","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-06T18:54:48Z","reason":null,"receiptDigest":"sha256:5cd515187c02a10271a95c1b34a299c7fb60c475fa6162139e6d347c51cb2738","receiptImageDigest":"sha256:037c8821c2afc4bb21dc701ae9c4729b014abfe732573c033be624b46fb2ee05","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f6683333033ea45404d1e0f299550bb9ae91a422673eabefbb37403b54c25a8d","engineRevision":"sha256:ca5a07efa6b4dbb145d15c32a777de34c3d9a984f83f6fe8e236ffe5a9038aad","indexDigest":"sha256:6298fcb3fd7f1ccbfdf3492e32a6cef73dc1dc5f3826d48bf7c99028b1a87e2b","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:037c8821c2afc4bb21dc701ae9c4729b014abfe732573c033be624b46fb2ee05","liveOverlayDigest":"sha256:7df8a3b3082add514a9fc8991182e2958a0805bcfae51f7b1944ab0c82a71fac","platformManifestDigest":"sha256:037c8821c2afc4bb21dc701ae9c4729b014abfe732573c033be624b46fb2ee05"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2600638293,"desktop":"gnome","digest":"sha256:17b67bf6c0c74b825ddb6d14fccacd488569fea645e6b2d77462e7e96a0f94d2","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:gnome","repository":"ghcr.io/tuna-os/bonito","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c5583349e67fcc0b1e35aaa90fae22b3dec840bf5b48598989e9352d9a8c93ef","engineRevision":null,"indexDigest":"sha256:fbacab594d7a9f8c8f68807a43adda7522fea3f4be6e9b313a369add147cf128","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:17b67bf6c0c74b825ddb6d14fccacd488569fea645e6b2d77462e7e96a0f94d2"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:gnome:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3975062323,"desktop":"kde","digest":"sha256:56fdb18ba174d172cfe02a594987074c7b36a899704726962c056e1b452b98e5","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:kde-nvidia","repository":"ghcr.io/tuna-os/bonito","tag":"kde-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"bonito:kde:linux/amd64","isoDigest":"sha256:68e70682b916207119a56ed4cd520a012abcbe6460edc00483991db9af7cdc8a","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44460911329,"sha":"645f27d215a0f1b05955c33bbed665cf97513a4b","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-19T07:23:38Z","reason":null,"receiptDigest":"sha256:705a8f9fa03f5dca7a19ff30c8f03f4a698a7c9d7787a988d06aa913be667116","receiptImageDigest":"sha256:a9d7e738ea4c62313182d9dc37408073cfcadc99bc93a3831edaf512c4d0e659","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:25fc272f44039fc01070dc812ab81ad13daa07f42cafc1115751d7b9fd47d7c3","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":"sha256:7230598cff419486186ac5637f096dd863380bf17c851d9089d3da801e85f4cb","installerRevision":"sha256:ac048f1a004e04b6f97db92853cd2fe52c5c6bbe07644bba8624449484cfd5e4","liveOverlayBaseDigest":"sha256:56fdb18ba174d172cfe02a594987074c7b36a899704726962c056e1b452b98e5","liveOverlayDigest":"sha256:32455c54bd41876aaf80fb8848930aef53de43721b3ffbe6eea67f8824401d44","platformManifestDigest":"sha256:56fdb18ba174d172cfe02a594987074c7b36a899704726962c056e1b452b98e5"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:kde-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3369728017,"desktop":"kde","digest":"sha256:9819488734ea4242bd96800e3701136d1c3a8ebdad42fe74557875fdb5b84349","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:kde","repository":"ghcr.io/tuna-os/bonito","tag":"kde"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:68e70682b916207119a56ed4cd520a012abcbe6460edc00483991db9af7cdc8a","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44460911329,"sha":"645f27d215a0f1b05955c33bbed665cf97513a4b","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-19T07:23:38Z","reason":null,"receiptDigest":"sha256:705a8f9fa03f5dca7a19ff30c8f03f4a698a7c9d7787a988d06aa913be667116","receiptImageDigest":"sha256:a9d7e738ea4c62313182d9dc37408073cfcadc99bc93a3831edaf512c4d0e659","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:d846ec2ed7805d49944a78fe79d4cae1187caa7eefcbf4885fbbb920aaef9807","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":"sha256:0219e237f5c46c75dac2b1bb0b3daf4baeed68a3b8b191de6a4b3192335b1d76","installerRevision":"sha256:ac048f1a004e04b6f97db92853cd2fe52c5c6bbe07644bba8624449484cfd5e4","liveOverlayBaseDigest":"sha256:a9d7e738ea4c62313182d9dc37408073cfcadc99bc93a3831edaf512c4d0e659","liveOverlayDigest":"sha256:69f822125fdb84bc4a09bea0a4ef6d89e06b6d977a631528f3e1c89206fe356c","platformManifestDigest":"sha256:a9d7e738ea4c62313182d9dc37408073cfcadc99bc93a3831edaf512c4d0e659"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3220978713,"desktop":"kde","digest":"sha256:38e068414f1fb1d4d45f796c07498f41f6a26849db38299dd64036d282ec5ca0","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:kde","repository":"ghcr.io/tuna-os/bonito","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:03e55236559de917f1dd3da5be264cfe83fbc90846b7c07261a97ccbf51aa23d","engineRevision":null,"indexDigest":"sha256:d6a196beac84483fb039a7dc64091498a3d6dedf19e2b19172c85b4e2ccfe86a","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:38e068414f1fb1d4d45f796c07498f41f6a26849db38299dd64036d282ec5ca0"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:kde:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2923641567,"desktop":"niri","digest":"sha256:669bd600d47be28b699cb23cb6c6d4bf78cb8c923785a40b23905f4b0f7c7330","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:niri-nvidia","repository":"ghcr.io/tuna-os/bonito","tag":"niri-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2701f56f8b17c008a108eff2981378fa65b384ba6b99f5a9054ad881c446894a","engineRevision":null,"indexDigest":"sha256:565daaeddbcfbdf0a56b5eb9a09b34d841bb9f00b6406036f3999de60fa876ac","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:669bd600d47be28b699cb23cb6c6d4bf78cb8c923785a40b23905f4b0f7c7330"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:niri-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2324328979,"desktop":"niri","digest":"sha256:07b17beacc9b71db0f4c30b6f877fa79df9e4e08c65b50fd39f874c8a36e2ad3","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:niri","repository":"ghcr.io/tuna-os/bonito","tag":"niri"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:0bc1c17a49052c7181631b6735e832bbd641109f6eeabde92cd8d983bc5a20c9","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44970588148,"sha":"11dea2b44e62c8bd10506f1e836e74b267f2fbaa","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-22T04:03:40Z","reason":null,"receiptDigest":"sha256:1e0c5fb100682fefe48d5c702ce05585f3b33ece28998ca4bd31eba1e6d12c31","receiptImageDigest":"sha256:650a61acb54f04dd1a6eb0ca45c979fc72d4e46bdf72e190090e1cbfe8e5bdd9","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:19cd5b588b646ef7a354ea37a7af66f57b7d5ef2425eda1409753cb023c56ace","engineRevision":"sha256:ffa3f87ed2e3ffb45f9ce8ba5811b0dd02ee6b9322a2b2b429949f996a6887d1","indexDigest":null,"installerRevision":"sha256:cb947f1c02aaa624b207af488d099d85b1f758d23ac032cf4311d1dd1e0c4943","liveOverlayBaseDigest":"sha256:650a61acb54f04dd1a6eb0ca45c979fc72d4e46bdf72e190090e1cbfe8e5bdd9","liveOverlayDigest":"sha256:b0963cfea1e8d8443509a44507bb1d21f435e67a68c38862f0d5b0a2c9013c62","platformManifestDigest":"sha256:650a61acb54f04dd1a6eb0ca45c979fc72d4e46bdf72e190090e1cbfe8e5bdd9"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:niri:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2205051306,"desktop":"niri","digest":"sha256:6ebb75ac68bee91dc3229cc20e981d413b6140c31e6379b7c7bcf965198b3bf9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:niri","repository":"ghcr.io/tuna-os/bonito","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:7db29b46c893ce356fb9957f3eb70cb606bcf567f38b76f09a631cde5dc435a7","engineRevision":null,"indexDigest":"sha256:97cafa2507f8fd96a3f7a3b94410705d059fc9388682048d9bfbcd66eff61aaf","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:6ebb75ac68bee91dc3229cc20e981d413b6140c31e6379b7c7bcf965198b3bf9"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"niri","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:niri:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2409562574,"desktop":"tuna","digest":"sha256:6135cf66473970b1cf8cce13ccb0e74ebaa49411a2c557b0419f809f72430db6","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:tuna","repository":"ghcr.io/tuna-os/bonito","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:a1127e83877a8b0312dcba0db18fbf9930453753817230a9fa01f1485882edda","engineRevision":null,"indexDigest":"sha256:5436c809f81a094112cec3bac2b447f93fa416f377fdf8f7c9b1c4bd92b7c084","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:6135cf66473970b1cf8cce13ccb0e74ebaa49411a2c557b0419f809f72430db6"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3398957643,"desktop":"xfce","digest":"sha256:85a49a8f95124305c2ae76eb9de9c765735583150bd4406867ccc5339982f7b8","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:xfce-nvidia","repository":"ghcr.io/tuna-os/bonito","tag":"xfce-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"bonito:xfce:linux/amd64","isoDigest":"sha256:7d24fef25e3bfd6a4a7c8e15e7b4276389eb49cf5a66e4117b78fb66d02d301c","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43357260660,"sha":"1f2ebb7a53f95b29a8aea716c48fcac0715dde9f","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-13T05:30:03Z","reason":null,"receiptDigest":"sha256:9d57cfe0b8f63f41008f5a24b4d8bc8940f0480a528bb9df559263f026ed8bae","receiptImageDigest":"sha256:00e5d2c2fda3e0099c573279e60d5541ea3c7571864a5fb9e267ed72de10e07f","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:916d76fe3d84195f077887877ac9db0d8a3dbbbd1e15e2b86dfbd1ff39b07209","engineRevision":"sha256:399389ecea74de0b9fe8495766a6e33a3592675e2106600f90ea44ae023a1bdd","indexDigest":"sha256:ab64971c75f3ab9afbbe1aa4d23f83f2b420989710a0ed88fb81830d07d41207","installerRevision":"sha256:375556f32b64a1a474f97cc5e38c3efd8fc1588b29f94d8f00177ba1618ba673","liveOverlayBaseDigest":"sha256:85a49a8f95124305c2ae76eb9de9c765735583150bd4406867ccc5339982f7b8","liveOverlayDigest":"sha256:41feed2374f6c737a3df5e7a249b108fd858ec8675dcbb31f0deb6ac8c884ffb","platformManifestDigest":"sha256:85a49a8f95124305c2ae76eb9de9c765735583150bd4406867ccc5339982f7b8"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:xfce-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2659313184,"desktop":"xfce","digest":"sha256:3c398f3616d2ad80cd2723186a4b31d3f433ef83398a8da36808f577eb857c55","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:xfce","repository":"ghcr.io/tuna-os/bonito","tag":"xfce"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:7d24fef25e3bfd6a4a7c8e15e7b4276389eb49cf5a66e4117b78fb66d02d301c","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43357260660,"sha":"1f2ebb7a53f95b29a8aea716c48fcac0715dde9f","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-13T05:30:03Z","reason":null,"receiptDigest":"sha256:9d57cfe0b8f63f41008f5a24b4d8bc8940f0480a528bb9df559263f026ed8bae","receiptImageDigest":"sha256:00e5d2c2fda3e0099c573279e60d5541ea3c7571864a5fb9e267ed72de10e07f","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c4260b4c1dab8e40c553c6518f49a86e2bd2ae63c3ee8720e07fcd2c6bea5e99","engineRevision":"sha256:399389ecea74de0b9fe8495766a6e33a3592675e2106600f90ea44ae023a1bdd","indexDigest":"sha256:0e685fbc10db7f97f8d4ae38e762656c0ee0b301f75fd784bcbd6b2fb525ba9a","installerRevision":"sha256:375556f32b64a1a474f97cc5e38c3efd8fc1588b29f94d8f00177ba1618ba673","liveOverlayBaseDigest":"sha256:00e5d2c2fda3e0099c573279e60d5541ea3c7571864a5fb9e267ed72de10e07f","liveOverlayDigest":"sha256:a7d472b2c2d2a4bd69c639780ddc55ef69835580e87bb928b61f35cf1351710a","platformManifestDigest":"sha256:00e5d2c2fda3e0099c573279e60d5541ea3c7571864a5fb9e267ed72de10e07f"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"bonito"},"targetKey":"bonito:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2524320494,"desktop":"xfce","digest":"sha256:e8ea400ccd308a281c6980ece497441ec2d4a3a86beff54730593d7cb28aff17","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/bonito:xfce","repository":"ghcr.io/tuna-os/bonito","tag":"xfce"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:a27f3fad273f5671acae7090e5b2fab7fd8ed309dadff3f37e7c16a0a7a851bf","engineRevision":null,"indexDigest":"sha256:dea355eeab88fbad0112e6fe30e8260e125d1f6a3a72f37f6b327299c8c15dd9","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:e8ea400ccd308a281c6980ece497441ec2d4a3a86beff54730593d7cb28aff17"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"xfce","hardwareScope":"generic","platform":"linux/arm64","variant":"bonito"},"targetKey":"bonito:xfce:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1098964768,"desktop":"","digest":"sha256:570bd733b8350a995cdb857c20f3a197901b11012d72ec0c410d387ae57392a3","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:base-sid","repository":"ghcr.io/tuna-os/flounder","tag":"base-sid"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:9f0991d7733799750ff47a754d36fb9f00b8432872c40790489820c810af5a78","engineRevision":null,"indexDigest":"sha256:394a26b349923fdb2d9086e4b6d9a3775c514337acd35e9512f5494d48db7679","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:570bd733b8350a995cdb857c20f3a197901b11012d72ec0c410d387ae57392a3"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder-sid"},"targetKey":"flounder-sid:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2239023339,"desktop":"gnome","digest":"sha256:4dcb34759d2095c3cf6a791e0f8b6d20d3b82f7264f12d416430362db41dcada","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:gnome-nvidia-sid","repository":"ghcr.io/tuna-os/flounder","tag":"gnome-nvidia-sid"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"flounder-sid:gnome:linux/amd64","isoDigest":"sha256:82b5a8305c4e5bc9964c84b20957774a2a958034977a6452994e8056569e8ff4","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43575869836,"sha":"f36f468b14e4bfbcb3bfe5ce77273101d5155959","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T09:52:49Z","reason":null,"receiptDigest":"sha256:98492a120626e3b295448d98556ac37ce39eb8023dac061e4f6bdb3134beda4a","receiptImageDigest":"sha256:c5f41b2b548dacfc61c3c4cf88d79de581ff1fd49187fa4068084e1de512b1e4","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2820874b44ad0abc6b636f6ff16170dcc8b975cb3467981ab2ea99d729a9f5e1","engineRevision":"sha256:2aafadae4f9a2c830d6152e26aa074ee897cd65a4a0a118f4f888556fe215a55","indexDigest":"sha256:5f21cce814143595402ec4230df1776a15be5a8bde0705f906901dd3b8d1c92c","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:4dcb34759d2095c3cf6a791e0f8b6d20d3b82f7264f12d416430362db41dcada","liveOverlayDigest":"sha256:250b93e2794ce263ca63de509e91ba66360bf70f07f90173231bc947af2a8676","platformManifestDigest":"sha256:4dcb34759d2095c3cf6a791e0f8b6d20d3b82f7264f12d416430362db41dcada"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder-sid"},"targetKey":"flounder-sid:gnome-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1768682407,"desktop":"gnome","digest":"sha256:bbf10a0781034094ee3512c67b773daff44398cd2213a15f3c6152355f1c40aa","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:gnome-sid","repository":"ghcr.io/tuna-os/flounder","tag":"gnome-sid"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:82b5a8305c4e5bc9964c84b20957774a2a958034977a6452994e8056569e8ff4","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43575869836,"sha":"f36f468b14e4bfbcb3bfe5ce77273101d5155959","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T09:52:49Z","reason":null,"receiptDigest":"sha256:98492a120626e3b295448d98556ac37ce39eb8023dac061e4f6bdb3134beda4a","receiptImageDigest":"sha256:c5f41b2b548dacfc61c3c4cf88d79de581ff1fd49187fa4068084e1de512b1e4","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:0cdf61101dd6cf21cc204c99b39f0d040eaa1b25d2ced3abcce5d8c2e034785f","engineRevision":"sha256:2aafadae4f9a2c830d6152e26aa074ee897cd65a4a0a118f4f888556fe215a55","indexDigest":"sha256:01084281ba2e2f1a9b8dbbf35c3d8f4504a72a406bcf8071dd386f4573a2e310","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:c5f41b2b548dacfc61c3c4cf88d79de581ff1fd49187fa4068084e1de512b1e4","liveOverlayDigest":"sha256:cf34bb1c3f4191ba97b6302789a3e18ba14b317971beeb931505c9b492cda4a6","platformManifestDigest":"sha256:c5f41b2b548dacfc61c3c4cf88d79de581ff1fd49187fa4068084e1de512b1e4"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder-sid"},"targetKey":"flounder-sid:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1969930913,"desktop":"kde","digest":"sha256:c5a63b56c3e814c7e57981b1bd17c2af462af3409a28371c5c07986489fac55f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:kde-nvidia-sid","repository":"ghcr.io/tuna-os/flounder","tag":"kde-nvidia-sid"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:73aeb84c926c98e07707b9951c8d3bd551d79e251760227f0f18bd93a43b45c7","engineRevision":null,"indexDigest":"sha256:0faedfa09da03563271a0ac27c26fc027ed365c62422c1750260a7cdebde2efa","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:c5a63b56c3e814c7e57981b1bd17c2af462af3409a28371c5c07986489fac55f"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder-sid"},"targetKey":"flounder-sid:kde-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1480745809,"desktop":"kde","digest":"sha256:353e9ce3853247e50776800febb1a4678e0e4876e36e158984be6a3b8c82d602","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:kde-sid","repository":"ghcr.io/tuna-os/flounder","tag":"kde-sid"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:8eee4fbea5af2d1007e0575aebce23eaa423508c3ad81fadf5ceb234c7920646","engineRevision":null,"indexDigest":"sha256:86079c4d90d0d75b000e7b52f22015a1924361dca0b34533f2d17aef96612fc2","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:353e9ce3853247e50776800febb1a4678e0e4876e36e158984be6a3b8c82d602"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder-sid"},"targetKey":"flounder-sid:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1595502163,"desktop":"tuna","digest":"sha256:55a3bba3e2ff15d9edaba4c7c42a3d78df2ecc742bb3188ecb83a233430d3038","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:tuna-sid","repository":"ghcr.io/tuna-os/flounder","tag":"tuna-sid"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6351c8be5610f19cb38eaf096089239673896631470fd52f5633f5ff4659f56f","engineRevision":null,"indexDigest":"sha256:258a08f5b6641df1161de340090dd759c0e291209b5f64d7e9d71ae2a48a3848","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:55a3bba3e2ff15d9edaba4c7c42a3d78df2ecc742bb3188ecb83a233430d3038"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder-sid"},"targetKey":"flounder-sid:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1731675120,"desktop":"xfce","digest":"sha256:a6b06fe854d95b220ec428198a368deec3664db8f40160b09544458f6dfcf097","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:xfce-nvidia-sid","repository":"ghcr.io/tuna-os/flounder","tag":"xfce-nvidia-sid"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"flounder-sid:xfce:linux/amd64","isoDigest":"sha256:e776ecfb42d3875763072cfbd6e9f9197bb1c51de79bceb48e9ac0501cb6cc82","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43588734888,"sha":"ce993ca6bb0e1b52200a26e392eb8f367fb6c3c5","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T12:40:56Z","reason":null,"receiptDigest":"sha256:b987d374f8ecf125b0e8a03aa52cdffc6bd1f76298b6573046e15e3f5e13c447","receiptImageDigest":"sha256:4169dd2af0b0e141e2d360c6b07e757d6c45686b4badf52b3e90bfb86600714b","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:91dbfb4c409ffcec42ba61287cfc8f8a48fc9110dffedc479b56272f5b88b0f6","engineRevision":"sha256:c8009911f5b2e75ec33a40811dc047bf9545b91a604356f2b85631e1c323da9d","indexDigest":"sha256:e0a7f17ba9fa13ef2291794aac116fcf4907bd0f5045e9675fb75f88bf64001c","installerRevision":"sha256:ee0ccd0b4dc0e26818b2e21eb17cd6ddac0f7ec0ffbfb507441adc824c752d3a","liveOverlayBaseDigest":"sha256:a6b06fe854d95b220ec428198a368deec3664db8f40160b09544458f6dfcf097","liveOverlayDigest":"sha256:ec0fd3a73de164474362e20a0e36163d9f88b9c9946cc6de06cf5b24bd298759","platformManifestDigest":"sha256:a6b06fe854d95b220ec428198a368deec3664db8f40160b09544458f6dfcf097"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder-sid"},"targetKey":"flounder-sid:xfce-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1242241284,"desktop":"xfce","digest":"sha256:cbf6e5ab29d220fc969e1f5f4ce9950e384c20b80d98ed0eff272d19d279881c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:xfce-sid","repository":"ghcr.io/tuna-os/flounder","tag":"xfce-sid"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:e776ecfb42d3875763072cfbd6e9f9197bb1c51de79bceb48e9ac0501cb6cc82","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43588734888,"sha":"ce993ca6bb0e1b52200a26e392eb8f367fb6c3c5","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T12:40:56Z","reason":null,"receiptDigest":"sha256:b987d374f8ecf125b0e8a03aa52cdffc6bd1f76298b6573046e15e3f5e13c447","receiptImageDigest":"sha256:4169dd2af0b0e141e2d360c6b07e757d6c45686b4badf52b3e90bfb86600714b","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2949b400c090b31a9e4486077f16da59034039c95ff98da1d03a50cbc16cd4e9","engineRevision":"sha256:c8009911f5b2e75ec33a40811dc047bf9545b91a604356f2b85631e1c323da9d","indexDigest":"sha256:0a3a325bb69a82f82e38873f7add61148825e48a08f83eab890bb299663437d2","installerRevision":"sha256:ee0ccd0b4dc0e26818b2e21eb17cd6ddac0f7ec0ffbfb507441adc824c752d3a","liveOverlayBaseDigest":"sha256:4169dd2af0b0e141e2d360c6b07e757d6c45686b4badf52b3e90bfb86600714b","liveOverlayDigest":"sha256:884f4276d35c46d8b3c99350dac05be81d2091e8e1c00308e9c79328bf354a23","platformManifestDigest":"sha256:4169dd2af0b0e141e2d360c6b07e757d6c45686b4badf52b3e90bfb86600714b"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder-sid"},"targetKey":"flounder-sid:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1061126457,"desktop":"","digest":"sha256:734f840aa2795e6fc9d8badabd02d7dd478c103de9bdcb76fe0fa029d316ce25","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:base","repository":"ghcr.io/tuna-os/flounder","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:f323b8fde747b6a62773227d75d465639baef73c150c72b2c2579190de702257","engineRevision":null,"indexDigest":"sha256:d33b425f704895a4420a390f391568e123d40eba99f0cf716f5faaa74494d071","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:734f840aa2795e6fc9d8badabd02d7dd478c103de9bdcb76fe0fa029d316ce25"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder"},"targetKey":"flounder:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1001514721,"desktop":"","digest":"sha256:7a7c738d7add55499a2df7c717083b96f32cecd864ad595e4bae75ac2ffa6809","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:base","repository":"ghcr.io/tuna-os/flounder","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:c18fec00f9b728ce72f21f49d5d942f79df6b35a6321301f75db167b36ca89be","engineRevision":null,"indexDigest":"sha256:d33b425f704895a4420a390f391568e123d40eba99f0cf716f5faaa74494d071","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:7a7c738d7add55499a2df7c717083b96f32cecd864ad595e4bae75ac2ffa6809"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"flounder"},"targetKey":"flounder:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1841217422,"desktop":"kde","digest":"sha256:7b0fa72337fa3e823e8c241d69eef78667f6828b13b492f225ddee37eaa4445a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:kde-nvidia","repository":"ghcr.io/tuna-os/flounder","tag":"kde-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"flounder:kde:linux/amd64","isoDigest":"sha256:d4b88289cd23d3834efc3506b24d5863c5fa517413a71da0042b44c1b0ea7f22","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43599935725,"sha":"e6547558a9ab67b4453ce5f05fc9e8c22db98d19","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T14:42:15Z","reason":null,"receiptDigest":"sha256:abd9c620c102e81524654644c293217b1151cc8348c42d09100c6ecd7e3cc7ab","receiptImageDigest":"sha256:a436fa6b18d14a393c48283712b65f692fed25084c202c0cfda5aa8ea895f8ab","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:58ab90174aea1ac3f573c2e1bca318a66da710d06ea47041c9f57b69b3f02632","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:3fe7b5832313b14c6c3ee67c28cf0f38e6e71070a6d4dd9bb5d1c772c1fd086b","installerRevision":"sha256:393513f6ce1008c0ad4453ed631bed8376f78b0a540d2093c78af0d5d05c184d","liveOverlayBaseDigest":"sha256:7b0fa72337fa3e823e8c241d69eef78667f6828b13b492f225ddee37eaa4445a","liveOverlayDigest":"sha256:a9e2d3c88ea449dd04cf1b524bc8e60854adc72d34104ad5182b8717ca485065","platformManifestDigest":"sha256:7b0fa72337fa3e823e8c241d69eef78667f6828b13b492f225ddee37eaa4445a"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder"},"targetKey":"flounder:kde-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1423681465,"desktop":"kde","digest":"sha256:5a67c799933843616f51dca19cb3ae1e751763ab7bb526d11efdac777d058908","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:kde","repository":"ghcr.io/tuna-os/flounder","tag":"kde"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:d4b88289cd23d3834efc3506b24d5863c5fa517413a71da0042b44c1b0ea7f22","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43599935725,"sha":"e6547558a9ab67b4453ce5f05fc9e8c22db98d19","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T14:42:15Z","reason":null,"receiptDigest":"sha256:abd9c620c102e81524654644c293217b1151cc8348c42d09100c6ecd7e3cc7ab","receiptImageDigest":"sha256:a436fa6b18d14a393c48283712b65f692fed25084c202c0cfda5aa8ea895f8ab","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c16b4ed4cfbf31cd05923712381356bf6d1c8d0d8ede55af78664ac6880646de","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:caebe9e0a62f940868cdb0b6ffb51eb947599ffcd310731552c085729041198e","installerRevision":"sha256:393513f6ce1008c0ad4453ed631bed8376f78b0a540d2093c78af0d5d05c184d","liveOverlayBaseDigest":"sha256:a436fa6b18d14a393c48283712b65f692fed25084c202c0cfda5aa8ea895f8ab","liveOverlayDigest":"sha256:ae7cb7f144b005dfed77514ed2ae48dd4c8f0223eeb73c7f2d5bf1d89d30347d","platformManifestDigest":"sha256:a436fa6b18d14a393c48283712b65f692fed25084c202c0cfda5aa8ea895f8ab"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder"},"targetKey":"flounder:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1534872964,"desktop":"tuna","digest":"sha256:8966ffbefe90cf4ec97ce3c135e47c1fc6b741d6d49754bc12ef297f5fde4478","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:tuna","repository":"ghcr.io/tuna-os/flounder","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:d06e1f25292ac3c5cf751c4ab011f81f7b9487cfc0f44b2d370123e3b795df0d","engineRevision":null,"indexDigest":"sha256:7c38688af5056d7bd1a8500ec18b8e0d71b5bd01953cebf978caa28eb0e92b49","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:8966ffbefe90cf4ec97ce3c135e47c1fc6b741d6d49754bc12ef297f5fde4478"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder"},"targetKey":"flounder:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1611012707,"desktop":"xfce","digest":"sha256:6e8a847e31a1022974ac248153df367beea8737690881b9a58d63db9202076c8","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:xfce-nvidia","repository":"ghcr.io/tuna-os/flounder","tag":"xfce-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"flounder:xfce:linux/amd64","isoDigest":"sha256:c2d0f68a3faeaf76d5cef601fe756bd4920697c8f4bfa91fe7a51ead4776fdf7","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43578319704,"sha":"4cfc114c6add4afc304924f43fc7bbdeddd4a515","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T10:09:34Z","reason":null,"receiptDigest":"sha256:87f6f220fd66e96c9282ab460bec7c252fb0d3a372c1f495d1986f2c19e88ad3","receiptImageDigest":"sha256:ec79fa9a7ec9499d09258f39716e3ab162b1356572fd5e879950963b17a5d664","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:57d4ec981b39954771d93572b6a0960bcf8123fac1eb9335fd77ec5adcf1f05e","engineRevision":"sha256:2aafadae4f9a2c830d6152e26aa074ee897cd65a4a0a118f4f888556fe215a55","indexDigest":"sha256:58294cdcee0252a0d9403cc235d48bff4c4e4cd3140b11b63ac3e2fdbd8b1b4c","installerRevision":"sha256:ee0ccd0b4dc0e26818b2e21eb17cd6ddac0f7ec0ffbfb507441adc824c752d3a","liveOverlayBaseDigest":"sha256:6e8a847e31a1022974ac248153df367beea8737690881b9a58d63db9202076c8","liveOverlayDigest":"sha256:d6722c92dd4fc8af8ac11857523be6e8e3f8b0883d6a1095cc256aac70d2a00e","platformManifestDigest":"sha256:6e8a847e31a1022974ac248153df367beea8737690881b9a58d63db9202076c8"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder"},"targetKey":"flounder:xfce-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1192364214,"desktop":"xfce","digest":"sha256:4e0da7adf3866bfe3423adf5c65e16352621ed772adc467c6fec574d2010e429","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/flounder:xfce","repository":"ghcr.io/tuna-os/flounder","tag":"xfce"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:c2d0f68a3faeaf76d5cef601fe756bd4920697c8f4bfa91fe7a51ead4776fdf7","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43578319704,"sha":"4cfc114c6add4afc304924f43fc7bbdeddd4a515","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T10:09:34Z","reason":null,"receiptDigest":"sha256:87f6f220fd66e96c9282ab460bec7c252fb0d3a372c1f495d1986f2c19e88ad3","receiptImageDigest":"sha256:ec79fa9a7ec9499d09258f39716e3ab162b1356572fd5e879950963b17a5d664","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c4d9151f072a25d4b059673b54e69e04d5e4f63aa6878840c2c6acedc920b73a","engineRevision":"sha256:2aafadae4f9a2c830d6152e26aa074ee897cd65a4a0a118f4f888556fe215a55","indexDigest":null,"installerRevision":"sha256:ee0ccd0b4dc0e26818b2e21eb17cd6ddac0f7ec0ffbfb507441adc824c752d3a","liveOverlayBaseDigest":"sha256:ec79fa9a7ec9499d09258f39716e3ab162b1356572fd5e879950963b17a5d664","liveOverlayDigest":"sha256:6dd6281ebf954fda4acffc3feb66f57ff03ee6c25b4bbbff979ff58614ffd3bc","platformManifestDigest":"sha256:ec79fa9a7ec9499d09258f39716e3ab162b1356572fd5e879950963b17a5d664"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"flounder"},"targetKey":"flounder:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1809733758,"desktop":"","digest":"sha256:6eddf079127217d2fc0bf0cf3875da991a8221081a88251d9b34750631ce2405","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:base","repository":"ghcr.io/tuna-os/grouper","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:4df9a9144d7f2e60d5babf7782452a24e873fa8043d61936192f828a0590b113","engineRevision":null,"indexDigest":"sha256:b5c357c8ba02612efe2738363ff1dc98ed22dec8eda829f464f4d78179365a97","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:6eddf079127217d2fc0bf0cf3875da991a8221081a88251d9b34750631ce2405"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"grouper"},"targetKey":"grouper:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1803524767,"desktop":"","digest":"sha256:80204249afa929341fa586039caad2fb9f457c7f23fdb49835a6d7bf1481f34c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:base","repository":"ghcr.io/tuna-os/grouper","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:ecba920a32f699a582168fcb53bc4c4b056a5511ed3bf5afd760b575a7e022f3","engineRevision":null,"indexDigest":"sha256:b5c357c8ba02612efe2738363ff1dc98ed22dec8eda829f464f4d78179365a97","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:80204249afa929341fa586039caad2fb9f457c7f23fdb49835a6d7bf1481f34c"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"grouper"},"targetKey":"grouper:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2235199102,"desktop":"cosmic","digest":"sha256:ca02bf094264e62773606595fdc94e8d2ff66f5881cb8b2bcfffa8cff509da9d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:cosmic","repository":"ghcr.io/tuna-os/grouper","tag":"cosmic"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:2b5d9705850b5074c8b4859edf5126f3e50c477167ffd79ff09490180bfecdd7","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43519057122,"sha":"72d171d2cd8b8be431201f787f453bb3e957aeb2","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T00:24:57Z","reason":null,"receiptDigest":"sha256:238702a37a21397093f8b97ff9da9a517c5a614137b4d5d8ea866fa7746a4e09","receiptImageDigest":"sha256:57257478453b6af5567852d8ed39d586df4f3a0a0fbdddfa53716a2d13b55346","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:baab1057092e02cc32d9a6815acd8389b05ea74417435e7588d177b711d55fc6","engineRevision":"sha256:399389ecea74de0b9fe8495766a6e33a3592675e2106600f90ea44ae023a1bdd","indexDigest":"sha256:348c5dd14d04fb81dd50165146ede6ff54bef7a376541ba1e9180cbb7323f559","installerRevision":"sha256:4170e55bcf2ae01ec21ffd2c17a52228e4ffc779f6a4802a498fb3c78a06aa99","liveOverlayBaseDigest":"sha256:57257478453b6af5567852d8ed39d586df4f3a0a0fbdddfa53716a2d13b55346","liveOverlayDigest":"sha256:659bc287677767fc86511860788edd66ae36c013e2a78744f9e166924c52f62d","platformManifestDigest":"sha256:57257478453b6af5567852d8ed39d586df4f3a0a0fbdddfa53716a2d13b55346"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"grouper"},"targetKey":"grouper:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2190884508,"desktop":"gnome","digest":"sha256:f2582b6dc5826f67e902c93c3bd92c7797248b57d324f94b79f25525ad74f981","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:gnome-asahi","repository":"ghcr.io/tuna-os/grouper","tag":"gnome-asahi"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:6f0e6c009240c14150768c6f6030209675493c15c0ad1a620b9d6dc3b1e4887a","engineRevision":null,"indexDigest":"sha256:abafee8f3b0935a2fbe640770fdf9982f511f244aa0a2b76661ebff10564aa16","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:f2582b6dc5826f67e902c93c3bd92c7797248b57d324f94b79f25525ad74f981"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome-asahi","hardwareScope":"apple-silicon","platform":"linux/arm64","variant":"grouper"},"targetKey":"grouper:gnome-asahi:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2183563017,"desktop":"gnome","digest":"sha256:0a64531163e5207bf9bf04b12f39eea5600641b33b30e84157db10f31595a3b0","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:gnome-zfs","repository":"ghcr.io/tuna-os/grouper","tag":"gnome-zfs"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6162d954fad90f3b71e1422eb05a5357954ee667f9cefe8f79dc462ffd7b7b4b","engineRevision":null,"indexDigest":"sha256:9e7f9ad72e5369c03830e4dda21e1da01cc65b9d4b1642e682328ab0c39b0afc","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:0a64531163e5207bf9bf04b12f39eea5600641b33b30e84157db10f31595a3b0"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-zfs","hardwareScope":"generic","platform":"linux/amd64","variant":"grouper"},"targetKey":"grouper:gnome-zfs:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2172335681,"desktop":"gnome","digest":"sha256:5ea02ac5ef60fb72948df39f31c29932e326031773257b81b5ae2cf7e415035f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:gnome-zfs","repository":"ghcr.io/tuna-os/grouper","tag":"gnome-zfs"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:cb4ecc3c327c024c3be4ec49895f6c6e28152e5d873d702c3dd5436ba8f06456","engineRevision":null,"indexDigest":"sha256:9e7f9ad72e5369c03830e4dda21e1da01cc65b9d4b1642e682328ab0c39b0afc","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:5ea02ac5ef60fb72948df39f31c29932e326031773257b81b5ae2cf7e415035f"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome-zfs","hardwareScope":"generic","platform":"linux/arm64","variant":"grouper"},"targetKey":"grouper:gnome-zfs:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2285567085,"desktop":"gnome","digest":"sha256:9420d44c6f1c363adea30337ee9e87389f1dea926fc6a3526750e4e58a1bc299","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:gnome","repository":"ghcr.io/tuna-os/grouper","tag":"gnome"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:aba6124e6cc99f9a945bc852a68800389d2677b5cbc0490950068d9f4e0e1fda","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43189769843,"sha":"8908022434d08fe8ba3c603eb24aebbad4332e31","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-12T10:36:12Z","reason":null,"receiptDigest":"sha256:afbf6cc65fd841cad1cbbc8f508048bddd4ce7e5b288e4c03e962834dc7f6990","receiptImageDigest":"sha256:fae8a52a6ba28ca7a2bdb4a6b14f574947ddd275038ade3f21b32b763d4cf9c4","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:5517e7996dbcfe3b16f6a4b106a8b604a7b79a93c4eb801d6d1a5d45b946d1c7","engineRevision":"sha256:0d7d21ccf19fb0b6f8578f34bcc085578ee698ea2db6f075e255ea992599d26a","indexDigest":"sha256:2689524279e30ef7969a6b1230459c6b86a3399211b209fa3bf4e9454f502a5f","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:fae8a52a6ba28ca7a2bdb4a6b14f574947ddd275038ade3f21b32b763d4cf9c4","liveOverlayDigest":"sha256:b7a11d52258d9038bb53ab367857c1ffe952a621b51376a8c8e7925cbc8ecb5b","platformManifestDigest":"sha256:fae8a52a6ba28ca7a2bdb4a6b14f574947ddd275038ade3f21b32b763d4cf9c4"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"grouper"},"targetKey":"grouper:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2273866008,"desktop":"gnome","digest":"sha256:8b651ac2b297c8acd17736bf1ddbf760a7583f1734561fc42554deaa8c1c9ead","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:gnome","repository":"ghcr.io/tuna-os/grouper","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:86c1812380d1bac02328e2272798c9b09499b3eb1b557372f5a36116ca01a3a9","engineRevision":null,"indexDigest":"sha256:c9933653eae73c7b0459df250808c042dd9c7b9c2e99c62be42e4966344b7685","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:8b651ac2b297c8acd17736bf1ddbf760a7583f1734561fc42554deaa8c1c9ead"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome","hardwareScope":"generic","platform":"linux/arm64","variant":"grouper"},"targetKey":"grouper:gnome:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2109037945,"desktop":"kde","digest":"sha256:fc8c6f92cb693821091aad2e002938394268a709d58d1ae8a77837697dc3e26d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:kde","repository":"ghcr.io/tuna-os/grouper","tag":"kde"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:a85f8b7e73cce49738a06949073f8736e3913200f79a6421a2c4bd51e18aa396","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43599944357,"sha":"e6547558a9ab67b4453ce5f05fc9e8c22db98d19","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T14:51:31Z","reason":null,"receiptDigest":"sha256:135c899586537d5f810579294e013ec094dfcb783d95f868187acd88f9171c7e","receiptImageDigest":"sha256:7e2341f30f8b26583272617a292666081d7ab0ae706da42338c6a59bb7cdff28","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:58ecb34e44cd889ccadce72af4244348e8fc7d47d1c587b935424e9aa819a91e","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:91c7557ad174a310a0b8e0b850f951c4b07b6afc7c0b81168fd9c65c950249c2","installerRevision":"sha256:393513f6ce1008c0ad4453ed631bed8376f78b0a540d2093c78af0d5d05c184d","liveOverlayBaseDigest":"sha256:7e2341f30f8b26583272617a292666081d7ab0ae706da42338c6a59bb7cdff28","liveOverlayDigest":"sha256:3434ad0176260d0d2edba8d1bbc654fe8022683ce66a811fdc4d01c37b2c889b","platformManifestDigest":"sha256:7e2341f30f8b26583272617a292666081d7ab0ae706da42338c6a59bb7cdff28"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"grouper"},"targetKey":"grouper:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2100130164,"desktop":"kde","digest":"sha256:1694d6b596ac5165706bc041a588412f9afdea81b25d4b28f6c24b7ace5243aa","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:kde","repository":"ghcr.io/tuna-os/grouper","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:b827712b45f0791811f8f807dc3d0436e643479d0b26f61316881b5a72716f58","engineRevision":null,"indexDigest":"sha256:bf4745bd7d43e94f1e7c27cc5bb73f49afc7d40de4f8a5cb2581557544fca67a","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:1694d6b596ac5165706bc041a588412f9afdea81b25d4b28f6c24b7ace5243aa"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde","hardwareScope":"generic","platform":"linux/arm64","variant":"grouper"},"targetKey":"grouper:kde:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2270453117,"desktop":"tuna","digest":"sha256:4137db42452bd86bc8a1d9ed1d0e70aa54c258c0129648c6d03fc1a755c04c6b","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:tuna","repository":"ghcr.io/tuna-os/grouper","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:1be53a213c3c390d5b458011899c4f35fcf642c31644507c307661001fb9633b","engineRevision":null,"indexDigest":"sha256:1dc182a526d2aa0d532390e9c170d812e0ec7d8206b70c8b52bef1a77a1aadbe","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:4137db42452bd86bc8a1d9ed1d0e70aa54c258c0129648c6d03fc1a755c04c6b"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"grouper"},"targetKey":"grouper:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1862186952,"desktop":"xfce","digest":"sha256:d4928a2ba0e0b057ad3cb26c8c198a33b44fca0caffd59938b51097f48f2db0c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:xfce","repository":"ghcr.io/tuna-os/grouper","tag":"xfce"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:aed05d9f3587c17ba7b5f2db09816bed220e40ba6a24f11ae060ec557aaa1917","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43557268642,"sha":"831fc83424951bedb0931b77110c207e0d6bc91f","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-14T05:52:06Z","reason":null,"receiptDigest":"sha256:fe1a8039e03c5b873a19497bd233b1b2f4ab04822031d9b7775e00242906d97c","receiptImageDigest":"sha256:e304a89b252c09e0eaace087ea43068d536d4a333ffb171378c508afbf9a5702","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:74d3b997c375e0d226d8448aaa8fc2c881d14538b07f973d89fe5eb02731ac60","engineRevision":"sha256:2aafadae4f9a2c830d6152e26aa074ee897cd65a4a0a118f4f888556fe215a55","indexDigest":"sha256:d2d3539c5d13ae46c0faf5b46db1426ecb3539e0467fe6e5c6b05b24c40ae780","installerRevision":"sha256:ee0ccd0b4dc0e26818b2e21eb17cd6ddac0f7ec0ffbfb507441adc824c752d3a","liveOverlayBaseDigest":"sha256:e304a89b252c09e0eaace087ea43068d536d4a333ffb171378c508afbf9a5702","liveOverlayDigest":"sha256:dded6b62d0678935cc6d14f10290d681d8a525b1818cbc5ffe19cb538ca3cd13","platformManifestDigest":"sha256:e304a89b252c09e0eaace087ea43068d536d4a333ffb171378c508afbf9a5702"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"grouper"},"targetKey":"grouper:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1855056757,"desktop":"xfce","digest":"sha256:1e468edcf96cb14845f12f547cb8a84e7ed362e01f751a0a1f77a78a39ad2697","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/grouper:xfce","repository":"ghcr.io/tuna-os/grouper","tag":"xfce"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2c881805a9a8024f2bfeb6b212e72d813be7997d88148c18d1c184233efd4113","engineRevision":null,"indexDigest":"sha256:d023ef92825eed3957d067429d40d178a233ab053547b2fd077dc70637fb1f98","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:1e468edcf96cb14845f12f547cb8a84e7ed362e01f751a0a1f77a78a39ad2697"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"xfce","hardwareScope":"generic","platform":"linux/arm64","variant":"grouper"},"targetKey":"grouper:xfce:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2959346206,"desktop":"","digest":"sha256:382bf01e1ea1cfb3432cdadce87ab44a26e46b0e499cb5c9ec51574229a07e77","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"emerge","repoFamily":"gentoo"},"publication":{"ref":"ghcr.io/tuna-os/guppy:base","repository":"ghcr.io/tuna-os/guppy","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:07dcc9af6f0e5b46c32670e51e7ad9421feb5e60305ef99abbe2b3485a7b908a","engineRevision":null,"indexDigest":"sha256:12606f3e509ec0d16a85ba1e961af7497b455ca4590d9e24f347b5442b63fcd1","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:382bf01e1ea1cfb3432cdadce87ab44a26e46b0e499cb5c9ec51574229a07e77"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"guppy"},"targetKey":"guppy:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3395443770,"desktop":"gnome","digest":"sha256:bd79f641659abb6d25237872cd9e2e547cb76835163a86283e8646f4db39828d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"emerge","repoFamily":"gentoo"},"publication":{"ref":"ghcr.io/tuna-os/guppy:gnome","repository":"ghcr.io/tuna-os/guppy","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:ed133b77f3cb6149bb6f809c01935c7e5e337770473cdc0eb3dbcefc0b99bd23","engineRevision":null,"indexDigest":"sha256:0bd7a1314702b6daa152130018a87613de2f7e86dd3417550204c8306088044f","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:bd79f641659abb6d25237872cd9e2e547cb76835163a86283e8646f4db39828d"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"guppy"},"targetKey":"guppy:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3893967799,"desktop":"kde","digest":"sha256:bc5ec5b2bb2ef29b6decbd25cf8133926d08b1720da871b57ee32adc3d92f2db","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"emerge","repoFamily":"gentoo"},"publication":{"ref":"ghcr.io/tuna-os/guppy:kde","repository":"ghcr.io/tuna-os/guppy","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:599a7b08cfa45d6ad03dbf7a5153f2e62930cbb2d68ceb4f7e0861ffd5df0e8e","engineRevision":null,"indexDigest":"sha256:a6f7b4c38433c6837cf15d3002d9f2e1668c312f645e2132a395f67627567dd6","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:bc5ec5b2bb2ef29b6decbd25cf8133926d08b1720da871b57ee32adc3d92f2db"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"guppy"},"targetKey":"guppy:kde:linux/amd64"},{"availability":{"available":false,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":false,"compressedSize":0,"desktop":"tuna","digest":null,"hasSdBoot":false,"kernelVer":"","layerCount":0,"pkgManager":"","repoFamily":""},"publication":{"ref":"ghcr.io/tuna-os/guppy:tuna","repository":"ghcr.io/tuna-os/guppy","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"missing-platform-descriptor","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":null,"engineRevision":null,"indexDigest":null,"installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":null},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"guppy"},"targetKey":"guppy:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3045664935,"desktop":"xfce","digest":"sha256:93e97ea5e02cceb98d00e0670bdf2bb9148f98839e07eff067b7c5fb13f4e1c8","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"emerge","repoFamily":"gentoo"},"publication":{"ref":"ghcr.io/tuna-os/guppy:xfce","repository":"ghcr.io/tuna-os/guppy","tag":"xfce"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f0fa5561f10ae8a814ddeeb30dd3d3cae50a9ab9d4544279342493c85f0d9d01","engineRevision":null,"indexDigest":"sha256:39b6048593e7b1725e257cf7a658a4de1d8d432c113927723726f67c4446402a","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:93e97ea5e02cceb98d00e0670bdf2bb9148f98839e07eff067b7c5fb13f4e1c8"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"guppy"},"targetKey":"guppy:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1762069533,"desktop":"","digest":"sha256:cb9d6a4a859e8a550e20ac83ed9d8d8c1d58ed3eda9476c187adb92a4a6c5dc4","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/gurnard:base","repository":"ghcr.io/tuna-os/gurnard","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:a20509b8a85f6bb5aca3a1b4e9400a400e13ed12566c9a283105815be4bad93b","engineRevision":null,"indexDigest":"sha256:2e779d7473f8131a70734180f91930a153ed9e5c73ee4e524f085cb53e165651","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:cb9d6a4a859e8a550e20ac83ed9d8d8c1d58ed3eda9476c187adb92a4a6c5dc4"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"gurnard"},"targetKey":"gurnard:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1722797313,"desktop":"","digest":"sha256:2afcb17d2fd537c30f4730cbd18d3dba8308db31d7d6452d4fcc3e62cedb51a4","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/gurnard:base","repository":"ghcr.io/tuna-os/gurnard","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:841a079d2ae57c9fea35fcb4702a8bc5bac70c73c64b63bcf9ff29016f979f37","engineRevision":null,"indexDigest":"sha256:2e779d7473f8131a70734180f91930a153ed9e5c73ee4e524f085cb53e165651","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:2afcb17d2fd537c30f4730cbd18d3dba8308db31d7d6452d4fcc3e62cedb51a4"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"gurnard"},"targetKey":"gurnard:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1954977502,"desktop":"pantheon","digest":"sha256:fdf907edf63968872d37c7e49648ca04955f324c7b3e07a89225ab702692002a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/gurnard:pantheon","repository":"ghcr.io/tuna-os/gurnard","tag":"pantheon"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:84587adcda054c47f514e3fe86b127ba1e677e46dc409dad98e84d9c9c7b6288","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44660981271,"sha":"40510c0994c15e242fed262aecbe0b66da7e73f8","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-20T03:36:39Z","reason":null,"receiptDigest":"sha256:d03f9409ccbb23f29f230a043e9638379790044b406c910dd1e849e84142377a","receiptImageDigest":"sha256:d988cebccfb317633d9d05ef95121c0a677de8c7eff5eb193839046684c63129","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:263de4c818f467a0679f98956ed3098a9cff00f91e8d74800553499013df01e8","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":"sha256:4a8597f5c349979e37f246a725a06162c8cde6a41b1f6bbddf51e0b4515b91dc","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:d988cebccfb317633d9d05ef95121c0a677de8c7eff5eb193839046684c63129","liveOverlayDigest":"sha256:237c49c0fd95d11c3d1ad69595f6218099fe29a0f655feb4fdb2db560b8e7202","platformManifestDigest":"sha256:d988cebccfb317633d9d05ef95121c0a677de8c7eff5eb193839046684c63129"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"pantheon","hardwareScope":"generic","platform":"linux/amd64","variant":"gurnard"},"targetKey":"gurnard:pantheon:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1913328690,"desktop":"pantheon","digest":"sha256:4907288a5745eb79eb8027ea84b56551970c779033d2daf922b626788ceb180d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/gurnard:pantheon","repository":"ghcr.io/tuna-os/gurnard","tag":"pantheon"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:71997560ea309b971547f81ccbaf9ee52c543c35573c399bd1ec07d5d718c4e1","engineRevision":null,"indexDigest":"sha256:65d5b951320c5f680c0765f73ee10d4ee977bfa591756147a8b7d63d2f8262bf","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:4907288a5745eb79eb8027ea84b56551970c779033d2daf922b626788ceb180d"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"pantheon","hardwareScope":"generic","platform":"linux/arm64","variant":"gurnard"},"targetKey":"gurnard:pantheon:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2185920712,"desktop":"tuna","digest":"sha256:399368299d4a6e790799bc6a69134c94e94296962a4a3b9c2e70800daeff852a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/gurnard:tuna","repository":"ghcr.io/tuna-os/gurnard","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:5eae2eb22d4cf59a5df226fcf71f862cf889b74e1e7f51d7d5e9c29844c41814","engineRevision":null,"indexDigest":"sha256:f62c4966174468926d3580863bd30d3628ff9027ddc421fa127dcf975f1f44f6","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:399368299d4a6e790799bc6a69134c94e94296962a4a3b9c2e70800daeff852a"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"gurnard"},"targetKey":"gurnard:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":893636840,"desktop":"","digest":"sha256:dceaaf7167d04b33f270953197be70c1d9a044d1b2706ebb3f2226564f1c95f8","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/hummingbird:base","repository":"ghcr.io/tuna-os/hummingbird","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:93458605547708bd4b5c545cdcb2b1d800f900861749cd88d609e03217c244e1","engineRevision":null,"indexDigest":"sha256:e1ee09f7cafd616c97e5ce714f6ffa759843e9c49c3a5cfef0a41206bb1ef492","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:dceaaf7167d04b33f270953197be70c1d9a044d1b2706ebb3f2226564f1c95f8"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"hummingbird"},"targetKey":"hummingbird:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2041768471,"desktop":"cosmic","digest":"sha256:059ab76d0ca01812032533eaef3ecc70bdd1d9933f9b7826e9884e57b28c7aa6","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/hummingbird:cosmic","repository":"ghcr.io/tuna-os/hummingbird","tag":"cosmic"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:e920a29ca56f3e764ebcaf9d54dafd475ca883a4fca52a89fff70c40ba3d4973","engineRevision":null,"indexDigest":"sha256:63384dd0cff362dc0b97bcd3c928b9de23f7fe8e484729f2f35dd7bf6de3aca5","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:059ab76d0ca01812032533eaef3ecc70bdd1d9933f9b7826e9884e57b28c7aa6"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"hummingbird"},"targetKey":"hummingbird:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2137568478,"desktop":"gnome","digest":"sha256:0119621e79073c04c92805c6679a5ee42cab62985b87eab68054c230105a2f2d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/hummingbird:gnome","repository":"ghcr.io/tuna-os/hummingbird","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:dbb78f9c5c3454b8ea0b4a1c64d476ab7c8346e563c8ec4e8736a9ee70d5693f","engineRevision":null,"indexDigest":"sha256:0708e8040063e6eedf18184803b778bf967ec910e487274dc0de3999af526fbf","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:0119621e79073c04c92805c6679a5ee42cab62985b87eab68054c230105a2f2d"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"hummingbird"},"targetKey":"hummingbird:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1930352091,"desktop":"tuna","digest":"sha256:50a6517f57d6b0c793224b9e2fb168844153f63194eb43ddeaa1eab9ba371100","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/hummingbird:tuna","repository":"ghcr.io/tuna-os/hummingbird","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:5c5fb288b9a94dc0127320850d67245c13a2a8b73cf1952b74a463aa7d8cf14f","engineRevision":null,"indexDigest":"sha256:538e5a5928330ebb64e2179d2891b33a22ca399d306f733457c7af3b33259e34","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:50a6517f57d6b0c793224b9e2fb168844153f63194eb43ddeaa1eab9ba371100"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"hummingbird"},"targetKey":"hummingbird:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1698373932,"desktop":"","digest":"sha256:782ca6353c042f717e862e41843fa3b6f0bb593a3169ec64f56490ef29a006a0","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:base","repository":"ghcr.io/tuna-os/marlin","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:d1939d4302e47b5a62059bfbf74cc116e2fd4d84cb6a143e3f70afdb0cd89d02","engineRevision":null,"indexDigest":"sha256:9dc0243384e5db98a78e160adb8c5ad6a7eba956337ab0b9078b4c3440908b8f","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:782ca6353c042f717e862e41843fa3b6f0bb593a3169ec64f56490ef29a006a0"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1538942389,"desktop":"","digest":"sha256:d729448738c8e25d03c5cdb3c5301265014b0940c60625b63dd3f8c046e473bf","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:base","repository":"ghcr.io/tuna-os/marlin","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:db6dc2dcfa84524b62af37d793fc1c7a06eb74ab9822e1e9a16629893ef6dc7a","engineRevision":null,"indexDigest":"sha256:9dc0243384e5db98a78e160adb8c5ad6a7eba956337ab0b9078b4c3440908b8f","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:d729448738c8e25d03c5cdb3c5301265014b0940c60625b63dd3f8c046e473bf"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"marlin"},"targetKey":"marlin:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3334985407,"desktop":"cosmic","digest":"sha256:a54c3efe2c642a110a861b92b0b958dd80fe20bcc697a25bb3a05eaeda3adf37","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:cosmic-cachyos","repository":"ghcr.io/tuna-os/marlin","tag":"cosmic-cachyos"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:ca96b84e86617da9a80aad84fb8bcde2f8f9deebdf3d270fb91f4ec06a26b95c","engineRevision":null,"indexDigest":"sha256:ba968a762f01e11be4680c8be3bd0f0f37b02db90c8ea0faf3d5d8dd8c6104ec","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:a54c3efe2c642a110a861b92b0b958dd80fe20bcc697a25bb3a05eaeda3adf37"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic-cachyos","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:cosmic-cachyos:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3846726103,"desktop":"cosmic","digest":"sha256:3746c653ff0ec9e0efad948308694dd3dd1cb538259e32e8c7c4e91c5740c232","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:cosmic-nvidia","repository":"ghcr.io/tuna-os/marlin","tag":"cosmic-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"marlin:cosmic:linux/amd64","isoDigest":"sha256:4728da446e8679e89ae8a01b6d80877c44327e448a45058c4e86f8891bc825a3","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43654380939,"sha":"ae345a0a74724a88d7378fdfc93df599744d715b","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-15T01:35:40Z","reason":null,"receiptDigest":"sha256:5fc21622debdc9b82033ff67ad0f59018629760365246602b977b30ed63aaed3","receiptImageDigest":"sha256:44cd3761f44c234edee43028c5cfe9ad97f11985e460941e075663c77bf44c25","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:17eb1c5232f56023576c51adeede66af9395080c0a11e6a95b9a10c67e669324","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:0193d3a9d81bb0316bea5e7a5d6a599cd93b15ae8865768b3b7b33f92262e70a","installerRevision":"sha256:4170e55bcf2ae01ec21ffd2c17a52228e4ffc779f6a4802a498fb3c78a06aa99","liveOverlayBaseDigest":"sha256:3746c653ff0ec9e0efad948308694dd3dd1cb538259e32e8c7c4e91c5740c232","liveOverlayDigest":"sha256:48d42d86c8c6235edec4a79cf32bc648e69d7a3cba545a68f17a117643c74b87","platformManifestDigest":"sha256:3746c653ff0ec9e0efad948308694dd3dd1cb538259e32e8c7c4e91c5740c232"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:cosmic-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2604802283,"desktop":"cosmic","digest":"sha256:2a312d04d76784a543f473626617318d8ede0954cea5ac8f53193abf708d978f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:cosmic","repository":"ghcr.io/tuna-os/marlin","tag":"cosmic"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:4728da446e8679e89ae8a01b6d80877c44327e448a45058c4e86f8891bc825a3","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43654380939,"sha":"ae345a0a74724a88d7378fdfc93df599744d715b","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-15T01:35:40Z","reason":null,"receiptDigest":"sha256:5fc21622debdc9b82033ff67ad0f59018629760365246602b977b30ed63aaed3","receiptImageDigest":"sha256:44cd3761f44c234edee43028c5cfe9ad97f11985e460941e075663c77bf44c25","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:3e5a7fff45fe6ba2cc4a1b9c18569107ded43b792d241a25dd7a660fda6ee055","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:070db8cdd86926ae5866acce6604437ce6b2e3ad16fa4facc245dd95193f1cfc","installerRevision":"sha256:4170e55bcf2ae01ec21ffd2c17a52228e4ffc779f6a4802a498fb3c78a06aa99","liveOverlayBaseDigest":"sha256:44cd3761f44c234edee43028c5cfe9ad97f11985e460941e075663c77bf44c25","liveOverlayDigest":"sha256:df3c19e40ab4da865d03c79dc87d7aa4c6623b4f7201ed908a9f3e39d065c65f","platformManifestDigest":"sha256:44cd3761f44c234edee43028c5cfe9ad97f11985e460941e075663c77bf44c25"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3346324010,"desktop":"gnome","digest":"sha256:afa91c5ef009dfcacbd6010207876699dd89ade8e1351ae0f8326e7c696ea18c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:gnome-cachyos","repository":"ghcr.io/tuna-os/marlin","tag":"gnome-cachyos"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c70e3cb967bc7baa8d3da1b8e01faae0570722b609302a760e580ec6ec75b818","engineRevision":null,"indexDigest":"sha256:98d6a35b8be0b0c3cd905dc287ae036fdc4fbd17642cfeebfbe7e04e151fe1e6","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:afa91c5ef009dfcacbd6010207876699dd89ade8e1351ae0f8326e7c696ea18c"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-cachyos","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:gnome-cachyos:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3855919630,"desktop":"gnome","digest":"sha256:69fb5c04ae8765cea616b51d75fd99e676848d2981b3757808d149c24cfb5fa5","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:gnome-nvidia","repository":"ghcr.io/tuna-os/marlin","tag":"gnome-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"marlin:gnome:linux/amd64","isoDigest":"sha256:d25cd3b19f1a07a325e531a9aa6a76c8154f848028f305e6234aa5ad3ccd85a9","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":42193686727,"sha":"e4ea9748a0f9bea4d800465f51fec9e72c96b42c","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-06T10:52:25Z","reason":null,"receiptDigest":"sha256:b498c186bd64b6de251b70dddb329ad90021f53d85d795009cb68f6667085dd8","receiptImageDigest":"sha256:b71d6ab6e652624676803bfc2f04b985a88c48aa138be84eef42fe5a222d83eb","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:73089995c5508a23aae8fff6c5cb719b5e1e377d0474792851a700ca94fb4329","engineRevision":"sha256:ca5a07efa6b4dbb145d15c32a777de34c3d9a984f83f6fe8e236ffe5a9038aad","indexDigest":"sha256:6b57c65477f79f07396094e3a7c11917db4de637216ba8c846c05bd4c3b93f4f","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:69fb5c04ae8765cea616b51d75fd99e676848d2981b3757808d149c24cfb5fa5","liveOverlayDigest":"sha256:0431506205b78be792b80645a3f9437b61318524e6e6792cc4fcb866b6f2a156","platformManifestDigest":"sha256:69fb5c04ae8765cea616b51d75fd99e676848d2981b3757808d149c24cfb5fa5"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:gnome-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2585616855,"desktop":"gnome","digest":"sha256:b8014cdefe201d84767d521bdaab80c3da6fada3cd2123f48e509dfbf6cbdb5a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:gnome","repository":"ghcr.io/tuna-os/marlin","tag":"gnome"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:d25cd3b19f1a07a325e531a9aa6a76c8154f848028f305e6234aa5ad3ccd85a9","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":42193686727,"sha":"e4ea9748a0f9bea4d800465f51fec9e72c96b42c","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-06T10:52:25Z","reason":null,"receiptDigest":"sha256:b498c186bd64b6de251b70dddb329ad90021f53d85d795009cb68f6667085dd8","receiptImageDigest":"sha256:b71d6ab6e652624676803bfc2f04b985a88c48aa138be84eef42fe5a222d83eb","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:9e1990c1a2fc2615bce8eba94ebe29bbf949278310626b7e77364b553faa7080","engineRevision":"sha256:ca5a07efa6b4dbb145d15c32a777de34c3d9a984f83f6fe8e236ffe5a9038aad","indexDigest":"sha256:244496340ec984f13ce038ca195ad724f5505cfb7cc415af80776ea8def5d0d1","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:b71d6ab6e652624676803bfc2f04b985a88c48aa138be84eef42fe5a222d83eb","liveOverlayDigest":"sha256:8317c1621a3a569553317f157a742cb19973e17cd4eb861168eba4e1a401ae61","platformManifestDigest":"sha256:b71d6ab6e652624676803bfc2f04b985a88c48aa138be84eef42fe5a222d83eb"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2522008507,"desktop":"gnome","digest":"sha256:a3b41739aefaddb1f4ae86ebf88e72f1c394d847970fec39699d93a1307855fc","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:gnome","repository":"ghcr.io/tuna-os/marlin","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f09785453ef87bebe93cabce874f0c49373b587996c04240f815ad8f17ac31c0","engineRevision":null,"indexDigest":"sha256:57e7b7964391e3c56af72f4f2402cdcab11974f98d4cca44ce8f62c47a10458b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:a3b41739aefaddb1f4ae86ebf88e72f1c394d847970fec39699d93a1307855fc"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome","hardwareScope":"generic","platform":"linux/arm64","variant":"marlin"},"targetKey":"marlin:gnome:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3305365822,"desktop":"kde","digest":"sha256:95b14d48242bcaa39e4d7bdffae5595f04a0389818d2fd76675c92df5e34ef2f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:kde-cachyos","repository":"ghcr.io/tuna-os/marlin","tag":"kde-cachyos"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:3c9bcf7f25390d5c66e92b7e8d9f03863bc93e027625691d2e0cd6a5b38dfb6c","engineRevision":null,"indexDigest":"sha256:26605c5650d93e1c46e38ab9ccd7619720b1b2319a058e55e2a1f2399d3b661c","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:95b14d48242bcaa39e4d7bdffae5595f04a0389818d2fd76675c92df5e34ef2f"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-cachyos","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:kde-cachyos:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3815004882,"desktop":"kde","digest":"sha256:7c39d7b8e84ae31930a33291f4fb91383976cfa251783cec1af94aa0d15ab485","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:kde-nvidia","repository":"ghcr.io/tuna-os/marlin","tag":"kde-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"marlin:kde:linux/amd64","isoDigest":"sha256:1a3da76fd9b2c792ac73c96fdf2ff33f076736f7a039b3fa9a673ed4931f9f6c","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43802703619,"sha":"79f5979d951f65ebc6a95dc27b0db8320834bbf3","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T06:10:04Z","reason":null,"receiptDigest":"sha256:09d2041d9c546a524828316280459548fa17addf14546cd8d1a7f3eb40d65b04","receiptImageDigest":"sha256:f7b72883eab4c4644d73b51c7dbaa9644efa66bf9ef28169f68928e9d06199e9","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6446649ded6c511dbe82c60fbd684f7c4464243070790a207b9b801c1082b7fa","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:dc07ad7e002e6adf25a0c5b6b05d6688dc0d16e2a6a7c0a9a6412fbe01b1c794","installerRevision":"sha256:4c76e9ca635c52693ee432fffb17573fe05dd5bf7f136761c2749b6a57788a16","liveOverlayBaseDigest":"sha256:7c39d7b8e84ae31930a33291f4fb91383976cfa251783cec1af94aa0d15ab485","liveOverlayDigest":"sha256:be67feb5174052dff756a3a98604c870d980078af26610aa75dd8dc6b61062f7","platformManifestDigest":"sha256:7c39d7b8e84ae31930a33291f4fb91383976cfa251783cec1af94aa0d15ab485"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:kde-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2544525656,"desktop":"kde","digest":"sha256:274e1afb2f3d58d83384d0c203f9beabddc19902e5d837d04a2bb8adb0dcc76e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:kde","repository":"ghcr.io/tuna-os/marlin","tag":"kde"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:1a3da76fd9b2c792ac73c96fdf2ff33f076736f7a039b3fa9a673ed4931f9f6c","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43802703619,"sha":"79f5979d951f65ebc6a95dc27b0db8320834bbf3","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T06:10:04Z","reason":null,"receiptDigest":"sha256:09d2041d9c546a524828316280459548fa17addf14546cd8d1a7f3eb40d65b04","receiptImageDigest":"sha256:f7b72883eab4c4644d73b51c7dbaa9644efa66bf9ef28169f68928e9d06199e9","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:20d4a69f0f4081728b42e8e6f8d6d5f4a78c03b59acd1ecde582b249495ad76b","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:2077b434805afbaae5cc0cb170c476d7287e09c47c51f5403ce7fda72b7d921e","installerRevision":"sha256:4c76e9ca635c52693ee432fffb17573fe05dd5bf7f136761c2749b6a57788a16","liveOverlayBaseDigest":"sha256:f7b72883eab4c4644d73b51c7dbaa9644efa66bf9ef28169f68928e9d06199e9","liveOverlayDigest":"sha256:a09b058122aeec06172454adf9762972e1747d9332dbfb27ef244f7a175928ee","platformManifestDigest":"sha256:f7b72883eab4c4644d73b51c7dbaa9644efa66bf9ef28169f68928e9d06199e9"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2816811976,"desktop":"niri","digest":"sha256:28cc679310a41095c0b84d2223649cf0682fd7d1a7da2b4a9206f1027b618616","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:niri-cachyos","repository":"ghcr.io/tuna-os/marlin","tag":"niri-cachyos"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f662025c592cb453d2ff48adfaef170b38959ad80a99ce600e9031de80f94975","engineRevision":null,"indexDigest":"sha256:b9a92aefbdc50ba048181ee14aabca26cec6b2d6e670c4940068d28ca2880313","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:28cc679310a41095c0b84d2223649cf0682fd7d1a7da2b4a9206f1027b618616"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri-cachyos","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:niri-cachyos:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3328771355,"desktop":"niri","digest":"sha256:6bc50d180e132286658a4146b5c35ea29e020d48eb122e3cb9909b10c2d3b656","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:niri-nvidia","repository":"ghcr.io/tuna-os/marlin","tag":"niri-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"marlin:niri:linux/amd64","isoDigest":"sha256:9debc653ba97368d9395b912d44df977a15d647192bfb6f57d9e4f31e7cd194f","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44587507502,"sha":"c95c720eadb2df56753c2281a6cd002be4b133e4","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-19T20:27:52Z","reason":null,"receiptDigest":"sha256:e75dee133728be9fb1828156177749b822f60f8bcc70fc3ddf96b0ead9f58104","receiptImageDigest":"sha256:e8156e79b7d276286f7ee79d52a552981c86a6b3a92a160a158b385041e449a7","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:7fa12cc581e2c16ca2035d01bd47ae1d1494363be1f986c7563b144f4b49a6d3","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":"sha256:aef0fdfbcb5c2d5708d43e3321f9e7e8c541aee7814f4a897c756326df4628b3","installerRevision":"sha256:2c2ead817afe45a81dab766fb8f2cd7b6aca1175ab1f195fc7bbfc5696490a05","liveOverlayBaseDigest":"sha256:6bc50d180e132286658a4146b5c35ea29e020d48eb122e3cb9909b10c2d3b656","liveOverlayDigest":"sha256:8350a8fce141926457ecdfc4906220857e71bd97830e57cc7bd54a74d2abb206","platformManifestDigest":"sha256:6bc50d180e132286658a4146b5c35ea29e020d48eb122e3cb9909b10c2d3b656"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:niri-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2087988720,"desktop":"niri","digest":"sha256:bc5a233902e668e716c5c601e000586cb7eb2d38ac5ae21d86623b5df5b7d554","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:niri","repository":"ghcr.io/tuna-os/marlin","tag":"niri"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:9debc653ba97368d9395b912d44df977a15d647192bfb6f57d9e4f31e7cd194f","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44587507502,"sha":"c95c720eadb2df56753c2281a6cd002be4b133e4","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-19T20:27:52Z","reason":null,"receiptDigest":"sha256:e75dee133728be9fb1828156177749b822f60f8bcc70fc3ddf96b0ead9f58104","receiptImageDigest":"sha256:e8156e79b7d276286f7ee79d52a552981c86a6b3a92a160a158b385041e449a7","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:35541b3ec08ea0116c14f9e1fa2f8c5894dc7f1c312916694d1a13262ce59540","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":"sha256:75b1aa364add48686132276cf5e93b5b21f444a8c41cafd9b167a28fae3b2241","installerRevision":"sha256:2c2ead817afe45a81dab766fb8f2cd7b6aca1175ab1f195fc7bbfc5696490a05","liveOverlayBaseDigest":"sha256:e8156e79b7d276286f7ee79d52a552981c86a6b3a92a160a158b385041e449a7","liveOverlayDigest":"sha256:7f516c51c761891ee5d96ecabdf3cea298f56fd70a25c993bf65ea161db2a843","platformManifestDigest":"sha256:e8156e79b7d276286f7ee79d52a552981c86a6b3a92a160a158b385041e449a7"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:niri:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2339531882,"desktop":"pantheon","digest":"sha256:9167640f604617cef8656023d9c0c1122abf351ef9cfac4fa013355b85cb30dd","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:pantheon","repository":"ghcr.io/tuna-os/marlin","tag":"pantheon"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:ea8fd2042cc4900e31bcf9d10e2ed7087d002ed0580a9dd67858b25e02d0247a","engineRevision":null,"indexDigest":"sha256:992f5960ce4fe9ae06e9a368460d04ee827e2803a89fdb7c7c28e262fe873681","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:9167640f604617cef8656023d9c0c1122abf351ef9cfac4fa013355b85cb30dd"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"pantheon","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:pantheon:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2907708718,"desktop":"tuna","digest":"sha256:a5efd48646ed7c5614deb9973516a6f9e0decf73a25658f6ef053834d6ee0d61","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:tuna","repository":"ghcr.io/tuna-os/marlin","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:cc4390056462d804cf8a2418a3ff2b665f619c228645114bee82a8ab43378532","engineRevision":null,"indexDigest":"sha256:faa36fa656c516457ef47127939ee24e5e5439f983c4707238f040652cdc5886","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:a5efd48646ed7c5614deb9973516a6f9e0decf73a25658f6ef053834d6ee0d61"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2646112836,"desktop":"xfce","digest":"sha256:9e552700d8a3fcb343cc32453574b4b4566c7f99c88a3cc50ee5667652e7cb24","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:xfce-cachyos","repository":"ghcr.io/tuna-os/marlin","tag":"xfce-cachyos"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:b318b91312d5e2829ba219573dd76f6813a080622758e9e67c56ccd4938ed5c1","engineRevision":null,"indexDigest":"sha256:483333f08bfdb03054a947a179818a861045e57a7300a7aaadc68f4300851f49","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:9e552700d8a3fcb343cc32453574b4b4566c7f99c88a3cc50ee5667652e7cb24"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-cachyos","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:xfce-cachyos:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3157655110,"desktop":"xfce","digest":"sha256:ab209f8dae7b8e73f1906a95de787586122b931447fbb5dcbcdd0380eaf5dc64","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:xfce-nvidia","repository":"ghcr.io/tuna-os/marlin","tag":"xfce-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"marlin:xfce:linux/amd64","isoDigest":"sha256:cac2b2b5c6adaf68d15f2c800764ddd0b3ce08781ebffff129d5fc1ad5bdd89a","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43782928046,"sha":"b4b771786b6f009a82ccff7f421d8575ff09038d","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T02:48:46Z","reason":null,"receiptDigest":"sha256:32c353b0e77f389e601e09602015d310834afc58a49dca94f168b85d58cd3d9d","receiptImageDigest":"sha256:15121a4a975e48eeca8ffdd746e6785094ae818b6b2d9541c818dffe3b40f404","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:a9a714a16e15789c03cf558b73cfbbf6ab36c381db57e0ff1864363a52d9a3f1","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:0e5a1bab98f0f1ef4ec1478496aff2596b038735c9aa9692840d11d817639822","installerRevision":"sha256:1333f2fb7c44f20be82cee46cbc23b0eebc19a8be7e3f31f7e8739036ff772a3","liveOverlayBaseDigest":"sha256:ab209f8dae7b8e73f1906a95de787586122b931447fbb5dcbcdd0380eaf5dc64","liveOverlayDigest":"sha256:18c3b4d92ee28271ca89bad63cf6b641a0523e6dc12adc7aaa00d357438b11a1","platformManifestDigest":"sha256:ab209f8dae7b8e73f1906a95de787586122b931447fbb5dcbcdd0380eaf5dc64"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:xfce-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1915545090,"desktop":"xfce","digest":"sha256:1cc0c7b5f85f95c5a89e263dd370977f017a41f0010f55218f89f14384d79840","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"pacman","repoFamily":"arch"},"publication":{"ref":"ghcr.io/tuna-os/marlin:xfce","repository":"ghcr.io/tuna-os/marlin","tag":"xfce"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:cac2b2b5c6adaf68d15f2c800764ddd0b3ce08781ebffff129d5fc1ad5bdd89a","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43782928046,"sha":"b4b771786b6f009a82ccff7f421d8575ff09038d","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T02:48:46Z","reason":null,"receiptDigest":"sha256:32c353b0e77f389e601e09602015d310834afc58a49dca94f168b85d58cd3d9d","receiptImageDigest":"sha256:15121a4a975e48eeca8ffdd746e6785094ae818b6b2d9541c818dffe3b40f404","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:08cfc29fa70e8d25aebc8a21de7cecb4f49ab934db9b8d0d2a5c865d272e4b72","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:e2159afc578488f992f5fdc1db8f7717d943f4b28c1ee0e47284bb4ad98dae45","installerRevision":"sha256:1333f2fb7c44f20be82cee46cbc23b0eebc19a8be7e3f31f7e8739036ff772a3","liveOverlayBaseDigest":"sha256:15121a4a975e48eeca8ffdd746e6785094ae818b6b2d9541c818dffe3b40f404","liveOverlayDigest":"sha256:6bbb42ad6c761ff742647c6dd73d07c321c87efcb5fdcac9691ac8679d0a5140","platformManifestDigest":"sha256:15121a4a975e48eeca8ffdd746e6785094ae818b6b2d9541c818dffe3b40f404"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"marlin"},"targetKey":"marlin:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1730940646,"desktop":"","digest":"sha256:42487791577169b857ec264c75ee899127ed35de1120878c05f5f845ffc0993a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"zypper","repoFamily":"opensuse"},"publication":{"ref":"ghcr.io/tuna-os/sailfin:base","repository":"ghcr.io/tuna-os/sailfin","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:362d7863b1d541d99dfc825fe01d3ec1bd8d260604d6b72e32df12dbe765b0ea","engineRevision":null,"indexDigest":"sha256:44316e2290566626c70fe98ca8c890cd50efb2c5258544b803343beedad4fe32","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:42487791577169b857ec264c75ee899127ed35de1120878c05f5f845ffc0993a"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"sailfin"},"targetKey":"sailfin:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1731133830,"desktop":"","digest":"sha256:9aef3c269654ddfb7ae405371c91a47c54eaa78b21f038c2616ecf0e3d9d5a36","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"zypper","repoFamily":"opensuse"},"publication":{"ref":"ghcr.io/tuna-os/sailfin:base","repository":"ghcr.io/tuna-os/sailfin","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:607573d8be43d2888f9ad42704bb8da63df2612b5302aafefa958a3d4e36ac20","engineRevision":null,"indexDigest":"sha256:44316e2290566626c70fe98ca8c890cd50efb2c5258544b803343beedad4fe32","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:9aef3c269654ddfb7ae405371c91a47c54eaa78b21f038c2616ecf0e3d9d5a36"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"sailfin"},"targetKey":"sailfin:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2058831140,"desktop":"cosmic","digest":"sha256:3740979723dc61987c0d01e99043ef3363ec6121b31dfc603ce18507aaa62782","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"zypper","repoFamily":"opensuse"},"publication":{"ref":"ghcr.io/tuna-os/sailfin:cosmic","repository":"ghcr.io/tuna-os/sailfin","tag":"cosmic"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:0890afbe0b401b5c231cfef40242c21ee2c5a3f5b2887314b9732e2117d1bfff","engineRevision":null,"indexDigest":"sha256:4142c3e418fc04f15b82a57bed765acfd17b9bf2231c4c6ebfebff7f78b9f838","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:3740979723dc61987c0d01e99043ef3363ec6121b31dfc603ce18507aaa62782"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"sailfin"},"targetKey":"sailfin:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2130747875,"desktop":"gnome","digest":"sha256:4c6f1aec5fe1862aea6379597ce2a46974ea998b7a68c17d68a87df3fb78ea83","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"zypper","repoFamily":"opensuse"},"publication":{"ref":"ghcr.io/tuna-os/sailfin:gnome","repository":"ghcr.io/tuna-os/sailfin","tag":"gnome"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:6a80a046ca5cceede2bf284c5b75f55b1725b9d4ec2847cbba4ffb8566b2ce1b","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43156118769,"sha":"d29b5e92b1b5340de08079bf223e3cd18a93ba11","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-12T06:15:55Z","reason":null,"receiptDigest":"sha256:30b0bfaade815d07faee41f0c9d8737ff908e344e49280782f1ced05e63e88de","receiptImageDigest":"sha256:c847dcdc74d0521adec00c2fac7020fdcc4b6ea27e9c239df6cccf859be2c014","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:15b2a2e874dcd12697a4bf803c73bb0517300be4491736b988051d0cf9730913","engineRevision":"sha256:0d7d21ccf19fb0b6f8578f34bcc085578ee698ea2db6f075e255ea992599d26a","indexDigest":"sha256:3c2556edc8e56a5de29e57868d3820107e4e7efc7f4fecb4c5600dddd023b0db","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:c847dcdc74d0521adec00c2fac7020fdcc4b6ea27e9c239df6cccf859be2c014","liveOverlayDigest":"sha256:b8120174d410b850c045f0cfa7c88a247204e2e3ecbdbc089568d24cd5ca49c6","platformManifestDigest":"sha256:c847dcdc74d0521adec00c2fac7020fdcc4b6ea27e9c239df6cccf859be2c014"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"sailfin"},"targetKey":"sailfin:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2143248722,"desktop":"gnome","digest":"sha256:174443ac418418d73e3c1727cdd27319d7386a85bba4f6b8cce19aef495c1ed9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"zypper","repoFamily":"opensuse"},"publication":{"ref":"ghcr.io/tuna-os/sailfin:gnome","repository":"ghcr.io/tuna-os/sailfin","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6be27abc69fda5549b6fc6ee7368106117b73db31975213c706b3668e56ad760","engineRevision":null,"indexDigest":"sha256:1423144f060b28811d6e40516f5842066e744bdbfa024d2abd6f59263b91446d","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:174443ac418418d73e3c1727cdd27319d7386a85bba4f6b8cce19aef495c1ed9"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome","hardwareScope":"generic","platform":"linux/arm64","variant":"sailfin"},"targetKey":"sailfin:gnome:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2540972990,"desktop":"kde","digest":"sha256:6985a77695c2f1b4d320130a2625e9f341365049e4dcbef23cc3c947969fb937","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"zypper","repoFamily":"opensuse"},"publication":{"ref":"ghcr.io/tuna-os/sailfin:kde","repository":"ghcr.io/tuna-os/sailfin","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2ee5bae0b1af48f2e04db5e6d8b221d0adc853a73d507094e6d96c96a7a3dc76","engineRevision":null,"indexDigest":"sha256:b253a564065a6f3b0b81fe20ca56e3bda7528913caa8a51125ad5230da1399b1","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:6985a77695c2f1b4d320130a2625e9f341365049e4dcbef23cc3c947969fb937"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"sailfin"},"targetKey":"sailfin:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1900675363,"desktop":"niri","digest":"sha256:83ead60478f0a35eac62792583eb01f22946979209c5595149a1f86d949ac689","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"zypper","repoFamily":"opensuse"},"publication":{"ref":"ghcr.io/tuna-os/sailfin:niri","repository":"ghcr.io/tuna-os/sailfin","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:40e92b7e7dde60578a7ea3ed4b798f7c8a89064916cee6db61773fdf57c7b55e","engineRevision":null,"indexDigest":"sha256:db94f946fb39c66e097ec47ac5861cf3428cefd9443c1b48b39acc229f2c98b9","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:83ead60478f0a35eac62792583eb01f22946979209c5595149a1f86d949ac689"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri","hardwareScope":"generic","platform":"linux/amd64","variant":"sailfin"},"targetKey":"sailfin:niri:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2129227519,"desktop":"tuna","digest":"sha256:232ec487c015daa82493e2ea4ff740323f43861a8779fdc3179c702034c67ae4","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"zypper","repoFamily":"opensuse"},"publication":{"ref":"ghcr.io/tuna-os/sailfin:tuna","repository":"ghcr.io/tuna-os/sailfin","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:d646146f06332112eca00ede913d7d511ea33d8ae7b64ef917b95600e192b140","engineRevision":null,"indexDigest":"sha256:6e32c1dd6221b5f66ec7883f504b400ffe965958ff81078ebfe9c8e9ca87bf82","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:232ec487c015daa82493e2ea4ff740323f43861a8779fdc3179c702034c67ae4"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"sailfin"},"targetKey":"sailfin:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1950192221,"desktop":"xfce","digest":"sha256:4e0939945be12e286d4ab5740366c05065f9bd6977cf49368bfbfd087c07dc7a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"zypper","repoFamily":"opensuse"},"publication":{"ref":"ghcr.io/tuna-os/sailfin:xfce","repository":"ghcr.io/tuna-os/sailfin","tag":"xfce"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2caa8af467d134b90cea329385fdc22851ae15f2e20a34969c5d861e25b8c17e","engineRevision":null,"indexDigest":"sha256:eae7adf1660f508ec24b21896b7470e81c2477840cb5230a9cd0d7a65a6c23f1","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:4e0939945be12e286d4ab5740366c05065f9bd6977cf49368bfbfd087c07dc7a"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"sailfin"},"targetKey":"sailfin:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1575894085,"desktop":"","digest":"sha256:1f25a3363d96039a0bc02fc896f9a747dc96062e3369a548945535cb62a75c98","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:base-hwe","repository":"ghcr.io/tuna-os/skipjack","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:d88b8693de024d158ad02c3ea9d94ac3b009b42b587b3c9bf754020b47c1a295","engineRevision":null,"indexDigest":"sha256:e58e5208db1c141516e5b15aecbf31a4fbf3fb5f5cf85424378f60a863199a8b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:1f25a3363d96039a0bc02fc896f9a747dc96062e3369a548945535cb62a75c98"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:base-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1472605930,"desktop":"","digest":"sha256:cd37d2ba688869f6700b32bcd81a93ba981023fab09d70c9f88ff2d8def5f605","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:base-hwe","repository":"ghcr.io/tuna-os/skipjack","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:1e832f6be79232970f1facfde856dd85d3fc55b4db4ac5cd8cf37aba08eb717f","engineRevision":null,"indexDigest":"sha256:e58e5208db1c141516e5b15aecbf31a4fbf3fb5f5cf85424378f60a863199a8b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:cd37d2ba688869f6700b32bcd81a93ba981023fab09d70c9f88ff2d8def5f605"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"skipjack"},"targetKey":"skipjack:base-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2209428546,"desktop":"","digest":"sha256:67b61431257c410fb4f0e0e840ddd2d74732625ef3e336267ea72a6973d26f30","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:base-nvidia","repository":"ghcr.io/tuna-os/skipjack","tag":"base-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:2d80a374f5e4033e7d7ca200a059b2628ba1a7d363c23a8b1f319db70b6afdb9","engineRevision":null,"indexDigest":"sha256:70be6a4b5024da5afd7b6ed8a6bf6faf74d585eb27757a05a9ca8a887981cc9f","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:67b61431257c410fb4f0e0e840ddd2d74732625ef3e336267ea72a6973d26f30"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"base-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:base-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1553558085,"desktop":"","digest":"sha256:9b897c2662566006a8abff06effc8e42ec3b4cf16df98cfee66331e3481612b1","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:base","repository":"ghcr.io/tuna-os/skipjack","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:d776e16d956b5396b5e74956fcbcc4c674eb94f85b72bc128177bb5f6d34a9b9","engineRevision":null,"indexDigest":"sha256:26bb7c98483df5501867bdf218fb55fcaf739350b8b7a78202533a33fa2319be","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:9b897c2662566006a8abff06effc8e42ec3b4cf16df98cfee66331e3481612b1"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1448765675,"desktop":"","digest":"sha256:3ce7ee464af26be7ca5ca149f48f64293e9ebf900b9fc7118d6e5efe1ab0c453","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:base","repository":"ghcr.io/tuna-os/skipjack","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:908f061d0d1eded2de9353d197535f698f73874303c4fa08a4bd9d26e3f8daed","engineRevision":null,"indexDigest":"sha256:26bb7c98483df5501867bdf218fb55fcaf739350b8b7a78202533a33fa2319be","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:3ce7ee464af26be7ca5ca149f48f64293e9ebf900b9fc7118d6e5efe1ab0c453"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"skipjack"},"targetKey":"skipjack:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2018414852,"desktop":"cosmic","digest":"sha256:98f39797c0a981b48bf80c851fef8898ff7ce6d2014b8c7ee4ddfa1229bd1acd","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:cosmic-hwe","repository":"ghcr.io/tuna-os/skipjack","tag":"cosmic-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:89801ba30562509ff69e035288fc60f0ca406296a65f2ad469b6c04c2c512c59","engineRevision":null,"indexDigest":"sha256:9992b38dfd878c1e69ba9353589ba5fb231154c819905c731906379f218bf8e3","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:98f39797c0a981b48bf80c851fef8898ff7ce6d2014b8c7ee4ddfa1229bd1acd"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"cosmic-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:cosmic-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2587240742,"desktop":"cosmic","digest":"sha256:4e88160d3757e08f2edaaa925ffade01b4f67d65ebf16e722010dd92632e4e7f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:cosmic-nvidia","repository":"ghcr.io/tuna-os/skipjack","tag":"cosmic-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"skipjack:cosmic:linux/amd64","isoDigest":"sha256:c5a158dc2034256531b893cc13cc90fdd7148bb37db0a80d2e15e968cb488e8c","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43183962314,"sha":"ae253e6c4d77a80f61b71588b192be14645fe7ae","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-12T10:16:05Z","reason":null,"receiptDigest":"sha256:094c21a5087a031cd1f9f96839d239a6aa4115964fa75c3cb4a0efdc58cacd99","receiptImageDigest":"sha256:410a93564c8eab089d00b3c109017c4ef2baa225ab1adc6c7da971a128497067","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:8629d1dacada8f440a853675e2b5d40ac817dc7d2eaaed3d5c86496d1a8b6b4e","engineRevision":"sha256:0d7d21ccf19fb0b6f8578f34bcc085578ee698ea2db6f075e255ea992599d26a","indexDigest":"sha256:563b9aee341267921336b08e84d3b61597bd31878561e46f6b4c5f207ffd9560","installerRevision":"sha256:735ea3881ba71bf42d24fdd495f6e31cc6e9c595e024e1f9565fa11fb9e4c22c","liveOverlayBaseDigest":"sha256:4e88160d3757e08f2edaaa925ffade01b4f67d65ebf16e722010dd92632e4e7f","liveOverlayDigest":"sha256:bc5d13df759ddb1fa3b346832cd54845b19f5340a93d28a40d901d4d489edc73","platformManifestDigest":"sha256:4e88160d3757e08f2edaaa925ffade01b4f67d65ebf16e722010dd92632e4e7f"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"cosmic-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:cosmic-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2025607143,"desktop":"cosmic","digest":"sha256:f4c27b8f6ddc7b4f7acd64280b310a26d44b124903fe859462ffbbfa9f9f37bb","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:cosmic","repository":"ghcr.io/tuna-os/skipjack","tag":"cosmic"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:c5a158dc2034256531b893cc13cc90fdd7148bb37db0a80d2e15e968cb488e8c","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43183962314,"sha":"ae253e6c4d77a80f61b71588b192be14645fe7ae","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-12T10:16:05Z","reason":null,"receiptDigest":"sha256:094c21a5087a031cd1f9f96839d239a6aa4115964fa75c3cb4a0efdc58cacd99","receiptImageDigest":"sha256:410a93564c8eab089d00b3c109017c4ef2baa225ab1adc6c7da971a128497067","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:772eb4f3a062bee018d7f6c3d96195deeac494aecf58672eee7f45906c014814","engineRevision":"sha256:0d7d21ccf19fb0b6f8578f34bcc085578ee698ea2db6f075e255ea992599d26a","indexDigest":"sha256:4f9592f673f3fb86133e37658b7eccca6688900bc6eef7cbf55a3b346d1b545d","installerRevision":"sha256:735ea3881ba71bf42d24fdd495f6e31cc6e9c595e024e1f9565fa11fb9e4c22c","liveOverlayBaseDigest":"sha256:410a93564c8eab089d00b3c109017c4ef2baa225ab1adc6c7da971a128497067","liveOverlayDigest":"sha256:0badbeb2aa3f2ec83d0369b51504dbf3e5a550d43abc1434725d40a0a8639da3","platformManifestDigest":"sha256:410a93564c8eab089d00b3c109017c4ef2baa225ab1adc6c7da971a128497067"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2415277540,"desktop":"gnome","digest":"sha256:8a00e3b5f308a7d707b80733827751bcf92a7e07b8400b60a7997c68e03e6cf9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:gnome-hwe","repository":"ghcr.io/tuna-os/skipjack","tag":"gnome-hwe"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:12d82aeea8f16ef2ea4bba0c733b7726193c42507c09faf0014dee2ed528bac9","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43156104464,"sha":"d29b5e92b1b5340de08079bf223e3cd18a93ba11","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-12T06:26:19Z","reason":null,"receiptDigest":"sha256:d47c04b794c9b4ea35aa56ddd10a8f2d8988a894f5948404428afe96d5e78a91","receiptImageDigest":"sha256:0b6b3e023ea9b92b99b79024db89a890e8f75e91245a0d2708037b0f6dfaa148","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:0ecfaedb02ae31049c6c891f65600de52de4a6f4e69eceeb3f4c83bae7be67be","engineRevision":"sha256:0d7d21ccf19fb0b6f8578f34bcc085578ee698ea2db6f075e255ea992599d26a","indexDigest":"sha256:5c9579b9dd4d1524b2cc741c3bfc83a6c43815fe2fccb7b9c6ee11cc3c5d2ac6","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:0b6b3e023ea9b92b99b79024db89a890e8f75e91245a0d2708037b0f6dfaa148","liveOverlayDigest":"sha256:90e6df75917bd45e40ebcda96fcdb4dd1915fd9e1b4ea0c4dbabdc2b5a1ad1bb","platformManifestDigest":"sha256:0b6b3e023ea9b92b99b79024db89a890e8f75e91245a0d2708037b0f6dfaa148"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:gnome-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2415274191,"desktop":"gnome","digest":"sha256:79e07fe5463a948396926f85afb8cb9929889a0bee455e1e1a7982e1b7c8fba8","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:gnome-hwe","repository":"ghcr.io/tuna-os/skipjack","tag":"gnome-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:36edefa0534c3c40d97d27ebf8329d085e2e43029fef5c3e749d92c4cafd04cb","engineRevision":null,"indexDigest":"sha256:9d83bffeddefc67b2a604c2b4a17f04181861726e60de442ae985548b7a4cc00","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:79e07fe5463a948396926f85afb8cb9929889a0bee455e1e1a7982e1b7c8fba8"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"skipjack"},"targetKey":"skipjack:gnome-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3049629413,"desktop":"gnome","digest":"sha256:9a233e3a5a665734d74847af185a2ff3666cbce295e6ec5c8186b224a215e066","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:gnome-nvidia","repository":"ghcr.io/tuna-os/skipjack","tag":"gnome-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"skipjack:gnome:linux/amd64","isoDigest":"sha256:bb68387f392860560a0320552c5046bf3fac0d335441991c8bbf09cb45ecf0ee","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":42936641805,"sha":"bc990cb4a2598e9386945fdf8174f10675cc29a1","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-11T03:07:30Z","reason":null,"receiptDigest":"sha256:5017c5b42e6a3749919c5fdc384992876e9ed274fbdf13240454df7f9a2dab72","receiptImageDigest":"sha256:5edcb582bc2a86d932aab2b8ca3c6d27ecb88608573cda3883fcbfc15922177c","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:e14b0857f0d3a16b3a2a58f71e86635f7cf6efd1a7d9a11caeb560c90037758b","engineRevision":"sha256:5f2b637d06bf2d954e71bff4f362586e880ffa183c7e841789334ccf09786d17","indexDigest":"sha256:6eccb7709cc0265bc260e879666ae51c4b8d782890078b13cb3fb150f519e815","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:9a233e3a5a665734d74847af185a2ff3666cbce295e6ec5c8186b224a215e066","liveOverlayDigest":"sha256:e2a038f831581ce96df0d93a543c947a286945cfd2b44bff72d7d6d864c43b38","platformManifestDigest":"sha256:9a233e3a5a665734d74847af185a2ff3666cbce295e6ec5c8186b224a215e066"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"gnome-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:gnome-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2421946366,"desktop":"gnome","digest":"sha256:6c0510fa8ea373693c98c5faa420e29c3b1257a7bfee1b1c7d8746ee07896531","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:gnome","repository":"ghcr.io/tuna-os/skipjack","tag":"gnome"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:bb68387f392860560a0320552c5046bf3fac0d335441991c8bbf09cb45ecf0ee","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":42936641805,"sha":"bc990cb4a2598e9386945fdf8174f10675cc29a1","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-11T03:07:30Z","reason":null,"receiptDigest":"sha256:5017c5b42e6a3749919c5fdc384992876e9ed274fbdf13240454df7f9a2dab72","receiptImageDigest":"sha256:5edcb582bc2a86d932aab2b8ca3c6d27ecb88608573cda3883fcbfc15922177c","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:0ba29e87e0401d4c181a8d843f78f973ed8f210778f9ea6f9bab417a80f06f4b","engineRevision":"sha256:5f2b637d06bf2d954e71bff4f362586e880ffa183c7e841789334ccf09786d17","indexDigest":null,"installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:5edcb582bc2a86d932aab2b8ca3c6d27ecb88608573cda3883fcbfc15922177c","liveOverlayDigest":"sha256:7c8908dbb6aa9adc291b6b7732bf338ad64ba40141d12db26b1f1a9deb581b8c","platformManifestDigest":"sha256:5edcb582bc2a86d932aab2b8ca3c6d27ecb88608573cda3883fcbfc15922177c"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2421943353,"desktop":"gnome","digest":"sha256:92a06b0f79c044c8e50ee6d0f0bb003671dcb323dac91b525e38933916647c73","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:gnome","repository":"ghcr.io/tuna-os/skipjack","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:38742d6e63e24907fef9b98271a562b5a49caa8f9399ae08a0df437eaacd6e05","engineRevision":null,"indexDigest":"sha256:3ce0ea721a4cb2b323a70052017fd95acb0a6a1af99d6f486687af0a887ca8fc","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:92a06b0f79c044c8e50ee6d0f0bb003671dcb323dac91b525e38933916647c73"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"skipjack"},"targetKey":"skipjack:gnome:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3107381998,"desktop":"kde","digest":"sha256:0eb1f0484a875f357eae2a7dc622d6c308de929c367e9d2eebc3ef5a2835eb6b","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:kde-hwe","repository":"ghcr.io/tuna-os/skipjack","tag":"kde-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:9b20172d6613d9478f3a4d12463f3f312831b5d04af919176b938274a74581ce","engineRevision":null,"indexDigest":"sha256:8b7d12b8ea8b2ece7a7e199d63bbebd39391029267fb94db7e71c65565581a55","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:0eb1f0484a875f357eae2a7dc622d6c308de929c367e9d2eebc3ef5a2835eb6b"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"kde-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:kde-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2972741238,"desktop":"kde","digest":"sha256:17e6ffcdd35ca330dfeeb2a80c7fac1868a799963bda08481fef009f33c10f8c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:kde-hwe","repository":"ghcr.io/tuna-os/skipjack","tag":"kde-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:d34650897478128a37a55cabf1c6380262161f0d9d4cacd34faa27c07a935b76","engineRevision":null,"indexDigest":"sha256:8b7d12b8ea8b2ece7a7e199d63bbebd39391029267fb94db7e71c65565581a55","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:17e6ffcdd35ca330dfeeb2a80c7fac1868a799963bda08481fef009f33c10f8c"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"skipjack"},"targetKey":"skipjack:kde-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3741210527,"desktop":"kde","digest":"sha256:d7d481744e68692efc295495581838938daeedfd3769fdc1e2583d7b50cd7057","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:kde-nvidia","repository":"ghcr.io/tuna-os/skipjack","tag":"kde-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"skipjack:kde:linux/amd64","isoDigest":"sha256:a8b15543bc8a3aa0b1a42a3100b4dff4e0357c7c1835724f834402a35614f72e","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43829340725,"sha":"68c1cdc59889e62ec39f914e7d6015ebc8e0b775","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T10:50:51Z","reason":null,"receiptDigest":"sha256:e53d066cc7b89e2581fb023033d25036d11ce076907840d6e7bcf4c57084782c","receiptImageDigest":"sha256:0b91089799a352821a912b39a23c1b6f18947f16c9585f041a64a263428a027c","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:5d03292456ccfa26b14a91916d0d0687ddc1e18308129b1864662bc84386ffa5","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:b4bd6bb4b6be140f01633168e026a61afaa6e210c058c703b19dccdd04293ea9","installerRevision":"sha256:4c76e9ca635c52693ee432fffb17573fe05dd5bf7f136761c2749b6a57788a16","liveOverlayBaseDigest":"sha256:d7d481744e68692efc295495581838938daeedfd3769fdc1e2583d7b50cd7057","liveOverlayDigest":"sha256:9cdd152ac7bffde0913eda21fa23386b8553d28894cfbdac18f06a5acca34b9f","platformManifestDigest":"sha256:d7d481744e68692efc295495581838938daeedfd3769fdc1e2583d7b50cd7057"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"kde-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:kde-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3113121944,"desktop":"kde","digest":"sha256:fb8859a5d9ce6110f2047f52e5c2811133e4a57970db85e02479d36cbc80b11d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:kde","repository":"ghcr.io/tuna-os/skipjack","tag":"kde"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:a8b15543bc8a3aa0b1a42a3100b4dff4e0357c7c1835724f834402a35614f72e","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43829340725,"sha":"68c1cdc59889e62ec39f914e7d6015ebc8e0b775","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T10:50:51Z","reason":null,"receiptDigest":"sha256:e53d066cc7b89e2581fb023033d25036d11ce076907840d6e7bcf4c57084782c","receiptImageDigest":"sha256:0b91089799a352821a912b39a23c1b6f18947f16c9585f041a64a263428a027c","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6d0362cb09b0fa17d5ad36c9252fcb9d3c8185f9e795fa5879a914e0bc72c3f8","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:93dc54f219b49b03cec457786dd6dd4f283c9a0287a0108eb1a5cf876300a8d0","installerRevision":"sha256:4c76e9ca635c52693ee432fffb17573fe05dd5bf7f136761c2749b6a57788a16","liveOverlayBaseDigest":"sha256:0b91089799a352821a912b39a23c1b6f18947f16c9585f041a64a263428a027c","liveOverlayDigest":"sha256:593d93571801a085bb6c7ed79c2a35b50fda4a47c9950268b9560bf364ced252","platformManifestDigest":"sha256:0b91089799a352821a912b39a23c1b6f18947f16c9585f041a64a263428a027c"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2978879912,"desktop":"kde","digest":"sha256:ce39b828746d902ab04bccbe8ad25066958e160c88aab70d612a741eaa241a0f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:kde","repository":"ghcr.io/tuna-os/skipjack","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:649e52d55c8b8df5ed64b2bff4804ddb830f2750dd4b3b9c6e9559ea9e7f8b6e","engineRevision":null,"indexDigest":"sha256:27aac5c80970962705ff2c784b1d43d7a94c75b85e70e2dfd55ee99de545bd49","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:ce39b828746d902ab04bccbe8ad25066958e160c88aab70d612a741eaa241a0f"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde","hardwareScope":"generic","platform":"linux/arm64","variant":"skipjack"},"targetKey":"skipjack:kde:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1886013133,"desktop":"niri","digest":"sha256:af45eae79e18b4bcd36d9e5131131771c9a069c60eb6f81ca24fff76a7874aff","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:niri-hwe","repository":"ghcr.io/tuna-os/skipjack","tag":"niri-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:96a7fcf49090fb8cac482d1b4481de2fa29153751f5c142b45c719d309885366","engineRevision":null,"indexDigest":"sha256:7f8ec58d37d67ffed5040c532e1bd65cc5a85522923f01015296684d4c66a511","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:af45eae79e18b4bcd36d9e5131131771c9a069c60eb6f81ca24fff76a7874aff"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"niri-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:niri-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1769315623,"desktop":"niri","digest":"sha256:2a59bcdae1252113aac78df78c2061217139e01652b3a7ee3f0828173fa9093c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:niri-hwe","repository":"ghcr.io/tuna-os/skipjack","tag":"niri-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f771fcc615f37c18eaf8de65064abf7d596c335d338a610c6ee79454b81a335c","engineRevision":null,"indexDigest":"sha256:7f8ec58d37d67ffed5040c532e1bd65cc5a85522923f01015296684d4c66a511","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:2a59bcdae1252113aac78df78c2061217139e01652b3a7ee3f0828173fa9093c"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"niri-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"skipjack"},"targetKey":"skipjack:niri-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2452297592,"desktop":"niri","digest":"sha256:ea68280aecf94884435c5337e074a3d218113d234fd9be92f910604532c61bba","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:niri-nvidia","repository":"ghcr.io/tuna-os/skipjack","tag":"niri-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:11749fc6698d65a3dd87f3a54e83b7e0e75586470c6a0a51aa551109b9f4a6dc","engineRevision":null,"indexDigest":"sha256:2a82404f76d27bed92e2c76b1547ddbc963a862d2ff6b8ad0d63ef7c1122713d","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:ea68280aecf94884435c5337e074a3d218113d234fd9be92f910604532c61bba"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"niri-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:niri-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1893003133,"desktop":"niri","digest":"sha256:9c64b88cd4133f53afbf7b39db8b9cd25fcddaa0dcbae2ce5c1e9f0b5dca9d1e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:niri","repository":"ghcr.io/tuna-os/skipjack","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2581450d132ce17c90145260c4ff30d78f95515120aa3e09fc73c1ae0c6a4f31","engineRevision":null,"indexDigest":"sha256:924355596772d2ba9a9d8c2caa06ca5c3716610fc6f8b6089b3813df2bdc4729","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:9c64b88cd4133f53afbf7b39db8b9cd25fcddaa0dcbae2ce5c1e9f0b5dca9d1e"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"niri","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:niri:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1776835698,"desktop":"niri","digest":"sha256:aaeaf4db3294a2012819382b108cf7880d4223cde02ea2ac3054f8abba76f76e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:niri","repository":"ghcr.io/tuna-os/skipjack","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:8519321675416c510884bdfe2322a18434df978797b38243c78762b1c3dfeaf8","engineRevision":null,"indexDigest":"sha256:924355596772d2ba9a9d8c2caa06ca5c3716610fc6f8b6089b3813df2bdc4729","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:aaeaf4db3294a2012819382b108cf7880d4223cde02ea2ac3054f8abba76f76e"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"niri","hardwareScope":"generic","platform":"linux/arm64","variant":"skipjack"},"targetKey":"skipjack:niri:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1830343298,"desktop":"tuna","digest":"sha256:68fe186915138de82ce33eb5e78838bfe9e63b001b6540cf3296982a612ccce9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:tuna","repository":"ghcr.io/tuna-os/skipjack","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:a8dcf7da60a6ed01bcf7d5e5876059774714c078fa304a0d95023e2656c691af","engineRevision":null,"indexDigest":"sha256:00ce939e5a892c13746bfc194e1e7ff1db48699a563055ae2b58c5b91ca6d5f9","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:68fe186915138de82ce33eb5e78838bfe9e63b001b6540cf3296982a612ccce9"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1687980294,"desktop":"xfce","digest":"sha256:713ebb3da0d9af525829d59483d95753f2db3598a8afcdadfdcda9cb6d95b249","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/skipjack:xfce","repository":"ghcr.io/tuna-os/skipjack","tag":"xfce"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:6fd30f211fb1ffe99a22f975d7a1625133c4c162704656eecd2dcbe2080d9245","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44803765481,"sha":"5823657f78d515f3ae5525c4a2b81ad42af9f78b","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-21T00:12:09Z","reason":null,"receiptDigest":"sha256:058a2b79a7563c0cdab007c76df049088a40c514ba9dad3b6ab07852e5a92e03","receiptImageDigest":"sha256:860ec630c3f6174f398fd43d2a448041b3d706a757e93c84e9d09f23e45d0096","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:64daaa9a48028bbd8c82c02756c1f0459503288db719a69f683e07cff367a411","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":null,"installerRevision":"sha256:1333f2fb7c44f20be82cee46cbc23b0eebc19a8be7e3f31f7e8739036ff772a3","liveOverlayBaseDigest":"sha256:860ec630c3f6174f398fd43d2a448041b3d706a757e93c84e9d09f23e45d0096","liveOverlayDigest":"sha256:5ce82993c8f9713690bc2e0c0cfed580b18df41ca909490bce65207d71605c6c","platformManifestDigest":"sha256:860ec630c3f6174f398fd43d2a448041b3d706a757e93c84e9d09f23e45d0096"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"skipjack"},"targetKey":"skipjack:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1871509466,"desktop":"","digest":"sha256:c1b67701b5b31079c3cde336f9a46b3a0c2630530b06c90eae3d2bdf2fb5af4f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/stingray:base","repository":"ghcr.io/tuna-os/stingray","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:482535b543a8eecc7deace72dcdcfbf4117dc1e67909bd90ac33e98edd893d71","engineRevision":null,"indexDigest":"sha256:dfe7b73d62e95f92abbce2d41b35ee1ce11b4ea1b4b49de824cd1576ea3417c2","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:c1b67701b5b31079c3cde336f9a46b3a0c2630530b06c90eae3d2bdf2fb5af4f"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"stingray"},"targetKey":"stingray:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1926324686,"desktop":"","digest":"sha256:217027ae8e4c42bf32867d3a95fd82c0097a796f65f558b6f97722f8c2b803fc","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/stingray:base","repository":"ghcr.io/tuna-os/stingray","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:565142b9ad58a301588f1137bc3b9b9808ccfdb0852db68d67ffd28919881829","engineRevision":null,"indexDigest":"sha256:dfe7b73d62e95f92abbce2d41b35ee1ce11b4ea1b4b49de824cd1576ea3417c2","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:217027ae8e4c42bf32867d3a95fd82c0097a796f65f558b6f97722f8c2b803fc"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"stingray"},"targetKey":"stingray:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2459582902,"desktop":"gnome","digest":"sha256:af914493b801f7960bf88aed231865f7828dcf2a0cc3a59da0367d1445efc81c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/stingray:gnome","repository":"ghcr.io/tuna-os/stingray","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:19c1fd912f01fcefcb434ec31c20ecc8f089824881695cacdf3e2ceb638e608e","engineRevision":null,"indexDigest":"sha256:8f7f8463e45303e697e489f996bfc7963b46d3be8b674c5959d5833ac7fb5aff","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:af914493b801f7960bf88aed231865f7828dcf2a0cc3a59da0367d1445efc81c"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"stingray"},"targetKey":"stingray:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2508976625,"desktop":"gnome","digest":"sha256:eba3a5b8fe5ca02909719df9a2506a604877e5f6447e8bbb361a9956cc365037","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/stingray:gnome","repository":"ghcr.io/tuna-os/stingray","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:a0f12684fdd3cbacbcc59b6e0d4bc335a09c3537ac27ad02ad9717fa5e2becce","engineRevision":null,"indexDigest":"sha256:8f7f8463e45303e697e489f996bfc7963b46d3be8b674c5959d5833ac7fb5aff","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:eba3a5b8fe5ca02909719df9a2506a604877e5f6447e8bbb361a9956cc365037"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome","hardwareScope":"generic","platform":"linux/arm64","variant":"stingray"},"targetKey":"stingray:gnome:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2181259773,"desktop":"kde","digest":"sha256:ed254e3c8a40aa6bd024d786366d675cabdaa1c97cbd60bb5d1c6f834f7daf6c","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/stingray:kde","repository":"ghcr.io/tuna-os/stingray","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:1ae1f0dc8ee988708cd3ac55142a3ef3c6aae5f53ea10a5d5e86b0c789991c38","engineRevision":null,"indexDigest":"sha256:fe087ba4bdde64b58c1f15b63f980ed5c65c515f535ec0d649b8322b0df7d309","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:ed254e3c8a40aa6bd024d786366d675cabdaa1c97cbd60bb5d1c6f834f7daf6c"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"stingray"},"targetKey":"stingray:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2232986493,"desktop":"kde","digest":"sha256:26d049d042b42f2931a12e14ea5371b45ccd6cddcaf1f4fe0c6fdbb61f4f166a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/stingray:kde","repository":"ghcr.io/tuna-os/stingray","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:5ecd94313b21b0dc99ea8d0d9b75747c335f88cd444a42e8b71a4a7b167a60fa","engineRevision":null,"indexDigest":"sha256:fe087ba4bdde64b58c1f15b63f980ed5c65c515f535ec0d649b8322b0df7d309","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:26d049d042b42f2931a12e14ea5371b45ccd6cddcaf1f4fe0c6fdbb61f4f166a"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde","hardwareScope":"generic","platform":"linux/arm64","variant":"stingray"},"targetKey":"stingray:kde:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2446648188,"desktop":"tuna","digest":"sha256:294f1f334e58e5f3a4527aec2583b0ee8d65fccc3aa490e61d3e76bc1f8c7f2e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/stingray:tuna","repository":"ghcr.io/tuna-os/stingray","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:e52add8aeebb1a900fa6ad63f38ae61d5f21fefa6a8523d8f24f6aeaf5b1f5b4","engineRevision":null,"indexDigest":"sha256:a242f90207910c36d91a0466248772ce3f2a43d0c091596b51d5f72ebda2da93","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:294f1f334e58e5f3a4527aec2583b0ee8d65fccc3aa490e61d3e76bc1f8c7f2e"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"stingray"},"targetKey":"stingray:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1934045389,"desktop":"xfce","digest":"sha256:ee34f15a1d59268bb26578875b221a914fda664900b409fe977c446e5765f020","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/stingray:xfce","repository":"ghcr.io/tuna-os/stingray","tag":"xfce"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2fb1ff1598f638e4a847ee88b912431a91cebae84064b81da5123f4e359a848f","engineRevision":null,"indexDigest":"sha256:02f67f6c900e53f3596c62c31b8fb47148e6ed807b4d56746a2e34b6c317786b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:ee34f15a1d59268bb26578875b221a914fda664900b409fe977c446e5765f020"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"stingray"},"targetKey":"stingray:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1988010261,"desktop":"xfce","digest":"sha256:053e11853f418a681502be04e1b02b3ab65863b466f7ad55e5e75cee476ae294","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apt","repoFamily":"debian"},"publication":{"ref":"ghcr.io/tuna-os/stingray:xfce","repository":"ghcr.io/tuna-os/stingray","tag":"xfce"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:7d88d895f14ef6ef36716839c46c4a4720520a9bfe57192e4d35003b78053cbe","engineRevision":null,"indexDigest":"sha256:02f67f6c900e53f3596c62c31b8fb47148e6ed807b4d56746a2e34b6c317786b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:053e11853f418a681502be04e1b02b3ab65863b466f7ad55e5e75cee476ae294"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"xfce","hardwareScope":"generic","platform":"linux/arm64","variant":"stingray"},"targetKey":"stingray:xfce:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1669484798,"desktop":"","digest":"sha256:a0d5ae6bfe188135316a1d90b363bc847cbec0e82e6f16e33515121cb77168ee","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/wahoo:base","repository":"ghcr.io/tuna-os/wahoo","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:a8156dfd3539c4d2046dde71f2cca9fabe402bbd5ab8f77d5d911721586d4043","engineRevision":null,"indexDigest":"sha256:777245c02d0dc15ab3644142596f57936dbd772a363f5221cf8ff239996ac604","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:a0d5ae6bfe188135316a1d90b363bc847cbec0e82e6f16e33515121cb77168ee"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"wahoo"},"targetKey":"wahoo:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1525075810,"desktop":"","digest":"sha256:2a56b56f0a6ae5831161e71cd16ff2ebeca4705f3db271b9568a3472535c9ce7","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/wahoo:base","repository":"ghcr.io/tuna-os/wahoo","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:b2d1e2177d01b6b463d9b42de84577be5d125aa91738908d135ea8f5089c7d8f","engineRevision":null,"indexDigest":"sha256:777245c02d0dc15ab3644142596f57936dbd772a363f5221cf8ff239996ac604","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:2a56b56f0a6ae5831161e71cd16ff2ebeca4705f3db271b9568a3472535c9ce7"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"wahoo"},"targetKey":"wahoo:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2109546872,"desktop":"cosmic","digest":"sha256:4eba1364bf902b7e09c87017385dd9d2f949140efb4bcaad0e01155eff8e050e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/wahoo:cosmic","repository":"ghcr.io/tuna-os/wahoo","tag":"cosmic"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:d935a3cd663c6fca266b449058edde59de7e054bbb092f7113716d316602b810","engineRevision":null,"indexDigest":"sha256:9fbc76805aebefa6df857a08684165146d11c1dbe62b80c4b16ac549365213fb","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:4eba1364bf902b7e09c87017385dd9d2f949140efb4bcaad0e01155eff8e050e"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"wahoo"},"targetKey":"wahoo:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1946203267,"desktop":"cosmic","digest":"sha256:1b94c59b479288c6a2790d3bdb9a5cff55677d9fcb170b3d21a4bf1c10ab1940","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/wahoo:cosmic","repository":"ghcr.io/tuna-os/wahoo","tag":"cosmic"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:e4729d00c270b55581238a762caee4080c690ff0fa24dbc1c4036c70eaec1174","engineRevision":null,"indexDigest":"sha256:9fbc76805aebefa6df857a08684165146d11c1dbe62b80c4b16ac549365213fb","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:1b94c59b479288c6a2790d3bdb9a5cff55677d9fcb170b3d21a4bf1c10ab1940"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"cosmic","hardwareScope":"generic","platform":"linux/arm64","variant":"wahoo"},"targetKey":"wahoo:cosmic:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2122230401,"desktop":"gnome","digest":"sha256:062bfcbb4174df95ccf8594271fec82c3ae6903bd6c58388a7dcf9b019388dd9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/wahoo:gnome","repository":"ghcr.io/tuna-os/wahoo","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:b6c3e5fd36249daa8c0264cfe71cfb1cbc36e5304ad246f31be317274615d206","engineRevision":null,"indexDigest":"sha256:59c47578d485291c67e7a6dfe89d2c9b18586b8c3003c3046057a2da1f682ef8","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:062bfcbb4174df95ccf8594271fec82c3ae6903bd6c58388a7dcf9b019388dd9"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"wahoo"},"targetKey":"wahoo:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1966419554,"desktop":"gnome","digest":"sha256:c3e07c77c4d5c6aea9d9a8502629fa8a01ca3e5e7d0a92d3e4b53b5ed64f78a3","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/wahoo:gnome","repository":"ghcr.io/tuna-os/wahoo","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:e0c9a5874c5299828ac52ec1bd05eb23944cfb9c57ef8a901a68f36135f5fda7","engineRevision":null,"indexDigest":"sha256:59c47578d485291c67e7a6dfe89d2c9b18586b8c3003c3046057a2da1f682ef8","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:c3e07c77c4d5c6aea9d9a8502629fa8a01ca3e5e7d0a92d3e4b53b5ed64f78a3"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"gnome","hardwareScope":"generic","platform":"linux/arm64","variant":"wahoo"},"targetKey":"wahoo:gnome:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2932847069,"desktop":"kde","digest":"sha256:4da9db0ba48f26514a084bab7a770015046a2b7a1387594e6924c142563e3054","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/wahoo:kde","repository":"ghcr.io/tuna-os/wahoo","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:162bfd00e4d4c682609cade47048fd8b575ca119afd9abe41666aab154a2646e","engineRevision":null,"indexDigest":"sha256:4b0746d25abb09aaf26e00b7b9da4e363230d209d2c121d9b03ec2d61501c967","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:4da9db0ba48f26514a084bab7a770015046a2b7a1387594e6924c142563e3054"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"wahoo"},"targetKey":"wahoo:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2748007726,"desktop":"kde","digest":"sha256:460dead7f46b373513d7640a23d162ee73171983cd733fba3a754c7b9e885a5d","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/wahoo:kde","repository":"ghcr.io/tuna-os/wahoo","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:aec73d828b523f724e5344d6992138e4f42b7f195040c3a53dfdde8987243987","engineRevision":null,"indexDigest":"sha256:4b0746d25abb09aaf26e00b7b9da4e363230d209d2c121d9b03ec2d61501c967","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:460dead7f46b373513d7640a23d162ee73171983cd733fba3a754c7b9e885a5d"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde","hardwareScope":"generic","platform":"linux/arm64","variant":"wahoo"},"targetKey":"wahoo:kde:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1968355666,"desktop":"tuna","digest":"sha256:be08f3e2940a7d2141176a1f375e79ccce8be56f446bc23224dc773c2f88e15b","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/wahoo:tuna","repository":"ghcr.io/tuna-os/wahoo","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:ef775a17229332073449b932d520890211d6ad414d88cbb8484be4c0e30b5f7d","engineRevision":null,"indexDigest":"sha256:d6cd49f3c3d6fe4ec59cdf240fed857be8156971052158b9e34258ee42bb501c","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:be08f3e2940a7d2141176a1f375e79ccce8be56f446bc23224dc773c2f88e15b"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v3","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"wahoo"},"targetKey":"wahoo:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":460275238,"desktop":"","digest":"sha256:7ea98257786efe269f3c4f7d5fdf41ae4e5f247e5762f51be9351ccbe12706e6","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apk","repoFamily":""},"publication":{"ref":"ghcr.io/tuna-os/wolffish:base","repository":"ghcr.io/tuna-os/wolffish","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:5e9923db11b6dcb9d25623eb2ed91c376ab59eeea5e8ca18c456583c74c8004f","engineRevision":null,"indexDigest":"sha256:da7e96f8293e150b627cb5da77ef3108337c14f1f83acfde9d4c79902f3a27a1","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:7ea98257786efe269f3c4f7d5fdf41ae4e5f247e5762f51be9351ccbe12706e6"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"wolffish"},"targetKey":"wolffish:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1189407494,"desktop":"gnome","digest":"sha256:eee52624e516b50e0e4fe55d5eb984c1e22873d9bfb573a774e35fc9f05f8b41","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apk","repoFamily":""},"publication":{"ref":"ghcr.io/tuna-os/wolffish:gnome","repository":"ghcr.io/tuna-os/wolffish","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:3a66c920a4b97575cb274a17d9637016782dd01a5313909d136893db51fbda8c","engineRevision":null,"indexDigest":"sha256:3f2be23fb73d450b899a4f04fd6bfefc1b8071867a3bdb45ccf18bdf867a54f2","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:eee52624e516b50e0e4fe55d5eb984c1e22873d9bfb573a774e35fc9f05f8b41"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"wolffish"},"targetKey":"wolffish:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1125253424,"desktop":"tuna","digest":"sha256:d2a0eba7d0bf3cbfd77d001bf6efd34adf3091f94f1e4e23d048bb8d8f42fd1f","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"apk","repoFamily":""},"publication":{"ref":"ghcr.io/tuna-os/wolffish:tuna","repository":"ghcr.io/tuna-os/wolffish","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:97847c4d9c9270dc491b9624070954072656856a182d8f2c044dfb76fb346635","engineRevision":null,"indexDigest":"sha256:949b4374457b34e4bea8dbde5b7f48c994843a4724b6ba741428f569cd3cb0d8","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:d2a0eba7d0bf3cbfd77d001bf6efd34adf3091f94f1e4e23d048bb8d8f42fd1f"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"wolffish"},"targetKey":"wolffish:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1561382849,"desktop":"","digest":"sha256:0367b09331f79624062d5dcb4c167c0b554a4256b35fef0f049caebcef350273","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:base-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:ac6258efba11501c0469d3eea69985001b876a73340f7e05b852a45ca6011d18","engineRevision":null,"indexDigest":"sha256:059f89ac783ea0f523885085e1cb63c24cf74447d544ba0d7f29851b90fc8ea1","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:0367b09331f79624062d5dcb4c167c0b554a4256b35fef0f049caebcef350273"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:base-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1556067920,"desktop":"","digest":"sha256:e8f858d902691f73973852189f4fbbe0845de812262c925155b62627fa059a4b","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:base-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:59a00da82f864782528fa9a41fd19e9ee349b4da9c91416388ab54a9385da283","engineRevision":null,"indexDigest":"sha256:059f89ac783ea0f523885085e1cb63c24cf74447d544ba0d7f29851b90fc8ea1","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:e8f858d902691f73973852189f4fbbe0845de812262c925155b62627fa059a4b"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:base-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1463360704,"desktop":"","digest":"sha256:43cc37163bbf5ee61aed1cd895f98699e16988176a774510c7fb7d2ea5e98e7a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:base-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"base-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:5fb82f7c45a826f462c8cf3e2a984edc4bb5c4528a1efb11bdf3f7186754e3e8","engineRevision":null,"indexDigest":"sha256:059f89ac783ea0f523885085e1cb63c24cf74447d544ba0d7f29851b90fc8ea1","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:43cc37163bbf5ee61aed1cd895f98699e16988176a774510c7fb7d2ea5e98e7a"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"yellowfin"},"targetKey":"yellowfin:base-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2145536864,"desktop":"","digest":"sha256:bc87005e239bca22611988b34c71815216fdbe16a60ca7a8a1369f1783836f78","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:base-nvidia","repository":"ghcr.io/tuna-os/yellowfin","tag":"base-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:695bfd1989933df2a7670590478450d8442c35d272b9e13a71561c785feb4495","engineRevision":null,"indexDigest":"sha256:6396474eeca31461bbdfe651180aa36e2e959240c2b554d25e6ca8afab58cae2","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:bc87005e239bca22611988b34c71815216fdbe16a60ca7a8a1369f1783836f78"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:base-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1527181883,"desktop":"","digest":"sha256:c6910e5cc0e387a7888283c8c534b510563fcf9fa0acaf72e7a1bbfc7eb33139","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:base","repository":"ghcr.io/tuna-os/yellowfin","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:f804168c39be99e206079a4f988ff742c07235a31483e44bd941fec757e08495","engineRevision":null,"indexDigest":"sha256:9881a660e9f42172485392689aa9ffb5e4c16cadffba5293687d79c187f7f37f","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:c6910e5cc0e387a7888283c8c534b510563fcf9fa0acaf72e7a1bbfc7eb33139"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"base","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:base:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1525832081,"desktop":"","digest":"sha256:059c412aa14c90a7eb7346105664cc863cc6c331092e4f0bd42bd4e04dd2cfee","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:base","repository":"ghcr.io/tuna-os/yellowfin","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:1f7a7afe554a7e9e283300024a4d52e9dfa80bce2d33d38ef3b006bbfa527559","engineRevision":null,"indexDigest":"sha256:9881a660e9f42172485392689aa9ffb5e4c16cadffba5293687d79c187f7f37f","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:059c412aa14c90a7eb7346105664cc863cc6c331092e4f0bd42bd4e04dd2cfee"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"base","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:base:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1425847500,"desktop":"","digest":"sha256:00fdd5bd0658d9976d2d5a66186c4249a47e098578cf4283a531e727aa979c4a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:base","repository":"ghcr.io/tuna-os/yellowfin","tag":"base"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"hardware-scope-unsupported","receiptDigest":null,"resources":null,"status":"unsupported"},"required":true,"resolvedInputs":{"configDigest":"sha256:8c450a6add566176423478786743203e22cc44b9aba1f48b0385087491d746c9","engineRevision":null,"indexDigest":"sha256:9881a660e9f42172485392689aa9ffb5e4c16cadffba5293687d79c187f7f37f","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:00fdd5bd0658d9976d2d5a66186c4249a47e098578cf4283a531e727aa979c4a"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"base","hardwareScope":"generic","platform":"linux/arm64","variant":"yellowfin"},"targetKey":"yellowfin:base:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2002589540,"desktop":"cosmic","digest":"sha256:bb0be8798bdf46cf67b05535c61bc14cfe44652d09430e185415c30b408d5e8e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:cosmic-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"cosmic-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:1ed75b5c8e3ef2ba778ae98740efa34d9e0d1530bb6f3f9793b62cea38048c1c","engineRevision":null,"indexDigest":"sha256:7edda654e38cb137f9b2bfd8ffd73b75af498c9446cf1303daf3801299ecb89b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:bb0be8798bdf46cf67b05535c61bc14cfe44652d09430e185415c30b408d5e8e"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:cosmic-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2522907777,"desktop":"cosmic","digest":"sha256:542359a334c263e57d779c965c6c10c9379f2c2cc50c79adb3a773efff7657eb","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:cosmic-nvidia","repository":"ghcr.io/tuna-os/yellowfin","tag":"cosmic-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"yellowfin:cosmic:linux/amd64","isoDigest":"sha256:43495acf00ac32d4e2c074b0322108c74c08604a612798197345dde2f7f79b11","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43429623777,"sha":"d9caeb74007553b3fce16ae846e0863eab7da36f","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-13T14:31:27Z","reason":null,"receiptDigest":"sha256:cdfe079183527408416e772a2d4f0fd0f5cf8cf7244bd277f74e93d00d9d58a6","receiptImageDigest":"sha256:3bb7ec5fc63b27f9468967a8fe6df90f72c705a88f9707754186ada5377a5e1a","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:7bf916b276ce4ed2fe29082f72114a47fe1cd752da02c820eda4372944002490","engineRevision":"sha256:399389ecea74de0b9fe8495766a6e33a3592675e2106600f90ea44ae023a1bdd","indexDigest":"sha256:4928b37e51ae0390e35b5c3e4945b94c4620a0ee7e162d07ac5b6788a6edae9d","installerRevision":"sha256:735ea3881ba71bf42d24fdd495f6e31cc6e9c595e024e1f9565fa11fb9e4c22c","liveOverlayBaseDigest":"sha256:542359a334c263e57d779c965c6c10c9379f2c2cc50c79adb3a773efff7657eb","liveOverlayDigest":"sha256:5cb970e3872ef10adcf8f56699a548b140ed79bd66a2163f34caf55f5db85ddf","platformManifestDigest":"sha256:542359a334c263e57d779c965c6c10c9379f2c2cc50c79adb3a773efff7657eb"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:cosmic-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2005349315,"desktop":"cosmic","digest":"sha256:7cd6101265b1ac511914d86da364c2e45d9beef0adf53bdacfb311c82892c9b2","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:cosmic","repository":"ghcr.io/tuna-os/yellowfin","tag":"cosmic"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:43495acf00ac32d4e2c074b0322108c74c08604a612798197345dde2f7f79b11","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43429623777,"sha":"d9caeb74007553b3fce16ae846e0863eab7da36f","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-13T14:31:27Z","reason":null,"receiptDigest":"sha256:cdfe079183527408416e772a2d4f0fd0f5cf8cf7244bd277f74e93d00d9d58a6","receiptImageDigest":"sha256:3bb7ec5fc63b27f9468967a8fe6df90f72c705a88f9707754186ada5377a5e1a","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:6642fe37b5f7058165cb3738e7da0245ed51f0a1e4c46a788988a758d7957bc5","engineRevision":"sha256:399389ecea74de0b9fe8495766a6e33a3592675e2106600f90ea44ae023a1bdd","indexDigest":"sha256:894b9d7f05c49ab7cb588239fe6e64a174c9c94d6331667f06d4186835a17260","installerRevision":"sha256:735ea3881ba71bf42d24fdd495f6e31cc6e9c595e024e1f9565fa11fb9e4c22c","liveOverlayBaseDigest":"sha256:3bb7ec5fc63b27f9468967a8fe6df90f72c705a88f9707754186ada5377a5e1a","liveOverlayDigest":"sha256:4083156e51717d96ab8f101b5acb55c6209d278fba64c830b619e078cc0db1af","platformManifestDigest":"sha256:3bb7ec5fc63b27f9468967a8fe6df90f72c705a88f9707754186ada5377a5e1a"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"cosmic","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:cosmic:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2397511678,"desktop":"gnome","digest":"sha256:af52920b5c21dd4813da494c6840b54071789039009d3d113fafe27238a51a1e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:gnome-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"gnome-hwe"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:b89810de251bd5e795e348a33929209a1ae14ec6d0587ba16cf8b1f8d4f9bc47","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43435708021,"sha":"d9caeb74007553b3fce16ae846e0863eab7da36f","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-13T15:41:35Z","reason":null,"receiptDigest":"sha256:813854e8ba9646f8ba52fa4f2bbdec5a1dcb44619950f036511424952c5f20c0","receiptImageDigest":"sha256:e604d63099bacd621e26ea04fcb8973d1a25fa2d2c0692bf1cac14ffd886fdec","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:4f5c8e12f8a9cbab0f599b739266a73b8e9ee0de44707c8cc190128156c08fba","engineRevision":"sha256:399389ecea74de0b9fe8495766a6e33a3592675e2106600f90ea44ae023a1bdd","indexDigest":"sha256:fb5515e8352c50d057ccf957fe9b548f415a507c44ede0f93001eb8932f0d6f9","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:e604d63099bacd621e26ea04fcb8973d1a25fa2d2c0692bf1cac14ffd886fdec","liveOverlayDigest":"sha256:b648c9756f292c5bfde83600a9a5a420dbf900762e76928235e902130fc9ac21","platformManifestDigest":"sha256:e604d63099bacd621e26ea04fcb8973d1a25fa2d2c0692bf1cac14ffd886fdec"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:gnome-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2394214950,"desktop":"gnome","digest":"sha256:477bb66164cc60cc0e0ae6e7e343942796a35ade729f7d775ca959eb1f0cdaca","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:gnome-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"gnome-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:a8b91a5c92ba9da43f1b5aea7bf8677a2b61774b9fda7daa8cf3f1bafa6faaa7","engineRevision":null,"indexDigest":"sha256:337dd6ab7355fb8037e9fa93f0fe46d9467b751c3dd3ea72008f489006ac1d0c","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:477bb66164cc60cc0e0ae6e7e343942796a35ade729f7d775ca959eb1f0cdaca"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"gnome-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:gnome-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2984067443,"desktop":"gnome","digest":"sha256:b2bb91e4c85f66e0c030ff930c56289e178998dbf5e2ee04b27be766e96c1f9e","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:gnome-nvidia","repository":"ghcr.io/tuna-os/yellowfin","tag":"gnome-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"yellowfin:gnome:linux/amd64","isoDigest":"sha256:ed605fb99c95707e2b52f87f3e981029d555d8337016d71d6d0291c9fb82a6f7","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":42433495020,"sha":"47d73427cbc09559c2112b649701207a40e4cb71","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-08T03:11:11Z","reason":null,"receiptDigest":"sha256:27ca38794686c4a40fee4ebf80ac5d42bc4ecbf73e9999915f96fef0a07049ed","receiptImageDigest":"sha256:04aa1acf6115143eaa0674d04edb6f3cc5c4222e4fe01831b238324748b5a786","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c836462c1c47ae82dda8de11a8c281fb1ab9e1ca805a181c8be2ad75b46c0629","engineRevision":"sha256:2b47b4b078edd5172b4d920a4863d269fd45a5905c1bfb859e91ab9c071c23f5","indexDigest":"sha256:277e69659f38bc7eeed8fcbff3a774e4893b2294db1157dd99e11a922909eb17","installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:b2bb91e4c85f66e0c030ff930c56289e178998dbf5e2ee04b27be766e96c1f9e","liveOverlayDigest":"sha256:95b792994f972adb5aa889c665be097494a661b3cecf1edac58306cc75852be6","platformManifestDigest":"sha256:b2bb91e4c85f66e0c030ff930c56289e178998dbf5e2ee04b27be766e96c1f9e"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:gnome-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2400136937,"desktop":"gnome","digest":"sha256:9312a1d14d7d5b618ea19b9b40a5c680f3cf0cadd983ed348639b737ad35420b","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:gnome","repository":"ghcr.io/tuna-os/yellowfin","tag":"gnome"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:ed605fb99c95707e2b52f87f3e981029d555d8337016d71d6d0291c9fb82a6f7","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":42433495020,"sha":"47d73427cbc09559c2112b649701207a40e4cb71","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-08T03:11:11Z","reason":null,"receiptDigest":"sha256:27ca38794686c4a40fee4ebf80ac5d42bc4ecbf73e9999915f96fef0a07049ed","receiptImageDigest":"sha256:04aa1acf6115143eaa0674d04edb6f3cc5c4222e4fe01831b238324748b5a786","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:1f0e8b00eb48b0960a5e983ad7b556ec1c223934c9c08ee6cac4cc3649df610c","engineRevision":"sha256:2b47b4b078edd5172b4d920a4863d269fd45a5905c1bfb859e91ab9c071c23f5","indexDigest":null,"installerRevision":"sha256:ff28c254d0f0c3fc303cdcd2d7cae1632a55e6f92f1f887c4c6f00559d82417b","liveOverlayBaseDigest":"sha256:04aa1acf6115143eaa0674d04edb6f3cc5c4222e4fe01831b238324748b5a786","liveOverlayDigest":"sha256:99585c88442b91202f314e4e151f49b93c1419d252720401436b5269c3918a17","platformManifestDigest":"sha256:04aa1acf6115143eaa0674d04edb6f3cc5c4222e4fe01831b238324748b5a786"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:gnome:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2396777958,"desktop":"gnome","digest":"sha256:f7ee8d5339009f25e8cfa51b5aae223e98799e2ecdc3be3fe6c0e8a0056f82bb","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:gnome","repository":"ghcr.io/tuna-os/yellowfin","tag":"gnome"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c86ac132fe3243523186a7fe4f44b7c765044f18e1bdefea09301db814b1c819","engineRevision":null,"indexDigest":"sha256:d0b3134266ed5f6fdaed07c60a3aac0d170034b2a94ce3a86c13becb8113e9ab","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:f7ee8d5339009f25e8cfa51b5aae223e98799e2ecdc3be3fe6c0e8a0056f82bb"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"gnome","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:gnome:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3089689807,"desktop":"kde","digest":"sha256:18588cd6ea7c915b42c72828f803264d5e754ad2f69312e1089612952a0f1c0b","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:kde-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"kde-hwe"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:35b361c992ed2f6eddb2252fec0b6adc096dd266fb24878e234a4a0d5323e728","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43800951249,"sha":"5e451a3bdea49104ca88f81af7ef3e9ef704af44","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-16T06:21:36Z","reason":null,"receiptDigest":"sha256:fb1294fcf69bb9b29ca9211b06eb21c569bd21d9e51640862a04c4c73cff3641","receiptImageDigest":"sha256:9d23845656fe3c3d53840eecbdbf851092686d6d89067ca6e01c2dcbcd8d3a49","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:24dd93fda5f571e4bb30e576a43ae5438245d24627f67b92e865339a8fd3befd","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:33b280759d58305076f64a7893f3abedbd1b848642261897fbf4cc1e8f5bbe42","installerRevision":"sha256:63d65eb8e758a7625d711004d3043110dac4757b847a57b5166718c8827b2322","liveOverlayBaseDigest":"sha256:9d23845656fe3c3d53840eecbdbf851092686d6d89067ca6e01c2dcbcd8d3a49","liveOverlayDigest":"sha256:d41f3cfff202fdf0b01219954c386616a1ecb4fe085689bb32c0591bd521358c","platformManifestDigest":"sha256:9d23845656fe3c3d53840eecbdbf851092686d6d89067ca6e01c2dcbcd8d3a49"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:kde-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3083028511,"desktop":"kde","digest":"sha256:6a34e6d90d52d5135ec6d273df3e22623f6b84fa8ab49805d61d0e49f288ef74","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:kde-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"kde-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:725df7ad3c2b73470197e73ae291238e2d5df28db06d9da82ae08db414fed63a","engineRevision":null,"indexDigest":"sha256:c0d714838b370e3273468d656f87e2d1705f505e923d3538b31132bde96d1b30","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:6a34e6d90d52d5135ec6d273df3e22623f6b84fa8ab49805d61d0e49f288ef74"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"kde-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:kde-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2960417638,"desktop":"kde","digest":"sha256:298a373e1a10a08b9ae7675a7a580685ff34e8faf80ea640e13bfad795cb3a32","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:kde-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"kde-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:ae6367de549446b1faef354b4b6625d6ab1cf2a70848c46ed4955aabb02d73b6","engineRevision":null,"indexDigest":"sha256:c0d714838b370e3273468d656f87e2d1705f505e923d3538b31132bde96d1b30","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:298a373e1a10a08b9ae7675a7a580685ff34e8faf80ea640e13bfad795cb3a32"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"yellowfin"},"targetKey":"yellowfin:kde-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3643634241,"desktop":"kde","digest":"sha256:16274d0978e638308e3959377cdf6f14cb4c385a01c56b4860dc90559aa48d66","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:kde-nvidia","repository":"ghcr.io/tuna-os/yellowfin","tag":"kde-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"yellowfin:kde:linux/amd64","isoDigest":"sha256:be967696ff080299dd0466895e889b80e5121b55f7434b8f07e8445b77c264dc","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43656483731,"sha":"c7c19fc023191d3f1fe54f7b0e8d8087b23ad2a4","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-15T02:31:06Z","reason":null,"receiptDigest":"sha256:484e267667d7e1d07e0d4756875d23617cb967a324a6309d9bf64e6b5cba0fac","receiptImageDigest":"sha256:e23433e450e23c338a4982027486bfbc4d0f433fe3c84d89f13fb07da922c22c","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:aa99df46a234ca1fc41792cfb2ab3372111f043bd4c642b2f6eec2962d3f6fc1","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:92f8e1755e996905edd7a89c370de2a0c4b3836b099a180539aa869c7861e72a","installerRevision":"sha256:393513f6ce1008c0ad4453ed631bed8376f78b0a540d2093c78af0d5d05c184d","liveOverlayBaseDigest":"sha256:16274d0978e638308e3959377cdf6f14cb4c385a01c56b4860dc90559aa48d66","liveOverlayDigest":"sha256:63e6bf0598b254e139912e6367af0bccee8c2d357f6907629fe78e3ea027c3b2","platformManifestDigest":"sha256:16274d0978e638308e3959377cdf6f14cb4c385a01c56b4860dc90559aa48d66"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:kde-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3090941604,"desktop":"kde","digest":"sha256:4331f98bf9fb94f8e89727cabb95ad7bd20574ce309f073d5acd985658c00fae","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:kde","repository":"ghcr.io/tuna-os/yellowfin","tag":"kde"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:be967696ff080299dd0466895e889b80e5121b55f7434b8f07e8445b77c264dc","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":43656483731,"sha":"c7c19fc023191d3f1fe54f7b0e8d8087b23ad2a4","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-15T02:31:06Z","reason":null,"receiptDigest":"sha256:484e267667d7e1d07e0d4756875d23617cb967a324a6309d9bf64e6b5cba0fac","receiptImageDigest":"sha256:e23433e450e23c338a4982027486bfbc4d0f433fe3c84d89f13fb07da922c22c","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:da6d14960001841f00754942943e478052fc7abcc3c563bb4cffae925a02d2d1","engineRevision":"sha256:53f9d21b2cbc2d87cfb012ce613f6e9b7e94374c80ca20ead678d2ecadedc550","indexDigest":"sha256:47555f0aaf900c26894676df31579e422408734379197d66359e42611862a3b4","installerRevision":"sha256:393513f6ce1008c0ad4453ed631bed8376f78b0a540d2093c78af0d5d05c184d","liveOverlayBaseDigest":"sha256:e23433e450e23c338a4982027486bfbc4d0f433fe3c84d89f13fb07da922c22c","liveOverlayDigest":"sha256:db1ff14f2e500baf0731ca25e6624b62f20e31f57af8857e7fcc0fcd7aaf1c1d","platformManifestDigest":"sha256:e23433e450e23c338a4982027486bfbc4d0f433fe3c84d89f13fb07da922c22c"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:kde:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":3084285647,"desktop":"kde","digest":"sha256:d2ccaff3b54b13fb6f451c888d60d0627292f0b744efed7cffc02e8448af384b","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:kde","repository":"ghcr.io/tuna-os/yellowfin","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:109eb30532adc522108f987846f1320d8226d475a5807c1c1003f2499ccdb785","engineRevision":null,"indexDigest":"sha256:33143119f726f1591c33d2a2e9bc7ce3e483fdbc1a0365ad315ed7ee36b6d868","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:d2ccaff3b54b13fb6f451c888d60d0627292f0b744efed7cffc02e8448af384b"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"kde","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:kde:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2962167191,"desktop":"kde","digest":"sha256:eb4ddcafac0ad96a2a739e250f9cb06883159fc0e9994934f8842508916c7393","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:kde","repository":"ghcr.io/tuna-os/yellowfin","tag":"kde"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f244b916cc79e33a8c23b5234c924543a0b0deed69603fe07cdd2d94f22911b4","engineRevision":null,"indexDigest":"sha256:33143119f726f1591c33d2a2e9bc7ce3e483fdbc1a0365ad315ed7ee36b6d868","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:eb4ddcafac0ad96a2a739e250f9cb06883159fc0e9994934f8842508916c7393"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"kde","hardwareScope":"generic","platform":"linux/arm64","variant":"yellowfin"},"targetKey":"yellowfin:kde:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1869092124,"desktop":"niri","digest":"sha256:98da57f9e66aedefa10721603d7fa92efb23c21a3c50bad080286388287f51c8","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:niri-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"niri-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:bb7ddeea8a6338680ebd68929625d0a403b16f70e8de4b77fe1022a6f2dc3f62","engineRevision":null,"indexDigest":"sha256:aa05a49f8320a50a82ca27849efe27d2090bd4b7f32ef6cf368cdf7c15a963d8","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:98da57f9e66aedefa10721603d7fa92efb23c21a3c50bad080286388287f51c8"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:niri-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1878307978,"desktop":"niri","digest":"sha256:915f946f9be2942fb17b0a667c963b605c9e160028b22d613498c36622185443","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:niri-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"niri-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:c7fc5deef7cae98eaa5b3dbb4c42d1a39640242f226d8af2ca1cf3944516c654","engineRevision":null,"indexDigest":"sha256:aa05a49f8320a50a82ca27849efe27d2090bd4b7f32ef6cf368cdf7c15a963d8","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:915f946f9be2942fb17b0a667c963b605c9e160028b22d613498c36622185443"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"niri-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:niri-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1757857190,"desktop":"niri","digest":"sha256:580dafd1a101583a92b342d990e05c4c76499e345facb942d1df355ecfb8c3d8","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:niri-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"niri-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:29da10f2314bd6c503596e1669d67b22faa1e80fadb7ccfc827019c665e71f64","engineRevision":null,"indexDigest":"sha256:aa05a49f8320a50a82ca27849efe27d2090bd4b7f32ef6cf368cdf7c15a963d8","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:580dafd1a101583a92b342d990e05c4c76499e345facb942d1df355ecfb8c3d8"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"niri-hwe","hardwareScope":"generic","platform":"linux/arm64","variant":"yellowfin"},"targetKey":"yellowfin:niri-hwe:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2388615718,"desktop":"niri","digest":"sha256:2a24c8ec37a64dd72da33e1caaf1add6de285cf66a7fb3a10ec567e5635a0ce3","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:niri-nvidia","repository":"ghcr.io/tuna-os/yellowfin","tag":"niri-nvidia"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:f4aeeb04903deb618e1e61aa6756d401881d5d04021bf067792533ac17f6f98b","engineRevision":null,"indexDigest":"sha256:89f14327029869d9fa5ef61ba407c51d3b0b0d2682149cc91aaa2a59965f117b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:2a24c8ec37a64dd72da33e1caaf1add6de285cf66a7fb3a10ec567e5635a0ce3"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:niri-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1872062181,"desktop":"niri","digest":"sha256:f470af1bcdf9297d606d5165c3ed00539984b112434d1214cf689267deccc6bb","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:niri","repository":"ghcr.io/tuna-os/yellowfin","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:2065ee1d05ecfc8d42e8274689e2bde74816a9db4d38d849b2aea5618060c945","engineRevision":null,"indexDigest":"sha256:59657dd41b162eae681b2446368955c35a18247b5ea9f02659277a5651fa799b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:f470af1bcdf9297d606d5165c3ed00539984b112434d1214cf689267deccc6bb"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"niri","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:niri:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1881217949,"desktop":"niri","digest":"sha256:5dd09be4aa7689ddd59f1a4ecaea68e27c2d31dd5fc44f566e108a36799ec263","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:niri","repository":"ghcr.io/tuna-os/yellowfin","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:43a06319bd512927da1c72e16da117aead5592fbc57e6a225f08efe602c23efc","engineRevision":null,"indexDigest":"sha256:59657dd41b162eae681b2446368955c35a18247b5ea9f02659277a5651fa799b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:5dd09be4aa7689ddd59f1a4ecaea68e27c2d31dd5fc44f566e108a36799ec263"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"niri","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:niri:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"arm64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1760946975,"desktop":"niri","digest":"sha256:610316286ec1657e4c7535291ba0d338fa2c0d1d44253658fe1f77c48901ab92","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:niri","repository":"ghcr.io/tuna-os/yellowfin","tag":"niri"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:346f5b05b468b3dd8d65485e2ddb08c1b6b29b466332d83e1d6796b0444dea9b","engineRevision":null,"indexDigest":"sha256:59657dd41b162eae681b2446368955c35a18247b5ea9f02659277a5651fa799b","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:610316286ec1657e4c7535291ba0d338fa2c0d1d44253658fe1f77c48901ab92"},"scheduled":true,"target":{"cpuBaseline":"armv8-a","flavor":"niri","hardwareScope":"generic","platform":"linux/arm64","variant":"yellowfin"},"targetKey":"yellowfin:niri:linux/arm64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1809016611,"desktop":"tuna","digest":"sha256:350fbe4678e77594464085d7b43bf724841739b40e9bb9f85341fa307f9fb8e9","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:tuna","repository":"ghcr.io/tuna-os/yellowfin","tag":"tuna"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:56a84de00790ed725b0a76f06a342e6e74728335d62310a1c7b1a735aa0d6c8d","engineRevision":null,"indexDigest":"sha256:538dc3d20d22db290e14cb719146af8e1c22db84307c5bc7092bf9db518f22e2","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:350fbe4678e77594464085d7b43bf724841739b40e9bb9f85341fa307f9fb8e9"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"tuna","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:tuna:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1664978697,"desktop":"xfce","digest":"sha256:a67a423373c7a3395161cd862c98b56be9744b0bb37cee49abd2ff9ce262ed9a","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:xfce-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"xfce-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"no-qualification-receipt","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:514afa48fadb7b9592f0ee486f81f03bfe04670d84d60c8d68a8abc0e71581d8","engineRevision":null,"indexDigest":"sha256:bb0fa94cdf0b41d1be5cc3a012738419c511ec345f6db9aa6547293aa134d43a","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:a67a423373c7a3395161cd862c98b56be9744b0bb37cee49abd2ff9ce262ed9a"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-hwe","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:xfce-hwe:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1665266202,"desktop":"xfce","digest":"sha256:2f092442f8c8e75a0c3b72930dba2401c5e768d3ecf837f7d6baf2d1eb290222","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:xfce-hwe","repository":"ghcr.io/tuna-os/yellowfin","tag":"xfce-hwe"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:673aa07bd54385a3134815d695fe5c6e94b93fb8120d21bdde404df1c9d43875","engineRevision":null,"indexDigest":"sha256:bb0fa94cdf0b41d1be5cc3a012738419c511ec345f6db9aa6547293aa134d43a","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:2f092442f8c8e75a0c3b72930dba2401c5e768d3ecf837f7d6baf2d1eb290222"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"xfce-hwe","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:xfce-hwe:linux/amd64/v2"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":2185415414,"desktop":"xfce","digest":"sha256:2774bcacde0d02383b75ccfb8d20f3f91ff3e0203dfecb922804fae6577d19da","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:xfce-nvidia","repository":"ghcr.io/tuna-os/yellowfin","tag":"xfce-nvidia"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","inheritedFrom":"yellowfin:xfce:linux/amd64","isoDigest":"sha256:359c3029bdd829b18b88927f3844bde37d4f4f6b7a1a8421801cd4c820d9437a","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44803712242,"sha":"5823657f78d515f3ae5525c4a2b81ad42af9f78b","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-20T22:16:01Z","reason":null,"receiptDigest":"sha256:5ae36b52acf2a1559d70fbcddd4c740c69841839e6d76ccc49f4a8a7c2487eac","receiptImageDigest":"sha256:4f4c38d84666a18097c0b5d8cc2fe9829059d7ff23bf9da5f823ed3fd8beffc5","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:a45ba5bce6af2f2386e636b0f2926f7bd03f70b97ce5a5ed51c7d41038352aa0","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":"sha256:ce488c9a8a5947014879aee58cd3b356ddfd48be9b4ae7f56bd73f6833f5f7b6","installerRevision":"sha256:1333f2fb7c44f20be82cee46cbc23b0eebc19a8be7e3f31f7e8739036ff772a3","liveOverlayBaseDigest":"sha256:2774bcacde0d02383b75ccfb8d20f3f91ff3e0203dfecb922804fae6577d19da","liveOverlayDigest":"sha256:cba9c80c98bea2cb01a84721f65ab985358cecfc0b6573cca94c26545aeee2b2","platformManifestDigest":"sha256:2774bcacde0d02383b75ccfb8d20f3f91ff3e0203dfecb922804fae6577d19da"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce-nvidia","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:xfce-nvidia:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":null}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1667682935,"desktop":"xfce","digest":"sha256:0e96df0f157e5c23751307e43d54a4cd066d58cb69eb5d56ffd51faaeffed9f3","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:xfce","repository":"ghcr.io/tuna-os/yellowfin","tag":"xfce"},"qualification":{"browser":null,"browserBuildReceiptDigest":null,"buildOrigin":"browser","isoDigest":"sha256:359c3029bdd829b18b88927f3844bde37d4f4f6b7a1a8421801cd4c820d9437a","producer":{"ref":"refs/heads/main","repository":"tuna-os/iso-builder","runAttempt":1,"runId":44803712242,"sha":"5823657f78d515f3ae5525c4a2b81ad42af9f78b","workflow":".github/workflows/ci.yml"},"qualifiedAt":"2026-11-20T22:16:01Z","reason":null,"receiptDigest":"sha256:5ae36b52acf2a1559d70fbcddd4c740c69841839e6d76ccc49f4a8a7c2487eac","receiptImageDigest":"sha256:4f4c38d84666a18097c0b5d8cc2fe9829059d7ff23bf9da5f823ed3fd8beffc5","receiptPlatform":"linux/amd64","receiptSchema":"BrowserIsoQualificationReceipt/v1","resources":null,"status":"qualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:ec19283e4e43e8a9f6c75a4453c38860b8296da8bdd574f0bfff7dbdf192bbd8","engineRevision":"sha256:b7373922a826a803b410da2a7f8a6aaaa4a928cc09ebca363bef70074c590d1a","indexDigest":null,"installerRevision":"sha256:1333f2fb7c44f20be82cee46cbc23b0eebc19a8be7e3f31f7e8739036ff772a3","liveOverlayBaseDigest":"sha256:4f4c38d84666a18097c0b5d8cc2fe9829059d7ff23bf9da5f823ed3fd8beffc5","liveOverlayDigest":"sha256:1e58c332712d84e9eb80f8672e2303441c6e823696b64ebb68ac745cb8110ea5","platformManifestDigest":"sha256:4f4c38d84666a18097c0b5d8cc2fe9829059d7ff23bf9da5f823ed3fd8beffc5"},"scheduled":true,"target":{"cpuBaseline":"x86-64","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64","variant":"yellowfin"},"targetKey":"yellowfin:xfce:linux/amd64"},{"availability":{"available":true,"ociPlatform":{"architecture":"amd64","os":"linux","variant":"v2"}},"facts":{"bootBackend":null,"bootc":true,"compressedSize":1667916477,"desktop":"xfce","digest":"sha256:8f97acb5809084f8adb8f95a4e38c4877524c46922a977da70d45be326b72924","hasSdBoot":false,"kernelVer":"","layerCount":65,"pkgManager":"dnf","repoFamily":"fedora"},"publication":{"ref":"ghcr.io/tuna-os/yellowfin:xfce","repository":"ghcr.io/tuna-os/yellowfin","tag":"xfce"},"qualification":{"browser":null,"qualifiedAt":null,"reason":"platform-has-no-receipt-basis","receiptDigest":null,"resources":null,"status":"unqualified"},"required":true,"resolvedInputs":{"configDigest":"sha256:7635b9115796310ceb302ec19ef80da87d8c91fc7c6e7f56d22b091470d39477","engineRevision":null,"indexDigest":"sha256:b8502adcfe8d70f1d1174b87187462c3960fdb2379cf64c58c948d7319c7d110","installerRevision":null,"liveOverlayBaseDigest":null,"liveOverlayDigest":null,"platformManifestDigest":"sha256:8f97acb5809084f8adb8f95a4e38c4877524c46922a977da70d45be326b72924"},"scheduled":true,"target":{"cpuBaseline":"x86-64-v2","flavor":"xfce","hardwareScope":"generic","platform":"linux/amd64/v2","variant":"yellowfin"},"targetKey":"yellowfin:xfce:linux/amd64/v2"}]};

let catalogSnapshot = DEFAULT_CATALOG_SNAPSHOT;
let catalogSnapshotPromise = null;

// A catalog status is not sufficient evidence. This is a consumer-side minimum
// provenance gate; the producer must still validate the underlying strict receipt.
// Two shapes pass: a browser-profile claim, or a projection of a committed
// BrowserIsoQualificationReceipt/v1 (tunaOS generate-catalog-snapshot.py). The
// receipt has no browser profile; its producer run binds it to the browser
// route. A linux/arm64 entry may cite the linux/amd64 receipt of its flavor.
function catalogQualification(entry) {
  const q = entry?.qualification || { status: "unqualified", reason: "untested-snapshot" };
  if (q.status !== "qualified") return q;
  const ri = entry?.resolvedInputs || {};
  const digest = (v) => typeof v === "string" && /^sha256:[0-9a-f]{64}$/.test(v);
  const browser = q.browser || {};
  const positive = (v) => typeof v === "number" && Number.isFinite(v) && v > 0;
  const common = entry?.availability?.available === true &&
    [ri.platformManifestDigest, q.receiptDigest, q.isoDigest].every(digest) && q.buildOrigin === "browser" &&
    typeof q.qualifiedAt === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(q.qualifiedAt) &&
    Number.isFinite(Date.parse(q.qualifiedAt)) && new Date(q.qualifiedAt).toISOString() === q.qualifiedAt.replace("Z", ".000Z");
  const pinned = [ri.liveOverlayDigest, ri.liveOverlayBaseDigest, ri.installerRevision, ri.engineRevision].every(digest) &&
    ri.liveOverlayBaseDigest === ri.platformManifestDigest;
  let complete;
  if (q.receiptSchema === "BrowserIsoQualificationReceipt/v1") {
    const p = q.producer || {};
    const run = (v) => Number.isSafeInteger(v) && v > 0;
    const platform = entry?.target?.platform;
    // An nvidia target inherits its sibling's receipt (tunaOS iso_delivery
    // `inherits`): the receipt proves the sibling's image, so the digest match
    // below does not apply; the target builds its own image on its own overlay
    // (`pinned` checks the overlay's base). inheritedFrom must be exactly the
    // same variant's non-nvidia sibling on linux/amd64.
    const parts = String(entry?.target?.flavor || "").split("-");
    const at = parts.indexOf("nvidia");
    const sibling = at < 0 ? "" : parts.filter((_, i) => i !== at).join("-");
    const inherits = "inheritedFrom" in q;
    const inheritsOk = inherits && platform === "linux/amd64" && sibling !== "" &&
      q.inheritedFrom === `${entry.target.variant}:${sibling}:linux/amd64`;
    complete = common && digest(q.receiptImageDigest) && q.receiptPlatform === "linux/amd64" &&
      (!inherits || inheritsOk) &&
      p.repository === "tuna-os/iso-builder" && p.workflow === ".github/workflows/ci.yml" &&
      p.ref === "refs/heads/main" && typeof p.sha === "string" && /^[0-9a-f]{40}$/.test(p.sha) &&
      run(p.runId) && run(p.runAttempt) &&
      (platform === "linux/amd64" ? pinned && (inherits || q.receiptImageDigest === ri.platformManifestDigest)
        : platform === "linux/arm64");
  } else {
    complete = common && pinned && digest(q.browserBuildReceiptDigest) &&
      typeof browser.name === "string" && browser.name.trim() !== "" &&
      !browser.name.trim().toLowerCase().startsWith("native") &&
      !["unknown", "none", "null", "n/a", "placeholder", "unspecified"].includes(browser.name.trim().toLowerCase()) &&
      typeof browser.version === "string" && /^[1-9][0-9]*(?:\.[0-9]+)*$/.test(browser.version.trim()) &&
      positive(browser.memory_gib) && positive(browser.free_disk_gib);
  }
  return complete ? q : { ...q, status: "unqualified", reason: "incomplete-qualification-provenance" };
}

// TEST-ONLY seam for the @full CI spec. A target the catalog marks unqualified
// may be built for diagnostics when the page was loaded with a grant installed
// by Playwright `addInitScript` (a JS global; no URL parameter, storage key or
// UI control can set it). The grant must name the exact image and, when given,
// platform of the operation. The build is labelled "diagnostic-unqualified",
// never becomes "qualified", and never receives a qualificationId.
function diagnosticUnqualifiedGrant(op) {
  if (globalThis.__TBOX_STRICT_OBSERVED__) return null;
  const g = globalThis.__TBOX_DIAGNOSTIC_UNQUALIFIED__;
  if (!g || g.kind !== "diagnostic-unqualified" || typeof g.image !== "string" || g.image === "") return null;
  if (!sameImageRef(op?.request?.image, g.image)) return null;
  if (g.platform !== undefined && op.request.target?.platform !== g.platform) return null;
  if (op.catalogEntry?.availability?.available !== true) return null;
  return g;
}

// The retained plain observation stays bounded to Skipjack GNOME. A both-mode
// run (plain then LUKS on the same retained ISO, the qualification-receipt
// route) may name one TunaOS linux/amd64 target. Either way the page labels
// the build not-assessed and sends no qualificationId.
const STRICT_OBSERVED_BOTH_IMAGE = /^tuna-os\/[a-z0-9]+(?:-[a-z0-9]+)*:[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

function strictObservedGrant(op) {
  const g = globalThis.__TBOX_STRICT_OBSERVED__;
  if (globalThis.__TBOX_DIAGNOSTIC_UNQUALIFIED__ || !g || g.kind !== "strict-observed" ||
      g.route !== "retained-iso-roundtrip" || typeof g.image !== "string" ||
      !(g.installMode === "plain" ? g.image === "tuna-os/skipjack:gnome"
        : g.installMode === "both" && STRICT_OBSERVED_BOTH_IMAGE.test(g.image)) ||
      g.platform !== "linux/amd64" ||
      !sameImageRef(op?.request?.image, g.image) || op.request.target?.platform !== g.platform ||
      op.catalogEntry?.availability?.available !== true) return null;
  return g;
}

function loadCatalogSnapshot() {
  if (catalogSnapshotPromise) return catalogSnapshotPromise;
  catalogSnapshotPromise = fetch("catalog-snapshot.json", { tboxMetadataOnly: true })
    .then((r) => (r.ok ? r.json() : DEFAULT_CATALOG_SNAPSHOT))
    .then((doc) => {
      if (doc && doc.schemaVersion === 1 && doc.kind === "catalog-snapshot" && Array.isArray(doc.targets)) {
        catalogSnapshot = doc;
        refreshConfiguredChoices();
        renderEditions();
      }
      return catalogSnapshot;
    })
    .catch(() => catalogSnapshot);
  return catalogSnapshotPromise;
}

globalThis.tboxGetCatalogSnapshot = () => catalogSnapshot;
globalThis.tboxSetCatalogSnapshot = (doc) => {
  if (doc && doc.schemaVersion === 1 && doc.kind === "catalog-snapshot" && Array.isArray(doc.targets)) {
    catalogSnapshot = doc;
    catalogSnapshotPromise = Promise.resolve(doc);
    refreshConfiguredChoices();
    renderEditions();
    invalidateOperation("catalog-updated");
  }
  return catalogSnapshot;
};

// Configuration defaults are declarations, not installed app inventory.
const FLATPAK_DEFAULTS = Object.fromEntries(BUILDER_CONFIG.desktops.map(d => [d.id, d.default_flatpaks]));
const CURATED_SETS = BUILDER_CONFIG.curated_app_sets;

function parseCuratedSet(text) {
  const ids = [...text.matchAll(/^flatpak "([^"]+)"/gm)].map((m) => m[1]);
  for (const m of text.matchAll(/^\[Flatpak Preinstall ([^\]\s]+)\]([^[]*)/gm)) {
    if (!/^IsRuntime\s*=\s*true/im.test(m[2])) ids.push(m[1]);
  }
  return ids.filter((id) => validFlatpakId(id));
}

function curatedSetsFor(desktop) {
  return {
    matched: CURATED_SETS.filter((s) => s.desktops.includes(desktop)),
    other: CURATED_SETS.filter((s) => !s.desktops.includes(desktop)),
  };
}

function renderCuratedSets(desktop) {
  const sel = $("curatedset");
  if (!sel) return;
  const { matched, other } = curatedSetsFor(desktop);
  sel.innerHTML = "";
  const group = (label, sets) => {
    if (!sets.length) return;
    const g = document.createElement("optgroup");
    g.label = label;
    for (const s of sets) g.appendChild(new Option(s.label, s.id));
    sel.appendChild(g);
  };
  if (matched.length) {
    group(`For ${DESKTOPS[desktop]?.name || desktop}`, matched);
    group("Other desktops", other);
  } else {
    group("All sets", other);
  }
  const first = matched[0] || other[0];
  sel.value = first?.id || "";
  if ($("curated")) $("curated").disabled = !first;
}

async function loadCuratedSet() {
  const set = CURATED_SETS.find((s) => s.id === $("curatedset").value) || CURATED_SETS[0];
  if (!set) return;
  $("curated").disabled = true;
  try {
    const r = await fetch(set.url);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const ids = parseCuratedSet(await r.text());
    for (const id of ids) fpAdd(id);
    log(`added ${ids.length} apps from the ${set.label} set`);
    syncOperationOptions();
    updateShare();
  } catch (e) {
    log("curated set fetch failed: " + e);
  } finally {
    $("curated").disabled = false;
  }
}

const $ = (id) => document.getElementById(id);

function askNotify() {
  if ("Notification" in window && Notification.permission === "default") {
    Notification.requestPermission().catch(() => {});
  }
}
function notify(title, body) {
  if (!("Notification" in window)) return;
  if (Notification.permission !== "granted" || !document.hidden) return;
  try { new Notification(title, { body, icon: "mark-192.png" }); } catch {}
}

// ── Flatpak checklist + Flathub search ──────────────────────────────────
const fpDefaults = globalThis.TboxFlatpakDefaults.create();
const fpItems = new Map(); // appId -> { checked, name, summary, icon, arches }
let fpSearchVersion = 0;
let fpSearchController = null;
let fpHits = [];

function fpMetadata(hit = {}) {
  let icon = "";
  try {
    const url = new URL(hit.icon);
    if (url.protocol === "https:" && ["dl.flathub.org", "flathub.org"].includes(url.hostname)
        && !url.username && !url.password) icon = url.href;
  } catch {}
  return {
    name: typeof hit.name === "string" ? hit.name : "",
    summary: typeof hit.summary === "string" ? hit.summary : "",
    icon,
    arches: Array.isArray(hit.arches) ? hit.arches.filter(a => typeof a === "string") : null,
  };
}

function fpAdd(id, name = "", checked = true, metadata = {}) {
  if (!fpItems.has(id)) fpItems.set(id, { checked, ...fpMetadata({ ...metadata, name }) });
  else {
    const item = fpItems.get(id);
    item.checked = checked;
    if (name) Object.assign(item, fpMetadata({ ...metadata, name }));
  }
  fpDefaults.edit(fpCollect());
  fpRender();
}

function fpCollect() {
  return [...fpItems.entries()].filter(([, v]) => v.checked).map(([k]) => k);
}

function fpCardContent(parent, id, item, selected) {
  const fallback = document.createElement("span");
  fallback.className = "app-icon app-icon-fallback";
  fallback.textContent = "▦";
  fallback.setAttribute("aria-hidden", "true");
  if (item.icon) {
    const img = document.createElement("img");
    img.className = "app-icon";
    img.alt = "";
    img.loading = "lazy";
    img.referrerPolicy = "no-referrer";
    img.src = item.icon;
    img.onerror = () => img.replaceWith(fallback);
    parent.appendChild(img);
  } else parent.appendChild(fallback);
  const copy = document.createElement("span");
  copy.className = "app-copy";
  for (const [tag, className, text] of [
    ["strong", "", item.name || id],
    ["span", "app-summary", item.summary || "App details have not been loaded."],
    ["small", "", `Flathub · ${id}`],
    ["span", "app-state", selected ? "Selected" : "Add app"],
  ]) {
    const el = document.createElement(tag);
    el.className = className;
    el.textContent = text;
    copy.appendChild(el);
  }
  const arch = currentPlatform() === "linux/arm64" ? "aarch64" : "x86_64";
  const availability = document.createElement("small");
  availability.textContent = item.arches
    ? (item.arches.includes(arch) ? `Listed for ${arch}` : `Not listed for ${arch}`)
    : "Computer compatibility not checked";
  copy.appendChild(availability);
  parent.appendChild(copy);
}

function fpRender() {
  const box = $("fplist");
  if (!box) return;
  box.innerHTML = "";
  for (const [id, v] of fpItems) {
    const label = document.createElement("label");
    label.className = "app-card";
    label.dataset.appId = id;
    const cb = Object.assign(document.createElement("input"), { type: "checkbox", checked: v.checked });
    cb.setAttribute("aria-label", `Include ${v.name || id}`);
    cb.onchange = () => {
      v.checked = cb.checked;
      fpDefaults.edit(fpCollect());
      label.querySelector(".app-state").textContent = v.checked ? "Selected" : "Not selected";
      fpUpdateCount(); fpRenderResults(); syncOperationOptions(); updateShare();
    };
    label.appendChild(cb);
    fpCardContent(label, id, v, v.checked);
    if (!v.checked) label.querySelector(".app-state").textContent = "Not selected";
    box.appendChild(label);
  }
  fpUpdateCount();
  fpRenderResults();
  syncOperationOptions();
  updateShare();
  if ($("apps-options")?.open) fpHydrateSelected();
}
const fpMetadataAttempted = new Set();
let fpHydrating = false;
async function fpHydrateSelected() {
  if (fpHydrating) return;
  fpHydrating = true;
  updateShim();
  const relay = SHIM;
  const worker = async () => {
    while ($("apps-options")?.open) {
      const id = [...fpItems.keys()].find(id => !fpItems.get(id).name && !fpMetadataAttempted.has(id));
      if (!id) break;
      fpMetadataAttempted.add(id);
      try {
        const r = await fetch(relay + "/flathub/search", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ query: id, filters: [] }),
        });
        if (!r.ok) continue;
        const data = await r.json();
        const hit = Array.isArray(data.hits) && data.hits.find(hit => hit && hit.app_id === id);
        if (!hit || !fpItems.has(id)) continue;
        Object.assign(fpItems.get(id), fpMetadata(hit));
        // Preserve focused checkbox nodes when metadata arrives.
        const label = [...$("fplist").children].find(el => el.dataset.appId === id);
        if (label) {
          for (const el of [...label.children].slice(1)) el.remove();
          const item = fpItems.get(id);
          label.querySelector("input").setAttribute("aria-label", `Include ${item.name || id}`);
          fpCardContent(label, id, item, item.checked);
          if (!item.checked) label.querySelector(".app-state").textContent = "Not selected";
        }
      } catch { /* Keep the ID and explicit unknown metadata state. */ }
    }
  };
  try { await Promise.all([worker(), worker(), worker()]); }
  finally { fpHydrating = false; }
}
function fpUpdateCount() {
  const count = fpCollect().length;
  if ($("fpcount")) $("fpcount").textContent = `${count} selected`;
  if ($("fpempty")) $("fpempty").hidden = fpItems.size > 0;
}
function fpRenderResults() {
  const box = $("fpresults");
  box.innerHTML = "";
  for (const hit of fpHits) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "app-card";
    const selected = Boolean(fpItems.get(hit.app_id)?.checked);
    b.setAttribute("aria-pressed", String(selected));
    b.setAttribute("aria-label", `${selected ? "Remove" : "Add"} ${hit.name || hit.app_id}`);
    fpCardContent(b, hit.app_id, fpMetadata(hit), selected);
    b.onclick = () => {
      fpAdd(hit.app_id, hit.name, !selected, hit);
      // Keep the search and keyboard position so several apps can be chosen.
      [...box.children].find(el => el.dataset.appId === hit.app_id)?.focus();
    };
    b.dataset.appId = hit.app_id;
    box.appendChild(b);
  }
}

let fpTimer = null;
async function fpSearch(q) {
  const version = ++fpSearchVersion;
  fpSearchController?.abort();
  fpSearchController = new AbortController();
  updateShim();
  fpHits = [];
  fpRenderResults();
  if (!q || q.length < 3) {
    $("fpstatus").textContent = "Type at least 3 characters to search.";
    return;
  }
  $("fpstatus").textContent = "Searching Flathub…";
  try {
    const r = await fetch(SHIM + "/flathub/search", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query: q, filters: [] }),
      signal: fpSearchController.signal,
    });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = await r.json();
    if (version !== fpSearchVersion || $("fpsearch").value.trim() !== q) return;
    fpHits = (Array.isArray(d.hits) ? d.hits : []).filter(hit =>
      hit && typeof hit.app_id === "string" && validFlatpakId(hit.app_id)).slice(0, 8);
    fpRenderResults();
    $("fpstatus").textContent = fpHits.length ? `${fpHits.length} app${fpHits.length === 1 ? "" : "s"} found. Choose apps to include.` : "No apps found. Try another name.";
  } catch (e) {
    if (version !== fpSearchVersion || e.name === "AbortError") return;
    $("fpstatus").textContent = "Flathub search is unavailable. Your selections are safe; try searching again later.";
  }
}
const log = (m) => {
  const el = $("log");
  if (!el) return;
  el.textContent += m + "\n";
  el.scrollTop = 1e9;
};

let facts = null;
let wasmReady = null;
let wasmNativeIntrospect = null;
let wasmNativeBuildIso = null;
let wasmNativeBuildIsoWithResult = null;

// System packages (remora) + custom repo/setup commands (extra_run).
const pkgItems = new Map();  // pkg -> {checked, summary}
const repoCmds = [];         // extra_run lines

function pkgAdd(id, summary = "") {
  if (!pkgItems.has(id)) pkgItems.set(id, { checked: true, summary });
  pkgRender();
}
function pkgRender() {
  const box = $("pkglist");
  if (!box) return;
  box.innerHTML = "";
  for (const [id, v] of pkgItems) {
    const label = document.createElement("label");
    const cb = Object.assign(document.createElement("input"), { type: "checkbox", checked: v.checked });
    cb.onchange = () => { v.checked = cb.checked; syncOperationOptions(); updateShare(); };
    label.appendChild(cb);
    const span = document.createElement("span");
    span.textContent = id;
    label.appendChild(span);
    box.appendChild(label);
  }
  syncOperationOptions();
  updateShare();
}
function pkgCollect() { return [...pkgItems].filter(([, v]) => v.checked).map(([k]) => k); }

let pkgTimer = null;
async function pkgSearch(q) {
  updateShim();
  const fam = facts?.repoFamily || "fedora";
  if (!q || q.length < 2) { $("pkgresults").innerHTML = ""; return; }
  try {
    const r = await fetch(`${SHIM}/pkgsearch?q=${encodeURIComponent(q)}&family=${fam}`);
    const hits = await r.json();
    const box = $("pkgresults");
    box.innerHTML = "";
    for (const h of hits) {
      if (pkgItems.has(h.pkg)) continue;
      const b = document.createElement("button");
      b.type = "button";
      b.append("+ ");
      const name = document.createElement("b");
      name.textContent = h.pkg;
      b.append(name);
      if (h.summary) b.append(" — " + h.summary.slice(0, 60));
      const avail = document.createElement("span");
      avail.className = h.available ? "avail" : "unavail";
      avail.textContent = h.available ? `✓ ${fam}` : `not in ${fam}`;
      b.append(avail);
      b.onclick = () => { pkgAdd(h.pkg, h.summary); $("pkgresults").innerHTML = ""; $("pkgsearch").value = ""; };
      box.appendChild(b);
    }
  } catch {
    $("pkgresults").innerHTML = "<span style='font-size:.8rem;color:var(--dim)'>package search unavailable</span>";
  }
}

function repoRender() {
  const box = $("repolist");
  if (!box) return;
  box.innerHTML = "";
  repoCmds.forEach((cmd, i) => {
    const label = document.createElement("label");
    const rm = Object.assign(document.createElement("button"), { type: "button", textContent: "✕" });
    rm.className = "secondary";
    rm.setAttribute("aria-label", `Remove setup command ${i + 1}`);
    rm.style.cssText = "padding:0 .4rem;font-size:.75rem";
    rm.onclick = () => { repoCmds.splice(i, 1); repoRender(); };
    label.appendChild(rm);
    const code = document.createElement("code");
    code.textContent = cmd;
    label.appendChild(code);
    box.appendChild(label);
  });
  syncOperationOptions();
  updateShare();
}
function addRepo() {
  const kind = $("repokind").value;
  const ref = $("reporef").value.trim();
  if (!ref) return;
  const error = $("repo-error");
  if (!$("repo-trust").checked) {
    error.textContent = "Confirm you trust this source and have reviewed the command before adding it.";
    $("repo-trust").focus(); return;
  }
  try { globalThis.TboxSetupSafety.assertPortable(ref); }
  catch (e) { error.textContent=e.message; $("reporef").focus(); return; }
  if (kind !== "raw" && !/^[A-Za-z0-9][A-Za-z0-9._:/+-]*$/.test(ref)) {
    error.textContent="Use a repository identifier without spaces or shell syntax.";
    $("reporef").focus(); return;
  }
  error.textContent="";
  let cmd;
  switch (kind) {
    case "copr": cmd = `dnf -y copr enable ${ref}`; break;
    case "ppa": cmd = `add-apt-repository -y ppa:${ref}`; break;
    case "obs": cmd = `zypper -n ar -f obs://${ref} ${ref.replace(/[:/]/g, "_")}`; break;
    default: cmd = ref;
  }
  repoCmds.push(cmd);
  $("repo-trust").checked=false;
  $("reporef").value = "";
  repoRender();
}

let wasmMemory = null;
globalThis.tboxWasmMB = () => (wasmMemory ? wasmMemory.buffer.byteLength / 1048576 : -1);

globalThis.tboxJsHeapMB = () => {
  if (typeof performance !== "undefined" && performance.memory && performance.memory.usedJSHeapSize) {
    return performance.memory.usedJSHeapSize / 1048576;
  }
  return -1;
};

// sha256 over the exact tbox.wasm bytes instantiated (a tee of the same
// response body). The engine cannot hash its own code, so this host
// measurement is what it records as engine_digest in live-source.json.
let wasmEngineDigest = null;

async function sha256Response(response) {
  const digest = await crypto.subtle.digest("SHA-256", await response.arrayBuffer());
  return "sha256:" + [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function defaultLoadWasm() {
  if (wasmReady) return wasmReady;
  const go = new Go();
  wasmReady = fetch("tbox.wasm")
    .then((response) => {
      if (!response.ok) throw new Error(`tbox.wasm: HTTP ${response.status}`);
      const measured = sha256Response(response.clone());
      return Promise.all([WebAssembly.instantiateStreaming(response, go.importObject), measured]);
    })
    .then(([r, digest]) => {
      wasmEngineDigest = digest;
      wasmMemory = r.instance.exports.mem || go.mem || null;
      go.run(r.instance);
      wasmNativeIntrospect = globalThis.tboxIntrospect || null;
      wasmNativeBuildIso = globalThis.tboxBuildIso || null;
      wasmNativeBuildIsoWithResult = globalThis.tboxBuildIsoWithResult || null;
      observeEngineResets();
      log("engine loaded (tacklebox wasm)");
    });
  return wasmReady;
}
function loadWasm() {
  return defaultLoadWasm();
}
window.loadWasm = loadWasm;

let lastProgressAt = 0;
// Plain words for the engine's stages: the people reading them are waiting
// for a USB stick, not following the build.
globalThis.tboxOnProgress = (stage, i, n) => {
  const system = GUIDED && !manualImageMode ? BUILDER_CONFIG.brand.name : "the system";
  $("stage").textContent = {
    resolve: `Looking up ${system}…`,
    unpack: `Downloading ${system} (part ${i} of ${n})`,
    overlay: "Preparing the live system…",
    initrd: "Preparing the startup files…",
    erofs: "Packing the system into the ISO…",
    esp: "Adding the boot files…",
    iso: "Writing the ISO file…",
    "write-medium": "Writing the installer image…",
  }[stage] || stage;
  if (Number.isFinite(n) && n > 0 && Number.isFinite(i) && i >= 0) {
    $("bar").max = n; $("bar").value = i;
  } else $("bar").removeAttribute("value");
  lastProgressAt = Date.now();
};

// `purebuild` is its own Go program in the tacklebox module, not a `tacklebox`
// subcommand: `tacklebox purebuild` does not exist. `go run` fetches and runs it.
const PUREBUILD_COMMAND = "go run github.com/tuna-os/tacklebox/cmd/purebuild@latest --request build-request.json";
const PUREBUILD_STEPS = "Save build-request.json, then run the command in the same folder (needs Go 1.26 or newer and access to the image registry). The ISO is written to ./tunaos-pure.iso.";
const WASM32_LIMIT_MB = 4096;
const WASM_WARN_MB = 3400;
const WASM_WEDGED_MB = 3900;
const WEDGE_AFTER_MS = 120_000;
const JSHEAP_WARN_MB = 1024;

function watchEngineMemory() {
  let warned = false;
  let jsWarned = false;
  let done = false;
  lastProgressAt = Date.now();
  const timer = setInterval(() => {
    if (done) return;
    const mb = globalThis.tboxWasmMB();
    const jsMb = globalThis.tboxJsHeapMB();

    if (jsMb > 0) {
      log(`heartbeat: wasm=${Math.round(mb)}MB js=${Math.round(jsMb)}MB`);
    }

    if (mb > 0) {
      if (!warned && mb >= WASM_WARN_MB) {
        warned = true;
        log(`warning: engine memory ${Math.round(mb)} MB of a ~${WASM32_LIMIT_MB} MB hard limit — large images can exhaust it`);
      }
      if (mb >= WASM_WEDGED_MB && Date.now() - lastProgressAt > WEDGE_AFTER_MS) {
        done = true;
        clearInterval(timer);
        const msg = `Out of memory — this image is too large for the browser engine (used ${Math.round(mb)} MB of its ~${WASM32_LIMIT_MB} MB limit).`;
        $("stage").textContent = msg;
        log(`error: ${msg}`);
        log("the engine cannot recover from this — reload the page to start over.");
        log("tracking: https://github.com/tuna-os/tacklebox/issues/156");
        const op = currentOp || rebuildCurrentOperation("failed");
        clearBuildResult();
        op.state = "failed";
        op.ready = false;
        op.error = msg;
        if ($("build")) $("build").disabled = true;
        if ($("postcard")) $("postcard").classList.add("hidden");
        renderFallbackCard(op, `${msg} Build this exact target on your own machine instead.`);
        notify("ISO build failed", "Image too large for the browser engine");
        return;
      }
    }

    if (jsMb > 0 && !jsWarned && jsMb >= JSHEAP_WARN_MB) {
      jsWarned = true;
      log(`warning: JS heap ${Math.round(jsMb)} MB — the download path may be buffering in renderer memory (tuna-os/iso-builder#47)`);
    }
  }, 5_000);
  return () => { done = true; clearInterval(timer); };
}

// "tuna-os/x:y" → ghcr via shim; "quay.io/a/b:c" → that registry direct.
function parseImage(raw) {
  let s = raw.trim();
  if (!s.includes("/")) {
    s = "tuna-os/" + s;
  }
  const firstSeg = s.split("/")[0];
  if (firstSeg.includes(".") || firstSeg.includes(":")) {
    const host = firstSeg;
    const rest = s.slice(host.length + 1);
    if (host === "ghcr.io") return { registry: SHIM, image: rest };
    return { registry: "https://" + host, image: rest };
  }
  return { registry: SHIM, image: s };
}

// The default relay fronts ghcr.io and nothing else (worker/cors-shim.js
// UPSTREAM, matching the SHIM initializer above). A user-overridden relay
// fronts an unknown registry, so refs fetched through it stay hostless:
// the request must never assert a host it cannot prove. The engine accepts
// both forms for fetch/compare (tacklebox NormalizeImageRef) but ships
// request.image verbatim into media-input.json/recipe.json, from which the
// installer derives the bootc origin — a hostless request produced a
// hostless origin that failed the strict FQ comparison (tuna-os/tunaOS#3797).
const DEFAULT_RELAY = "https://relay.tunaos.org";
function canonicalInstallRef(rawInput, registry, image) {
  const raw = String(rawInput || "").trim();
  const firstSeg = raw.split("/")[0] || "";
  if (raw.includes("/") && (firstSeg.includes(".") || firstSeg.includes(":"))) return raw;
  if (registry === DEFAULT_RELAY) return "ghcr.io/" + image;
  return image;
}

// Engine contract: "ghcr.io/tuna-os/x:y" and "tuna-os/x:y" are the same
// image (tacklebox NormalizeImageRef). Request/grant comparisons use this
// so the canonical request form still matches short grant pins.
function sameImageRef(a, b) {
  const strip = (s) => String(s || "").trim().replace(/^ghcr\.io\//, "");
  return strip(a) === strip(b);
}

// ── Image picker & unified BuildRequest v1 operation state ───────────────
const GUIDED = BUILDER_CONFIG.schema_version === 2;
let guidedPicker = null, guidedModel = null, guidedError = null, manualImageMode = false, guidedSelectionIdentity = null;
const DESKTOPS = Object.fromEntries(BUILDER_CONFIG.desktops.map(d => {
  const presentation=BUILDER_CONFIG.selection?.facets.find(f=>f.id==="desktop")?.values.find(v=>v.id===d.id);
  return [d.id,{...d,name:presentation?.label || d.name || d.id,description:presentation?.description || d.description}];
}));
const DDI_CHANNELS = BUILDER_CONFIG.ddi_channels || [];
let selectedDdi = null;
let selectionWasExplicit = false;
let VARIANTS = globalThis.TboxBuilderConfig.variants(BUILDER_CONFIG, catalogSnapshot);

const NATIVE_V3_VARIANTS = new Set(["skipjack", "wahoo"]);
const VALID_PLATFORMS = new Set(["linux/amd64", "linux/amd64/v2", "linux/amd64/v3", "linux/arm64"]);

// linux/amd64 is the platform a qualification receipt covers. The Alma
// x86-64-v2 builds stay selectable by explicit choice.
function defaultPlatformForVariant() {
  return "linux/amd64";
}

// A platform the catalog publishes for the variant is kept as chosen. Otherwise
// an x86-64-v2 choice falls back to the plain amd64 build, which runs there too.
function normalizePlatformForVariant(variantId, platform) {
  const p = VALID_PLATFORMS.has(platform) ? platform : defaultPlatformForVariant(variantId);
  if (!variantId) return p;
  const published = Array.isArray(catalogSnapshot?.targets) &&
    catalogSnapshot.targets.some((e) => e?.target?.variant === variantId && e.target.platform === p);
  if (!published && p === "linux/amd64/v2") return "linux/amd64";
  return p;
}

function cpuBaselineForTarget(variantId, platform) {
  if (platform === "linux/arm64") return "armv8-a";
  if (platform === "linux/amd64/v2") return "x86-64-v2";
  if (platform === "linux/amd64/v3") return "x86-64-v3";
  if (NATIVE_V3_VARIANTS.has(variantId)) return "x86-64-v3";
  return "x86-64";
}

function hardwareScopeForFlavor(flavor) {
  const parts = String(flavor || "").split("-");
  if (parts.includes("asahi")) return "apple-silicon";
  if (parts.includes("t2")) return "apple-t2";
  return "generic";
}

function platformSlug(platform) {
  return String(platform || "linux/amd64").replace(/^linux\//, "").replace(/\//g, "-");
}

function currentPlatform() {
  const el = $("platform");
  const vid = $("variant")?.value || "";
  if (!el || !VALID_PLATFORMS.has(el.value)) {
    return defaultPlatformForVariant(vid.replace(/^ddi:/, ""));
  }
  return el.value;
}

function findCatalogEntry(variantId, flavorId, platform) {
  if (!catalogSnapshot || !Array.isArray(catalogSnapshot.targets)) return null;
  const normPlat = normalizePlatformForVariant(variantId, platform);
  const exactKey = `${variantId}:${flavorId}:${normPlat}`;
  for (const entry of catalogSnapshot.targets) {
    if (entry.targetKey === exactKey) return entry;
    if (
      entry.target &&
      entry.target.variant === variantId &&
      entry.target.flavor === flavorId &&
      entry.target.platform === normPlat
    ) {
      return entry;
    }
  }
  const ref = `ghcr.io/tuna-os/${variantId}:${flavorId}`;
  for (const entry of catalogSnapshot.targets) {
    if (entry.publication?.ref === ref && entry.target?.platform === normPlat) {
      return entry;
    }
  }
  return null;
}

function parseCuratedTunaRef(raw) {
  const s = String(raw || "").trim();
  if (!s || !s.includes(":")) return null;
  let stripped = s;
  if (stripped.startsWith("ghcr.io/")) stripped = stripped.slice("ghcr.io/".length);
  if (stripped.startsWith("tuna-os/")) stripped = stripped.slice("tuna-os/".length);
  else if (stripped.includes("/")) return null;
  const idx = stripped.lastIndexOf(":");
  if (idx <= 0 || idx === stripped.length - 1) return null;
  const variant = stripped.slice(0, idx);
  const flavor = stripped.slice(idx + 1);
  if (!/^[a-z0-9-]+$/.test(variant) || !/^[a-z0-9-]+$/.test(flavor)) return null;
  return { variant, flavor };
}

function deepFreeze(obj) {
  if (!obj || typeof obj !== "object" || Object.isFrozen(obj)) return obj;
  Object.freeze(obj);
  for (const key of Object.keys(obj)) {
    deepFreeze(obj[key]);
  }
  return obj;
}

let operationSeq = 0;
let currentOp = null;
let activeBusyPhase = null;
let buildResultRevision = 0;
const observedResetFunctions = new WeakSet();
const pendingEngineResets = new Set();

function clearBuildResult() {
  buildResultRevision++;
  if (currentOp) {
    currentOp.buildResult = null;
    currentOp.outputDelivery = null;
    currentOp.buildAttempt = null;
  }
  if ($("postcard")) $("postcard").classList.add("hidden");
}

function observeEngineResets() {
  for (const name of ["tboxReset", "tboxResetAsync"]) {
    const reset = globalThis[name];
    if (typeof reset !== "function" || observedResetFunctions.has(reset)) continue;
    const wrapped = function (...args) {
      const busyRejection = error => String(error) === "tacklebox operation already in progress" ||
        String(error) === "Error: tacklebox operation already in progress";
      let result;
      try { result = Reflect.apply(reset, this, args); }
      catch (error) {
        if (!busyRejection(error)) clearBuildResult();
        throw error;
      }
      if (!result || typeof result.then !== "function") {
        clearBuildResult();
        return result; // preserve the legacy synchronous null return
      }
      // Do not leave a completed receipt usable while an async reset is
      // unresolved. An active build has no public result; it waits below.
      if (currentOp?.state === "completed") clearBuildResult();
      const pending = Promise.resolve(result).then(value => {
        clearBuildResult();
        return value;
      }, error => {
        // Busy rejection changes no engine state. Cleanup failure means a
        // reset was accepted and cleared state, so it invalidates the result.
        if (!busyRejection(error)) clearBuildResult();
        throw error;
      });
      pendingEngineResets.add(pending);
      pending.then(() => pendingEngineResets.delete(pending), () => pendingEngineResets.delete(pending));
      return pending;
    };
    observedResetFunctions.add(wrapped);
    globalThis[name] = wrapped;
  }
}

function isOperationBusy() {
  return Boolean(activeBusyPhase);
}

function syncInspectAction() {
  $("introspect").disabled = BUILDER_CONFIG.preview_only || isOperationBusy() || (!$("image").value.trim() && !selectedDdi);
}
function setOperationBusy(busy, phase = null) {
  activeBusyPhase = busy ? (phase || "busy") : null;
  guidedPicker?.setBusy(busy);
  for (const id of ["variant", "platform", "image", "introspect", "clearcache", "experience"]) {
    const el = $(id);
    if (el) el.disabled = Boolean(busy) || (id === "introspect" && BUILDER_CONFIG.preview_only);
  }
  syncInspectAction();
  if ($("fpnone")) $("fpnone").disabled = Boolean(busy);
  if ($("fpdefaults-restore")) $("fpdefaults-restore").disabled = !fpCanRestore();
  const box = $("editions");
  if (box) {
    for (const btn of box.querySelectorAll("button.edition")) {
      btn.disabled = Boolean(busy);
    }
  }
}

function buildRequestFromForm(existingOp = null) {
  updateShim();
  const rawInput = ($("image")?.value || "").trim();
  const vSel = ($("variant")?.value || "").replace(/^ddi:/, "");
  const defaultRef = rawInput;
  const { registry, image } = parseImage(defaultRef);
  const installImage = canonicalInstallRef(defaultRef, registry, image);
  const label = (($("label")?.value || BUILDER_CONFIG.output.volume_label).toUpperCase().replace(/[^A-Z0-9_]/g, "_")) || BUILDER_CONFIG.output.volume_label;
  const flatpaks = fpCollect();
  const packages = pkgCollect();
  const extraRun = repoCmds.slice();

  const parsedTuna = parseCuratedTunaRef(defaultRef);
  const isBaseFlavor = Boolean(parsedTuna && (parsedTuna.flavor === "base" || parsedTuna.flavor.startsWith("base-")));
  const plat = parsedTuna
    ? normalizePlatformForVariant(parsedTuna.variant, currentPlatform())
    : currentPlatform();
  const catalogEntry = (parsedTuna && !isBaseFlavor)
    ? findCatalogEntry(parsedTuna.variant, parsedTuna.flavor, plat)
    : null;

  let customImage = true;
  let target = undefined;
  let resolvedInputs = undefined;
  let qualification = { status: "unqualified", reason: "custom-image-unqualified" };
  let qualificationId = "";
  let outputFilename = `${BUILDER_CONFIG.output.filename_prefix}-${(defaultRef.split("/").pop() || "image").replace(/[:/]/g, "-")}.iso`;

  if (catalogEntry) {
    customImage = false;
    target = {
      variant: catalogEntry.target.variant,
      flavor: catalogEntry.target.flavor,
      platform: catalogEntry.target.platform,
      cpuBaseline: catalogEntry.target.cpuBaseline || cpuBaselineForTarget(catalogEntry.target.variant, catalogEntry.target.platform),
      hardwareScope: catalogEntry.target.hardwareScope || hardwareScopeForFlavor(catalogEntry.target.flavor),
    };
    const ri = catalogEntry.resolvedInputs || {};
    resolvedInputs = {
      platformManifestDigest: ri.platformManifestDigest || "",
      indexDigest: ri.indexDigest || "",
      configDigest: ri.configDigest || "",
      liveOverlayDigest: ri.liveOverlayDigest || "",
      liveOverlayBaseDigest: ri.liveOverlayBaseDigest || "",
      installerRevision: ri.installerRevision || "",
      engineRevision: ri.engineRevision || "",
    };
    qualification = catalogQualification(catalogEntry);
    if (qualification.status === "qualified" && qualification.receiptDigest &&
        !strictObservedGrant({ request: { image, target }, catalogEntry })) {
      qualificationId = qualification.receiptDigest;
    }
    outputFilename = `${BUILDER_CONFIG.output.filename_prefix}-${target.variant}-${target.flavor}-${platformSlug(target.platform)}.iso`;
  } else if (existingOp?.resolvedDigest) {
    resolvedInputs = {
      platformManifestDigest: existingOp.resolvedDigest,
    };
  }

  const request = {
    schemaVersion: 1,
    kind: "build-request",
    customImage,
    image: installImage,
    registry,
    ...(target ? { target } : {}),
    ...(resolvedInputs ? { resolvedInputs } : {}),
    options: {
      label,
      packages,
      flatpaks,
      extraRun,
      outputFilename,
    },
    catalogVersion: catalogSnapshot?.snapshotDigest || "",
    ...(qualificationId ? { qualificationId } : {}),
  };

  return {
    request: deepFreeze(request),
    catalogEntry,
    qualification,
    platform: target ? target.platform : plat,
    rawImage: rawInput,
  };
}

function rebuildCurrentOperation(state = "idle") {
  clearBuildResult();
  const built = buildRequestFromForm();
  currentOp = {
    id: ++operationSeq,
    state,
    ready: false,
    inspectedVia: null,
    storageBlocked: false,
    error: null,
    buildResult: null,
    outputDelivery: null,
    buildAttempt: null,
    ...built,
  };
  globalThis.tboxCurrentOperation = currentOp;
  renderMediumCard();
  return currentOp;
}

function syncOperationOptions() {
  if (!currentOp) {
    rebuildCurrentOperation("idle");
    return currentOp;
  }
  const built = buildRequestFromForm(currentOp);
  if (JSON.stringify(currentOp.request) !== JSON.stringify(built.request)) clearBuildResult();
  currentOp.request = built.request;
  globalThis.tboxCurrentOperation = currentOp;
  if (!$("fallbackcard")?.classList.contains("hidden")) {
    renderFallbackCard(currentOp);
  }
  return currentOp;
}

function operationMatchesForm(op) {
  if (!op || !op.request) return false;
  const rawInput = ($("image")?.value || "").trim();
  if (!rawInput) return false;
  const { registry, image } = parseImage(rawInput);
  if (!sameImageRef(op.request.image, image) || op.request.registry !== registry) return false;
  const parsedTuna = parseCuratedTunaRef(rawInput);
  const wantPlat = parsedTuna
    ? normalizePlatformForVariant(parsedTuna.variant, currentPlatform())
    : currentPlatform();
  if (op.request.target?.platform && op.request.target.platform !== wantPlat) return false;
  if (op.platform && op.platform !== wantPlat) return false;
  return true;
}

function invalidateOperation(reason = "selection-changed") {
  if ($("fpdefaults-restore")) $("fpdefaults-restore").disabled = true;
  if ($("fpdefaults-status")) $("fpdefaults-status").textContent = "Your app choices were kept. Check this image before accepting its defaults.";
  facts = null;
  const wasReadyOrInspected = Boolean(currentOp && (currentOp.ready || currentOp.state !== "idle"));
  rebuildCurrentOperation("idle");
  if ($("build")) $("build").disabled = true;
  if ($("postcard")) $("postcard").classList.add("hidden");
  if ($("facts")) {
    $("facts").classList.add("hidden");
    $("facts").innerHTML = "";
  }
  if (wasReadyOrInspected && $("buildcard") && !$("buildcard").classList.contains("hidden")) {
    $("stage").textContent = "Selection changed — inspect image to continue.";
  }
  if (!$("fallbackcard")?.classList.contains("hidden")) {
    renderFallbackCard(currentOp);
  }
  return reason;
}

function renderFallbackCard(op = currentOp, reasonText = "") {
  const card = $("fallbackcard");
  if (!card) return;
  const activeOp = op || rebuildCurrentOperation("idle");
  const reqJson = JSON.stringify(activeOp.request, null, 2);
  const cmd = PUREBUILD_COMMAND;
  if ($("fallbackcmd")) $("fallbackcmd").textContent = cmd;
  if ($("fallbackjson")) $("fallbackjson").textContent = reqJson;
  if ($("fallbackreason")) {
    $("fallbackreason").textContent = reasonText
      ? `${reasonText} ${PUREBUILD_STEPS}`
      : `Build this exact target locally, without browser memory or storage limits. ${PUREBUILD_STEPS}`;
  }
  card.classList.remove("hidden");
}

globalThis.tboxGetBuildRequest = () => {
  if (!currentOp || !operationMatchesForm(currentOp)) {
    return buildRequestFromForm(currentOp).request;
  }
  syncOperationOptions();
  return currentOp.request;
};

globalThis.tboxExportBuildRequestJSON = (request = globalThis.tboxGetBuildRequest()) => {
  globalThis.TboxSetupSafety.assertPortable(request);
  return JSON.stringify(request, null, 2);
};

function renderFactsBadges(fObj, op) {
  const f = $("facts");
  if (!f) return;
  f.classList.remove("hidden");
  f.innerHTML = "";
  const add = (label, value, tail = "", cls = "badge") => {
    const b = document.createElement("span");
    b.className = cls;
    if (label) b.append(label);
    const strong = document.createElement("b");
    strong.textContent = String(value);
    b.append(strong);
    if (tail) b.append(tail);
    f.appendChild(b);
  };
  add("desktop ", fObj.desktop || "none", "", "badge de");
  add("kernel ", fObj.kernelVer || "none");
  add("systemd-boot ", fObj.hasSdBoot ? "in image" : "not shipped");
  if (fObj.pkgManager) add("packaging ", fObj.pkgManager);
  if (typeof fObj.fileCount === "number" && fObj.fileCount > 0) {
    add("", fObj.fileCount.toLocaleString(), " files");
  }
  if (typeof fObj.layerCount === "number" && fObj.layerCount > 0) {
    add("layers ", fObj.layerCount);
  }
  if (typeof fObj.compressedSize === "number" && fObj.compressedSize > 0) {
    add("size ", (fObj.compressedSize / 1e9).toFixed(2), " GB");
  }
  if (op?.request?.target?.platform) {
    add("platform ", op.request.target.platform, "", "badge platform");
  }
  if (op?.qualification?.status) {
    const st = op.qualification.status;
    const rsn = op.qualification.reason ? ` (${op.qualification.reason})` : "";
    add("status ", st, rsn, "badge status");
  }
  if (op?.request?.resolvedInputs?.platformManifestDigest) {
    add("digest ", op.request.resolvedInputs.platformManifestDigest.slice(0, 19) + "…", "", "badge digest");
  }
}

function fpCanRestore() {
  return !isOperationBusy() && Boolean(currentOp?.appsDefaultsChecked) && operationMatchesForm(currentOp)
    && fpDefaults.snapshot().target === `${$("image").value.trim()}|${currentPlatform()}`;
}

function fpApplyDefaultState(state) {
  if (!state.defaults) return;
  if (!state.pending) {
    fpItems.clear();
    for (const id of state.selected) fpItems.set(id, { checked: true, ...fpMetadata() });
    fpRender();
  }
  const status = $("fpdefaults-status");
  if (status) status.textContent = `Defaults from ${state.defaults.source}. ` +
    (state.pending ? "Your app choices were kept. Use the button to replace them with these defaults." : "You can customize this request list below.") +
    ` Suggested IDs: ${state.defaults.ids.join(", ") || "none"}.` +
    " Suggestions do not prove that apps are installed or resolve their remote and branch.";
  if ($("fpdefaults-restore")) {
    $("fpdefaults-restore").disabled = !fpCanRestore();
    $("fpdefaults-restore").textContent = state.defaults.source === "image inspection" ? "Use inspected suggestions" : "Use deployment suggestions";
  }
}

function applyDetectedDesktopAndPackaging(fObj) {
  const key = `${$("image").value.trim()}|${currentPlatform()}`;
  const defaults = globalThis.TboxFlatpakDefaults.suggestions(fObj, FLATPAK_DEFAULTS[fObj.desktop] || []);
  currentOp.appsDefaultsChecked = true;
  fpApplyDefaultState(fpDefaults.inspect(key, defaults));
  renderCuratedSets(fObj.desktop);
  if (fObj.pkgManager) {
    $("pkgsearch").placeholder = `Search packages (${fObj.pkgManager} · ${fObj.repoFamily})…`;
    const kinds = { fedora: "copr", debian: "ppa", opensuse: "obs" };
    if (kinds[fObj.repoFamily]) $("repokind").value = kinds[fObj.repoFamily];
  }
}

function inspectionStillCurrent(op) {
  if (currentOp !== op) return false;
  if (!operationMatchesForm(op)) {
    log("The selected image is no longer available or has changed. Choose an image again.");
    return false;
  }
  return true;
}

async function inspect() {
  if (BUILDER_CONFIG.preview_only) return;
  if (isOperationBusy()) return;
  if (GUIDED && !manualImageMode && !validGuidedSelection()) { log("Choose an available image from the catalog before checking it."); return; }
  selectedDdi = null; // inspecting an image ref is the OCI path
  updateShim();
  const raw = $("image").value.trim();
  if (!raw.includes(":")) { log("image must be <repo>:<tag>"); return; }
  askNotify();

  const parsedTuna = parseCuratedTunaRef(raw);
  if (parsedTuna && $("platform")) {
    const normPlat = normalizePlatformForVariant(parsedTuna.variant, $("platform").value);
    if ($("platform").value !== normPlat) $("platform").value = normPlat;
  }

  const op = rebuildCurrentOperation("inspecting");
  const releaseLease = globalThis.tboxLayerCache?.acquireBuildLease?.(`inspect-${op.id}`) || (() => {});
  setOperationBusy(true, "inspect");
  $("buildcard").classList.remove("hidden");
  $("postcard").classList.add("hidden");
  $("build").disabled = true;
  let stopWatch = () => {};
  try {
    if (navigator.storage?.persist) navigator.storage.persist().catch(() => {});
    if (navigator.storage?.estimate) {
      const { quota, usage } = await navigator.storage.estimate();
      log(`storage quota ≈ ${((quota - usage) / 1e9).toFixed(1)} GB free`);
    }
    const quotaStatus = await checkStorageQuota(op);
    if (!inspectionStillCurrent(op)) return;

    const hasTestStub =
      (typeof window.tboxIntrospect === "function" && window.tboxIntrospect !== wasmNativeIntrospect) ||
      (typeof window.loadWasm === "function" && window.loadWasm !== loadWasm);

    if (!hasTestStub) {
      await loadCatalogSnapshot();
      if ((GUIDED && !manualImageMode && !validGuidedSelection()) || $("image").value.trim() !== raw) throw new Error("The selected image is no longer available in this catalog. Choose an image again.");
      if (!inspectionStillCurrent(op)) return;
      const refreshed = buildRequestFromForm(op);
      Object.assign(op, refreshed);
    }

    if (!hasTestStub && op.catalogEntry) {
      globalThis.tboxLayerCache?.setPrefetchEnabled?.(false);
      const entry = op.catalogEntry;
      let qual = op.qualification || { status: "unqualified", reason: "untested-snapshot" };
      if (qual.status !== "qualified" && diagnosticUnqualifiedGrant(op)) {
        qual = { status: "diagnostic-unqualified", reason: qual.reason || qual.status, gate: qual.status };
        op.qualification = qual;
        log(`DIAGNOSTIC, UNQUALIFIED BUILD for ${op.request.image} (${op.request.target.platform}): catalog gate said ${qual.gate} (${qual.reason}); this result is not a qualification`);
      }
      if (strictObservedGrant(op)) {
        qual = { status: "not-assessed", reason: qual.reason || qual.status, gate: qual.status };
        op.qualification = qual;
        delete op.request.qualificationId;
        log(`STRICT OBSERVED BUILD for ${op.request.image} (${op.request.target.platform}): catalog gate said ${qual.gate} (${qual.reason}); qualification is not assessed`);
      }
      log(`inspecting ${op.request.image} (${op.request.target.platform}) from catalog snapshot ${String(op.request.catalogVersion).slice(0, 19)}…`);

      if (entry.availability?.available && entry.facts) {
        facts = { ...entry.facts };
        renderFactsBadges(facts, op);
        applyDetectedDesktopAndPackaging(facts);
        syncOperationOptions();
      } else {
        facts = {
          desktop: entry.facts?.desktop || entry.target?.flavor || "none",
          kernelVer: entry.facts?.kernelVer || "none",
          hasSdBoot: Boolean(entry.facts?.hasSdBoot),
          pkgManager: entry.facts?.pkgManager || "",
          repoFamily: entry.facts?.repoFamily || "",
          layerCount: entry.facts?.layerCount || 0,
          compressedSize: entry.facts?.compressedSize || 0,
        };
        renderFactsBadges(facts, op);
        applyDetectedDesktopAndPackaging(facts);
        syncOperationOptions();
      }

      if ((qual.status === "qualified" || qual.status === "diagnostic-unqualified" || strictObservedGrant(op)) && !quotaStatus.blocked) {
        op.state = "ready";
        op.ready = true;
        op.inspectedVia = "catalog";
        $("stage").textContent = qual.status === "qualified"
          ? "Image inspected — ready to build."
          : qual.status === "not-assessed"
            ? "Image inspected — ready to build (observed, not assessed)."
            : "Image inspected — ready to build (diagnostic, unqualified build).";
        notify("Image inspected", `${raw}: ${facts.desktop} desktop, ready to build`);
        $("build").disabled = false;
        renderFallbackCard(op);
      } else {
        op.state = "blocked";
        op.ready = false;
        op.storageBlocked = quotaStatus.blocked;
        $("build").disabled = true;
        const reason = quotaStatus.blocked
          ? `insufficient browser storage (${quotaStatus.freeGB.toFixed(1)} GB free)`
          : `${qual.status}${qual.reason ? ` (${qual.reason})` : ""}`;
        $("stage").textContent = `Browser build unavailable: ${reason} — use local fallback below.`;
        log(`browser build gated for ${op.request.image} (${op.request.target.platform}): ${reason}`);
        renderFallbackCard(op, `Browser build is gated for this target (${reason}). Run the exact pinned target locally:`);
      }
      // A pinned installer image replaces the legacy layer build for this
      // cell: the medium card below is the path, not Build ISO.
      if (globalThis.TboxWriteMedium?.installerForEntry(op.catalogEntry)) {
        op.ready = false;
        $("build").disabled = true;
        $("stage").textContent = "Image inspected — this cell ships a prepared installer image. Use Download the installer image below.";
        log(`installer medium pinned for ${op.request.image}: legacy build off`);
      }
      renderMediumCard();
      updateShare();
      return;
    }

    await window.loadWasm();
    stopWatch = watchEngineMemory();
    const { registry, image } = parseImage(raw);
    log(`inspecting ${image} via ${registry}`);
    if (!hasTestStub) {
      globalThis.tboxLayerCache?.setPrefetchEnabled?.(true);
    }
    const inspectedFacts = JSON.parse(await window.tboxIntrospect(image, registry, op.platform, op.request));
    if (!inspectionStillCurrent(op)) return;
    facts = inspectedFacts;
    renderFactsBadges(facts, op);
    applyDetectedDesktopAndPackaging(facts);
    syncOperationOptions();
    if (quotaStatus.blocked) {
      op.state = "blocked";
      op.ready = false;
      op.storageBlocked = true;
      $("stage").textContent = `Browser build unavailable: insufficient storage (${quotaStatus.freeGB.toFixed(1)} GB free) — use local fallback below.`;
      $("build").disabled = true;
      renderFallbackCard(op, `Insufficient browser storage (${quotaStatus.freeGB.toFixed(1)} GB free). Build this exact target on your own machine instead.`);
    } else {
      op.state = "ready";
      op.ready = true;
      op.inspectedVia = "wasm";
      $("stage").textContent = "Image inspected — ready to build.";
      notify("Image inspected", `${raw}: ${facts.desktop} desktop, ready to build`);
      $("build").disabled = false;
      renderFallbackCard(op);
    }
    updateShare();
  } catch (e) {
    if (!inspectionStillCurrent(op)) return;
    op.state = "failed";
    op.ready = false;
    op.error = String(e);
    log("error: " + e);
    if (/digest mismatch/.test(String(e))) log("a downloaded layer does not match its digest — clear it under Advanced → Clear downloaded layers, then try again");
    $("stage").textContent = "Inspect failed.";
    renderFallbackCard(op, `Inspect failed in browser (${String(e)}). You can still run the local fallback:`);
    notify("Inspect failed", String(e).slice(0, 120));
  } finally {
    stopWatch();
    releaseLease();
    setOperationBusy(false, "inspect");
    $("build").disabled = currentOp !== op || !operationMatchesForm(op) || !op.ready || Boolean(currentInstaller());
    showCacheSize();
  }
}

async function isoSink(name) {
  const autodl = new URLSearchParams(location.search).get("autodl");
  if (window.showSaveFilePicker && !autodl) {
    try {
      const h = await showSaveFilePicker({ suggestedName: name, types: [{ description: "ISO image", accept: { "application/x-iso9660-image": [".iso"] } }] });
      return { kind: "picker", w: await h.createWritable() };
    } catch (e) {
      if (e.name === "AbortError") return null;
      throw e;
    }
  }
  try {
    const root = await navigator.storage.getDirectory();
    const fh = await root.getFileHandle("tbox-download.iso", { create: true });
    const w = await fh.createWritable();
    return { kind: "opfs", w, fh };
  } catch (e) {
    if (e.name === "QuotaExceededError") {
      throw new Error("OPFS storage quota exceeded — the build needs more space than the browser allows. " +
        "Free up origin storage or use a Chromium-based browser.");
    }
    throw e;
  }
}

const MIN_FREE_GB = 9.5;
async function checkStorageQuota(op = currentOp) {
  if (!navigator.storage?.estimate) return { freeGB: null, blocked: false };
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (!Number.isFinite(quota) || !Number.isFinite(usage)) return { freeGB: null, blocked: false };
    const freeGB = (quota - usage) / 1e9;
    if (freeGB < MIN_FREE_GB) {
      log(`warning: only ${freeGB.toFixed(1)} GB free of ${(quota / 1e9).toFixed(1)} GB quota — some editions may not fit`);
      if (freeGB < 4.0) {
        log(`error: insufficient storage (${freeGB.toFixed(1)} GB free). Free space or use a Chromium-based browser that reports more quota.`);
        renderFallbackCard(op, `Insufficient browser storage (${freeGB.toFixed(1)} GB free). Use the local CLI fallback:`);
        return { freeGB, blocked: true };
      }
    }
    return { freeGB, blocked: false };
  } catch {
    return { freeGB: null, blocked: false };
  }
}

async function finishIsoSink(s, name, { alreadyClosed = false } = {}) {
  if (!alreadyClosed) await s.w.close();
  if (s.kind !== "opfs") return { kind: "picker", status: "stream-closed" };

  const f = await s.fh.getFile();

  if (window.showSaveFilePicker) {
    let h;
    try {
      h = await showSaveFilePicker({ suggestedName: name, types: [{ description: "ISO image", accept: { "application/x-iso9660-image": [".iso"] } }] });
    } catch (e) {
      // A cancelled save is not success. An unavailable picker (for example,
      // lost transient activation after a long build) can still download.
      if (e.name === "AbortError") throw e;
      log("save picker unavailable; starting browser download: " + e);
    }
    if (h) {
      const w = await h.createWritable();
      await f.stream().pipeTo(w);
      return { kind: "picker", status: "stream-closed" };
    }
  }

  const url = URL.createObjectURL(f);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 120_000);
  // The page cannot observe persistence of an <a download>. The diagnostic
  // collector independently saves and hashes its download before joining it.
  return { kind: "download", status: "initiated" };
}

function showDeliveryStatus(delivery, bytes, seconds) {
  const saved = delivery.kind === "picker" && delivery.status === "stream-closed";
  const title = saved ? "ISO saved" : "ISO created — download started";
  const detail = saved
    ? "The file writer closed successfully."
    : "Check your browser downloads and wait for the file to finish saving. This page cannot confirm that it was saved.";
  $("stage").textContent = `${title} — ${(bytes / 1e9).toFixed(2)} GB created in ${seconds}s. ${detail}`;
  $("delivery-status").textContent = detail;
  notify(title, detail);
}

// The installer medium (tuna-os/tunaOS#4905, ADR 0018): CI builds the medium
// once and publishes it as an OCI image on ghcr.io. Cells that carry a pin
// offer a download here instead of a build: no layer cache, no second copy,
// and no Customize — the desktop's fixed Flatpak set is baked in.
function currentInstaller() {
  const entry = currentOp?.catalogEntry;
  const forEntry = globalThis.TboxWriteMedium?.installerForEntry;
  return typeof forEntry === 'function' ? forEntry(entry) : null;
}

function renderMediumCard() {
  const card = $("mediumcard");
  if (!card || !card.classList) return;
  const installer = typeof currentInstaller === "function" ? currentInstaller() : null;
  // add/remove, not toggle: the test-only VM harness stubs classList with
  // add/remove/contains.
  if (installer) card.classList.remove("hidden");
  else card.classList.add("hidden");
  for (const id of ["apps-options", "advanced-options"]) {
    const section = $(id);
    if (section) section.hidden = Boolean(installer);
  }
  if (!installer) return;
  $("medium-pin").textContent = `Installer image ${installer.ref} · digest ${installer.manifestDigest} · ` +
    `sha256 ${installer.sha256} · ${(installer.sizeBytes / 1e9).toFixed(1)} GB · ` +
    `receipt ${installer.receiptDigest} · signed ${installer.cosignIdentity}. ` +
    `The tab verifies the digest and receipt before it saves.`;
  const leaves = typeof guidedModel !== "undefined" ? guidedModel?.leaves : null;
  const leaf = leaves?.find((l) => l.entry === currentOp?.catalogEntry);
  const desktop = leaf?.facets.desktop?.[0] || currentOp?.catalogEntry?.facts?.desktop;
  const ids = (BUILDER_CONFIG.desktops.find((d) => d.id === desktop)?.default_flatpaks) || [];
  $("medium-flatpaks").textContent = ids.length
    ? `Fixed apps for this desktop: ${ids.join(", ")}. Add more from Flathub after you install. No app or setting here changes the image.`
    : "This desktop ships no extra apps. Add more from Flathub after you install.";
  if ($("build")) $("build").disabled = true;
  if ($("medium-download")) $("medium-download").disabled = isOperationBusy();
}

async function checkMediumStorage(installer) {
  if (!navigator.storage?.estimate) return { freeBytes: null, blocked: false };
  try {
    const { quota, usage } = await navigator.storage.estimate();
    if (!Number.isFinite(quota) || !Number.isFinite(usage)) return { freeBytes: null, blocked: false };
    const freeBytes = quota - usage;
    const need = installer.sizeBytes * (window.showSaveFilePicker ? 1 : 2);
    if (freeBytes < need) {
      const msg = `Only ${(freeBytes / 1e9).toFixed(1)} GB free; this image needs ${(need / 1e9).toFixed(1)} GB.`;
      $("medium-stage").textContent = msg;
      log(`error: insufficient storage for the installer image (${msg})`);
      return { freeBytes, blocked: true };
    }
    return { freeBytes, blocked: false };
  } catch {
    return { freeBytes: null, blocked: false };
  }
}

let mediumAbort = null;
async function mediumDownload() {
  if (BUILDER_CONFIG.preview_only) return;
  if (isOperationBusy()) return;
  const installer = currentInstaller();
  if (!installer) return;
  askNotify();
  setOperationBusy(true, "medium");
  renderMediumCard();
  if ($("medium-download")) $("medium-download").disabled = true;
  if ($("medium-cancel")) $("medium-cancel").disabled = false;
  if ($("medium-result")) $("medium-result").textContent = "";
  const name = globalThis.TboxWriteMedium.mediumFileName(installer);
  let s = null;
  let controller = null;
  try {
    updateShim();
    const quota = await checkMediumStorage(installer);
    if (quota.blocked) return;
    s = await isoSink(name);
    if (!s) { $("medium-stage").textContent = "Save cancelled."; return; }
    controller = new AbortController();
    mediumAbort = async () => {
      controller.abort();
      await s?.w?.abort?.().catch(() => {});
    };
    if (typeof globalThis.tboxWriteMedium !== "function") {
      $("medium-stage").textContent = "Loading installer engine…";
      await window.loadWasm();
    }
    $("medium-stage").textContent = `Fetching ${installer.ref}…`;
    const t0 = performance.now();
    const receipt = await globalThis.TboxWriteMedium.writeInstallerImage({
      installer,
      sink: s.w,
      registry: SHIM,
      signal: controller.signal,
      onProgress: ({ stage, done, total }) => {
        $("medium-stage").textContent = stage === "verify" ? "Verifying the image…" : `Fetching ${installer.ref}…`;
        const barEl = $("medium-bar");
        if (barEl && Number.isFinite(done) && Number.isFinite(total) && total > 0) {
          barEl.max = total;
          barEl.value = done;
        } else if (barEl) {
          barEl.removeAttribute("value");
        }
      },
    });
    const outputDelivery = await finishIsoSink(s, name, { alreadyClosed: true });
    s = null;
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    currentOp.mediumReceipt = Object.freeze({ ...receipt, ref: installer.ref });
    $("medium-stage").textContent = `Saved ${name} — ${(receipt.bytesWritten / 1e9).toFixed(2)} GB in ${dt}s.`;
    $("medium-result").textContent = `Installer digest ${receipt.installerDigest}, raw sha256 ${receipt.rawSha256}. ` +
      `This file boots as an ISO and also works with dd.` +
      (outputDelivery.kind === "picker" ? "" : " Check your browser downloads and wait for the file to finish saving.");
    log(`installer image written: ${receipt.bytesWritten} bytes, digest ${receipt.installerDigest}`);
    notify("Installer image saved", name);
  } catch (e) {
    if (s?.w?.abort) await s.w.abort().catch(() => {});
    if (controller?.signal.aborted || e?.name === "AbortError") {
      $("medium-stage").textContent = "Save cancelled — no completed save confirmed.";
    } else {
      $("medium-stage").textContent = "Download failed.";
      $("medium-result").textContent = String(e?.message || e);
      log("error: " + e);
    }
    notify("Installer download failed", String(e).slice(0, 120));
  } finally {
    mediumAbort = null;
    setOperationBusy(false, "medium");
    renderMediumCard();
    showCacheSize();
  }
}

function prepareDdi(ch) {
  if (BUILDER_CONFIG.preview_only) return;
  if (isOperationBusy()) return;
  clearBuildResult();
  selectedDdi = ch;
  $("image").value = "";
  $("buildcard").classList.remove("hidden");
  $("postcard").classList.add("hidden");
  $("facts").classList.add("hidden");
  $("stage").textContent = `${ch.name} — DDI channel, no inspection needed. Ready to build.`;
  $("build").disabled = false;
  updateShare();
}

async function buildDdi(ch) {
  if (BUILDER_CONFIG.preview_only) return;
  if (isOperationBusy()) return;
  clearBuildResult();
  askNotify();
  const releaseLease = globalThis.tboxLayerCache?.acquireBuildLease?.(`ddi-${ch.id}`) || (() => {});
  setOperationBusy(true, "build");
  $("build").disabled = true;
  $("postcard").classList.add("hidden");
  const label = ($("label").value || ch.id.toUpperCase()).toUpperCase().replace(/[^A-Z0-9_]/g, "_");
  let stopWatch = () => {};
  let s = null;
  try {
    if (typeof tboxBuildDdiIso !== "function") {
      throw new Error("this engine build has no DDI support (tboxBuildDdiIso missing) — hard-refresh to load the current tbox.wasm");
    }
    await window.loadWasm();
    stopWatch = watchEngineMemory();
    log("fetching systemd-boot (static asset)…");
    const sb = await fetch("systemd-bootx64.efi");
    if (!sb.ok) throw new Error(`systemd-boot asset: ${sb.status}`);
    const sdboot = new Uint8Array(await sb.arrayBuffer());
    const base = `${SHIM}/ddi/${ch.id}`;
    log(`building from DDI channel ${ch.id} via ${base}`);
    const name = `${ch.id}-live.iso`;
    s = await isoSink(name);
    if (!s) {
      log("Build cancelled by user.");
      $("stage").textContent = "Build cancelled.";
      return;
    }
    const t0 = performance.now();
    const bytes = await tboxBuildDdiIso({ base, stem: ch.stem, label, sdboot }, (u8) => s.w.write(u8));
    const outputDelivery = await finishIsoSink(s, name);
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    showDeliveryStatus(outputDelivery, bytes, dt);
    log(`iso written: ${bytes} bytes`);
    $("postcard").classList.remove("hidden");
  } catch (e) {
    if (s?.w?.abort) {
      await s.w.abort().catch(() => {});
    }
    $("postcard").classList.add("hidden");
    log("error: " + e);
    if (/QuotaExceededError|quota exceeded/i.test(String(e))) {
      $("stage").textContent = "Build failed — this browser ran out of storage space.";
    } else if (e.name === "AbortError") {
      $("stage").textContent = "Save cancelled — no completed save confirmed. Your setup is preserved; retry when ready.";
    } else if (/download stalled/i.test(String(e))) {
      $("stage").textContent = "Build failed — the download stopped. Reload the page and try again; parts already downloaded are kept.";
    } else {
      $("stage").textContent = "Build failed.";
    }
    notify(e.name === "AbortError" ? "Save cancelled" : "ISO build failed", String(e).slice(0, 120));
  } finally {
    stopWatch();
    releaseLease();
    setOperationBusy(false, "build");
    $("build").disabled = false;
  }
}

// presetSink: a sink the caller opened earlier (quick-start.js asks for the
// save location while the click still counts as a user gesture).
async function build(presetSink = null) {
  if (BUILDER_CONFIG.preview_only) return;
  if (GUIDED && !manualImageMode && !validGuidedSelection()) { log("Choose and check an available catalog image before building."); return; }
  if (selectedDdi) return buildDdi(selectedDdi);
  if (isOperationBusy()) return;
  clearBuildResult();
  updateShim();
  askNotify();

  if (!currentOp || !currentOp.ready || !operationMatchesForm(currentOp)) {
    log("error: target selection changed or was not inspected — inspect the selected image before building");
    $("stage").textContent = "Inspect required before building.";
    $("build").disabled = true;
    return;
  }
  if (typeof currentInstaller === "function" && currentInstaller()) {
    log("installer medium pinned: use Download the installer image instead of Build ISO");
    $("build").disabled = true;
    return;
  }

  syncOperationOptions();
  const op = currentOp;
  const req = op.request;
  const releaseLease = globalThis.tboxLayerCache?.acquireBuildLease?.(`build-${op.id}`) || (() => {});
  setOperationBusy(true, "build");
  $("build").disabled = true;
  $("postcard").classList.add("hidden");
  op.state = "building";
  op.error = null;
  const resultRevision = buildResultRevision;
  op.buildAttempt = resultRevision;

  const label = req.options.label;
  let initrd = null;
  const iurl = $("initrdurl").value.trim();
  let stopWatch = () => {};
  let s = null;
  try {
    stopWatch = watchEngineMemory();
    if (iurl) {
      log("fetching tbox initramfs…");
      const r = await fetch(iurl);
      if (!r.ok) throw new Error(`initrd fetch: ${r.status}`);
      initrd = new Uint8Array(await r.arrayBuffer());
      log(`initramfs: ${(initrd.length / 1e6).toFixed(1)} MB`);
    } else {
      log("initramfs: auto (tbox overlay appended to the image's own initramfs)");
    }
    const name = req.options.outputFilename || `${BUILDER_CONFIG.output.filename_prefix}-${($("image").value.split("/").pop() || "image").replace(/[:]/g, "-")}.iso`;
    s = presetSink || await isoSink(name);
    if (!s) {
      op.state = "ready";
      log("Build cancelled by user.");
      $("stage").textContent = "Build cancelled.";
      return;
    }

    const hasBuildStub =
      (typeof window.tboxBuildIso === "function" && window.tboxBuildIso !== wasmNativeBuildIso) ||
      (typeof window.tboxBuildIsoWithResult === "function" && window.tboxBuildIsoWithResult !== wasmNativeBuildIsoWithResult);
    if (!hasBuildStub) {
      await window.loadWasm();
    }
    observeEngineResets();
    if (op.inspectedVia === "catalog") {
      globalThis.tboxLayerCache?.setPrefetchEnabled?.(true);
      if (typeof window.tboxIntrospect === "function") {
        log(`resolving and unpacking pinned target ${req.image} (${req.target?.platform || op.platform})…`);
        await window.tboxIntrospect(req);
        op.inspectedVia = "wasm";
      }
    }

    const t0 = performance.now();
    const flatpaks = req.options.flatpaks.slice();
    const packages = req.options.packages.slice();
    const extraRun = req.options.extraRun.slice();
    const withResult = typeof window.tboxBuildIsoWithResult === "function";
    const buildIso = withResult ? window.tboxBuildIsoWithResult : window.tboxBuildIso;
    const nativeBuild = buildIso === wasmNativeBuildIso || buildIso === wasmNativeBuildIsoWithResult;
    if (nativeBuild && !wasmEngineDigest) {
      throw new Error("loaded WASM digest unavailable; refusing receipt-less browser build");
    }
    let writtenBytes = 0;
    const result = await buildIso(
      // engineDigest only ever names the module this page instantiated; a
      // replaced build function is not that module.
      { label, initrd, flatpaks, packages, extraRun, request: req,
        ...(nativeBuild ? { engineDigest: wasmEngineDigest } : {}) },
      async (u8) => {
        if (!(u8 instanceof Uint8Array) || !Number.isSafeInteger(writtenBytes + u8.byteLength)) {
          throw new Error("invalid ISO sink byte count");
        }
        const size = u8.byteLength;
        await s.w.write(u8);
        writtenBytes += size;
      },
    );
    // Engine observations remain private until both engine output and the
    // browser save/close complete. Never backfill them from the BuildRequest.
    const pendingResult = withResult ? deepFreeze(tboxValidateBuildResult(result, writtenBytes)) : null;
    const bytes = withResult ? pendingResult.bytesWritten : result;
    if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes !== writtenBytes) {
      throw new Error("invalid ISO build byte count");
    }
    const outputDelivery = await finishIsoSink(s, name);
    while (pendingEngineResets.size) await Promise.allSettled([...pendingEngineResets]);
    if (currentOp !== op || resultRevision !== buildResultRevision || !operationMatchesForm(op)) {
      throw new Error("build selection changed before save completed");
    }
    op.state = "completed";
    op.buildResult = pendingResult;
    op.outputDelivery = deepFreeze(outputDelivery);
    const dt = ((performance.now() - t0) / 1000).toFixed(1);
    showDeliveryStatus(outputDelivery, bytes, dt);
    log(`iso written: ${bytes} bytes`);
    $("postcard").classList.remove("hidden");
  } catch (e) {
    if (s?.w?.abort) {
      await s.w.abort().catch(() => {});
    }
    clearBuildResult();
    op.buildResult = null;
    op.state = "failed";
    op.error = String(e);
    $("postcard").classList.add("hidden");
    log("error: " + e);
    if (/digest mismatch/.test(String(e))) log("a downloaded layer does not match its digest — clear it under Advanced → Clear downloaded layers, then try again");
    if (/QuotaExceededError|quota exceeded/i.test(String(e))) {
      $("stage").textContent = "Build failed — this browser ran out of storage space.";
    } else if (e.name === "AbortError") {
      $("stage").textContent = "Save cancelled — no completed save confirmed. Your setup is preserved; retry when ready.";
    } else if (/download stalled/i.test(String(e))) {
      $("stage").textContent = "Build failed — the download stopped. Reload the page and try again; parts already downloaded are kept.";
    } else if (/sink write/i.test(String(e))) {
      $("stage").textContent = "Build failed — the ISO file could not be saved. Check that the disk has space.";
    } else {
      $("stage").textContent = "Build failed.";
    }
    renderFallbackCard(op, `Browser build failed (${String(e)}). Build this exact target on your own machine instead.`);
    notify(e.name === "AbortError" ? "Save cancelled" : "ISO build failed", String(e).slice(0, 120));
  } finally {
    stopWatch();
    releaseLease();
    setOperationBusy(false, "build");
    $("build").disabled = !op.ready;
    showCacheSize();
  }
}

function updateShare() {
  updateShim();
  const p = new URLSearchParams();
  if(globalThis.TboxExperiences && globalThis.TboxExperiences.id!==globalThis.TboxExperiences.defaultId) p.set("experience",globalThis.TboxExperiences.id);
  if ($("image").value) p.set("image", $("image").value);
  const vid = ($("variant")?.value || "").replace(/^ddi:/, "");
  const plat = currentPlatform();
  if ($("image").value && plat !== defaultPlatformForVariant(vid)) {
    p.set("platform", plat);
  }
  const fl = fpCollect();
  if (fl.length || fpDefaults.snapshot().edited) p.set("flatpaks", fl.join(","));
  const pk = pkgCollect();
  if (pk.length) p.set("packages", pk.join(","));
  if ($("label").value && $("label").value !== BUILDER_CONFIG.output.volume_label) p.set("label", $("label").value);
  // Trust-sensitive overrides are intentionally not portable URL inputs.
  const qs = "?" + p.toString();
  $("share").textContent = qs;
  try {
    globalThis.TboxSetupSafety.assertPortable(Object.fromEntries(p));
    $("sharelink").href = location.origin + location.pathname + qs;
    $("copyshare").disabled=false;
  } catch (error) {
    $("share").textContent=error.message;
    $("sharelink").removeAttribute("href");
    $("copyshare").disabled=true;
  }
}

$("introspect").onclick = async () => {
  if (isOperationBusy()) return;
  const ddi = DDI_CHANNELS.find(c => `ddi:${c.id}` === $("variant").value);
  if (ddi && selectedDdi) prepareDdi(ddi);
  else await inspect();
  if (!$("buildcard").classList.contains("hidden")) {
    $("stage").focus();
  }
};
$("apps-options")?.addEventListener("toggle", () => {
  if ($("apps-options").open) {
    // A new visit to Apps is a bounded retry for metadata that was unavailable.
    for (const [id, item] of fpItems) if (!item.name) fpMetadataAttempted.delete(id);
    fpHydrateSelected();
  }
});
$("build").onclick = () => {
  const review = $("build-review");
  $("review-target").textContent = `${$("image").value || selectedDdi?.name || "Selected image"} · ${currentPlatform()}`;
  $("review-apps").textContent = `${fpCollect().length} app requests. These are not applied to the ISO or installed system.`;
  review.showModal();
  $("review-back").focus();
};
$("review-back").onclick = () => $("build-review").close();
$("review-create").onclick = () => { $("build-review").close(); build(); };
if ($("medium-download")) $("medium-download").onclick = () => { mediumDownload(); };
if ($("medium-cancel")) $("medium-cancel").onclick = async () => {
  if (!isOperationBusy()) return;
  $("medium-cancel").disabled = true;
  $("medium-stage").textContent = "Cancelling…";
  try { await mediumAbort?.(); } catch { /* the download reports the abort */ }
};
$("curated").onclick = loadCuratedSet;
renderCuratedSets(null);
$("addrepo").onclick = addRepo;
for (const id of ["reporef", "repokind"]) $(id).addEventListener("input", () => {
  $("repo-trust").checked=false; $("repo-error").textContent="";
});
$("pkgsearch").addEventListener("input", (e) => {
  clearTimeout(pkgTimer);
  pkgTimer = setTimeout(() => pkgSearch(e.target.value.trim()), 350);
});
$("copyshare").onclick = async () => {
  await navigator.clipboard.writeText($("sharelink").href);
  $("copyshare").textContent = "Copied!";
  setTimeout(() => ($("copyshare").textContent = "Copy"), 1500);
};
// Saves build-request.json (by default the selected image's request); throws
// when it cannot be exported. Also used by the one-click view
// (quick-start.js).
globalThis.tboxSaveBuildRequest = (request = globalThis.tboxGetBuildRequest()) => {
  const json = globalThis.tboxExportBuildRequestJSON(request);
  const blob = new Blob([json + "\n"], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = Object.assign(document.createElement("a"), { href: url, download: "build-request.json" });
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
};
if ($("downloadrequest")) {
  $("downloadrequest").onclick = () => {
    try { globalThis.tboxSaveBuildRequest(); }
    catch(error) { $("export-error").textContent=error.message; return; }
    $("export-error").textContent="";
  };
}
if ($("copyfallback")) {
  $("copyfallback").onclick = async () => {
    try { globalThis.tboxExportBuildRequestJSON(); }
    catch(error) { $("export-error").textContent=error.message; return; }
    $("export-error").textContent="";
    const payload = `cat <<'EOF' > build-request.json\n${globalThis.tboxExportBuildRequestJSON()}\nEOF\n${PUREBUILD_COMMAND}`;
    await navigator.clipboard.writeText(payload);
    $("copyfallback").textContent = "Copied!";
    setTimeout(() => ($("copyfallback").textContent = "Copy command & request"), 1500);
  };
}
for (const id of ["label", "initrdurl"]) {
  $(id)?.addEventListener("input", () => {
    clearBuildResult();
    syncOperationOptions();
    updateShare();
  });
}
$("shimurl")?.addEventListener("input", () => {
  invalidateOperation("shim-changed");
  updateShare();
});
$("fpdefaults-restore")?.addEventListener("click", () => {
  if (!fpCanRestore()) return;
  fpApplyDefaultState(fpDefaults.restore());
});
$("fpnone")?.addEventListener("click", () => {
  if (isOperationBusy()) return;
  for (const item of fpItems.values()) item.checked = false;
  fpDefaults.edit([]);
  fpRender();
});
$("fpsearch").addEventListener("input", (e) => {
  clearTimeout(fpTimer);
  // Invalidate an in-flight response immediately, including the debounce interval.
  ++fpSearchVersion;
  fpSearchController?.abort();
  fpHits = [];
  fpRenderResults();
  fpTimer = setTimeout(() => fpSearch(e.target.value.trim()), 300);
});

function currentVariant() {
  return VARIANTS.find((v) => v.id === $("variant").value) || { id: "", name: "Custom image", des: [] };
}
function syncEditionSelection() {
  const box = $("editions");
  if (!box) return;
  const val = $("image").value.trim();
  const parsed = parseCuratedTunaRef(val);
  for (const el of box.children) {
    const matches = parsed
      ? parsed.variant === $("variant").value && parsed.flavor === el.dataset.de
      : val === `${$("variant").value}:${el.dataset.de}`;
    el.classList.toggle("selected", matches);
    el.setAttribute("aria-pressed", String(matches));
  }
  if ($("selection-summary")) $("selection-summary").textContent = val
    ? `${currentVariant().name} · ${$("platform").selectedOptions?.[0]?.textContent || currentPlatform()}`
    : "No image is selected. Choose a desktop or enter a custom image to continue.";
  syncInspectAction();
}
function validGuidedSelection() {
  if (guidedError || !guidedModel || !guidedPicker) return false;
  const leaf=guidedPicker.getSelection();
  return Boolean(leaf?.source.kind === "target" && leaf.selectable && leaf.entry?.publication.ref === $("image").value.trim() && leaf.entry.target.platform === currentPlatform());
}
function refreshGuidedPicker() {
  const container=$("guided-picker");
  if (!container || !document.querySelector) return;
  container.hidden=false;
  for(const id of ["editions","selection-summary","desktop-help"]) $(id).hidden=true;
  const custom=$("custom-image-options"),advanced=$("advanced-options");
  if(custom.parentElement!==advanced) advanced.appendChild(custom);
  if($("base-options").parentElement!==advanced) advanced.appendChild($("base-options"));
  $("choose-heading").textContent="Choose your image";
  try {
    const model=globalThis.TboxGuidedCatalog.createModel(globalThis.TBOX_GUIDED_CATALOG,catalogSnapshot,BUILDER_CONFIG,{
      flavorMetadata:globalThis.TBOX_FLAVOR_METADATA,
      isOffered:entry=>Boolean(entry.scheduled||entry.availability?.available),
    });
    guidedError=null; guidedModel=model;
    if(guidedPicker) guidedPicker.refresh(model);
    else guidedPicker=globalThis.TboxGuidedPicker.mount(container,{model,projectName:BUILDER_CONFIG.brand.name,simpleStart:!new URLSearchParams(location.search).has("image") && !new URLSearchParams(location.search).has("variant"),onSelection:(leaf,state)=>{
      if(isOperationBusy()) return;
      selectedDdi=null; manualImageMode=false; selectionWasExplicit=state.origin==="explicit";
      const previous=$("image").value;
      const identity=leaf?`${leaf.id}\n${leaf.evidenceKey}`:null;
      const changed=guidedSelectionIdentity!==identity;guidedSelectionIdentity=identity;
      if(leaf?.source.kind==="target" && leaf.selectable) {
        $("variant").value=leaf.entry.target.variant;
        $("platform").value=leaf.entry.target.platform;
        $("image").value=leaf.entry.publication.ref;
      } else $("image").value="";
      if(changed || previous!==$("image").value) invalidateOperation("guided-selection-changed");
      syncInspectAction(); updateShare();
    },qualification:entry=>({text:globalThis.TboxWriteMedium?.installerForEntry?.(entry)?"Prepared installer image ready":catalogQualification(entry).status==="qualified"?"Browser build verified":"Browser build not yet verified"})});
    globalThis.tboxQuickRefresh?.();
  } catch(error) {
    guidedError=error; guidedModel=null; guidedSelectionIdentity=null; $("image").value="";
    invalidateOperation("guided-catalog-unavailable");
    container.textContent="The image catalog is unavailable or does not match this deployment. Contact its maintainer.";
    container.setAttribute("role","alert"); syncInspectAction();
  }
}
function renderEditions() {
  if (GUIDED && manualImageMode) { $("editions").hidden=false; $("advanced-options").appendChild($("editions")); }
  if (GUIDED && !manualImageMode) { refreshGuidedPicker(); return; }
  const box = $("editions");
  if (!box) return;
  box.innerHTML = "";
  const ddi = DDI_CHANNELS.find((c) => `ddi:${c.id}` === $("variant").value);
  if (ddi) {
    const meta = DESKTOPS[ddi.desktop] || { name: "Headless" };
    const b = document.createElement("button");
    b.type = "button";
    b.className = "edition";
    b.dataset.de = ddi.desktop;
    b.textContent = meta.name;
    const caption = document.createElement("small"); caption.textContent = `${ddi.id} · DDI`; b.appendChild(caption);
    b.onclick = () => {
      if (isOperationBusy()) return;
      selectedDdi = ddi;
      $("image").value = "";
      invalidateOperation("ddi-selected");
      b.classList.add("selected");
      b.setAttribute("aria-pressed", "true");
      syncInspectAction();
      updateShare();
    };
    b.classList.toggle("selected", selectedDdi?.id === ddi.id);
    b.setAttribute("aria-pressed", String(selectedDdi?.id === ddi.id));
    if ($("selection-summary")) $("selection-summary").textContent = ddi.name;
    box.appendChild(b);
    syncInspectAction();
    return;
  }
  const v = currentVariant();
  const plat = normalizePlatformForVariant(v.id, currentPlatform());
  for (const de of v.des) {
    const meta = DESKTOPS[de] || { name: de };
    const entry = findCatalogEntry(v.id, de, plat);
    const qualStatus = catalogQualification(entry).status;
    const b = document.createElement("button");
    b.type = "button";
    b.className = "edition";
    b.dataset.de = de;
    b.dataset.platform = plat;
    b.dataset.status = qualStatus;
    const subLabel = globalThis.TboxWriteMedium?.installerForEntry?.(entry) ? "Prepared installer image ready" :
      qualStatus === "qualified" ? "Browser build verified" :
      qualStatus === "unsupported" ? "Browser build not supported" : "Browser build not yet verified";
    b.textContent = meta.name;
    const description=document.createElement("span"); description.className="desktop-description"; description.textContent=meta.description || "";
    const caption=document.createElement("small"); caption.textContent=subLabel;
    b.appendChild(description); b.appendChild(caption);
    b.onclick = () => {
      if (isOperationBusy()) return;
      selectedDdi = null;
      selectionWasExplicit = true;
      $("image").value = `${v.id}:${de}`;
      syncEditionSelection();
      invalidateOperation("edition-selected");
      updateShare();
    };
    box.appendChild(b);
  }
  syncEditionSelection();
}

function refreshConfiguredChoices() {
  const picker = $("variant");
  const previous = picker.value;
  VARIANTS = globalThis.TboxBuilderConfig.variants(BUILDER_CONFIG, catalogSnapshot);
  picker.innerHTML = "";
  for (const v of VARIANTS) {
    const o = document.createElement("option");
    o.value = v.id;
    o.textContent = v.name;
    $("variant").appendChild(o);
  }
  for (const c of DDI_CHANNELS) {
    const o = document.createElement("option");
    o.value = `ddi:${c.id}`;
    o.textContent = c.name;
    $("variant").appendChild(o);
  }
  if (previous && (VARIANTS.some(v => v.id === previous) || DDI_CHANNELS.some(c => `ddi:${c.id}` === previous))) picker.value = previous;
  else if (previous) { picker.value = ""; }
  const parsed = parseCuratedTunaRef($("image").value);
  if (GUIDED) return;
  if (parsed && previous) {
    const entry = findCatalogEntry(parsed.variant, parsed.flavor, currentPlatform());
    // Explicit platform choices may be unqualified/unscheduled but still have a
    // catalog record and exact local fallback. Automatic defaults still need admission.
    // An explicit ref also keeps a catalog flavor that is not a configured
    // desktop (gnome-hwe, gnome-nvidia): v1 desktops list only base DEs, and
    // clearing the field mid-inspect reads as "the selected image has changed".
    const offered = VARIANTS.some(v => v.id === parsed.variant && v.des.includes(parsed.flavor));
    if (!entry || (!selectionWasExplicit && !(entry.scheduled || entry.availability?.available)) || (!selectionWasExplicit && !offered)) {
      $("image").value = "";
    }
  }
}
refreshConfiguredChoices();
if ($("platform")) {
  $("platform").value = defaultPlatformForVariant($("variant").value);
  $("platform").addEventListener("change", () => {
    if (isOperationBusy()) return;
    selectionWasExplicit = true;
    if(GUIDED) { manualImageMode=true; guidedPicker?.suspend(); }
    renderEditions();
    invalidateOperation("platform-changed");
    fpRender();
    updateShare();
  });
}
$("variant").addEventListener("change", () => {
  if (isOperationBusy()) return;
  selectionWasExplicit = true;
  if(GUIDED) { manualImageMode=true; guidedPicker?.suspend(); }
  const vId = $("variant").value.replace(/^ddi:/, "");
  if ($("platform") && $("platform").value !== "linux/arm64") {
    $("platform").value = defaultPlatformForVariant(vId);
  }
  const previous = parseCuratedTunaRef($("image").value);
  if (!$("variant").value.startsWith("ddi:")) {
    selectedDdi = null;
    const variant = currentVariant();
    const flavor = variant.des.includes(previous?.flavor) ? previous.flavor : variant.des[0];
    $("image").value = `${variant.id}:${flavor}`;
  } else {
    selectedDdi = DDI_CHANNELS.find(c => `ddi:${c.id}` === $("variant").value);
    $("image").value = "";
  }
  renderEditions();
  fpRender();
  invalidateOperation("variant-changed");
  updateShare();
});
renderEditions();
$("image").addEventListener("input", () => {
  if (isOperationBusy()) return;
  selectionWasExplicit = true;
  if (GUIDED) { manualImageMode=true; guidedPicker?.suspend(); }
  if ($("image").value.trim()) selectedDdi = null;
  const parsed = parseCuratedTunaRef($("image").value);
  if (parsed && VARIANTS.some((v) => v.id === parsed.variant)) {
    if ($("variant").value !== parsed.variant) {
      $("variant").value = parsed.variant;
      if ($("platform") && $("platform").value !== "linux/arm64") {
        $("platform").value = defaultPlatformForVariant(parsed.variant);
      }
      renderEditions();
    }
  }
  syncEditionSelection();
  invalidateOperation("image-changed");
  updateShare();
});

function urlImageUsesDefaultRegistry(raw) {
  const s = raw.trim();
  if (!s.includes("/")) return true;
  const firstSeg = s.split("/")[0];
  if (!firstSeg.includes(".") && !firstSeg.includes(":")) return true;
  return firstSeg === "ghcr.io";
}

const SUPPLY_CHAIN_PARAMS = ["shim", "initrd"];
const URL_PACKAGE_NAME = /^[A-Za-z0-9][A-Za-z0-9._+-]*$/;

// Apply URL params.
function applyUrlParams(q) {
  const configured = BUILDER_CONFIG.default_selection;
  if (GUIDED) {
    // The validated guided default was already resolved; URL intent below is explicit.
  } else if (configured.kind === "image") {
    $("image").value=configured.image;
    $("platform").value=configured.platform;
    const custom=document.querySelector?.("#custom-image-options"); if(custom) custom.open=true;
  } else {
    const entry=findCatalogEntry(configured.variant,configured.flavor,configured.platform);
    const admitted=entry && (entry.scheduled || entry.availability?.available) && VARIANTS.find(v=>v.id===configured.variant && v.des.includes(configured.flavor));
    if(admitted) { $("variant").value=admitted.id; $("image").value=`${admitted.id}:${configured.flavor}`; $("platform").value=configured.platform; }
    else if($("selection-summary")) $("selection-summary").textContent="The configured default is not available in this catalog. Choose an image to continue.";
  }
  let imageRejected = false;
  const urlVariant = q.get("variant");
  const urlFlavor = q.get("flavor") || q.get("de");
  const urlPlatform = q.get("platform");

  if (urlVariant && VARIANTS.some((v) => v.id === urlVariant)) {
    selectionWasExplicit = true;
    $("variant").value = urlVariant;
    if ($("platform")) {
      $("platform").value = defaultPlatformForVariant(urlVariant);
    }
  }
  if (urlPlatform && VALID_PLATFORMS.has(urlPlatform) && $("platform")) {
    selectionWasExplicit = true;
    $("platform").value = urlPlatform;
  }
  if (q.get("image")) {
    if (urlImageUsesDefaultRegistry(q.get("image"))) {
      selectionWasExplicit = true;
      $("image").value = q.get("image");
    } else {
      imageRejected = true;
      $("image").value = "";
      log("Ignored ?image= from this link — it names a non-default registry, and supply-chain params are not applied from URLs (iso-builder#114, #167). Type it into the image field if that is intended.");
    }
  } else if (urlFlavor && /^[a-z0-9-]+$/.test(urlFlavor)) {
    selectionWasExplicit = true;
    const vId = $("variant").value.replace(/^ddi:/, "");
    $("image").value = `${vId}:${urlFlavor}`;
  }
  if (q.has("flatpaks")) fpDefaults.edit([]);
  if (q.get("flatpaks")) for (const id of q.get("flatpaks").split(",").filter(Boolean)) {
    if (validFlatpakId(id)) fpAdd(id);
    else log("Ignored ?flatpaks= entry from this link — not a Flatpak application id.");
  }
  if (q.get("packages")) for (const id of q.get("packages").split(",").filter(Boolean)) {
    if (URL_PACKAGE_NAME.test(id)) pkgAdd(id);
    else log("Ignored ?packages= entry from this link — not a package name.");
  }
  if (q.get("label")) $("label").value = q.get("label");
  if (SUPPLY_CHAIN_PARAMS.some((k) => q.get(k))) {
    log("Ignored ?shim=/?initrd= from this link — supply-chain params are not applied from URLs (iso-builder#114). Set them manually if intended.");
  }
  if(GUIDED && selectionWasExplicit) {
    manualImageMode=true; guidedPicker?.suspend();
    const advanced=document.querySelector?.("#advanced-options");if(advanced)advanced.open=true;
    const custom=document.querySelector?.("#custom-image-options");if(custom&&q.get("image"))custom.open=true;
  }
  const parsedImg = parseCuratedTunaRef($("image").value);
  if (parsedImg && VARIANTS.some((v) => v.id === parsedImg.variant)) {
    $("variant").value = parsedImg.variant;
    // A link that names no platform gets the variant's default, not whatever
    // the configured default selection left in the control.
    if ($("platform") && !urlPlatform) {
      $("platform").value = defaultPlatformForVariant(parsedImg.variant);
    }
  }
  renderEditions();
  syncEditionSelection();
  rebuildCurrentOperation("idle");
  updateShim();
  updateShare();

  const autorunAllowed =
    !BUILDER_CONFIG.preview_only && q.get("autorun") === "1" && !SUPPLY_CHAIN_PARAMS.some((k) => q.get(k)) && !imageRejected;
  if ($("image").value && autorunAllowed) inspect();
  const dch = DDI_CHANNELS.find((c) => c.id === q.get("ddi"));
  if (dch) {
    $("variant").value = `ddi:${dch.id}`;
    renderEditions();
    prepareDdi(dch);
    if (autorunAllowed) buildDdi(dch);
  }
}
// A plain ?image= link opens the one-click view on that image
// (index.html's TBOX_QUICK_IMAGE, quick-start.js) instead of this form;
// quick-start.js applies the parameters here when the image is not one it
// offers.
const QUICK_PRESELECT = GUIDED && !BUILDER_CONFIG.preview_only ? globalThis.TBOX_QUICK_IMAGE || null : null;
applyUrlParams(new URLSearchParams(QUICK_PRESELECT ? "" : location.search));
globalThis.tboxApplyUrlParams = () => applyUrlParams(new URLSearchParams(location.search));

loadCatalogSnapshot();

if (!window.showSaveFilePicker) {
  const note = $("browsernote");
  if (note) {
    note.textContent = "Note: Your browser does not support direct file saving (File System Access API). The ISO will be spooled inside browser storage first and then downloaded, which needs free disk space for two copies. For best results, use a Chromium-based browser (e.g. Chrome, Edge, Brave).";
    note.classList.remove("hidden");
  }
}

// ── Layer cache controls (iso-builder#191) ────────────────────────────────
async function showCacheSize() {
  if (!globalThis.tboxLayerCache) return;
  const { layers, bytes } = await tboxLayerCache.size().catch(() => ({ layers: 0, bytes: 0 }));
  $("cachestat").textContent = layers ? `${layers} layers, ${(bytes / 1e9).toFixed(2)} GB` : "empty";
}
$("clearcache").onclick = async () => {
  if (isOperationBusy() || globalThis.tboxLayerCache?.hasActiveLease?.()) {
    log("cannot clear downloaded layers while an operation is active");
    return;
  }
  $("clearcache").disabled = true;
  try {
    const res = await tboxLayerCache.clear();
    if (res && res.cleared === false) {
      log("cannot clear downloaded layers while an operation is active");
    } else {
      log("layer cache cleared");
    }
    await showCacheSize();
  } finally {
    $("clearcache").disabled = isOperationBusy();
  }
};
showCacheSize();

// Deliberate, tab-local recovery; never save arbitrary form values on change.
if (document.querySelector) {
  const planKey = `tbox-planning-v1:${globalThis.TboxExperiences.id}`;
  const planContext = () => {
    if (!guidedModel || !guidedPicker) throw new Error("Planning recovery needs the current guided catalog. Your setup has not changed.");
    return {model:guidedModel,experience:globalThis.TboxExperiences.id,catalog:globalThis.TboxGuidedCatalog,validFlatpakId};
  };
  const noOverrides = () => {
    if (manualImageMode || selectedDdi || repoCmds.length || $("initrdurl").value.trim() || ($("shimurl").value.trim() && $("shimurl").value.trim() !== "https://relay.tunaos.org")) {
      throw new Error("This setup has advanced values that cannot be saved or replaced by a planning draft. Keep your original configuration; clear those overrides explicitly before using recovery.");
    }
  };
  const planningAction = action => {
    if (isOperationBusy()) { $("plan-status").textContent="Finish the current operation before changing saved plans."; return; }
    try { action(); } catch(error) { $("plan-status").textContent=error.message; }
  };
  $("save-plan").onclick=()=>planningAction(()=>{
    noOverrides();const context=planContext();const state=guidedPicker.getState();
    const value={version:1,experience:context.experience,catalogId:guidedModel.catalogId,snapshotDigest:guidedModel.snapshotDigest,pathId:state.pathId,filters:state.filters,leafId:state.selectedLeafId,flatpaks:fpCollect(),packages:pkgCollect(),label:$("label").value};
    globalThis.TboxSetupDraft.validate(value,context);globalThis.TboxSetupSafety.assertPortable(value);
    sessionStorage.setItem(planKey,JSON.stringify(value));
    $("plan-status").textContent="Planning choices saved in this tab. Restore them after a refresh; no build or save result is stored.";
  });
  $("restore-plan").onclick=()=>planningAction(()=>{
    noOverrides();const text=sessionStorage.getItem(planKey);if(text===null)throw new Error("No saved plan in this tab.");
    const {value,state}=globalThis.TboxSetupDraft.parse(text,planContext());
    globalThis.TboxSetupSafety.assertPortable(value);
    guidedPicker.restoreValidatedState(state);
    fpItems.clear();for(const id of value.flatpaks)fpItems.set(id,{checked:true,...fpMetadata()});fpDefaults.edit(value.flatpaks);fpRender();
    pkgItems.clear();for(const id of value.packages)pkgItems.set(id,{checked:true,summary:""});pkgRender();
    $("label").value=value.label;
    invalidateOperation("planning-draft-restored");updateShare();
    $("plan-status").textContent="Planning choices restored. Review your target and any notices, then check the image again. Nothing has been built.";
  });
  $("forget-plan").onclick=()=>planningAction(()=>{
    sessionStorage.removeItem(planKey);$("plan-status").textContent="Saved plan forgotten. Your current form is unchanged.";
  });
  try {
    if(sessionStorage.getItem(planKey)!==null){$("planning-recovery").open=true;$("plan-status").textContent="A saved plan is available in this tab. Restore it explicitly or forget it; the current setup is unchanged.";}
  } catch { $("plan-status").textContent="Session storage is unavailable. Use the setup link for supported choices instead."; }
  $("choose-architecture").onclick=()=>{
    if(isOperationBusy())return;
    if(!guidedPicker||!guidedModel?.facetPresentation.platform){$("hardware-help-status").textContent="This experience does not offer an architecture question. Check its installation documentation before selecting an image.";return;}
    guidedPicker.openQuestion("platform");$("guided-picker").scrollIntoView({block:"start"});
  };
}
