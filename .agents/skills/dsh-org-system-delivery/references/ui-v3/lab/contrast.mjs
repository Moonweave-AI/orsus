// v4: computes the WCAG table embedded in src/theme-next/tokens.css and generates src/theme-next/palette.css
// (categorical palette, avatar gradients). Run: node contrast.mjs [--write]
import { readFileSync, writeFileSync } from 'node:fs'
const hex = h => { h = h.replace('#', ''); return [0, 2, 4].map(i => parseInt(h.slice(i, i + 2), 16)) }
const toHex = c => '#' + c.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('')
const lin = c => { c /= 255; return c <= .03928 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4 }
const L = ([r, g, b]) => .2126 * lin(r) + .7152 * lin(g) + .0722 * lin(b)
const over = (fg, a, bg) => fg.map((v, i) => v * a + bg[i] * (1 - a))
const mix = (a, b, t) => a.map((v, i) => v * (1 - t) + b[i] * t) // t = share of b
const cr = (a, b) => { const x = L(a), y = L(b); return (Math.max(x, y) + .05) / (Math.min(x, y) + .05) }

const HUES = [
  ['indigo', '#6366F1'], ['violet', '#8B5CF6'], ['sky', '#0EA5E9'], ['teal', '#14B8A6'], ['emerald', '#10B981'],
  ['amber', '#F59E0B'], ['orange', '#F97316'], ['rose', '#F43F5E'], ['fuchsia', '#D946EF'], ['slate', '#64748B'],
]

const T = {
  light: {
    canvas: '#F7F7F5', surface: '#FFFFFF', sunken: '#F2F2EF', elev: '#FFFFFF', ink: [24, 24, 27],
    t: ['#18181B', '#52525B', '#686872'], dis: '#8E8E98',
    acc: '#4338CA', accfill: '#4F46E5', soft: '#EEF2FF', on: '#FFFFFF', prim: '#18181B', primt: '#FFFFFF',
    st: { agent: ['#6D28D9', '#F5F3FF'], success: ['#065F46', null, '#10B981'], warning: ['#92400E', null, '#F59E0B'], danger: ['#BE123C', null, '#F43F5E'], info: ['#0369A1', null, '#0EA5E9'] },
    dots: { idle: '#85858F', 'agent ring': '#7C3AED' }, ringStrokeOnSurface: ['#4F46E5', 1], outline: .52,
    presets: { indigo: ['#4338CA', '#4F46E5', '#EEF2FF'], violet: ['#7A3FD6', '#7A3FD6', '#F1EAFC'], teal: ['#0F766E', '#0F766E', '#E0F4F1'], green: ['#16722F', '#16722F', '#E3F5E8'], amber: ['#9A5B00', '#9A5B00', '#FFF0D1'], rose: ['#C2255C', '#C2255C', '#FDE8EF'] },
    mixTo: [255, 255, 255], catTint: .12, catDir: 'darken', avatarMix: .22, statusTint: .10,
  },
  dark: {
    canvas: '#09090B', surface: '#111113', sunken: '#0C0C0E', elev: '#18181B', ink: [255, 255, 255],
    t: ['#F4F4F5', '#A1A1AA', '#8A8A93'], dis: '#63636B',
    acc: '#A5B4FC', accfill: '#5B54F0', softA: ['#5B54F0', .18], on: '#FFFFFF', prim: '#FAFAFA', primt: '#09090B',
    st: { agent: ['#C4B5FD', null, '#A78BFA'], success: ['#6EE7B7', null, '#10B981'], warning: ['#FCD34D', null, '#F59E0B'], danger: ['#FDA4AF', null, '#F43F5E'], info: ['#7DD3FC', null, '#0EA5E9'] },
    dots: { idle: '#7A7A84', 'agent ring': '#A78BFA' }, ringStrokeOnSurface: ['#818CF8', .7], outline: .40,
    presets: { indigo: ['#A5B4FC', '#5B54F0'], violet: ['#C2A5FF', '#7C4DE0'], teal: ['#4FD1C5', '#0D7C73'], green: ['#6FD08C', '#1A7A3D'], amber: ['#F2B24C', '#A86400'], rose: ['#FF8DB0', '#D12F69'] },
    mixTo: [17, 17, 19], catTint: .16, catDir: 'lighten', avatarMix: .30, statusTint: .16,
  },
}

const rows = []; let fails = 0
const add = (th, name, r, min) => { const ok = r >= min - 1e-9; if (!ok) fails++; rows.push(`${th.padEnd(5)} ${name.padEnd(46)} ${r.toFixed(2).padStart(5)}  >=${String(min).padEnd(3)} ${ok ? 'ok' : 'FAIL'}`) }

/** Walk the base colour toward black (light) or white (dark) until every bg reaches the ratio. */
function fit(base, dir, bgs, min = 4.6) {
  const target = dir === 'darken' ? [0, 0, 0] : [255, 255, 255]
  for (let t = 0; t <= 1; t += .02) { const c = mix(base, target, t); if (bgs.every(b => cr(c, b) >= min)) return c }
  return mix(base, target, 1)
}

