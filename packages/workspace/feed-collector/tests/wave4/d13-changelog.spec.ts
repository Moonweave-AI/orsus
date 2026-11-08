import { expect, it } from 'vitest'
import { wave4D13DetailRoutes, wave4D13SearchRoutes } from '../../src/platform-batches/wave4/d13.ts'

const source = '官方产品Changelog'
const search = wave4D13SearchRoutes.find(route => route.sourceName === source)!
const detail = wave4D13DetailRoutes.find(route => route.sourceName === source)!
const github = 'https://github.blog/changelog/2026-10-28-github-actions-updates'
const code = 'https://code.visualstudio.com/updates/v1_145'
const tag = 'v27.0.0-alpha.0.0.0'
const node = `https://github.com/nodejs/node/releases/tag/${tag}`

it('uses GitHub Changelog keyword search with the same entry identity as RSS', () => {
  const url = search.resolve('Actions & checks')
  expect(url.origin).toBe('https://github.blog')
  expect(url.pathname).toBe('/wp-json/wp/v2/search')
  expect(url.searchParams.get('search')).toBe('Actions & checks')
  expect(url.searchParams.get('subtype')).toBe('changelog')
  const row = { url: github, type: 'post', subtype: 'changelog', title: 'Actions &amp; checks' }
  expect(search.parse(JSON.stringify([
    row, { ...row, url: `${github}/` }, { ...row, subtype: 'post' }, { ...row, url: 'https://example.org/changelog/fake' },
  ]))).toEqual([{ id: github, url: github, title: 'Actions & checks' }])
  expect(search.parse('[]')).toEqual([])
  expect(() => search.parse(JSON.stringify([{ ...row, subtype: 'post' }]))).toThrow('Invalid GitHub Changelog search')
})

it('reads the published WordPress entry only when its dated permalink matches', () => {
  const item = { id: github, url: github, title: 'Actions' }
  const url = detail.resolve(item, 'F5')!
  expect(url.pathname).toBe('/wp-json/wp/v2/changelogs')
  expect(url.searchParams.get('slug')).toBe('github-actions-updates')
  expect(detail.resolve({ ...item, id: github.replace('10-28', '10-27') }, 'F5')).toBeUndefined()
  const row = { link: github, status: 'publish', content: { rendered: '<p>Changes</p>', protected: false } }
  expect(detail.parse(JSON.stringify([row]), item)).toEqual({ format: 'html', text: '<p>Changes</p>' })
  expect(detail.parse(JSON.stringify([{ ...row, link: github.replace('10-28', '10-27') }]), item)).toBeUndefined()
  expect(detail.parse(JSON.stringify([{ ...row, content: { ...row.content, protected: true } }]), item)).toBeUndefined()
})

it('reads only the release notes on a matching VS Code update page', () => {
  const item = { id: code, url: code, title: 'Visual Studio Code 1.145' }
  expect(detail.resolve(item, 'F5')?.href).toBe(code)
  const page = (url: string) => `<meta property="og:url" content="${url}"><nav>Other release</nav><main class="docs-main-content body"><h1>Changes</h1></main>`
  expect(detail.parse(page(code), item)).toEqual({ format: 'html', text: '<h1>Changes</h1>' })
  expect(detail.parse(page(code.replace('145', '144')), item)).toBeUndefined()
})

it('reads a matching Node.js release tag and rejects an unrelated repository', () => {
  const item = { id: `tag:github.com,2008:Repository/27193779/${tag}`, url: node, title: 'Node.js release' }
  expect(detail.resolve(item, 'F5')?.href).toBe(`https://api.github.com/repos/nodejs/node/releases/tags/${tag}`)
  expect(detail.resolve({ ...item, url: node.replace('nodejs/node', 'other/node') }, 'F5')).toBeUndefined()
  const row = { draft: false, html_url: node, tag_name: tag, body: '## Changes' }
  expect(detail.parse(JSON.stringify(row), item)).toEqual({ format: 'text', text: '## Changes' })
  expect(detail.parse(JSON.stringify({ ...row, draft: true }), item)).toBeUndefined()
  expect(detail.parse(JSON.stringify({ ...row, tag_name: 'v27.1.0' }), item)).toBeUndefined()
})
