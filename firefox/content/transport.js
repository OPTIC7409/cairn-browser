// Only the chrome process opens this pipe. No port or browser profile is
// used for IPC. Rust replies once per complete request, in order.
var CairnCore = (() => {
  "use strict"

  async function connect(onChange, onFailure) {
    const { Subprocess } = ChromeUtils.importESModule("resource://gre/modules/Subprocess.sys.mjs")
    const command = Services.env.get("CAIRN_CORE_PATH")
    if (!command || !PathUtils.isAbsolute(command)) throw Error("Missing Cairn executable")
    const child = await Subprocess.call({ command, arguments: ["--desktop-core"], stderr: "ignore" })
    const waiting = []
    let closed = false
    let remainder = ""

    function close(error) {
      if (closed) return
      closed = true
      for (const { reject } of waiting.splice(0)) reject(Error("Cairn closed"))
      child.stdin.close().catch(() => {})
      if (error) onFailure(error)
    }
    async function read() {
      while (!closed) {
        const chunk = await child.stdout.readString()
        if (!chunk) throw Error("Cairn core stopped")
        remainder += chunk
        let end
        while ((end = remainder.indexOf("\n")) !== -1) {
          const data = JSON.parse(remainder.slice(0, end))
          remainder = remainder.slice(end + 1)
          if (!waiting.length) throw Error("Unexpected controller reply")
          onChange(data)
          waiting.shift().resolve(data.answer)
        }
        if (remainder.length > 8 * 1024 * 1024) throw Error("Controller reply too large")
      }
    }
    read().catch(close)
    function send(message) {
      const line = JSON.stringify(message) + "\n"
      if (closed || waiting.length >= 512 || new TextEncoder().encode(line).length > 256 * 1024)
        return Promise.reject(Error("Controller unavailable"))
      return new Promise((resolve, reject) => {
        waiting.push({ resolve, reject })
        child.stdin.write(line).catch(close)
      })
    }
    return { send, close: () => close(null) }
  }
  return Object.freeze({ connect })
})()
