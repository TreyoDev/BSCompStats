#!/usr/bin/env bash
# Builds the Quest mod: ../build/quest/OneFifteen.qmod. "build.sh core" only builds and tests the core, on this PC.
# Needs cmake, ninja, python3 and NDK 27 (ANDROID_NDK_HOME). qpm and the libraries are fetched the first time.
set -euo pipefail
cd "$(dirname "$0")"; out="$(realpath -m ../build/quest)"; mkdir -p "$out"
limit() { if systemctl --user show-environment >/dev/null 2>&1; then systemd-run --user --scope -q -p MemoryMax=6G "$@"; else "$@"; fi; }

cmake -G Ninja -S . -B "$out/pc" -DCMAKE_BUILD_TYPE=Debug >/dev/null
cmake --build "$out/pc" -- --quiet
"$out/pc/core-test"
[ "${1:-}" = core ] && exit

ndk="${ANDROID_NDK_HOME:-$HOME/Android/Sdk/ndk/27.1.12297006}"
[ -d "$ndk" ] || { echo "No NDK at $ndk. Get r27b from https://developer.android.com/ndk/downloads and set ANDROID_NDK_HOME."; exit 1; }

if [ ! -d extern/libs ] || [ qpm.json -nt extern ]; then
  tools="${TOOLS:-$HOME/msu-quest/onefifteen-tools}"; qpm="$tools/bin/qpm"
  if [ ! -x "$qpm" ]; then
    mkdir -p "$tools/bin" "$tools/dl"
    curl -fsSL -o "$tools/dl/qpm.zip" https://github.com/QuestPackageManager/QPM.CLI/releases/download/v1.5.12/qpm-linux-x64-musl.zip
    echo "f29c02ef285eddc5358d0a80a06a11203a50462036ced461839d4098785c77db  $tools/dl/qpm.zip" | sha256sum -c -
    unzip -oq "$tools/dl/qpm.zip" -d "$tools/bin"; chmod +x "$qpm"
  fi
  # its settings and cache stay in there too
  export XDG_CONFIG_HOME="$tools/config" XDG_DATA_HOME="$tools/data"
  "$qpm" config cache path "$tools/qpm-cache" >/dev/null
  "$qpm" config symlink disable >/dev/null
  limit "$qpm" restore >"$out/restore.log" 2>&1 || { tail -20 "$out/restore.log"; exit 1; }
  touch extern
fi

version="$(python3 -c 'import json; print(json.load(open("qpm.json"))["info"]["version"])')"
cmake -Wno-dev -G Ninja -S . -B "$out/android" -DCMAKE_BUILD_TYPE=RelWithDebInfo -DMOD_VERSION="$version" \
  -DCMAKE_TOOLCHAIN_FILE="$ndk/build/cmake/android.toolchain.cmake" -DANDROID_ABI=arm64-v8a -DANDROID_PLATFORM=24 -DANDROID_STL=c++_static >/dev/null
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
