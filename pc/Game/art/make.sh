#!/usr/bin/env bash
# Makes the pictures the screens use. Needs rsvg-convert, and Dela Gothic One for the wordmark (FONT=...).
set -euo pipefail
cd "$(dirname "$0")"
FONT="${FONT:-../../../design/src/dela-gothic-one.ttf}"
draw() { rsvg-convert -w "$2" -h "$3" -o "$1.png"; }
draw logo 256 256 <<'S'
<svg viewBox="2 2 44 44" xmlns="http://www.w3.org/2000/svg"><g transform="translate(-1.2 -2)"><path d="M10 5H38a7 7 0 0 1 7 7V15L3 33V12a7 7 0 0 1 7-7Z" fill="#e8202f"/><path d="M12.500 11.500H35.500L24 23Z" fill="#fff" stroke="#fff" stroke-width="2" stroke-linejoin="round"/></g><path d="M45.500 21V38a7 7 0 0 1-7 7H11a7 7 0 0 1-7-6.200Z" fill="#0f62e6"/></svg>
S
draw arrow 128 56 <<'S'
<svg viewBox="0 0 100 44" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg"><path d="M8 6H92L50 38Z" fill="#fff" stroke="#fff" stroke-width="8" stroke-linejoin="round"/></svg>
S
draw cross 128 128 <<'S'
<svg viewBox="0 0 100 100" xmlns="http://www.w3.org/2000/svg"><path d="M16 16L84 84M84 16L16 84" stroke="#fff" stroke-width="17" stroke-linecap="round"/></svg>
S
draw tick 128 128 <<'S'
<svg viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path d="M3 13L9.500 19.500L21 6" fill="none" stroke="#fff" stroke-width="4" stroke-linecap="round" stroke-linejoin="round"/></svg>
S
magick -background none -fill '#f4f4f4' -font "$FONT" -pointsize 100 label:'One Fifteen' -trim +repage -resize x96 -bordercolor none -border 2 PNG32:wordmark.png
# the clear parts are white, so that no dark rim shows where a picture is made smaller
for p in arrow cross tick wordmark; do magick $p.png -fill white -channel RGB -colorize 100 +channel PNG32:$p.png; done
identify *.png
