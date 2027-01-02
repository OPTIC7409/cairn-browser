// Package the Rust launcher and Cairn's own chrome for an installed Firefox.
// All application paths are relative to the launcher, including on Windows.
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import {
  chmodSync,
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath } from "node:url"

const root = fileURLToPath(new URL("../", import.meta.url))
const mac = process.platform === "darwin"
const win = process.platform === "win32"
const verify = process.argv.includes("--verify")
const smoke = process.argv.includes("--smoke")
if (process.argv.slice(2).some((arg) => arg !== "--verify" && arg !== "--smoke")) {
  throw Error("Usage: node scripts/build-desktop.mjs [--verify] [--smoke]")
}
if (!mac && !win && process.platform !== "linux") throw Error("Use Windows, Linux or macOS.")
process.chdir(root)

function run(program, args, options = {}) {
  const result = spawnSync(program, args, { stdio: "inherit", encoding: "utf8", ...options })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(program + " failed (" + (result.signal ?? result.status) + ")")
  return result.stdout
}
function npm(...args) {
  // npm is a cmd shim on Windows. Only fixed arguments go through cmd.exe.
  if (win) run("cmd.exe", ["/d", "/s", "/c", "npm", ...args], { cwd: "ui" })
  else run("npm", args, { cwd: "ui" })
}
function runTests(directory, suffix, options) {
  // Do not rely on the invoking shell to expand wildcards on Windows.
  const tests = readdirSync(directory)
    .filter((name) => name.endsWith(suffix))
    .sort()
  assert.ok(tests.length, "Missing tests in " + directory)
  run(process.execPath, ["--test", ...tests.map((name) => join(directory, name))], options)
}
if (!existsSync("ui/node_modules/esbuild/package.json"))
  npm("ci", "--ignore-scripts", "--include=dev", "--include=optional", "--no-audit", "--no-fund")
npm("run", "typecheck", "--silent")
npm("run", "build", "--silent")
if (verify) {
  runTests(join(root, "ui", "build"), ".test.mjs", { cwd: "ui" })
  run("cargo", ["fmt", "--all", "--", "--check"])
  run("rustfmt", ["--edition", "2021", "--check", "tests/desktop/fixtures/engine.rs"])
  run("cargo", ["test", "--locked", "--all-features"])
  run("cargo", ["clippy", "--locked", "--all-features", "--all-targets", "--", "-D", "warnings"])
}

// Use the actual Cargo artifact path, also for a custom CARGO_TARGET_DIR.
const artifacts = run(
  "cargo",
  [
    "build",
    "--release",
    "--locked",
    "--features",
    "desktop-host",
    "--message-format=json-render-diagnostics",
  ],
  { stdio: ["ignore", "pipe", "inherit"], maxBuffer: 32 * 1024 * 1024 },
)
const binary = artifacts
  .trim()
  .split(/\r?\n/)
  .map((line) => JSON.parse(line))
  .find((row) => row.reason === "compiler-artifact" && row.target?.name === "cairn" && row.executable)
if (!binary) throw Error("Cargo produced no Cairn executable.")

function copy(source, target) {
  mkdirSync(dirname(target), { recursive: true })
  copyFileSync(source, target)
}
function copyChrome(source, target) {
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    const name = entry.name
    if (name.startsWith(".")) continue
    if (name === "tests" || /\.test\./.test(name) || /^gecko-.*\.js$/.test(name))
      throw Error("Keep fixtures under tests/, outside firefox/.")
    const path = join(source, name)
    if (entry.isDirectory()) copyChrome(path, join(target, name))
    else if (entry.isFile() && /\.(?:m?js|css|x?html|svg|json|manifest|ini)$/.test(name)) {
      if (name.endsWith(".js") || name.endsWith(".mjs")) run(process.execPath, ["--check", path])
      // Firefox's preference parser is stricter than JavaScript. A formatter
      // removing semicolons can otherwise leave the app without a window.
      if (source === join("firefox", "defaults", "preferences")) {
        for (const line of readFileSync(path, "utf8").split(/\r?\n/)) {
          if (!line.trim() || line.trimStart().startsWith("//")) continue
          assert.match(line, /^pref\(".+", .+\);$/, "Invalid Firefox preference declaration: " + line)
        }
      }
      copy(path, join(target, name))
    } else throw Error("Unexpected file in the Firefox application: " + path)
  }
}

