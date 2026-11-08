/** Group Popular Topics must preserve the provider's displayed order and group scope. */
import { expect, it } from 'vitest'
import { getInputAdapter } from '../../src/input-routes.ts'

const group = '50815976865945'
const source = 'Odnoklassniki'
const adapter = getInputAdapter(source, 'F4')!

function card(topic: string, position: number, owner = group) {
  return `<div class="media-topic" data-l="entityType,GROUP_TOPIC,entityId,${topic},position,${position},parentEntityId,${owner},parentEntityType,GROUP">
    <a class="media-topic_a" href="/scinet/topic/${topic}?st.layer.lg.fp=0"></a>
    <div class="media-topic_tx">First paragraph.<br>Second paragraph.</div>
  </div>`
}

function groupPage(rows: string, kind = 'POPULAR_TOPICS') {
  return new Response(`<link rel="canonical" href="https://ok.ru/group/${group}">
    <div data-l="entityId,${group},location,GROUP_MAIN,placement,GROUP_TOPIC_LIST,entityType,GROUP,t,group-main-portlet.${kind}">
      <ul class="scroll-slider_list">${rows}</ul>
    </div>`, { headers: { 'content-type': 'text/html' } })
}

it('reads only the selected group’s native Popular Topics rail in provider order', async () => {
  const url = adapter.resolve(`group/${group}`, 'F4')!
  expect(url.href).toBe(`https://ok.ru/group/${group}`)
  expect(adapter.resolve(`profile/${group}`, 'F4')).toBeUndefined()
  expect(adapter.resolve(`group/${group}`, 'F5')?.href).toBe(url.href + '/topics')
  const rows = await adapter.readFixed!(url, async () => groupPage(card('930', 0) + card('700', 1)))
  expect(rows.map(({ id, url }) => [id, url])).toEqual([
    ['930', `https://ok.ru/group/${group}/topic/930`],
    ['700', `https://ok.ru/group/${group}/topic/700`],
  ])
  await expect(adapter.readFixed!(url, async () => groupPage(card('930', 0), 'PINNED_TOPICS')))
    .rejects.toThrow('Missing Odnoklassniki group Popular Topics')
  await expect(adapter.readFixed!(url, async () => groupPage(card('930', 0, '112'))))
    .rejects.toThrow('Invalid Odnoklassniki Popular Topics entry')
})
