// Produce one CSP-restricted document for include_str!; it has no dev runtime.
import { build } from "esbuild"
import tailwindcss from "@tailwindcss/postcss"
import postcss from "postcss"
import { createHash } from "node:crypto"
import { mkdir, readFile, writeFile, readdir } from "node:fs/promises"
import { resolve } from "node:path"
import { fileURLToPath } from "node:url"

const cwd = fileURLToPath(new URL("../", import.meta.url))
process.chdir(cwd)
await mkdir("generated", { recursive: true })
const file = resolve("src/styles/index.css")
const [js, styles] = await Promise.all([
  build({
    entryPoints: ["src/main.tsx"],
    bundle: true,
    write: false,
    metafile: true,
    platform: "browser",
    format: "iife",
    minify: true,
    legalComments: "none",
    charset: "utf8",
    target: ["safari18", "firefox140"],
    define: { "process.env.NODE_ENV": '"production"' },
  }),
  postcss([tailwindcss({ base: cwd, optimize: { minify: true } })]).process(await readFile(file, "utf8"), {
    from: file,
  }),
])
const code = js.outputFiles[0].text.trim()
const css = styles.css.trim()
if (/<\/script/i.test(code) || /<\/style/i.test(css) || /@import|url\(\s*['"]?https?:/i.test(css))
  throw Error("Unexpected inline document boundary or external stylesheet")
const signature = createHash("sha256").update(code).digest("base64")
const policy = [
  "default-src 'none'",
  "script-src 'sha256-" + signature + "'",
  "style-src 'unsafe-inline'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-src 'none'",
  "connect-src 'none'",
].join("; ")
const html =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
  policy +
  '"><meta name="color-scheme" content="dark"><title>Cairn</title><style>' +
  css +
  '</style></head><body spellcheck="false" autocorrect="off" autocapitalize="off"><div id="root"></div><script>' +
  code +
  "</script></body></html>"
const notices = ["Cairn UI · shadcn/ui\n" + (await readFile("src/components/ui/upstream/LICENSE.md", "utf8"))]
const packages = new Set(["tailwindcss"])
for (const path of Object.keys(js.metafile.inputs)) {
  if (!path.includes("node_modules/")) continue
  const bits = path.split("node_modules/").at(-1).split("/")
  packages.add(bits.slice(0, bits[0].startsWith("@") ? 2 : 1).join("/"))
}
for (const name of [...packages].sort()) {
  const folder = "node_modules/" + name
  const data = JSON.parse(await readFile(folder + "/package.json", "utf8"))
  const license = (await readdir(folder)).find((f) => /^licen[cs]e(\..*)?$/i.test(f))
  if (!license) throw Error("Missing bundled license for " + name)
  notices.push(name + " " + data.version + "\n" + (await readFile(folder + "/" + license, "utf8")))
}
await writeFile("generated/THIRD-PARTY-NOTICES.txt", notices.join("\n\n"))
await writeFile("generated/shell.html", html)
console.log(
  "Bundled Cairn UI (" +
    Math.ceil(Buffer.byteLength(html) / 1024) +
    " KiB, " +
    packages.size +
    " local dependencies)",
)
