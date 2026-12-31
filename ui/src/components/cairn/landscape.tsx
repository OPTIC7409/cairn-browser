import { memo, useLayoutEffect, useRef } from "react"

// A deterministic local contour print. A resize redraws it, ordinary renders do not.
function paint(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!
  let frame = 0
  function draw() {
    const w = canvas.clientWidth,
      h = canvas.clientHeight
    if (!w || !h) return
    const scale = Math.min(devicePixelRatio, 2)
    canvas.width = w * scale
    canvas.height = h * scale
    ctx.scale(scale, scale)
    let seed = 192
    const random = () => (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296
    const knots = Array.from({ length: 2048 }, () => random() - 0.5)
    function noise(x: number) {
      const i = Math.floor(x),
        t = x - i
      return knots[i & 2047] * (1 - t) + knots[(i + 1) & 2047] * t
    }
    const sky = ctx.createRadialGradient(0.52 * w, 0.85 * h, 0, 0.52 * w, 0.75 * h, 0.78 * Math.max(w, h))
    sky.addColorStop(0, "#17313a")
    sky.addColorStop(0.47, "#0d191f")
    sky.addColorStop(1, "#090d13")
    ctx.fillStyle = sky
    ctx.fillRect(0, 0, w, h)
    for (let i = 0; i < (w * h) / 3200; i++) {
      const x = random() * w,
        y = random() * h * 0.81
      const size = 0.35 + random() ** 4 * 0.9
      ctx.fillStyle = "rgba(161,212,224," + (0.12 + random() * 0.48) + ")"
      ctx.beginPath()
      ctx.arc(x, y, size, 0, Math.PI * 2)
      ctx.fill()
    }

    // A family of contour sections for each ridge. The front slopes
    // gradually obscure the ranges behind them, like a relief print.
    function range(points: number[][], colors: string[], alpha: number, detail: number, offset: number) {
      const n = Math.ceil(w / 2)
      const crest: number[] = [],
        gradient = ctx.createLinearGradient(0, h * 0.51, 0, h)
      gradient.addColorStop(0, colors[0])
      gradient.addColorStop(1, colors[1])
      for (let i = 0, k = 1; i <= n; i++) {
        const x = i / n
        while (points[k][0] < x) k++
        const [a, b] = points[k - 1],
          [c, d] = points[k]
        const base = b + ((d - b) * (x - a)) / (c - a)
        let jag = 0
        for (let j = 1; j <= 32; j *= 2)
          jag += (noise(34 * x * j + offset + j * 2.7) * 0.054) / Math.pow(j, 0.87)
        crest.push(base + jag * detail)
      }
      const layers = 66
      for (let j = 0; j < layers; j++) {
        const t = j / layers
        ctx.beginPath()
        for (let i = 0; i <= n; i++) {
          const x = i / n
          const drift = Math.sin(t * 4 + x * 8 + offset) * 0.026 + (x - 0.5) * 0.11
          const u = Math.min(n, Math.max(0, (x + t * drift) * n))
          const f = Math.floor(u)
          const ridge = crest[f] + (crest[Math.min(n, f + 1)] - crest[f]) * (u - f)
          const front = 1.1 + noise(x * 4 + offset) * 0.1
          const bend = noise(x * 13 + offset + 2 * t) * 0.13 + noise(x * 39 + t * 4) * 0.035
          const y = ridge * (1 - t) + front * t + t * (1 - t) * bend
          ctx.lineTo(x * w, y * h)
        }
        if (!j) {
          ctx.lineTo(w, h)
          ctx.lineTo(0, h)
          ctx.closePath()
          ctx.fillStyle = gradient
          ctx.fill()
        }
        ctx.lineWidth = j === 0 ? 0.95 : 0.65
        ctx.strokeStyle =
          "rgba(105,219,204," +
          alpha * (1 - t) ** 2 * (j === 0 ? 1.25 : 0.78 + 0.22 * Math.cos(j * 0.55)) +
          ")"
        ctx.stroke()
      }
    }
    range(
      [
        [0, 0.51],
        [0.07, 0.61],
        [0.16, 0.55],
        [0.24, 0.66],
        [0.31, 0.63],
        [0.45, 0.76],
        [0.61, 0.68],
        [0.68, 0.71],
        [0.79, 0.57],
        [0.87, 0.63],
        [1, 0.5],
      ],
      ["#17333a", "#0d191e"],
      0.18,
      1.1,
      32,
    )
    range(
      [
        [0, 0.63],
        [0.09, 0.68],
        [0.17, 0.62],
        [0.24, 0.71],
        [0.29, 0.69],
        [0.4, 0.76],
        [0.59, 0.82],
        [0.72, 0.68],
        [0.77, 0.69],
        [0.9, 0.49],
        [0.965, 0.58],
        [1, 0.57],
      ],
      ["#123039", "#091319"],
      0.38,
      1.35,
      63,
    )
    range(
      [
        [0, 0.61],
        [0.075, 0.54],
        [0.155, 0.674],
        [0.214, 0.653],
        [0.32, 0.77],
        [0.425, 0.8],
        [0.48, 0.845],
        [0.57, 0.8],
        [0.66, 0.81],
        [0.82, 0.725],
        [0.932, 0.66],
        [1, 0.69],
      ],
      ["#102a30", "#0a171e"],
      0.48,
      1.12,
      95,
    )
    range(
      [
        [0, 0.767],
        [0.065, 0.72],
        [0.16, 0.8],
        [0.253, 0.784],
        [0.39, 0.9],
        [0.58, 0.95],
        [0.73, 0.8],
        [0.81, 0.775],
        [0.884, 0.697],
        [0.933, 0.72],
        [1, 0.608],
      ],
      ["#122831", "#081117"],
      0.34,
      0.96,
      54,
    )
    range(
      [
        [0, 0.76],
        [0.092, 0.85],
        [0.175, 0.87],
        [0.255, 0.918],
        [0.4, 0.964],
        [0.53, 0.95],
        [0.63, 0.91],
        [0.713, 0.92],
        [0.87, 0.825],
        [0.95, 0.86],
        [1, 0.806],
      ],
      ["#0c2227", "#071016"],
      0.26,
      0.65,
      3,
    )
    const fade = ctx.createLinearGradient(0, h * 0.72, 0, h)
    fade.addColorStop(0, "#060c1200")
    fade.addColorStop(1, "#070c12f5")
    ctx.fillStyle = fade
    ctx.fillRect(0, 0, w, h)
  }

  const resize = () => {
    cancelAnimationFrame(frame)
    frame = requestAnimationFrame(draw)
  }
  const observer = new ResizeObserver(resize)
  observer.observe(canvas)
  window.addEventListener("resize", resize)
  return () => {
    observer.disconnect()
    window.removeEventListener("resize", resize)
    cancelAnimationFrame(frame)
  }
}

export const Landscape = memo(function Landscape() {
  const ref = useRef<HTMLCanvasElement>(null)
  useLayoutEffect(() => (ref.current ? paint(ref.current) : undefined), [])
  return <canvas ref={ref} data-slot="landscape" aria-hidden="true" />
})

export function CairnMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 72 56" className={className}>
      <path
        fill="currentColor"
        stroke="none"
        d="M1 49 28.7 3.4Q30.6.3 32.7 3.4L42.5 19.4 37.7 27.4 30.6 15.8 10.6 49Z"
      />
      <path
        fill="currentColor"
        stroke="none"
        d="M18 49 32 26 36.8 34 27.5 49ZM34.6 49 51 21.7Q53 18.4 55 21.7L71 49H62L53 34.1 44 49Z"
      />
    </svg>
  )
}
