#!/bin/sh
set -eu
cd "$(dirname "$0")/.."
bundle=dist/Cairn.app
(
    cd ui
    npm run typecheck --silent
    npm run build --silent
    npm test --silent
)
cargo fmt --all -- --check
cargo test --locked --all-features
cargo clippy --locked --all-features --all-targets -- -D warnings
plutil -lint scripts/Info.plist scripts/Cairn.entitlements "$bundle/Contents/Info.plist"
codesign --verify --strict --verbose=2 "$bundle"
cmp scripts/Info.plist "$bundle/Contents/Info.plist"
cmp ui/generated/THIRD-PARTY-NOTICES.txt "$bundle/Contents/Resources/THIRD-PARTY-NOTICES.txt"
node <<'NODE'
const assert = require("node:assert/strict")
const { readFileSync } = require("node:fs")
const binary = readFileSync("dist/Cairn.app/Contents/MacOS/Cairn")
const shell = readFileSync("ui/generated/shell.html")
assert.ok(binary.includes(shell), "Cairn.app needs to be rebuilt with the current UI")
assert.ok(!binary.includes("cairn-fixture.invalid"), "Test site found in the main app")
assert.ok(!binary.includes("Cairn Preview ("), "Debug window title found in the main app")
console.log("Verified the packaged browser shell and production-only routes.")
NODE