const paletteLight = [], paletteDark = []
for (const [th, V] of Object.entries(T)) {
  const S = hex(V.surface), C = hex(V.canvas), U = hex(V.sunken), E = hex(V.elev)
  ;['text-1', 'text-2', 'text-3'].forEach((n, i) => { const f = hex(V.t[i]); add(th, `${n} on surface`, cr(f, S), 4.5); add(th, `${n} on canvas`, cr(f, C), 4.5); add(th, `${n} on sunken`, cr(f, U), 4.5); add(th, `${n} on elevated`, cr(f, E), 4.5) })
  add(th, 'placeholder = text-3 on surface', cr(hex(V.t[2]), S), 4.5)
  add(th, 'disabled text (exempt) on surface', cr(hex(V.dis), S), 3)
  add(th, 'accent text on surface', cr(hex(V.acc), S), 4.5); add(th, 'accent text on canvas', cr(hex(V.acc), C), 4.5)
  const softBg = V.soft ? hex(V.soft) : over(hex(V.softA[0]), V.softA[1], S)
  add(th, 'accent text on accent-soft', cr(hex(V.acc), softBg), 4.5)
  add(th, 'white text on accent fill', cr(hex(V.on), hex(V.accfill)), 4.5)
  add(th, 'primary button label on ink fill', cr(hex(V.primt), hex(V.prim)), 4.5)
  for (const [n, [fg, soft, dot]] of Object.entries(V.st)) {
    const f = hex(fg); add(th, `${n} text on surface`, cr(f, S), 4.5); add(th, `${n} text on canvas`, cr(f, C), 4.5)
    const sb = soft ? hex(soft) : over(hex(dot), V.statusTint, S); add(th, `${n} text on its tint`, cr(f, sb), 4.5)
    add(th, `${n} text on tint over sunken`, cr(f, over(hex(dot ?? '#7C3AED'), V.statusTint, U)), 4.5)
  }
  for (const [n, h] of Object.entries(V.dots)) add(th, `${n} on surface (graphic)`, cr(hex(h), S), 3)
  add(th, 'control outline (switch/checkbox/radio)', cr(over(V.ink, V.outline, S), S), 3)
  add(th, 'focus ring stroke on surface', cr(over(hex(V.ringStrokeOnSurface[0]), V.ringStrokeOnSurface[1], S), S), 3)
  add(th, 'focus ring stroke on canvas', cr(over(hex(V.ringStrokeOnSurface[0]), V.ringStrokeOnSurface[1], C), C), 3)
  for (const [n, p] of Object.entries(V.presets)) { add(th, `accent ${n}: text on surface`, cr(hex(p[0]), S), 4.5); add(th, `accent ${n}: white on fill`, cr(hex('#FFFFFF'), hex(p[1])), 4.5); if (p[2]) add(th, `accent ${n}: text on soft`, cr(hex(p[0]), hex(p[2])), 4.5) }

  const out = []
  const stops = HUES.map(([, b]) => mix(hex(V.mixTo.map(String).length ? '#ffffff' : '#ffffff'), hex(b), 1)) // placeholder replaced below
  HUES.forEach(([, b], i) => { stops[i] = mix(V.mixTo, hex(b), V.avatarMix) })
  HUES.forEach(([name, base], i) => {
    const b = hex(base)
    const tint = mix(V.mixTo, b, V.catTint)
    const text = fit(b, V.catDir, [tint, S, U])
    add(th, `cat ${name}: text on tint`, cr(text, tint), 4.5)
    const s1 = stops[i], s2 = stops[(i + 1) % HUES.length]
    const atext = fit(b, V.catDir, [s1, s2], 4.6)
    add(th, `avatar ${name}: initials on both gradient stops`, Math.min(cr(atext, s1), cr(atext, s2)), 4.5)
    out.push(`  --dsx-cat-${name}: ${base.toLowerCase()};`, `  --dsx-cat-${name}-tint: ${toHex(tint).toLowerCase()};`, `  --dsx-cat-${name}-text: ${toHex(text).toLowerCase()};`, `  --dsx-cat-${name}-ring: rgb(${b.join(' ')} / ${th === 'light' ? 22 : 34}%);`)
    out.push(`  --dsx-avatar-${name}: linear-gradient(135deg, ${toHex(s1).toLowerCase()} 0%, ${toHex(s2).toLowerCase()} 100%);`, `  --dsx-avatar-${name}-text: ${toHex(atext).toLowerCase()};`)
  })
  ;(th === 'light' ? paletteLight : paletteDark).push(...out)
}
console.log(rows.join('\n')); console.log('FAILS', fails)

if (process.argv.includes('--write')) {
  const p = 'src/theme-next/tokens.css'; let s = readFileSync(p, 'utf8')
  const table = rows.map(r => ' *   ' + r).join('\n') + '\n *   result: ' + (fails ? fails + ' failing pairs' : 'every pair meets its target (0 failures)')
  s = s.replace(/ \* @@BEGIN\n[\s\S]*? \* @@END/, () => ` * @@BEGIN\n${table}\n * @@END`)
  writeFileSync(p, s)
  writeFileSync('src/theme-next/palette.css', `/* GENERATED by lab/contrast.mjs (node contrast.mjs --write). Categorical palette: base, tint, text (AA on tint),
 * ring, plus avatar gradient pairs (two adjacent hues) with AA initials text. Do not edit by hand. */
body {
${paletteLight.join('\n')}
}

body[data-ds-dark-theme] {
${paletteDark.join('\n')}
}
`)
}
