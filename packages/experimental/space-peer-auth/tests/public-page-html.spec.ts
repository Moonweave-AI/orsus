/** The published page body: what a visitor reads, and which internal addresses and markup never reach it. */
import { readFile } from 'node:fs/promises'
import { expect, it } from 'vitest'
import { blocksHtml } from '../src/public-page-html.ts'

const words = { reference: '(internal)', database: '(database)' }
const html = (text: string): string => blocksHtml(text, words)
const SECRET = '3f2b9c1e-0000-4000-8000-1234567890ab'

/** The block kinds the Docs editor stores as `:::kind {json}`, read from its source: Host tests do not compile Client modules. */
async function editorBlockKinds(): Promise<string[]> {
  const source = await readFile(new URL('../../client-ui-docs/src/client/markdown.ts', import.meta.url), 'utf8')
  const list = /DIRECTIVE_BLOCK_TYPES = \[([^\]]+)\]/.exec(source)?.[1] ?? ''
  return [...list.matchAll(/'([a-z0-9_]+)'/g)].flatMap(match => match[1] ?? [])
}

it('writes the lines of the editor as separate blocks', () => {
  expect(html('# One\n#### Four\nfirst\nsecond\n---\n\u200B\n- a\n- [x] done\n- [ ] open\n1. n\n2. m\nend')).toBe([
    '<h2>One</h2>', '<h5>Four</h5>', '<p>first</p>', '<p>second</p>', '<hr>',
    '<ul>', '<li>a</li>', '<li>☑ done</li>', '<li>☐ open</li>', '</ul>',
    '<ol>', '<li value="1">n</li>', '<li value="2">m</li>', '</ol>', '<p>end</p>',
  ].join('\n'))
  expect(html('- last')).toBe('<ul>\n<li>last</li>\n</ul>')
  expect(html('```ts\n# <b>\n```\nafter')).toBe('<pre># &lt;b&gt;</pre>\n<p>after</p>')
  expect(html('$$\na < b\n$$')).toBe('<pre>a &lt; b</pre>')
})

it('writes tables with and without a header row and keeps an escaped bar inside its cell', () => {
  expect(html('| A | B |\n| --- | --- |\n| 1\\|2 | - |')).toBe('<table><tr><th>A</th><th>B</th></tr><tr><td>1|2</td><td>-</td></tr></table>')
  expect(html('<!-- table-no-header -->\n| A |\n| --- |')).toBe('<table><tr><td>A</td></tr></table>')
})

it('writes quotes, callouts, and toggles without naming the agent of a callout', () => {
  expect(html('> said')).toBe('<blockquote>said</blockquote>')
  expect(html(`> [!note@${SECRET}|💡] one<br/>two`)).toBe('<blockquote>💡 one<br>two</blockquote>')
  expect(html('> [!info|bulb] text')).toBe('<blockquote>text</blockquote>')
  expect(html('> [!toggle] only')).toBe('<p>only</p>')
  expect(html('<details><summary>only</summary></details>')).toBe('<p>only</p>')
  expect(html('<details open>\n<summary>**S**</summary>\n- a\n</details>\nafter'))
    .toBe('<details open><summary><strong>S</strong></summary><ul>\n<li>a</li>\n</ul></details>\n<p>after</p>')
  expect(html('<details>\nno summary\n</details>')).toBe('<details><summary></summary><p>no summary</p></details>')
})

it('keeps inline formats and web links, and shows other links by their label', () => {
  expect(html('**重点：**内容 ~~old~~ *it* `a*b`')).toBe('<p><strong>重点：</strong>内容 <s>old</s> <em>it</em> <code>a*b</code></p>')
  expect(html('[site](https://example.com/?a=1&b=2)'))
    .toBe('<p><a href="https://example.com/?a=1&amp;b=2" rel="nofollow noopener noreferrer">site</a></p>')
  expect(html('[](https://example.com/)')).toContain('>https://example.com/</a>')
  expect(html(`[Ada](mention:${SECRET}) [Plan](page:${SECRET}) [T](orsus://task/${SECRET}) [f](dsh-file:/Users/ada/x) [[Notes|n]] [[Other]]`))
    .toBe('<p>Ada Plan T f n Other</p>')
  expect(html(`see orsus://page/${SECRET}, done`)).toBe('<p>see (internal), done</p>')
  expect(html('[x](javascript:alert) ![pic](https://example.com/p.png)')).not.toContain('javascript')
})

