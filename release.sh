#!/usr/bin/env bash
# release.sh            builds both mods, packs and signs them into build/release
# release.sh publish    and puts them on GitHub as a release: every game that updates by itself takes it at its next look
# The version is the one in pc/Game/manifest.json and quest/qpm.json. The signing key is RELEASE_KEY; without it nothing can be released.
set -euo pipefail
cd "$(dirname "$0")"; key="${RELEASE_KEY:-$HOME/.config/onefifteen/release-key.pem}"; out=build/release
[ -f "$key" ] || { echo "No signing key at RELEASE_KEY"; exit 1; }
version="$(python3 -c 'import json; print(json.load(open("pc/Game/manifest.json"))["version"])')"
quest="$(python3 -c 'import json; print(json.load(open("quest/qpm.json"))["info"]["version"])')"
[ "$version" = "$quest" ] || { echo "PC is $version and Quest is $quest"; exit 1; }
if [ "${1:-}" = publish ]; then
  [ -z "$(git status --porcelain)" ] || { echo "Commit first"; exit 1; }
  git fetch -q --tags origin; [ "$(git rev-parse HEAD)" = "$(git rev-parse origin/master)" ] || { echo "Push first"; exit 1; }
  ! gh release view "v$version" >/dev/null 2>&1 || { echo "$version is out already"; exit 1; }
fi
modulus="$(openssl rsa -in "$key" -noout -modulus | cut -d= -f2 | xxd -r -p | base64 -w0)"
grep -qF "$modulus" pc/Core/Updates.cs || { echo "The mods would not take what this key signs"; exit 1; }

pc/build.sh >/dev/null; quest/build.sh >/dev/null
python3 - "$version" "$out" <<'PY'
import hashlib, json, os, shutil, subprocess, sys, zipfile
version, out = sys.argv[1:]
os.makedirs(out, exist_ok=True)
dll, so = "build/pc/Plugins/OneFifteen.dll", "build/quest/libonefifteen.so"
for f in dll, so:
    data = open(f, "rb").read()
    for home in {os.path.expanduser("~"), os.path.basename(os.path.expanduser("~"))}:
        if home.encode() in data or home.encode("utf-16-le") in data: sys.exit(f + " has a path of this computer in it")
with zipfile.ZipFile(f"{out}/OneFifteen-PC-{version}.zip", "w", zipfile.ZIP_DEFLATED) as z: z.write(dll, "Plugins/OneFifteen.dll")
shutil.copyfile("build/quest/OneFifteen.qmod", f"{out}/OneFifteen-Quest-{version}.qmod")
for f in dll, so: shutil.copyfile(f, f"{out}/{os.path.basename(f)}")
with zipfile.ZipFile("build/quest/OneFifteen.qmod") as z:
    if z.read("libonefifteen.so") != open(so, "rb").read() or json.loads(z.read("mod.json"))["version"] != version: sys.exit("The qmod is not from this build")
def piece(f): data = open(f, "rb").read(); return {"name": os.path.basename(f), "size": len(data), "sha256": hashlib.sha256(data).hexdigest()}
files = {"pc 1.40.8": piece(dll), "quest 1.40.8": piece(so)}
# the mod on Quest replaces only its own file: with other libraries than the release before had, players need the new qmod
before = subprocess.run(["git", "describe", "--tags", "--abbrev=0", "--match", "v*"], capture_output=True, text=True).stdout.strip()
if before and json.loads(subprocess.check_output(["git", "show", before + ":quest/mod.json"]))["dependencies"] != json.load(open("quest/mod.json"))["dependencies"]:
    del files["quest 1.40.8"]; print("Other libraries than " + before + ": Quest does not update by itself to this one")
json.dump({"version": version, "files": files}, open(f"{out}/update.json", "w"), indent=2)
PY
openssl dgst -sha256 -sign "$key" -out "$out/update.sig" "$out/update.json"
openssl dgst -sha256 -verify <(openssl rsa -in "$key" -pubout 2>/dev/null) -signature "$out/update.sig" "$out/update.json"
files=("$out/OneFifteen-PC-$version.zip" "$out/OneFifteen-Quest-$version.qmod" "$out/OneFifteen.dll" "$out/libonefifteen.so" "$out/update.json" "$out/update.sig")
ls -la "${files[@]}"
[ "${1:-}" = publish ] || exit 0
# a draft until everything is there, so nobody gets half of it
gh release create "v$version" --draft --target "$(git rev-parse HEAD)" --title "One Fifteen $version" --notes-file "${NOTES:?a file with what is new}" "${files[@]}"
gh release edit "v$version" --draft=false --latest
# what players get has to be what was built: GitHub has once lost one of the files of a release that was made anew
got="$(mktemp -d)"
for f in "${files[@]}"; do
  n="$(basename "$f")"; at="download/v$version"; case "$n" in update.*) at=latest/download;; esac
  for try in 1 2 3 4 5; do curl -fsSL -o "$got/$n" "https://github.com/TreyoDev/one-fifteen/releases/$at/$n" && break; sleep 3; done
  cmp "$got/$n" "$f" || { echo "$n is not there as it was built: gh release upload v$version $f --clobber"; exit 1; }
done
echo "$version is out, and every file is there"
