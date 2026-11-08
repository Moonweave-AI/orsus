import { expect, it } from 'vitest'
import { acmSigcommAwardDetail as detail, acmSigcommAwardRoute as route } from '../../src/platform-batches/wave4/d10-acm-sigcomm-awards.ts'

const publisher = 'https://dl.acm.org/doi/'
const first = '10.1145/3789240.3829151'
const second = '10.1145/3789240.3829111'
const unrelated = '10.1145/3789240.3829199'

function paper(title: string, id: string, abstract: string): string {
  return `<p><b class="paper-title" data-pdf="${publisher}${id}">${title}</b></p>
    <div class="paper-abstract" hidden><span>Abstract: </span>${abstract}</div>`
}

function program(firstSession = 'norm-5'): string {
  return `<title>Program Details | ACM SIGCOMM 2026</title>
    <main><div class="subtitle-icon"><h3>SIGCOMM'26 Best Paper Awards (Co-Winners, listed in no particular order)</h3></div>
      <p><span class="text-color-primary">First paper | </span><a href="#${firstSession}">Optics</a></p>
      <p><span class="text-color-primary">Second paper | </span><a href="#norm-8">Programmable Switches</a></p>
      <div class="subtitle-icon"><h2>Papers Info</h2></div>
      <a href="${publisher}proceedings/10.1145/3789240">Proceedings</a>
      <table id="norm-5"><tr><td>${paper('First paper', first, 'Correct abstract.')}</td></tr></table>
      <table id="norm-8"><tr><td>${paper('Second paper', second, 'Second abstract.')}</td></tr></table>
      <table id="norm-9"><tr><td>${paper('Another paper', unrelated, 'Unrelated abstract.')}</td></tr></table>
    </main>`
}

it('accepts co-winners only when the award points to their own session and proceedings DOI', () => {
  expect(route.parse!(program()).map(item => item.id)).toEqual([first, second])
  expect(() => route.parse!(program('norm-8'))).toThrow('Invalid ACM SIGCOMM 2026 Best Paper Awards')
  expect(detail.parse(program(), { id: first, title: 'First paper', url: publisher + first }))
    .toEqual({ text: 'Correct abstract.', format: 'text' })
  expect(detail.parse(program(), { id: unrelated, title: 'Another paper', url: publisher + unrelated })).toBeUndefined()
})
