const assert = require("node:assert/strict")
const { spawnSync } = require("node:child_process")
const fs = require("node:fs")
const os = require("node:os")
const path = require("node:path")
const test = require("node:test")

const executable = process.env.CAIRN_PACKAGED_EXE
const mac = process.platform === "darwin"
const win = process.platform === "win32"

test("the packaged launcher isolates profiles and cleans up even when Firefox fails", (t) => {
  if (!executable) return t.skip("Run node scripts/build-desktop.mjs --verify for the packaged launcher")
  const temp = fs.mkdtempSync(path.join(path.resolve(os.tmpdir()), "cairn launcher test "))
  t.after(() => fs.rmSync(temp, { recursive: true, force: true, maxRetries: 5 }))
  const runtime = path.join(temp, mac ? "Test Firefox.app" : "Test Firefox")
  const bin = mac ? path.join(runtime, "Contents", "MacOS") : runtime
  const resources = mac ? path.join(runtime, "Contents", "Resources") : runtime
  const stub = path.join(bin, win ? "firefox.exe" : "firefox")
  fs.mkdirSync(bin, { recursive: true })
  fs.mkdirSync(resources, { recursive: true })
  const compile = spawnSync(
    "rustc",
    ["--edition=2021", path.join(__dirname, "fixtures", "engine.rs"), "-o", stub],
    { encoding: "utf8", timeout: 60000 },
  )
  if (compile.error) throw compile.error
  assert.equal(compile.status, 0, compile.stderr)

  const app = mac ? path.resolve(path.dirname(executable), "../Resources") : path.dirname(executable)
  const tmp = path.join(temp, "temporary data")
  const decoy = path.join(temp, "unused profile")
  const result = path.join(temp, "result")
  for (const dir of [tmp, decoy]) fs.mkdirSync(dir)
  const env = {
    ...process.env,
    CAIRN_FIREFOX: mac ? runtime : stub,
    // Simulate a shell inherited from another runtime. No real profiles are used.
    CAIRN_CORE_PATH: decoy,
    XUL_APP_FILE: decoy,
    XRE_PROFILE_PATH: decoy,
    XRE_PROFILE_LOCAL_PATH: decoy,
    XRE_PROFILE_NAME: decoy,
    MOZ_APP_DATA: decoy,
    MOZ_LOCAL_APP_DATA: decoy,
    TEST_APP_INI: path.join(app, "firefox", "application.ini"),
    TEST_RESULT: result,
    TEST_TMP: tmp,
    TMP: tmp,
    TEMP: tmp,
    TMPDIR: tmp,
  }
  // A packaged macOS app should enter Firefox mode without --firefox.
  // Never pass unrelated command-line arguments through to Firefox.
  function launch(fail, firefox = env.CAIRN_FIREFOX) {
    const run = spawnSync(executable, ["-profile", decoy], {
      cwd: temp,
      env: { ...env, CAIRN_FIREFOX: firefox, TEST_FAILURE: fail ? "yes" : "no" },
      encoding: "utf8",
      timeout: 15000,
    })
    if (run.error) throw run.error
    assert.equal(run.status, fail ? 1 : 0, run.stderr)
    assert.deepEqual(fs.readdirSync(tmp), [])
    assert.deepEqual(fs.readdirSync(decoy), [])
  }
  // An arbitrary executable or shim without a Gecko installation is rejected.
  launch(true)
  assert.equal(fs.existsSync(result), false)
  fs.writeFileSync(path.join(resources, "omni.ja"), "")
  // A working installation must still be addressed by an absolute path.
  launch(true, path.relative(temp, env.CAIRN_FIREFOX))
  assert.equal(fs.existsSync(result), false)
  launch(false)
  const first = fs.readFileSync(result, "utf8")
  fs.unlinkSync(result)
  launch(true)
  assert.notEqual(fs.readFileSync(result, "utf8"), first)
})
