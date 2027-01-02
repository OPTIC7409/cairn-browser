#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
export MACOSX_DEPLOYMENT_TARGET=15.0
case "${1:-}" in
    "") name=Cairn ;;
    --preview) name="Cairn Preview" ;;
    --test-pages) name="Cairn Preview" ;;
    *) echo "Usage: $0 [--preview | --test-pages]" >&2; exit 2 ;;
esac
(
    cd ui
    if [ ! -f node_modules/esbuild/package.json ]; then
        npm ci --ignore-scripts --no-audit --no-fund
    fi
    npm run typecheck --silent
    npm run build --silent
)
if [ "${1:-}" = "--test-pages" ]; then
    cargo build --locked --release --no-default-features --features ui-fixtures
else
    cargo build --locked --release --no-default-features --features appkit
fi
bundle="dist/$name.app"
contents="$bundle/Contents"
mkdir -p "$contents/MacOS" "$contents/Resources"
install -m 755 target/release/cairn "$contents/MacOS/$name"
install -m 644 scripts/Info.plist "$contents/Info.plist"
install -m 644 ui/generated/THIRD-PARTY-NOTICES.txt "$contents/Resources/THIRD-PARTY-NOTICES.txt"
if [ "$name" = "Cairn Preview" ]; then
    plutil -replace CFBundleIdentifier -string local.cairn.preview "$contents/Info.plist"
    for field in CFBundleName CFBundleDisplayName CFBundleExecutable; do
        plutil -replace "$field" -string "$name" "$contents/Info.plist"
    done
fi
if [ -f ui/Cairn.icns ]; then
    install -m 644 ui/Cairn.icns "$contents/Resources/Cairn.icns"
fi
codesign --force --sign - --timestamp=none --options runtime --entitlements scripts/Cairn.entitlements "$bundle"
codesign --verify --strict "$bundle"
echo "Built $PWD/$bundle"
