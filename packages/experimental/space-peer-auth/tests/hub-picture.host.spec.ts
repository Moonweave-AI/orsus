/** Picture sent to the Coordination Hub. */
import { expect, it } from 'vitest'
import { hubPicture } from '../src/hub-sync.ts'

it('sends a picture address as it is and replaces an embedded picture that the Hub would cut', () => {
  expect(hubPicture('https://example.com/a.png', 'Mia')).toBe('https://example.com/a.png')
  const embedded = `data:image/png;base64,${'A'.repeat(4000)}`
  for (const [name, code] of [['mia', '&#77;'], ['小月', '&#23567;'], ['<b>', '&#60;'], ['', '&#32;']] as const) {
    const sent = hubPicture(embedded, name)
    expect(sent.length).toBeLessThan(2_000)
    expect(decodeURIComponent(sent.replace('data:image/svg+xml,', ''))).toContain(`>${code}</text>`)
  }
})