// The existing icon generator embeds complete PNG images in the .icns file.
// Gecko looks in chrome/icons/default for native window icons.
function stageIcons(app) {
  const bytes = readFileSync("ui/Cairn.icns")
  assert.equal(bytes.toString("ascii", 0, 4), "icns")
  assert.equal(bytes.readUInt32BE(4), bytes.length)
  for (let offset = 8; offset < bytes.length;) {
    const length = bytes.readUInt32BE(offset + 4)
    assert.ok(length >= 8 && offset + length <= bytes.length)
    if (bytes.toString("ascii", offset, offset + 4) === "ic08") {
      const png = bytes.subarray(offset + 8, offset + length)
      assert.equal(png.toString("hex", 0, 8), "89504e470d0a1a0a")
      assert.equal(png.readUInt32BE(16), 256)
      assert.equal(png.readUInt32BE(20), 256)
      writeFileSync(join(app, "content", "icon.png"), png)
      const dir = join(app, "chrome", "icons", "default")
      mkdirSync(dir, { recursive: true })
      // One 256 × 256 PNG. Width and height of 256 are encoded as zero in ICO.
      const ico = Buffer.alloc(22)
      ico.writeUInt16LE(1, 2)
      ico.writeUInt16LE(1, 4)
      ico.writeUInt16LE(1, 10)
      ico.writeUInt16LE(32, 12)
      ico.writeUInt32LE(png.length, 14)
      ico.writeUInt32LE(ico.length, 18)
      for (const icon of ["cairn-window", "default"]) {
        writeFileSync(join(dir, icon + (win ? ".ico" : ".png")), win ? Buffer.concat([ico, png]) : png)
      }
      return
    }
    offset += length
  }
  throw Error("Missing 256 px Cairn icon.")
}

function verifyCore(exe) {
  const commands = [
    ["resize", 1210, 810],
    ["ui", ["isolated", ""]],
    ["ui", ["reset", ""]],
  ]
  const output = run(exe, ["--desktop-core"], {
    stdio: ["pipe", "pipe", "inherit"],
    input: commands.map((msg) => JSON.stringify(msg) + "\n").join(""),
    timeout: 15000,
  })
  const [first, isolated, reset] = output
    .trim()
    .split(/\r?\n/)
    .map((row) => JSON.parse(row).state)
  assert.equal(first.tabs.length, 1)
  assert.equal(isolated.tabs.length, 2)
  assert.equal(isolated.isolated, true)
  assert.equal(reset.tabs.length, 1)
  assert.equal(reset.isolated, false)
  assert.notEqual(reset.session, first.session)
  runTests(join(root, "tests", "desktop"), ".test.cjs", {
    env: { ...process.env, CAIRN_CORE_PATH: exe, CAIRN_PACKAGED_EXE: exe },
  })
}

// These fixtures exist only in an isolated copy. Never add a test switch,
// privileged test route or headless mode to the production browser.
async function smokeTest(source) {
  const testDir = join(root, "tests", "desktop")
  const suite = "gecko-integration.js"
  const required = ["browsing", "policy", "uploads", "downloads"]
  const helpers = readdirSync(testDir)
    .filter((name) => /^gecko-[a-z0-9-]+\.js$/.test(name) && name !== suite)
    .sort()
  for (const name of required) {
    assert.ok(helpers.includes("gecko-" + name + ".js"), "Missing Gecko smoke fixture: " + name)
  }
  const scratch = mkdtempSync(join(resolve(tmpdir()), "cairn-smoke-"))
  try {
    const runner = join(scratch, win ? "Cairn.exe" : "Cairn")
    const content = join(scratch, "firefox", "content")
    const result = join(scratch, "result.json")
    copy(binary.executable, runner)
    if (!win) chmodSync(runner, 0o755)
    cpSync(source, join(scratch, "firefox"), { recursive: true })
    const windowPath = join(content, "window.xhtml")
    const markup = readFileSync(windowPath, "utf8")
    assert.ok(markup.includes("</window>"), "Expected a Gecko window")
    const scripts = [...helpers, suite].map((name) => {
      assert.ok(!existsSync(join(content, name)), "Found test code in the production application.")
      copy(join(testDir, name), join(content, name))
      return '<script src="chrome://cairn/content/' + name + '"/>'
    })
    writeFileSync(windowPath, markup.replace("</window>", scripts.join("\n") + "\n</window>"))
    await runSmoke(runner, scratch, result)
    assert.ok(existsSync(result), "No Gecko test result. Check your Firefox installation and CAIRN_FIREFOX.")
    const report = JSON.parse(readFileSync(result, "utf8"))
    const location = report.location ? " in " + report.location + (report.line ? ":" + report.line : "") : ""
    assert.equal(
      report.ok,
      true,
      "Gecko smoke failed" + location + ". " + String(report.reason ?? report.error ?? "No result details."),
    )
    for (const name of ["shell", ...required]) {
      assert.ok(report.checks?.[name], "Missing Gecko smoke result: " + name)
    }
    console.log("Gecko smoke passed (" + Object.keys(report.checks).length + " test groups).")
  } finally {
    rmSync(scratch, { recursive: true, force: true, maxRetries: 5 })
  }
}

