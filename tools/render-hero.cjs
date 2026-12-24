const { Resvg } = require('@resvg/resvg-js')
const { spawn } = require('node:child_process')
const { once } = require('node:events')
const { sin, cos, PI, hypot, max } = Math
const tau = 2 * PI
const fps = 30
const duration = 20
const colors = ['#2cf7ac', '#46c9ff', '#ff465e', '#bf70ff', '#ffb83b']
const orbits = [
  [408, 53, -0.16, [0, 1]],
  [326, 57, 0.46, [2, 3]],
  [259, 48, -0.92, [4]],
]
const offsets = [3.61, 0.25, 3.42, 0.03, 1.98]
const point = ([x, y]) => x.toFixed(2) + ',' + y.toFixed(2)
const poly = (points) => points.map(point).join(' ')
const difference = (p, q) => p.map((v, i) => v - q[i])
function normal(a, b, c) {
  const [x, y, z] = difference(b, a)
  const [u, v, w] = difference(c, a)
  const n = [y * w - z * v, z * u - x * w, x * v - y * u]
  return n.map((k) => k / hypot(...n))
}

function crystal(x, y, r, h, t, tilt, ore = false) {
  const vertices = [
    [0, -h, 0],
    [0, h, 0],
  ]
  const faces = []
  for (let i = 0; i < 5; i++) {
    const a = (i * tau) / 5 + t
    const b = a + PI / 5
    vertices.push([r * cos(a), -h * 0.32, r * sin(a)], [0.88 * r * cos(b), h * 0.36, 0.88 * r * sin(b)])
    const j = 2 + 2 * i,
      k = 2 + 2 * ((i + 1) % 5)
    faces.push([0, j, k], [j, j + 1, k], [j + 1, k + 1, k], [1, k + 1, j + 1])
  }
  const c = cos(tilt),
    s = sin(tilt)
  const pts = vertices.map(([u, v, w]) => {
    const b = 0.976 * v + 0.218 * w
    return [x + c * u - s * b, y + s * u + c * b, 0.976 * w - 0.218 * v]
  })
  return faces
    .map((f) => {
      const tri = f.map((i) => pts[i])
      const [nx, ny, nz] = normal(...tri)
      if (nz < 0) return ''
      const key = max(0, -0.5 * nx - 0.72 * ny + 0.48 * nz)
      const rim = max(0, 0.92 * nx - 0.32 * ny + 0.2 * nz)
      const light = key * 0.62 + rim * 0.45 + 0.14 * nz
      const specular = key ** 18 * 0.92 + rim ** 15 * 0.75
      const rgb = ore
        ? [9 + 28 * light, 14 + 38 * light, 24 + 51 * light]
        : [5 + 75 * light + 165 * specular, 104 + 178 * light, 91 + 148 * light + 76 * rim]
      const fill = 'rgb(' + rgb.map((n) => Math.min(255, Math.floor(n))).join(',') + ')'
      const edge = ore ? '#75c8dc' : '#c7fff7'
      return `<polygon points="${poly(tri)}" fill="${fill}" stroke="${edge}" stroke-width="${ore ? 0.5 : 1}" stroke-opacity="${ore ? 0.18 : 0.44}" />`
    })
    .join('')
}

