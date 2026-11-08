import { JSDOM } from 'jsdom'
import { expect, it } from 'vitest'
import { openCliFeedDescriptors, readOpenCliFeed, runFeedCommand } from '../../src/feed-adapters.ts'
import { feedPageFixture } from '../feed-page-fixture.ts'

const origin = 'https://www.tripadvisor.com'
const forum = origin + '/ShowForum-g298184-i861-Tokyo.html'
const topic = origin + '/ShowTopic-g298184-i861-k15602145-Selected_topic-Tokyo.html'
const page2 = topic.replace('-Selected_topic', '-o10-Selected_topic')
const wrongTopic = topic.replace('-k15602145-', '-k15602146-')
const search = origin + '/SearchForums?q=Tokyo+transportation'
const source = openCliFeedDescriptors.find(entry => entry.sourceName === 'Tripadvisor')
if (!source?.detail || !source.search) throw new Error('Missing Tripadvisor forum commands')
const detailCommand = source.detail.command
const searchCommand = source.search.command

async function usePages<T>(pages: Record<string, { html: string; url?: string }>,
  run: (page: ReturnType<typeof feedPageFixture>) => Promise<T>) {
  let dom: JSDOM | undefined
  const page = feedPageFixture({
    goto: async (destination: string) => {
      const fixture = pages[destination]
      if (!fixture) throw new Error('Unexpected navigation: ' + destination)
      dom?.window.close()
      dom = new JSDOM(fixture.html, { url: fixture.url ?? destination, runScripts: 'outside-only' })
    },
    evaluate: async (fn: string | ((arg: unknown) => unknown), arg?: unknown) =>
      dom?.window.eval(typeof fn === 'string' ? fn : `(${fn.toString()})(${JSON.stringify(arg)})`),
  })
  try {
    return await run(page)
  } finally {
    dom?.window.close()
  }
}

const forumHtml = `<form id="SHOW_FORUM_TOP_SEARCH_form" action="/SearchForums">
  <input name="geo" value="298184"><input name="ff" value="861"></form>
  <table id="SHOW_FORUMS_TABLE"><tr><td><b><a href="${topic}">Selected topic</a></b></td>
  <td class="reply">12</td><td><a href="${wrongTopic}">Last reply</a></td></tr>
  <tr><td><b><a href="${wrongTopic.replace('-i861-', '-i951-')}">Another forum</a></b></td></tr></table>`

it('collects only native topics belonging to the selected destination forum', async () => {
  const collect = (html: string) => usePages({ [forum]: { html } }, page => readOpenCliFeed(source, 'F3', page, 20, 65536, forum))
  await expect(collect(forumHtml)).resolves.toMatchObject([{ id: '15602145', title: 'Selected topic', url: topic, summary: '12 replies' }])
  await expect(collect(forumHtml.replace('value="861"', 'value="951"'))).rejects.toThrow('another destination forum')
})

it('runs native forum search for the requested query and keeps topic results separate from reply links', async () => {
  const html = `<form action="/SearchForums"><input name="q" value="Tokyo transportation"></form>
    <table class="forumsearchresults"><tr class="topicrow"><td><a href="${topic}">Selected topic</a></td>
    <td><a href="${wrongTopic}">A reply link</a></td></tr></table>`
  const collect = (body: string) => usePages({ [search]: { html: body } },
    page => runFeedCommand(source, searchCommand, page, 20, 65536, 'Tokyo transportation'))
  await expect(collect(html)).resolves.toMatchObject([{ id: '15602145', url: topic }])
  await expect(collect(html.replace('value="Tokyo transportation"', 'value="Osaka transportation"'))).rejects.toThrow('another forum search')
})

const post = (id: string, text: string, topicId = '15602145') => `<div class="post"><div class="username"><a>Member</a></div>
  <div class="postcontent"><div class="postBody"><i id="pst_adm_${id}"></i><i id="top_adm_${topicId}"></i>${text}</div></div></div>`
const thread = (posts: string, next?: string) => `<main id="BODYCON"><header class="wrpHeader"><h1 id="HEADING">Selected topic</h1></header><section id="SHOW_TOPIC">${posts}
  ${next ? `<div class="pgLinks"><a class="sprite-pageNext" href="${next}">Next</a></div>` : ''}</section></main>`
const original = post('901', 'First<br>paragraph<script>Tracking-only content</script>')
const firstPage = thread(original + post('902', 'First reply.') + post('909', 'Other topic.', '15602146'), page2)

it('opens the exact topic, deduplicates the repeated original and adds replies from its next page', async () => {
  const next = page2.replace('-o10-', '-o20-')
  await expect(usePages({ [topic]: { html: firstPage }, [page2]: { html: thread(original + post('903', 'Later reply.'), next) } },
    page => runFeedCommand(source, detailCommand, page, 20, 65536, topic))).resolves.toMatchObject([{
    id: '15602145', url: topic, title: 'Selected topic',
    content: { format: 'text', text: 'Original post · Member\nFirst\nparagraph\n\nReply 1 · Member\nFirst reply.\n\nReply 2 · Member\nLater reply.', truncated: true },
  }])
})

it('rejects a next-page link or redirect to a different topic', async () => {
  await expect(usePages({ [topic]: { html: firstPage.replace(page2, wrongTopic) } },
    page => runFeedCommand(source, detailCommand, page, 20, 65536, topic))).rejects.toThrow('another discussion page')
  await expect(usePages({ [topic]: { html: firstPage }, [page2]: { html: thread(post('903', 'Other reply.')), url: wrongTopic } },
    page => runFeedCommand(source, detailCommand, page, 20, 65536, topic))).rejects.toThrow('another discussion')
})