function runSmoke(runner, scratch, result) {
  return new Promise((resolve, reject) => {
    const child = spawn(runner, mac ? ["--firefox"] : [], {
      cwd: scratch,
      env: {
        ...process.env,
        TMP: scratch,
        TEMP: scratch,
        TMPDIR: scratch,
        CAIRN_TEST_RESULT: result,
        MOZ_HEADLESS: "1",
        XRE_START_OFFLINE: "1",
        MOZ_DISABLE_NONLOCAL_CONNECTIONS: "1",
        MOZ_CRASHREPORTER_DISABLE: "1",
      },
      detached: !win,
      windowsHide: true,
      stdio: ["ignore", "inherit", "inherit"],
    })
    let expired = false
    const timeout = setTimeout(() => {
      expired = true
      // Terminate just this test and its own browser children. The launcher's
      // temporary root is also inside scratch, including on a timeout.
      if (!child.pid || child.exitCode !== null) return
      if (win) {
        spawnSync("taskkill.exe", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true })
        if (child.exitCode === null) child.kill()
      } else {
        try {
          process.kill(-child.pid, "SIGKILL")
        } catch (error) {
          if (error.code !== "ESRCH") child.kill("SIGKILL")
        }
      }
    }, 60_000)
    child.once("error", (error) => {
      clearTimeout(timeout)
      reject(error)
    })
    child.once("close", (code, signal) => {
      clearTimeout(timeout)
      if (expired) reject(Error("Firefox smoke timed out after 60 seconds."))
      else if (code !== 0) reject(Error("Firefox smoke exited with " + (signal ?? code)))
      else resolve()
    })
  })
}

const output = mac ? "Cairn Firefox.app" : "Cairn"
const resourceDir = mac ? join("Contents", "Resources") : "."
const executable = mac ? join("Contents", "MacOS", "Cairn") : win ? "Cairn.exe" : "Cairn"
const dest = join(root, "dist", output)
mkdirSync(dirname(dest), { recursive: true })
const staging = mkdtempSync(join(root, "dist", ".cairn-build-"))
const packageDir = join(staging, output)
const resources = join(packageDir, resourceDir)
const app = join(resources, "firefox")
const exe = join(packageDir, executable)

try {
  copy(binary.executable, exe)
  if (!win) chmodSync(exe, 0o755)
  copyChrome("firefox", app)
  copy("ui/generated/shell.html", join(app, "content", "shell.html"))
  copy("ui/generated/THIRD-PARTY-NOTICES.txt", join(resources, "THIRD-PARTY-NOTICES.txt"))
  stageIcons(app)
  const main = readFileSync(join(app, "content", "window.xhtml"), "utf8")
  for (const match of main.matchAll(/(?:src|href)="chrome:\/\/cairn\/content\/([^"]+)"/g)) {
    assert.ok(existsSync(join(app, "content", match[1])), "Missing window resource: " + match[1])
  }

  if (mac) {
    const info = join(packageDir, "Contents", "Info.plist")
    copy("scripts/Info.plist", info)
    copy("ui/Cairn.icns", join(resources, "Cairn.icns"))
    run("plutil", ["-replace", "CFBundleIdentifier", "-string", "local.cairn.firefox", info])
    for (const name of ["CFBundleName", "CFBundleDisplayName"]) {
      run("plutil", ["-replace", name, "-string", "Cairn Firefox", info])
    }
    run("codesign", ["--force", "--sign", "-", "--timestamp=none", "--options", "runtime", packageDir])
    run("codesign", ["--verify", "--strict", packageDir])
  }
  if (verify) verifyCore(exe)
  if (smoke) await smokeTest(app)

  // Stage a complete build before replacing an earlier generated package.
  const previous = join(staging, "previous")
  if (existsSync(dest)) {
    const oldIni = join(dest, resourceDir, "firefox", "application.ini")
    if (
      !existsSync(join(dest, executable)) ||
      !existsSync(oldIni) ||
      !/^Name=Cairn\r?$/m.test(readFileSync(oldIni, "utf8"))
    ) {
      throw Error("Refusing to replace an unrecognized directory: dist/" + output)
    }
    renameSync(dest, previous)
  }
  try {
    renameSync(packageDir, dest)
  } catch (error) {
    if (existsSync(previous)) renameSync(previous, dest)
    throw error
  }
  rmSync(previous, { force: true, recursive: true })
  console.log("Built dist/" + output + " for " + process.platform + " " + process.arch + ".")
} finally {
  // If restoring an old build failed, keep its contents available for recovery.
  if (!existsSync(join(staging, "previous"))) rmSync(staging, { recursive: true, force: true })
}
