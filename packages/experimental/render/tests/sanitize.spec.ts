/** Script injection and network-reaching markup never survive the SVG and HTML sanitizers. */

import { describe, expect, it } from 'vitest'
import { RenderError, sanitizeHtml, sanitizeSvg } from '../src/index.ts'

const NS = 'xmlns="http://www.w3.org/2000/svg"'

describe('sanitizeSvg', () => {
  it('keeps drawing markup and adds the namespace when missing', () => {
    const { text, report } = sanitizeSvg('<?xml version="1.0"?><!-- c --><svg viewBox="0 0 10 10"><g fill="red"><path d="M0 0L10 10"/><text x="1">hi &amp; bye</text></g></svg>')
    expect(text).toBe(`<svg ${NS} viewBox="0 0 10 10"><g fill="red"><path d="M0 0L10 10"></path><text x="1">hi &amp; bye</text></g></svg>`)
    expect(report).toEqual({ removedElements: 0, removedAttributes: 0 })
  })

  it('removes scripts, event handlers, foreign objects, animation, and script URLs', () => {
    const { text, report } = sanitizeSvg(
      `<svg ${NS} onload="alert(1)"><script>alert(2)</script><foreignObject><iframe src="x"></iframe></foreignObject>`
      + '<a href="javascript:alert(3)"><circle r="1"/></a><rect width="1" onclick="alert(4)"/><set attributeName="onmouseover" to="alert(5)"/>'
      + '<animate attributeName="href" values="javascript:alert(6)"/><use href="javascript:alert(7)"/></svg>',
    )
    for (const forbidden of ['script', 'alert', 'onload', 'onclick', 'foreignObject', 'iframe', 'javascript', '<set', '<animate', '<a ']) expect(text).not.toContain(forbidden)
    expect(text).toContain('<rect width="1">')
    expect(report.removedElements).toBeGreaterThanOrEqual(5)
    expect(report.removedAttributes).toBeGreaterThanOrEqual(3)
  })

  it('keeps in-document and embedded-image references and drops external ones', () => {
    const png = 'data:image/png;base64,iVBORw0KGgo='
    const { text } = sanitizeSvg(
      `<svg ${NS}><defs><linearGradient id="g"/></defs><rect fill="url(#g)"/><use href="#g"/><image href="${png}"/>`
      + '<image href="https://evil.example/x.png"/><image href="data:text/html;base64,PHNjcmlwdD4="/><rect fill="url(https://evil.example/f)"/></svg>',
    )
    expect(text).toContain('fill="url(#g)"')
    expect(text).toContain('<use href="#g">')
    expect(text).toContain(`href="${png}"`)
    expect(text).not.toContain('evil.example')
    expect(text).not.toContain('text/html')
  })

  it('filters CSS: keeps local rules, drops a style element or attribute that imports or fetches', () => {
    const safe = sanitizeSvg(`<svg ${NS}><style>.a > .b { fill: url(#g); stroke: red }</style><rect style="fill: blue"/></svg>`)
    expect(safe.text).toContain('stroke: red')
    expect(safe.text).toContain('style="fill: blue"')
    const unsafe = sanitizeSvg(`<svg ${NS}><style>@import url(https://evil.example/x.css);</style><style>.a{background:url(https://evil.example/p)}</style><style>.a{x:expression(alert(1))}</style><rect style="fill:url(https://evil.example/f)"/></svg>`)
    expect(unsafe.text).not.toContain('evil.example')
    expect(unsafe.text).not.toContain('expression')
    expect(unsafe.report).toEqual({ removedElements: 3, removedAttributes: 1 })
  })

  it('drops attributes with invalid names and elements outside the SVG namespace', () => {
    const { text, report } = sanitizeSvg(`<svg ${NS} data-x="1" "bad"="x"><rect/><div>html</div></svg><p>after</p>`)
    expect(text).toContain('data-x="1"')
    expect(text).not.toContain('"bad"')
    expect(text).not.toContain('div')
    expect(text).not.toContain('after')
    expect(report.removedAttributes).toBeGreaterThanOrEqual(1)
  })

  it('refuses text without an svg element', () => {
    expect(() => sanitizeSvg('<p>no drawing</p>')).toThrow(RenderError)
    expect(() => sanitizeSvg('<p>no drawing</p>')).toThrow(/no <svg> element/u)
  })
})

