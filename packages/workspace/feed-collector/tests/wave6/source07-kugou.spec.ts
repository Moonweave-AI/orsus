import { describe, expect, it } from 'vitest'
import { kugouTop500Detail, kugouTop500Route } from '../../src/platform-batches/wave6/source07-kugou.ts'

function chart(rows: string, name = '酷狗TOP500'): string {
  return `<div id="pc_temp_title"><h3>${name}</h3><span class="rank_update">2026-11-07 更新</span></div>
    <div class="pc_temp_songlist"><ul>${rows}</ul></div>`
}

function song(index: number, id: string, title: string): string {
  return `<li data-index="${index}" data-eid="${id}" title="${title}"><span class="pc_temp_num">${index + 1}</span>
    <a class="pc_temp_songname" href="https://www.kugou.com/mixsong/${id}.html" title="${title}">${title}</a></li>`
}

describe('Kugou TOP500 native page', () => {
  it('retains the native page order, encoded song identity and chart update date', () => {
    const rows = [song(0, 'fzvimjc4', '苏艺馨Chency - 时过境迁'), song(1, 'nshns3d', '许嵩 - 天龙八部之宿敌')].join('')
    const parse = kugouTop500Route.parse
    if (!parse) throw new Error('Missing native ranking parser')
    expect(parse(chart(rows))).toEqual([
      { id: 'fzvimjc4', title: '苏艺馨Chency - 时过境迁', url: 'https://www.kugou.com/mixsong/fzvimjc4.html', summary: '酷狗TOP500 · #1 · 2026-11-07 更新' },
      { id: 'nshns3d', title: '许嵩 - 天龙八部之宿敌', url: 'https://www.kugou.com/mixsong/nshns3d.html', summary: '酷狗TOP500 · #2 · 2026-11-07 更新' },
    ])
    expect(parse(chart(Array.from({ length: 35 }, (_, index) => song(index, `song${index}`, `歌手 &amp; 歌曲${index}`)).join('')))).toHaveLength(35)
  })

  it('rejects the retired mobile response, other lists and empty charts', () => {
    const parse = kugouTop500Route.parse
    if (!parse) throw new Error('Missing native ranking parser')
    expect(() => parse('{"__Tpl":"outsidetpl.html"}')).toThrow('did not return the TOP500 chart')
    expect(() => parse(chart(song(0, 'firstsong', '歌曲'), '推荐歌单'))).toThrow('did not return the TOP500 chart')
    expect(() => parse(chart(''))).toThrow('no ranked songs')
  })

  it('rejects conflicting identities, missing chart dates and invalid rank order', () => {
    const parse = kugouTop500Route.parse
    if (!parse) throw new Error('Missing native ranking parser')
    const row = song(0, 'firstsong', '歌曲')
    expect(() => parse(chart(row.replace('data-eid="firstsong"', 'data-eid="other"')))).toThrow('invalid ranked song')
    expect(() => parse(chart(row.replace('www.kugou.com/mixsong', 'evil.invalid/mixsong')))).toThrow('invalid ranked song')
    expect(() => parse(chart(row).replace('2026-11-07 更新', ''))).toThrow('did not return the TOP500 chart')
    expect(() => parse(chart(song(1, 'firstsong', '歌曲')))).toThrow('invalid ranked song')
    expect(() => parse(chart(row + song(1, 'firstsong', '重复歌曲')))).toThrow('invalid ranked song')
  })

  it('reads native metadata only for the same encoded song, with summary coverage', () => {
    const item = { id: 'fzvimjc4', title: '苏艺馨Chency - 时过境迁', url: 'https://www.kugou.com/mixsong/fzvimjc4.html' }
    const row = { mixsongid: 967249675, encode_album_audio_id: 'fzvimjc4', song_name: '时过境迁', author_name: '苏艺馨Chency', timelength: 236000 }
    const page = (entry: object) => `<script>var dataFromSmarty = ${JSON.stringify([entry])}, // native track data\n</script>
      <p class="albumName fl"><a>时过境迁</a></p>`
    expect(kugouTop500Detail.coverage).toBe('summary')
    expect(kugouTop500Detail.resolve(item, 'F4')?.href).toBe(item.url)
    expect(kugouTop500Detail.resolve({ ...item, id: 'other' }, 'F4')).toBeUndefined()
    expect(kugouTop500Detail.parse(page(row), item)).toEqual({ format: 'text', text: '时过境迁\n歌手：苏艺馨Chency\n专辑：时过境迁\n时长：236 秒' })
    expect(kugouTop500Detail.parse(page({ ...row, encode_album_audio_id: 'other' }), item)).toBeUndefined()
    expect(kugouTop500Detail.parse('<html>Verification required</html>', item)).toBeUndefined()
  })
})
