#!/bin/bash
# After buildPlugin.sh: puts native/out/app.npk (see native/build.sh) into the .snplg and declares it in
# the package's PluginConfig.json (nativeCodePackage, reactPackages), as the official Gradle path would.
set -euo pipefail
cd "$(dirname "$0")/.."
./native/build.sh >/dev/null
PKG=build/outputs/KOLink.snplg
T=$(mktemp -d)
trap 'rm -rf "$T"' EXIT
unzip -q "$PKG" -d "$T"
cp native/out/app.npk "$T/app.npk"
python3 -I - "$T/PluginConfig.json" <<'PY'
import json, sys
p = sys.argv[1]
cfg = json.load(open(p, encoding="utf-8-sig"))
cfg["nativeCodePackage"] = "/app.npk"
cfg["reactPackages"] = ["com.kolink.launcher.KOLinkPackage"]
open(p, "w", encoding="utf-8").write(json.dumps(cfg, indent=2, ensure_ascii=False))
PY
rm -f "$PKG"
(cd "$T" && zip -q -r -X "$OLDPWD/$PKG" .)
echo "native code added: $PKG"