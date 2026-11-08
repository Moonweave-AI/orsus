import { describe, expect, it } from 'vitest'
import { inputSources, publicRoutes } from '../../src/platform-batches/wave3/c10.ts'

function row(rank: number, id: string, slug: string, title: string, score = '9.10'): string {
  return `<tr class="ranking-list">
    <td class="rank ac"><span class="lightLink top-anime-rank-text rank1">${rank}</span></td>
    <td><h3 class="fl-l fs14 fw-b anime_ranking_h3"><a href="https://myanimelist.net/anime/${id}/${slug}" class="hoverinfo_trigger">${title}</a></h3></td>
    <td class="score"><span class="text on score-label score-9">${score}</span></td>
  </tr>`
}

function page(rows: string, title = 'Top Anime - MyAnimeList.net'): string {
  return `<!DOCTYPE html><html><head><title>\n  ${title}\n</title></head><body><table class="top-ranking-table">${rows}</table></body></html>`
}

describe('c10 public parsers', () => {
  it('keeps the Top Anime score ranking and drops malformed rows', () => {
    const parse = publicRoutes.find(route => route.sourceName === 'MyAnimeList' && route.flow === 'F4')?.parse
    if (!parse) throw new Error('Missing MyAnimeList F4 parser')
    const body = page([
      row(1, '52991', 'Sousou_no_Frieren', ' Sousou no Frieren ', '9.24'),
      row(2, '5114', 'Fullmetal_Alchemist__Brotherhood', 'Fullmetal Alchemist: Brotherhood', '9.11'),
      row(3, '28977', 'Gintama°', 'Gintama&#039;', '9.05'),
      row(4, '52991', 'Sousou_no_Frieren', 'Duplicate'),
      row(5, '1', 'Bad', 'Offsite').replace('https://myanimelist.net', 'https://evil.test'),
      row(6, '2', 'Missing', '   '),
      '<tr class="ranking-list"><td>no link</td></tr>',
    ].join(''))
    expect(parse(body)).toEqual([
      { id: '52991', title: 'Sousou no Frieren', url: 'https://myanimelist.net/anime/52991/Sousou_no_Frieren', summary: 'Rank 1 · 9.24' },
      { id: '5114', title: 'Fullmetal Alchemist: Brotherhood', url: 'https://myanimelist.net/anime/5114/Fullmetal_Alchemist__Brotherhood', summary: 'Rank 2 · 9.11' },
      { id: '28977', title: "Gintama'", url: 'https://myanimelist.net/anime/28977/Gintama%C2%B0', summary: 'Rank 3 · 9.05' },
    ])
    expect(parse(page(Array.from({ length: 35 }, (_, index) => row(index + 1, String(index + 1), `Anime_${index + 1}`, `Anime ${index + 1}`)).join('')))).toHaveLength(30)
    expect(() => parse(page(row(2, '9', 'Later', 'Later'), 'Top Anime - Most Popular - MyAnimeList.net'))).toThrow('Invalid MyAnimeList top anime')
    expect(() => parse(page(row(2, '9', 'Later', 'Later')))).toThrow('Invalid MyAnimeList top anime')
    expect(() => parse(page(row(10, '10', 'Tenth', 'Tenth', '10.00')))).toThrow('Invalid MyAnimeList top anime')
    expect(parse(page(row(1, '10', 'Perfect', 'Perfect', '10.00')))).toEqual([
      { id: '10', title: 'Perfect', url: 'https://myanimelist.net/anime/10/Perfect', summary: 'Rank 1 · 10.00' },
    ])
    expect(() => parse(page(''))).toThrow('Invalid MyAnimeList top anime')
    expect(() => parse('<html></html>')).toThrow('Invalid MyAnimeList top anime')
    expect(publicRoutes.find(route => route.sourceName === 'MyAnimeList' && route.flow === 'F4')?.url).toBe('https://myanimelist.net/topanime.php')
    expect(publicRoutes.some(route => route.url.includes('rsshub.app'))).toBe(false)
  })
})

describe('MyAnimeList Top Manga', () => {
  it('selects the manga ranking and keeps manga identities separate from anime IDs', () => {
    const input = inputSources.get('MyAnimeList')
    const source = 'https://myanimelist.net/topmanga.php'
    expect(input?.resolve(source, 'F4')?.href).toBe(source)
    expect(input?.resolve('https://example.test/topmanga.php', 'F4')).toBeUndefined()
    expect(input?.resolve(source, 'F5')).toBeUndefined()
    if (!input?.parse) throw new Error('Missing MyAnimeList manga parser')
    const anime = row(1, '2', 'Berserk', 'Berserk', '9.46')
    const manga = anime.replace('/anime/', '/manga/').replace('fl-l fs14 fw-b anime_ranking_h3', 'manga_h3')
      .replace('<a href=', '<a class="hoverinfo_trigger fs14 fw-b" href=')
    expect(input.parse(page(manga, 'Top Manga - MyAnimeList.net'))).toEqual([
      { id: 'manga:2', title: 'Berserk', url: 'https://myanimelist.net/manga/2/Berserk', summary: 'Rank 1 · 9.46' },
    ])
    expect(() => input.parse?.(page(anime, 'Top Manga - MyAnimeList.net'))).toThrow('Invalid MyAnimeList top manga')
    expect(() => input.parse?.(page(manga))).toThrow('Invalid MyAnimeList top manga')
  })
})
