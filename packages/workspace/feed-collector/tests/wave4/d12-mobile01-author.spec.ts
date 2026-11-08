import { expect, it } from 'vitest'
import { wave4D12Inputs } from '../../src/platform-batches/wave4/d12.ts'

const profile = 'https://www.mobile01.com/userinfo.php?id=6922'
const adapter = wave4D12Inputs.get('Mobile01')!
const published = '<a href="/userinfo.php?id=6922">發佈文章</a>'
const main = '<a href="topicdetail.php?f=629&amp;t=5293996">Published topic</a>'

function page(body: string, id = '6922') {
  return new Response(`<title>歐帝斯的會員資訊 - Mobile01</title><h1>歐帝斯</h1>
    <ul><li>會員編號：<span>${id}</span></li></ul><div>${published}<a href="replylist.php?id=6922">回覆文章</a></div>
    <div>${body}</div><h2>文章分佈</h2><div><a href="topicdetail.php?f=629&amp;t=949">Other member</a></div>`)
}

it('reads original titles from the selected Mobile01 member’s published-article tab', async () => {
  const url = adapter.resolve('6922', 'F5')!
  expect(url.href).toBe(profile)
  expect(adapter.resolve(profile, 'F5')?.href).toBe(profile)
  expect(adapter.resolve('https://www.mobile01.com/replylist.php?id=6922', 'F5')).toBeUndefined()
  expect(adapter.resolve('6922', 'F3')?.pathname).toBe('/rss/topiclist6922.xml')
  await expect(adapter.readFixed!(url, async (target) => {
    expect(typeof target === 'string' ? target : target instanceof URL ? target.href : target.url).toBe(profile)
    return page(`<a href="topicdetail.php?f=629&amp;t=5293996"><img alt="Published topic"></a>${main}
      <a href="topicdetail.php?f=629&amp;t=5293996&amp;p=2">2</a><a href="topicdetail.php?f=629&amp;t=5293996">更多</a>
      <a href="https://elsewhere.test/topicdetail.php?f=629&amp;t=1">External</a>`)
  })).resolves.toEqual([{ id: '5293996', title: 'Published topic', url: 'https://www.mobile01.com/topicdetail.php?f=629&t=5293996' }])
})

it('distinguishes a real empty profile from another member, missing data and provider denial', async () => {
  const url = adapter.resolve('6922', 'F5')!
  const read = adapter.readFixed!
  await expect(read(url, async () => page('<p>歐帝斯 近期沒有發佈文章</p><h2>人氣作者</h2>'))).resolves.toEqual([])
  await expect(read(url, async () => page(main, '629'))).rejects.toThrow('different or unavailable member')
  await expect(read(url, async () => page('<p>Service unavailable</p>'))).rejects.toThrow('Invalid Mobile01 published-article list')
  await expect(read(url, async () => new Response('Access Denied', { status: 403 }))).rejects.toThrow('HTTP 403')
})
