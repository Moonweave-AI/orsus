import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave1/a12.ts'

function parse(sourceName: string, flow: string): (body: string) => readonly unknown[] {
  const parseRoute = publicRoutes.find(route => route.sourceName === sourceName && route.flow === flow)?.parse
  if (!parseRoute) throw new Error(`Missing parser ${sourceName}/${flow}`)
  return parseRoute
}

describe('wave 1 a12 public feeds', () => {
  it('parses CISA exploited CVEs and drops malformed rows', () => {
    const read = parse('安全通告CVE', 'F4')
    expect(read(JSON.stringify({ vulnerabilities: [
      { cveID: 'CVE-2024-27834', vulnerabilityName: 'Apple auth', dateAdded: '2026-11-04', shortDescription: 'Auth bypass' },
      { cveID: 'not-a-cve', vulnerabilityName: 'Skip' },
      { vulnerabilityName: 'Missing id' },
    ] }))).toEqual([{
      id: 'CVE-2024-27834', title: 'Apple auth', url: 'https://nvd.nist.gov/vuln/detail/CVE-2024-27834',
      publishedAt: '2026-11-04', summary: 'Auth bypass',
    }])
    expect(() => read('[]')).toThrow('Invalid CISA exploited vulnerabilities')
    expect(() => read('{')).toThrow('Invalid CISA exploited vulnerabilities')
  })

  it('parses recent Red Hat CVEs and drops rows without a CVE id', () => {
    const read = parse('安全通告CVE', 'F5')
    expect(read(JSON.stringify([
      { CVE: 'CVE-2026-119776', bugzilla_description: 'Missing OSPFv3 validation', public_date: '2026-11-04T14:15:32Z' },
      { bugzilla_description: 'No identifier' },
    ]))).toEqual([{
      id: 'CVE-2026-119776', title: 'Missing OSPFv3 validation', url: 'https://nvd.nist.gov/vuln/detail/CVE-2026-119776',
      publishedAt: '2026-11-04T14:15:32Z',
    }])
    expect(() => read('{}')).toThrow('Invalid Red Hat CVE feed')
  })

  it('parses Steam top sellers from app ids embedded in artwork URLs', () => {
    const read = parse('SteamDB', 'F4')
    expect(read(JSON.stringify({ items: [
      { name: 'Example', logo: 'https://shared.example/steam/apps/730/capsule.jpg' },
      { name: 'No app', logo: 'https://shared.example/steam/header.jpg' },
    ] }))).toEqual([{ id: '730', title: 'Example', url: 'https://store.steampowered.com/app/730' }])
    expect(() => read('{"desc":""}')).toThrow('Invalid Steam top sellers')
  })

  it('parses OpenXLab dataset pages and rejects an error code', () => {
    const read = parse('OpenXLab', 'F5')
    expect(read(JSON.stringify({ code: 0, data: { list: [
      { id: 12, name: 'OpenDataLab/Example', displayName: 'Example', createdAt: 1_700_000_000_000 },
      { id: 13, name: 'not a path' },
    ] } }))).toEqual([{
      id: '12', title: 'Example', url: 'https://openxlab.org.cn/datasets/OpenDataLab/Example',
      publishedAt: '2023-11-14T22:13:20.000Z',
    }])
    expect(() => read(JSON.stringify({ code: -1, data: { list: [] } }))).toThrow('Invalid OpenXLab datasets')
  })

  it('parses Misskey notes and drops posts without text', () => {
    const read = parse('Misskey', 'F1')
    expect(read(JSON.stringify([
      { id: 'abc123', text: ' hello ', createdAt: '2026-11-05T08:35:24.486Z' },
      { id: 'def456', text: null, cw: null },
    ]))).toEqual([{ id: 'abc123', title: 'hello', url: 'https://misskey.io/notes/abc123', publishedAt: '2026-11-05T08:35:24.486Z' }])
    expect(() => read('{}')).toThrow('Invalid Misskey notes')
  })

  it('parses GitCode project lists and commit lists', () => {
    const read = parse('GitCode', 'F4')
    expect(read(JSON.stringify({ content: [
      { id: 7, name: 'craft-anything', web_url: 'https://gitcode.com/gh_mirrors/cr/craft-anything', updated_at: '2026-11-01T15:26:36.268+00:00', description: 'Engine' },
      { id: 8, name: 'missing-url' },
    ] }))).toEqual([{
      id: '7', title: 'craft-anything', url: 'https://gitcode.com/gh_mirrors/cr/craft-anything',
      publishedAt: '2026-11-01T15:26:36.268+00:00', summary: 'Engine',
    }])
    expect(read(JSON.stringify({ content: [
      { id: 'abcd1234', title: 'Fix parser', authored_date: '2024-11-29T10:05:21.000Z' },
      { id: 'not-a-sha', title: 'Skip' },
    ] }))).toEqual([{ id: 'abcd1234', title: 'Fix parser', publishedAt: '2024-11-29T10:05:21.000Z' }])
    expect(() => read('{"page_num":1}')).toThrow('Invalid GitCode feed')
  })

  it('resolves selected public ids and rejects other flows', () => {
    const telegram = inputSources.get('Telegram公开频道')!
    const gitcode = inputSources.get('GitCode')!
    const misskey = inputSources.get('Misskey')!
    const pinterest = inputSources.get('Pinterest')!
    expect(telegram.resolve('telegram', 'F5')?.href).toBe('https://t.me/s/telegram')
    expect(telegram.resolve('ab', 'F5')).toBeUndefined()
    expect(telegram.resolve('telegram', 'F1')).toBeUndefined()
    expect(telegram.parse?.('<div class="tgme_widget_message" data-post="telegram/441"><div class="tgme_widget_message_text">Hello &amp; world</div><time datetime="2026-05-14T16:08:31+00:00"></time></div>data-post="nope"')).toEqual([{
      id: 'telegram/441', title: 'Hello & world', url: 'https://t.me/telegram/441', publishedAt: '2026-05-14T16:08:31+00:00',
    }])
    expect(() => telegram.parse?.('<html></html>')).toThrow('Invalid Telegram channel preview')
    expect(gitcode.resolve('AtomGit', 'F2')?.href).toBe('https://gitcode.com/api/v1/profile/AtomGit/created_projects?page=1&per_page=20')
    expect(gitcode.resolve('f5e265d607cb720058fc166e', 'F3')?.href).toBe('https://gitcode.com/api/v2/topics/f5e265d607cb720058fc166e/projects?page=1&per_page=20')
    expect(gitcode.resolve('gh_mirrors/ta/tachyon', 'F5')?.href).toBe('https://gitcode.com/api/v2/projects/gh_mirrors%2Fta%2Ftachyon/repository/commits?per_page=20')
    expect(gitcode.resolve('../secret', 'F5')).toBeUndefined()
    expect(gitcode.resolve('AtomGit', 'F4')).toBeUndefined()
    expect(misskey.resolve('syuilo', 'F5')?.href).toBe('https://misskey.io/@syuilo.rss')
    expect(misskey.resolve('bad name', 'F5')).toBeUndefined()
    expect(pinterest.resolve('pinterest', 'F5')?.href).toBe('https://www.pinterest.com/pinterest/feed.rss')
    expect(pinterest.resolve('ab', 'F5')).toBeUndefined()
  })
})
