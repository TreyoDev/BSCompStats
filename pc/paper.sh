#!/usr/bin/env bash
# paper.sh [out folder]   Checks the screens' words, and draws every screen of gametest/screens.py with the game's own font, without the game: left, centre and
# right side by side, flat. For seeing what a change does. Whether the game really shows it so, only gametest/film.sh tells.
set -euo pipefail
cd "$(dirname "$0")"; out="$(realpath -m "${1:-../build/paper}")"; mkdir -p "$out"
GAME="${GAME:-$HOME/msu-gametest/inst/base}"; M="$GAME/Beat Saber_Data/Managed"; FONT="${FONT:-../design/src/teko-medium.ttf}"
python3 ../gametest/screens.py ../build/screens
python3 - "$FONT" "$out/letters.json" <<'P'
import json, sys
from fontTools.ttLib import TTFont
f = TTFont(sys.argv[1]); u = f['head'].unitsPerEm
json.dump({chr(c): f['hmtx'][n][0] / u for c, n in f.getBestCmap().items() if c < 65536}, open(sys.argv[2], 'w'))
P
cp "$GAME/Libs/Newtonsoft.Json.dll" "$M/UnityEngine.CoreModule.dll" "$out/"
csc -nologo -langversion:9 -nowarn:1701,1702,1705 -out:"$out/paper.exe" -r:"$out/Newtonsoft.Json.dll" -r:"$out/UnityEngine.CoreModule.dll" -r:"$M/netstandard.dll" Core/Messages.cs Core/WatchNow.cs Core/Open.cs Core/HallNow.cs Game/Desk.cs Game/Look.cs Game/Screens.cs Game/Pages.cs paper/*.cs 2>&1 | { grep -v mono_thread || true; }
mono --debug "$out/paper.exe" ../build/screens/screens.json "$out" "$out/letters.json" 2>&1 | { grep -v mono_thread || true; }
cat > "$out/fonts.conf" <<F
<?xml version="1.0"?><!DOCTYPE fontconfig SYSTEM "fonts.dtd"><fontconfig><include>/etc/fonts/fonts.conf</include><dir>$(dirname "$(realpath "$FONT")")</dir><cachedir>$out/fontcache</cachedir></fontconfig>
F
for s in "$out"/*.svg; do FONTCONFIG_FILE="$out/fonts.conf" rsvg-convert --unlimited -o "${s%.svg}.png" "$s"; done
ls "$out"/*.png | wc -l