describe('sanitizeHtml', () => {
  it('keeps layout, text, tables, and inline SVG inside a complete document', () => {
    const { text, report } = sanitizeHtml('<style>body{margin:0}</style><div class="a"><h1>Title</h1><table><tr><td>1</td></tr></table><svg viewBox="0 0 1 1"><circle r="1"/></svg></div>')
    expect(text).toContain('<!doctype html><html><head><meta charset="utf-8"></head><body>')
    expect(text).toContain('<style>body{margin:0}</style>')
    expect(text).toContain('<h1>Title</h1>')
    expect(text).toContain('<circle r="1"></circle>')
    expect(report).toEqual({ removedElements: 0, removedAttributes: 0 })
  })

  it('removes scripts, frames, plugins, document-level fetches, and handlers', () => {
    const { text, report } = sanitizeHtml(
      '<script>alert(1)</script><iframe src="//evil"></iframe><object data="x"></object><embed src="x"><link rel="stylesheet" href="//evil/x.css"><meta http-equiv="refresh" content="0;url=//evil"><base href="//evil/">'
      + '<img src="x" onerror="alert(2)"><a href="javascript:alert(3)" target="_blank">x</a><form action="//evil"><input value="in-form"></form><input formaction="//evil" value="v"><button onclick="alert(4)">b</button>',
    )
    for (const forbidden of ['script', 'iframe', 'object', 'embed', '<link', '<meta http', '<base', 'onerror', 'javascript', 'alert', 'action=', 'onclick', 'target=', 'src=']) expect(text).not.toContain(forbidden)
    expect(text).toContain('<img>')
    expect(text).toContain('value="v"')
    expect(report.removedElements).toBeGreaterThanOrEqual(8)
    expect(report.removedAttributes).toBeGreaterThanOrEqual(5)
  })

  it('allows plain links and images but not other schemes', () => {
    const { text } = sanitizeHtml('<a href="https://example.org/a">a</a><a href="mailto:x@example.org">m</a><a href="ftp://x">f</a><a href="#top">t</a><img src="https://example.org/i.png"><img src="data:image/png;base64,iVBORw0KGgo="><img src="file:///etc/passwd"><img src="data:text/html,x">')
    expect(text).toContain('href="https://example.org/a"')
    expect(text).toContain('href="mailto:x@example.org"')
    expect(text).toContain('href="#top"')
    expect(text).not.toContain('ftp:')
    expect(text).toContain('src="https://example.org/i.png"')
    expect(text).toContain('src="data:image/png;base64,iVBORw0KGgo="')
    expect(text).not.toContain('file:')
    expect(text).not.toContain('text/html')
  })

  it('drops nested script inside allowed containers and svg-namespace foreign content', () => {
    const { text } = sanitizeHtml('<div><p>a<script>b</script></p><svg><script>c</script><foreignObject><div>d</div></foreignObject></svg><math><mi>e</mi></math></div>')
    expect(text).not.toContain('script')
    expect(text).not.toContain('foreignObject')
    expect(text).not.toContain('math')
  })

  it('drops URL attributes that are neither links nor images, and comments inside content', () => {
    const { text } = sanitizeHtml('<p><!-- note -->a<img poster="https://example.org/p.png" src="https://example.org/i.png"></p>')
    expect(text).not.toContain('poster')
    expect(text).not.toContain('note')
    expect(text).toContain('src="https://example.org/i.png"')
  })
})

describe('sanitizeSvg namespaced attributes', () => {
  it('keeps a same-document xlink reference and drops comments between elements', () => {
    const { text } = sanitizeSvg('<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><!-- c --><defs><rect id="a" width="1" height="1"/></defs><use xlink:href="#a"/></svg>')
    expect(text).toContain('xlink:href="#a"')
    expect(text).not.toContain('<!--')
  })
})
