// @vitest-environment jsdom
/** External pull request markup rendered in the review page. */
import { afterEach, expect, it } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { OutsideMarkdown } from '../src/client/shared.tsx'
import { t } from './fixtures.client.ts'

afterEach(cleanup)

it('keeps Markdown around independent native disclosures and formats Dependabot release notes', () => {
  const { container } = render(<OutsideMarkdown t={t} text={`Bumps **library**.
<details><summary>Release notes</summary>
<p><em>Sourced from <a href="https://github.com/example/library/releases">releases</a></em></p>
<blockquote><h2>1.2.3</h2><h3>Patch Changes</h3><ul>
<li><p><a href="https://github.com/example/library/pull/260">#260</a> <code>54aebea</code> - fix<br>second line</p></li>
<li><p>Another change</p></li></ul></blockquote></details>
<details><summary>Changelog</summary>

## History

- **Improvement**

</details>
<details><summary>Commits</summary><ol><li>First</li><li>Second</li></ol></details>

[Compare](https://github.com/example/library/compare)`} />)
  const titles = [...container.querySelectorAll('summary')]
  expect(titles.map(item => item.textContent)).toEqual(['Release notes', 'Changelog', 'Commits'])
  expect(container.querySelector('details[open]')).toBeNull()
  fireEvent.click(screen.getByText('Release notes'))
  expect(container.querySelectorAll('details[open]')).toHaveLength(1)
  expect(container.querySelector('em a')?.textContent).toBe('releases')
  expect(container.querySelector('blockquote h2')?.textContent).toBe('1.2.3')
  expect(container.querySelector('blockquote h3')?.textContent).toBe('Patch Changes')
  expect(container.querySelectorAll('blockquote ul li')).toHaveLength(2)
  expect(container.querySelector('li a')?.getAttribute('href')).toBe('https://github.com/example/library/pull/260')
  expect(container.querySelector('li code')?.textContent).toBe('54aebea')
  expect(container.querySelector('li br')).toBeTruthy()
  expect(container.querySelector('details li strong')?.textContent).toBe('Improvement')
  expect(container.querySelectorAll('ol li')).toHaveLength(2)
  expect(screen.getByText('library').tagName).toBe('STRONG')
  expect(screen.getByText('Compare').closest('a')).toBeTruthy()
})

it('discards active HTML and limits external links to HTTP(S) without user information', () => {
  const { container } = render(<OutsideMarkdown t={t} text={`<details open onclick="bad()"><summary>Notes</summary>
<script>bad()</script><iframe src="https://example.test"></iframe><img src="https://example.test/image">
<svg onload="bad()"></svg><style>bad()</style><a href="javascript:bad()">blocked</a>
<a href="data:text/html,bad">data</a> [local](file:///tmp/foo) [credentials](https://secret@example.test/)
<a href="https://example.test/path?a=1&amp;b=2" target="_self">safe</a></details>`} />)
  expect(container.querySelector('details[open]')).toBeTruthy()
  expect(container.querySelector('script,iframe,img,style,[onclick],[onload]')).toBeNull()
  expect(container.textContent).not.toContain('bad()')
  expect([...container.querySelectorAll('a')].map(a => a.href)).toEqual(['https://example.test/path?a=1&b=2'])
})

it('leaves HTML examples in Markdown code untouched and supports nested details', () => {
  const { container } = render(<OutsideMarkdown t={t} text={[
    'Use `<details>` here.', '~~~', '<details><summary>literal</summary></details>', '~~~',
    '<details><summary>A</summary><details><summary>B</summary>**body**</details></details>',
  ].join('\n')} />)
  expect(container.querySelectorAll('details')).toHaveLength(2)
  expect(container.querySelector('code')?.textContent).toBe('<details>')
  expect(container.querySelector('details details strong')?.textContent).toBe('body')
})

it('preserves autolinks in a wrapper and resets image consent when the source changes', () => {
  const body = (host: string) => <OutsideMarkdown t={t}
    text={`<div><details open><summary>Updates</summary><https://example.org/docs>

![diagram](https://${host}/image)</details></div>`} />
  const view = render(body('one.test'))
  expect(view.container.querySelector('details a')?.getAttribute('href')).toBe('https://example.org/docs')
  fireEvent.click(screen.getByRole('button', { name: 'Load image from one.test' }))
  expect(view.container.querySelector('img')).toBeTruthy()
  view.rerender(body('two.test'))
  expect(view.container.querySelector('img')).toBeNull()
})

