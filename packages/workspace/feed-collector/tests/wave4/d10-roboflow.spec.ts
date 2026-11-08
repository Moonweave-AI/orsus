/** Roboflow Universe scopes for published project lists. */
import { expect, it } from 'vitest'
import { parseRoboflowUniversePage, resolveRoboflowWorkspace } from '../../src/platform-batches/wave4/d10-roboflow.ts'

const titles = '<h1>Trending on Roboflow Universe</h1><h2>Top Datasets and Models across Universe today</h2>'
const card = (rank: number, id: string, title: string) => `<article>
  <div><span>${rank}</span></div>
  <div><a href="/${id}">Object Detection</a><h3><a href="/${id}">${title}</a></h3></div>
  <a href="/${id}">Try</a><a href="/${id}/star">1</a><div>9 images · 2 models</div>
</article>`

it('retains the provider rank and project identity in the daily all-task list', () => {
  const html = titles + card(1, 'workspace/turtles', 'Turtles') + card(2, 'workspace/birds', 'Birds')
    + '<footer><a href="/another/project">A footer link</a></footer>'
  const items = parseRoboflowUniversePage(html, 'trending')
  expect(items).toEqual([
    { id: '/workspace/turtles', title: 'Turtles', url: 'https://universe.roboflow.com/workspace/turtles', summary: 'Roboflow Universe · daily trending #1' },
    { id: '/workspace/birds', title: 'Birds', url: 'https://universe.roboflow.com/workspace/birds', summary: 'Roboflow Universe · daily trending #2' },
  ])
})

it('rejects a missing rank and does not substitute homepage or search results', () => {
  expect(() => parseRoboflowUniversePage(titles + card(1, 'workspace/turtles', 'Turtles') + card(3, 'workspace/birds', 'Birds'), 'trending'))
    .toThrow('Invalid Roboflow Universe rank sequence')
  expect(() => parseRoboflowUniversePage('<h1>Search Universe</h1>' + card(1, 'workspace/turtles', 'Turtles'), 'trending'))
    .toThrow('Roboflow Universe daily rankings unavailable')
})

it('keeps the homepage editorial selection separate from trending and other projects', () => {
  const html = '<h1>Explore the Roboflow Universe</h1><h2>Trending Projects Today</h2>'
    + card(1, 'trending/project', 'Trending') + '<h2>Featured Projects</h2>'
    + card(2, 'featured/second', 'Second') + card(1, 'featured/first', 'First')
    + '<h2>Popular Categories</h2>' + card(1, 'unrelated/project', 'Unrelated')
  expect(parseRoboflowUniversePage(html, 'featured')).toEqual([
    { id: '/featured/second', title: 'Second', url: 'https://universe.roboflow.com/featured/second', summary: 'Roboflow Universe · editorial Featured Projects' },
    { id: '/featured/first', title: 'First', url: 'https://universe.roboflow.com/featured/first', summary: 'Roboflow Universe · editorial Featured Projects' },
  ])
  expect(() => parseRoboflowUniversePage(html.replace('Featured Projects', 'Search Results'), 'featured')).toThrow('Featured Projects unavailable')
})

it('reads only the selected contributor’s published project section and rejects bookmarks and mismatched profiles', () => {
  const url = resolveRoboflowWorkspace('https://universe.roboflow.com/selected/')
  expect(url?.href).toBe('https://universe.roboflow.com/selected')
  expect(resolveRoboflowWorkspace('https://universe.roboflow.com/selected?view=starred')).toBeUndefined()
  expect(resolveRoboflowWorkspace('https://other.example/selected')).toBeUndefined()
  const html = '<h1>Selected contributor</h1><p>@selected</p><h2>Projects by Selected contributor</h2>'
    + card(1, 'selected/owned', 'Owned project') + card(2, 'other/not-owned', 'Other project')
    + '<h2>Starred projects</h2>' + card(1, 'selected/starred', 'Starred project')
  const view = { workspace: 'selected' }
  expect(parseRoboflowUniversePage(html, view)).toEqual([{
    id: '/selected/owned', title: 'Owned project', url: 'https://universe.roboflow.com/selected/owned',
    summary: 'Cantilune subscription · Roboflow Universe @selected public projects',
  }])
  expect(() => parseRoboflowUniversePage(html.replace('@selected', '@other'), view)).toThrow('workspace projects unavailable')
})
