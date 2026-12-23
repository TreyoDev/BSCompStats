#!/usr/bin/env bash
# Builds the Quest mod: ../build/quest/OneFifteen.qmod. "build.sh core" only builds and tests the core, on this PC.
# Needs cmake, ninja, python3 and NDK 27 (ANDROID_NDK_HOME). qpm and the libraries are fetched the first time.
set -euo pipefail
cd "$(dirname "$0")"; out="$(realpath -m ../build/quest)"; mkdir -p "$out"
limit() { if systemctl --user show-environment >/dev/null 2>&1; then systemd-run --user --scope -q -p MemoryMax=6G "$@"; else "$@"; fi; }

tools="${TOOLS:-$HOME/msu-quest/onefifteen-tools}"; mkdir -p "$tools/bin" "$tools/dl"
fetch() { [ -f "$tools/dl/$1" ] || curl -fsSL -o "$tools/dl/$1" "$2"; echo "$3  $tools/dl/$1" | sha256sum -c --quiet -; }

mbedtls="$tools/mbedtls-3.6.8"
if [ ! -d "$mbedtls" ]; then
  fetch mbedtls-3.6.8.tar.bz2 https://github.com/Mbed-TLS/mbedtls/releases/download/mbedtls-3.6.8/mbedtls-3.6.8.tar.bz2 bc54b818e87f49c0b3281dd85d24adaede0e63b4e822e3fbd49c005a38b9595b
  tar -xjf "$tools/dl/mbedtls-3.6.8.tar.bz2" -C "$tools"
fi

if [ ! -d extern/libs ] || [ qpm.json -nt extern ]; then
  qpm="$tools/bin/qpm"
  if [ ! -x "$qpm" ]; then
    fetch qpm.zip https://github.com/QuestPackageManager/QPM.CLI/releases/download/v1.5.12/qpm-linux-x64-musl.zip f29c02ef285eddc5358d0a80a06a11203a50462036ced461839d4098785c77db
    unzip -oq "$tools/dl/qpm.zip" -d "$tools/bin"; chmod +x "$qpm"
  fi
  # its settings and cache stay in there too
  export XDG_CONFIG_HOME="$tools/config" XDG_DATA_HOME="$tools/data"
  "$qpm" config cache path "$tools/qpm-cache" >/dev/null
  "$qpm" config symlink disable >/dev/null
  limit "$qpm" restore >"$out/restore.log" 2>&1 || { tail -20 "$out/restore.log"; exit 1; }
  touch extern
fi

cmake -Wno-dev -G Ninja -S . -B "$out/pc" -DCMAKE_BUILD_TYPE="${CORE_BUILD:-Debug}" -DMBEDTLS="$mbedtls" >/dev/null
limit cmake --build "$out/pc" --target core-test core-sim screens -- --quiet
"$out/pc/core-test"
"$out/pc/screens"
[ "${1:-}" = core ] && exit
# "build.sh emu": the mod for the emulator, in a folder of its own. It talks to EMU_SERVER and never to the real site.
server=""; [ "${1:-}" = emu ] && { server="${EMU_SERVER:-wss://onefifteen.test:39118/mod/ws}"; out="$out/emu"; mkdir -p "$out"; }

ndk="${ANDROID_NDK_HOME:-$HOME/Android/Sdk/ndk/27.1.12297006}"
[ -d "$ndk" ] || { echo "No NDK at $ndk. Get r27b from https://developer.android.com/ndk/downloads and set ANDROID_NDK_HOME."; exit 1; }

version="$(python3 -c 'import json; print(json.load(open("qpm.json"))["info"]["version"])')"
cmake -Wno-dev -G Ninja -S . -B "$out/android" -DCMAKE_BUILD_TYPE=RelWithDebInfo -DMOD_VERSION="$version" -DMBEDTLS="$mbedtls" \
  -DCMAKE_TOOLCHAIN_FILE="$ndk/build/cmake/android.toolchain.cmake" -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=24 -DANDROID_STL=c++_static -DEMU_SERVER="$server" >/dev/null
limit cmake --build "$out/android"
"$ndk"/toolchains/llvm/prebuilt/*/bin/llvm-strip --strip-debug -o "$out/libonefifteen.so" "$out/android/libonefifteen.so"

python3 - "$version" "$out" <<'PY'
import json, sys, zipfile
version, out = sys.argv[1:]
mod = json.load(open("mod.json"))
mod["version"] = version
with zipfile.ZipFile(out + "/OneFifteen.qmod", "w", zipfile.ZIP_DEFLATED) as z:
    z.writestr("mod.json", json.dumps(mod, indent=2))
    z.write(out + "/libonefifteen.so", "libonefifteen.so")
PY
ls -la "$out/OneFifteen.qmod"