const escapedNotes = String.raw`\<details> \<summary>Release notes\</summary> \<p>\<em>Sourced from \<a href="https\://github.com/publint/publint/releases">publint's releases\</a>.\</em>\</p> \<blockquote> \<h2>publint@0.3.25\</h2> \<h3>Patch Changes\</h3> \<ul> \<li> \<p>\<a href="https\://redirect.github.com/publint/publint/pull/260">#260\</a> \<a href="https\://github.com/publint/publint/commit/54aebea9b7817af07abfce8a4dc3efa5601d6a16">\<code>54aebea\</code>\</a> - Fix \<code>FILE_INVALID_JSX_EXTENSION\</code> not detecting the \<code>.ctsx\</code> extension\</p> \</li> \</ul> \</blockquote> \</details>`

it.each([
  ['backslash', escapedNotes],
  ['entity', escapedNotes.replaceAll('\\<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')],
] as const)('renders %s escaped release sections with links and code', (_, notes) => {
  const { container } = render(<OutsideMarkdown t={t} text={`**Intro**\n\n${notes}\n\n**End**`} />)
  fireEvent.click(screen.getByText('Release notes'))
  expect(container.querySelector('details[open] h2')?.textContent).toBe('publint@0.3.25')
  expect(container.querySelector('blockquote h3')?.textContent).toBe('Patch Changes')
  expect(container.querySelector('em a')?.getAttribute('href')).toBe('https://github.com/publint/publint/releases')
  expect(screen.getByText('#260').closest('a')?.href).toBe('https://redirect.github.com/publint/publint/pull/260')
  expect(screen.getByText('54aebea').closest('a')?.href).toContain('/commit/54aebea')
  expect([...container.querySelectorAll('li code')].map(node => node.textContent)).toEqual(['54aebea', 'FILE_INVALID_JSX_EXTENSION', '.ctsx'])
  expect(container.querySelectorAll('strong')).toHaveLength(2)
})

it('keeps examples, unpaired tags and generic parameters literal next to actual disclosures', () => {
  const { container } = render(<OutsideMarkdown t={t} text={[
    'Type Result<T> and Array<Item> when a < b and c > d. Map<B>.',
    'Literal \\<details> only. &lt;p&gt;Example&lt;/p&gt;',
    '`' + escapedNotes + '`', '~~~', escapedNotes, '~~~',
    escapedNotes,
  ].join('\n\n')} />)
  expect(container.querySelectorAll('details')).toHaveLength(1)
  expect(container.textContent).toContain('Result<T> and Array<Item> when a < b and c > d. Map<B>.')
  expect(container.textContent).toContain('Literal <details> only. <p>Example</p>')
  expect(container.querySelector('code')?.textContent).toBe(escapedNotes)
})

it('renders review priority badges locally without changing code examples or authorizing other images', () => {
  const p1 = '![P1 Badge](https://img.shields.io/badge/P1-orange?style=flat)'
  const p2 = '![P2 Badge](https://img.shields.io/badge/P2-yellow?style=flat)'
  const { container } = render(<OutsideMarkdown t={t} text={`**${p1} Fix this**\n\n${p2} Review\n\n\`${p1}\``} />)
  expect([...container.querySelectorAll('code')].map(node => node.textContent)).toEqual(['P1', 'P2', p1])
  expect(container.querySelector('img,button')).toBeNull()
})

it('discards scripts and refuses unsafe escaped links inside recognized disclosures', () => {
  const { container } = render(<OutsideMarkdown t={t} text={String.raw`\<details>\<summary>Notes\</summary>\<script>alert()\</script>\<img src="https://unsafe.test">\<a href="javascript\:alert()">no\</a>\<a href="https\://name@unsafe.test">no\</a>\</details>`} />)
  expect(container.querySelector('details')).toBeTruthy()
  expect(container.querySelector('a,img,script')).toBeNull()
  expect(container.textContent).not.toContain('alert()')
})
