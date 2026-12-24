#!/usr/bin/env bash
# Builds OneFifteen.dll against the assemblies of a real 1.40.8 with its mods. GAME is only read.
set -euo pipefail
cd "$(dirname "$0")"; out="$PWD/../build/pc"; mkdir -p "$out/Plugins"
GAME="${GAME:-$HOME/msu-gametest/inst/base}"
refs=(); for d in "$GAME/Beat Saber_Data/Managed"/*.dll; do
  case "$(basename "$d")" in Newtonsoft.Json.dll|netstandard.dll|System.IO.Compression*.dll) ;; *) refs+=("-r:$d");; esac
done
for n in 0Harmony Newtonsoft.Json System.IO.Compression System.IO.Compression.FileSystem netstandard Hive.Versioning; do [ -f "$GAME/Libs/$n.dll" ] && refs+=("-r:$GAME/Libs/$n.dll"); done
for n in BSML SongCore; do refs+=("-r:$GAME/Plugins/$n.dll"); done
art=(); for p in Game/art/*.png; do art+=("-res:$p,OneFifteen.$(basename "$p")"); done
csc -pathmap:"$(realpath ..)"=. -nologo -noconfig -nostdlib -target:library -optimize+ -debug:portable -langversion:9 -nowarn:1701,1702,1705 -out:"$out/Plugins/OneFifteen.dll" "${refs[@]}" \
  -res:Game/manifest.json,OneFifteen.manifest.json "${art[@]}" \
  Core/*.cs Game/*.cs 2>&1 | grep -v mono_thread | sort -u || true
[ "${PIPESTATUS[0]:-0}" = 0 ]; ls -la "$out/Plugins/OneFifteen.dll"