it('writes markup in the text as text', () => {
  expect(html('<script>alert(1)</script>')).toBe('<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>')
  expect(html('[<img src=x>](https://example.com/"onclick=")')).not.toMatch(/<img|"onclick/)
})

it('writes the names and text of every block of the editor, and none of its ids', async () => {
  const payload = {
    pageId: SECRET, dbId: SECRET, syncId: SECRET, assetId: SECRET, targetId: SECRET, title: 'Title', name: 'Name',
    url: `/asset/${SECRET}`, caption: '', body: 'Inner **b**', text: 'Shared', tex: 'x^2', code: 'graph TD', open: false,
    tabs: [{ id: SECRET, title: 'Tab', body: '- t' }, null], cols: ['Left', 3], prompt: 'secret prompt',
  }
  const kinds = await editorBlockKinds()
  expect(kinds.length).toBeGreaterThan(20)
  const written = Object.fromEntries(kinds.map(kind => [kind, html(`:::${kind} ${JSON.stringify(payload)}`)]))
  for (const [type, value] of Object.entries(written)) {
    expect(value, type).not.toMatch(/:::|3f2b9c1e|\{|secret/)
  }
  expect(written).toMatchObject({
    subpage: '<p>Title</p>', page_link: '<p>Title</p>', image: '<p>Title</p>', math: '<pre>x^2</pre>', mermaid: '<pre>graph TD</pre>',
    inline_db: '<p><em>(database)</em></p>', linked_db: '<p><em>(database)</em></p>', synced: '<p>Shared</p>', columns: '<p>Left</p>',
    tabs: '<p><strong>Tab</strong></p><ul>\n<li>t</li>\n</ul><p><strong></strong></p>',
    toggle_h1: '<details><summary><strong>Title</strong></summary><p>Inner <strong>b</strong></p></details>',
    toc: '', breadcrumbs: '', button: '', ai_block: '',
  })
  expect(html(':::bookmark {"url":"https://example.com/","title":"Site","description":"About"}')).toContain('>Site</a><br>About</p>')
  expect(html(':::tabs {}\n:::columns {}\n:::image {broken\n:::image 3')).toBe('\n\n\n')
  expect(html(':::unknown {"a":1}')).toBe('<p>:::unknown {&quot;a&quot;:1}</p>')
})

it('reads blocks a crafted page leaves empty or malformed', () => {
  expect(html('<details>\n</details>')).toBe('')
  expect(html('<details>')).toBe('')
  expect(html(':::math')).toBe('<pre></pre>')
  expect(html(':::tabs {"tabs":["loose"]}')).toBe('<p><strong></strong></p>')
})

it('stops nesting at a fixed depth and reads a crafted page in linear time', () => {
  let nested = 'x'
  for (let level = 0; level < 9; level += 1) nested = `:::synced ${JSON.stringify({ text: nested })}`
  expect(html(nested)).toContain('<p>:::synced')
  const started = performance.now()
  for (const piece of ['[', '[[a|', '`', '**a', '|', '-', '[](x', '<details>\n']) html(piece.repeat(Math.floor(200_000 / piece.length)))
  expect(performance.now() - started).toBeLessThan(10_000)
})

it('keeps indented list items as lists under the item above', () => {
  expect(html('- a\n  - b\n    1. c\n- d\nend')).toBe([
    '<ul>', '<li>a', '<ul>', '<li>b', '<ol>', '<li value="1">c</li>', '</ol></li>', '</ul></li>', '<li>d</li>', '</ul>', '<p>end</p>',
  ].join('\n'))
})

it('keeps a toggle inside a toggle closed by its own end', () => {
  const page = html('<details>\n<summary>Outer</summary>\n<details>\n<summary>Inner</summary>\ndeep\n</details>\nstill outer\n</details>\nafter')
  expect(page.match(/<details/g)).toHaveLength(2)
  expect(page.indexOf('still outer')).toBeLessThan(page.lastIndexOf('</details>'))
  expect(page.indexOf('after')).toBeGreaterThan(page.lastIndexOf('</details>'))
})
