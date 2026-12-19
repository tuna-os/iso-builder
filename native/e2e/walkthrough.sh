#!/bin/bash
# Regenerates the doc screenshots at ../../../docs-assets/native-app/*.png
# (a docs repo checkout must sit next to this one — see --out-dir below),
# and acts as an end-to-end smoke check in CI (native-linux): builds and
# launches the real Fyne GUI under Xvfb, drives the OS picker, and asserts
# the window renders non-blank interactive states without crashing.
#
# Same idea as prototype/iso-builder/e2e's `npm run walkthrough` for the
# browser builder, but this is a real desktop GUI (Fyne), not a web page —
# no Playwright here. Instead: a virtual X server (Xvfb) plus xdotool to
# click, and xwd/netpbm/imagemagick to capture and verify. This deliberately
# avoids trying to screenshot a real GNOME/Wayland session — that path was
# tried during development and hits two hard walls: GNOME blocks
# non-interactive screenshot capture by design (the portal needs human
# consent, and Shell's own screenshot D-Bus API denies unprivileged callers),
# and the app renders as a native Wayland surface invisible to X11 tools
# anyway. Xvfb sidesteps both — it's a plain X server this script fully owns.
#
# Requires: Xvfb, xdotool, xwd, netpbm (xwdtopnm/pnmtopng), imagemagick
# (convert/identify), and a buildable tacklebox-app. Linux only (matches
# the app's own Linux-native execution path — no VM/WSL2 involved, so this
# is fast and needs no elevated privileges).
#
# Usage: ./walkthrough.sh [--out-dir DIR]

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
NATIVE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
OUT_DIR="${SCRIPT_DIR}/screenshots"
DISPLAY_NUM=":97"
GEOMETRY="1280x800x24"
XVFB_PID=""
APP_PID=""

while [ $# -gt 0 ]; do
  case "$1" in
    --out-dir)
      if [ $# -lt 2 ]; then
        echo "missing argument for --out-dir" >&2
        exit 1
      fi
      OUT_DIR="$2"; shift 2 ;;
    *) echo "unknown arg: $1" >&2; exit 1 ;;
  esac
done

mkdir -p "$OUT_DIR"
WORK_DIR="$(mktemp -d --tmpdir="$NATIVE_DIR" walkthrough-XXXXXX)"
cleanup() {
  local rc=$?
  if [ "$rc" -ne 0 ] && [ -s "$WORK_DIR/app.log" ]; then
    echo "!!! tacklebox-app log:" >&2
    cat "$WORK_DIR/app.log" >&2
  fi
  for pid in "$APP_PID" "$XVFB_PID"; do
    [ -n "$pid" ] && kill "$pid" 2>/dev/null || true
  done
  rm -rf "$WORK_DIR"
}
trap cleanup EXIT

assert_app_alive() {
  if ! kill -0 "$APP_PID" 2>/dev/null; then
    echo "!!! tacklebox-app exited unexpectedly" >&2
    exit 1
  fi
}

echo ">>> Building tacklebox-app..."
APP_BIN="$WORK_DIR/tacklebox-app"
(cd "$NATIVE_DIR" && TMPDIR="$WORK_DIR" GOTMPDIR="$WORK_DIR" go build -o "$APP_BIN" .)

echo ">>> Starting Xvfb on $DISPLAY_NUM..."
Xvfb "$DISPLAY_NUM" -screen 0 "$GEOMETRY" >"$WORK_DIR/xvfb.log" 2>&1 &
XVFB_PID=$!
for _ in $(seq 1 20); do
  if ! kill -0 "$XVFB_PID" 2>/dev/null; then
    echo "!!! Xvfb exited early:" >&2
    cat "$WORK_DIR/xvfb.log" >&2
    exit 1
  fi
  if DISPLAY="$DISPLAY_NUM" xdotool getdisplaygeometry >/dev/null 2>&1; then
    break
  fi
  sleep 0.25
done
if ! DISPLAY="$DISPLAY_NUM" xdotool getdisplaygeometry >/dev/null 2>&1; then
  echo "!!! Xvfb did not become ready on $DISPLAY_NUM:" >&2
  cat "$WORK_DIR/xvfb.log" >&2
  exit 1
fi

echo ">>> Launching tacklebox-app..."
TMPDIR="$WORK_DIR" DISPLAY="$DISPLAY_NUM" LIBGL_ALWAYS_SOFTWARE=1 "$APP_BIN" \
  >"$WORK_DIR/app.log" 2>&1 &
APP_PID=$!