function frame(t) {
  let seed = 89
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647
  const glow = (x, y, r, id, a = 1, ry = r) =>
    `<ellipse cx="${x}" cy="${y}" rx="${r}" ry="${ry}" fill="url(#g${id})" opacity="${a}"/>`
  const circle = (x, y, r, color, a = 1) =>
    `<circle cx="${x}" cy="${y}" r="${r}" fill="${color}" opacity="${a}"/>`
  const gradients = [...colors, '#edffff']
    .map(
      (color, i) => `
    <radialGradient id="g${i}">
      <stop stop-color="${color}"/><stop offset=".25" stop-color="${color}" stop-opacity=".49"/>
      <stop offset="1" stop-color="${color}" stop-opacity="0"/>
    </radialGradient>`,
    )
    .join('')
  let bg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="540">
    <defs>${gradients}</defs><rect width="1280" height="540" fill="#0c0e11"/>
    <g transform="translate(640 270)">`
  bg += glow(-44, -26, 385, 0, 0.19 + 0.025 * cos(2 * t), 250) + glow(140, -26, 345, 1, 0.18, 223)
  bg += glow(-145, 65, 367, 3, 0.115, 173) + glow(0, 190, 157, 0, 0.1, 14)
  for (const r of [132, 182, 238]) bg += `<circle r="${r}" fill="none" stroke="#beefff" opacity=".055"/>`
  for (let i = 0; i < 215; i++) {
    const phase = rand() * tau
    const a = phase + t * (i % 2 ? 1 : -1)
    const x = (rand() - 0.5) * 920 + sin(a) * 14
    const y = (rand() - 0.5) * 458 + cos(a) * 16
    const k = 0.48 + 0.45 * cos(phase + t * 3)
    if (i % 23 === 0) {
      bg += glow(x, y, 13, 5, 0.8 * k, 1.3) + glow(x, y, 1.3, 5, 0.8 * k, 13) + glow(x, y, 9, 1, k * 0.35)
    }
    bg += circle(x, y, 0.3 + rand() * 1.25, i % 4 ? colors[i % 5] : '#dcffff', k * (i % 23 ? 0.4 : 1))
  }
  let front = '',
    back = ''
  for (const [index, [rx, ry, angle, ids]] of orbits.entries()) {
    const rot = angle + 0.038 * sin(t + index)
    function at(a) {
      const x = rx * cos(a),
        y = ry * sin(a)
      return [x * cos(rot) - y * sin(rot), x * sin(rot) + y * cos(rot)]
    }
    for (const side of [-1, 1]) {
      const arc = Array.from({ length: 121 }, (_, i) => at((side * PI * i) / 120))
      const path = `<polyline points="${poly(arc)}" stroke="#d6faff" stroke-width="${side < 0 ? 0.9 : 1.4}" opacity="${side < 0 ? 0.23 : 0.69}" fill="none"/>`
      if (side < 0) back += path
      else front += path
    }
    for (const id of ids) {
      const v = index === 2 ? -2 : 1
      const head = offsets[id] + v * t
      const direction = Math.sign(v)
      for (let j = 19; j >= 0; j--) {
        const a = head - direction * j * 0.032
        const pts = poly([at(a), at(a - direction * 0.033)])
        const path = `<g fill="none" stroke="${colors[id]}" stroke-linecap="round" opacity="${(1 - j / 20) ** 1.6}">
          <polyline points="${pts}" stroke-width="8" opacity=".09"/>
          <polyline points="${pts}" stroke-width="2.65"/></g>`
        if (sin(a) < 0) back += path
        else front += path
      }
      const [x, y] = at(head)
      const size = 8.5 + 1.5 * sin(head)
      const bead =
        glow(x, y, 47, id, 0.46) +
        glow(x, y, 24, id, 0.72) +
        `<circle cx="${x}" cy="${y}" r="${size * 1.85}" stroke="${colors[id]}" stroke-opacity=".5" fill="none"/>` +
        circle(x, y, size, colors[id]) +
        glow(x - 2, y - 3, size, 5, 0.95) +
        circle(x - 2, y - 3, 2.7, 'white')
      if (sin(head) < 0) back += bead
      else front += bead
    }
  }
  let body = ''
  const rocks = [
    [-118, -50, 26],
    [-97, 76, 27],
    [111, -42, 22],
    [119, 79, 21],
    [47, -114, 13],
    [-48, -105, 11],
    [23, 115, 14],
    [-235, -71, 7],
    [247, -51, 6],
    [196, 115, 6],
    [-189, 118, 5],
    [342, 52, 6],
  ]
  for (const [i, [x, y, r]] of rocks.entries()) {
    body += crystal(
      x + sin(t + i) * 8,
      y + cos(t * 2 + i) * 7,
      r,
      r * 1.18,
      t + i,
      i * 1.27 + 0.28 * sin(t + i),
      true,
    )
  }
  const y = 7 * sin(2 * t)
  body += glow(0, y, 154, 0, 0.23)
  for (const [i, angle] of [-1.02, 0.87, 2.55, 3.81].entries()) {
    body += crystal(sin(angle) * 48, y - cos(angle) * 48, 27, 52, t + i, angle)
  }
  body += crystal(0, y, 75, 104, t, -0.1 + 0.15 * sin(t))
  const flash = 0.27 + 0.18 * cos(t * 5)
  body += glow(0, y, 65, 5, flash) + glow(0, y, 15, 5, flash) + glow(0, y, 365, 0, 0.2, 3)
  return new Resvg(bg + back + body + front + '</g></svg>').render()
}

async function render() {
  const encoder = spawn(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-f',
      'rawvideo',
      '-s',
      '1280x540',
      '-pix_fmt',
      'rgba',
      '-r',
      String(fps),
      '-i',
      'pipe:0',
      '-an',
      '-c:v',
      'libvpx-vp9',
      '-row-mt',
      '1',
      '-threads',
      '6',
      '-speed',
      '3',
      '-crf',
      '24',
      '-b:v',
      '0',
      '-pix_fmt',
      'yuv420p',
      'Video/uranium-hero.webm',
    ],
    { stdio: ['pipe', 'inherit', 'inherit'], windowsHide: true },
  )
  const exit = once(encoder, 'exit')
  for (let i = 0; i < duration * fps; i++) {
    const pixels = frame((tau * i) / (duration * fps)).pixels
    if (!encoder.stdin.write(pixels)) await once(encoder.stdin, 'drain')
  }
  encoder.stdin.end()
  if ((await exit)[0] !== 0) throw Error('FFmpeg failed')
}
if (require.main === module)
  render().catch((err) => {
    console.error(err)
    process.exitCode = 1
  })
module.exports = { frame }
