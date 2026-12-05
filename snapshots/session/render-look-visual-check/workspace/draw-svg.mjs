// Deterministic stand-in for an SVG rasterizer: paints each <rect> of the source as a filled box.
import { readFileSync, writeFileSync } from 'node:fs'
import { crc32, deflateSync } from 'node:zlib'

const [input, output] = process.argv.slice(2)
const source = readFileSync(input, 'utf8')
const width = 120
const height = 80
const pixels = Buffer.alloc(width * height * 3, 255)
const colors = { '#d33': [211, 51, 51], '#36c': [51, 102, 204] }

for (const [, attributes] of source.matchAll(/<rect\s+([^>]*?)\/?>/g)) {
  const read = name => Number(new RegExp(`${name}="(\\d+)"`).exec(attributes)?.[1] ?? 0)
  const fill = colors[/fill="([^"]+)"/.exec(attributes)?.[1]] ?? [0, 0, 0]
  for (let y = read('y'); y < Math.min(height, read('y') + read('height')); y++) {
    for (let x = read('x'); x < Math.min(width, read('x') + read('width')); x++) {
      const at = (y * width + x) * 3
      fill.forEach((value, channel) => { pixels[at + channel] = value })
    }
  }
}

const rows = Buffer.alloc((width * 3 + 1) * height)
for (let y = 0; y < height; y++) pixels.copy(rows, y * (width * 3 + 1) + 1, y * width * 3, (y + 1) * width * 3)

function chunk(type, data) {
  const head = Buffer.alloc(4)
  head.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type), data])
  const tail = Buffer.alloc(4)
  tail.writeUInt32BE(crc32(body))
  return Buffer.concat([head, body, tail])
}

const header = Buffer.alloc(13)
header.writeUInt32BE(width, 0)
header.writeUInt32BE(height, 4)
header.set([8, 2, 0, 0, 0], 8)
writeFileSync(output, Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  chunk('IHDR', header),
  chunk('IDAT', deflateSync(rows)),
  chunk('IEND', Buffer.alloc(0)),
]))