echo ">>> Waiting for the window..."
WIN_ID=""
for _ in $(seq 1 40); do
  assert_app_alive
  WIN_ID="$(DISPLAY="$DISPLAY_NUM" xdotool search --name "TunaOS" 2>/dev/null | head -1 || true)"
  [ -n "$WIN_ID" ] && break
  sleep 0.5
done
if [ -z "$WIN_ID" ]; then
  echo "!!! window never appeared" >&2
  exit 1
fi
sleep 1
assert_app_alive

# capture <name>: screenshots the current window content, cropped to its
# actual geometry (Xvfb's screen is much larger than the window so this
# avoids huge black borders in the docs), and asserts it is non-empty and
# contains rendered UI pixels rather than a blank/unpainted surface.
capture() {
  local name="$1"
  local geom colors
  assert_app_alive
  geom="$(DISPLAY="$DISPLAY_NUM" xdotool getwindowgeometry --shell "$WIN_ID")"
  eval "$geom"
  if [ "${WIDTH:-0}" -lt 200 ] || [ "${HEIGHT:-0}" -lt 200 ]; then
    echo "!!! unexpected window geometry for $name: ${WIDTH:-?}x${HEIGHT:-?}" >&2
    exit 1
  fi
  # The window can be mapped well before Fyne's first paint (software GL on
  # a slow runner), so retry for up to ~30s before calling it blank.
  colors=0
  for _ in $(seq 1 60); do
    assert_app_alive
    DISPLAY="$DISPLAY_NUM" xwd -root -out "$WORK_DIR/$name.xwd" 2>/dev/null
    xwdtopnm "$WORK_DIR/$name.xwd" 2>/dev/null | pnmtopng 2>/dev/null > "$WORK_DIR/$name-full.png"
    convert "$WORK_DIR/$name-full.png" -crop "${WIDTH}x${HEIGHT}+${X}+${Y}" +repage -strip "$OUT_DIR/$name.png"
    if [ ! -s "$OUT_DIR/$name.png" ]; then
      echo "!!! screenshot $OUT_DIR/$name.png is missing or empty" >&2
      exit 1
    fi
    colors="$(identify -format '%k' "$OUT_DIR/$name.png")"
    [ "${colors:-0}" -gt 5 ] && break
    sleep 0.5
  done
  if [ "${colors:-0}" -le 5 ]; then
    echo "!!! screenshot $OUT_DIR/$name.png looks blank (unique colors: ${colors:-0})" >&2
    exit 1
  fi
  echo "  -> $OUT_DIR/$name.png (${WIDTH}x${HEIGHT}, ${colors} colors)"
}

click() {
  DISPLAY="$DISPLAY_NUM" xdotool mousemove "$1" "$2" click 1
  sleep 0.5
  assert_app_alive
}

# scroll <x> <y> <ticks>: the OS picker is a real scrollable list (see
# catalog.go), not a dropdown — scroll wheel ticks are how you move
# through it. ~73px/row in the default layout; the multi-org catalog
# entries sit after TunaOS's own ~40-entry variant×desktop matrix.
scroll() {
  local x="$1" y="$2" ticks="$3"
  for _ in $(seq 1 "$ticks"); do
    DISPLAY="$DISPLAY_NUM" xdotool mousemove "$x" "$y" click 5
  done
  sleep 0.3
  assert_app_alive
}

echo ">>> 01-home: initial state"
capture 01-home
PICK_X=$((X + 280))
PICK_Y=$((Y + 150))

echo ">>> 02-os-catalog: scrolled to show a card mid-catalog"
scroll "$PICK_X" "$PICK_Y" 20
capture 02-os-catalog
if cmp -s "$OUT_DIR/01-home.png" "$OUT_DIR/02-os-catalog.png"; then
  echo "!!! scrolling the OS catalog did not change the rendered window" >&2
  exit 1
fi

echo ">>> 03-os-selected: an OS card clicked (selection highlight)"
click "$PICK_X" "$PICK_Y"
sleep 0.3
capture 03-os-selected
if cmp -s "$OUT_DIR/02-os-catalog.png" "$OUT_DIR/03-os-selected.png"; then
  echo "!!! clicking an OS card did not change the rendered window" >&2
  exit 1
fi

echo ">>> 05-multi-org-catalog: scrolled to the curated multi-org entries"
scroll "$PICK_X" "$PICK_Y" 290
capture 05-multi-org-catalog
if cmp -s "$OUT_DIR/03-os-selected.png" "$OUT_DIR/05-multi-org-catalog.png"; then
  echo "!!! scrolling to multi-org catalog did not change the rendered window" >&2
  exit 1
fi

assert_app_alive
echo ">>> Done. Screenshots in $OUT_DIR"
