#!/usr/bin/env bash
# The core with a pretend game, for the server's tests. Needs only mono.
set -euo pipefail
cd "$(dirname "$0")"; out=../build/sim; mkdir -p "$out"
json="${NEWTONSOFT:-$HOME/msu-gametest/inst/base/Libs/Newtonsoft.Json.dll}"
cp "$json" "$out/"
csc -nologo -langversion:9 -warnaserror+ -nowarn:1701,1702 -out:"$out/sim.exe" -r:"$out/Newtonsoft.Json.dll" -r:System.Net.Http.dll -r:System.IO.Compression.dll -r:System.IO.Compression.FileSystem.dll Core/*.cs sim/*.cs 2>&1 | grep -v mono_thread || true
test -f "$out/sim.exe" && echo "$out/sim.exe"
