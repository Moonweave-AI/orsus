/** Native RubyGems package downloads, search, and detail identity. */
import { expect, it } from 'vitest'
import { rubyGemsNativeDetail, rubyGemsNativeSearch, rubyGemsRanking } from '../../src/platform-batches/wave4/d10-rubygems.ts'

function chart(first = '1,234', second = '999', path = '/gems/bundler', title = 'All Time Most Downloaded') {
  const row = (name: string, href: string, downloads: string) => `<div>
    <h3><a href="${href}">${name}</a></h3>
    <div><div data-testid="stats-graph-gem-meter"><span>${downloads}</span></div></div>
  </div>`
  return `<article><h3>${title}</h3><div>${row('bundler', path, first)}${row('rack', '/gems/rack', second)}</div></article>`
}

it('keeps RubyGems’ all-time download chart in provider order', () => {
  expect(rubyGemsRanking.parse!(chart())).toEqual([
    { id: 'bundler', title: 'bundler', url: 'https://rubygems.org/gems/bundler', summary: '#1 · RubyGems · 1,234 all-time downloads' },
    { id: 'rack', title: 'rack', url: 'https://rubygems.org/gems/rack', summary: '#2 · RubyGems · 999 all-time downloads' },
  ])
  for (const body of [chart('999', '1,234'), chart('999', '1', '/gems/other'), chart('999', '1', undefined, 'Recently updated')]) {
    expect(() => rubyGemsRanking.parse!(body)).toThrow('Invalid RubyGems all-time downloads chart')
  }
})

it('searches RubyGems packages and reads only an exact package description', () => {
  const project_uri = 'https://rubygems.org/gems/rack'
  const rack = { name: 'rack', project_uri, info: 'HTTP interfaces.' }
  expect(rubyGemsNativeSearch.resolve('rack & middleware').searchParams.get('query')).toBe('rack & middleware')
  const hits = rubyGemsNativeSearch.parse(JSON.stringify([rack, { ...rack, name: 'wrong' }]))
  expect(hits).toEqual([{ id: 'rack', title: 'rack', url: project_uri, summary: rack.info }])
  const item = hits[0]!
  expect(rubyGemsNativeDetail.resolve(item, 'F4')?.pathname).toBe('/api/v1/gems/rack.json')
  expect(rubyGemsNativeDetail.resolve({ ...item, url: 'https://example.org/gems/rack' }, 'F4')).toBeUndefined()
  expect(rubyGemsNativeDetail.parse(JSON.stringify(rack), item)).toEqual({ text: rack.info, format: 'text' })
  expect(rubyGemsNativeDetail.parse(JSON.stringify({ ...rack, name: 'other' }), item)).toBeUndefined()
})
