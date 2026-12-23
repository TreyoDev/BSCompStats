#!/usr/bin/env bash
# The core's own tests, without the game: every example in ../protocol, recording, and the session against a small server. Needs only mono.
set -euo pipefail
cd "$(dirname "$0")"; out=../build/test; mkdir -p "$out"
[ ! -d "${SITE:-../../bscompstats}" ] || ../sync-protocol.sh --check
cp "${NEWTONSOFT:-$HOME/msu-gametest/inst/base/Libs/Newtonsoft.Json.dll}" "$out/Newtonsoft.Json.dll"
csc -nologo -langversion:9 -warnaserror+ -nowarn:1701,1702 -out:"$out/tests.exe" -r:"$out/Newtonsoft.Json.dll" -r:System.Net.Http.dll -r:System.IO.Compression.dll -r:System.IO.Compression.FileSystem.dll Core/*.cs test/*.cs 2>&1 | { grep -v mono_thread || true; }
mono --debug "$out/tests.exe" ../protocol/examples 2>&1 | { grep -v mono_thread || true; }
