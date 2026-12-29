import { describe, expect, it } from 'vitest'
import { waveNoticeText, type WaveWords } from '../src/client/index.ts'

const t: WaveWords = (key: string, params?: Readonly<Record<string, string>>) =>
  params === undefined ? key : `${key}(${Object.values(params).join()})`

describe('waveNoticeText', () => {
  it('words each kind of request and leaves a written request as it is', () => {
    expect(waveNoticeText(t, { verb: 'waveGate', actor: 'Ada', title: 'Ship it' })).toBe('@Ada wave.gatePrompt(Ship it)')
    expect(waveNoticeText(t, { verb: 'waveReview', actor: 'Ada', title: 'Bo, Cy' })).toBe('@Ada wave.reviewPrompt(Bo, Cy)')
    expect(waveNoticeText(t, { verb: 'waveRequest', actor: 'Ada', title: 'Pick a colour' })).toBe('@Ada Pick a colour')
  })

  it('lists the finished parts and says which failed or stopped', () => {
    expect(waveNoticeText(t, {
      verb: 'waveRequest', actor: 'Ada', title: 'Look',
      slices: [
        { who: 'Bo', summary: 'done' },
        { who: 'Cy', summary: 'no key', state: 'failed' },
        { who: 'Di', summary: '', state: 'stopped' },
      ],
    })).toBe('@Ada Look\n\nwave.completed\n- Bo: done\n- Cy (wave.failed): no key\n- Di (wave.stopped): wave.stopped')
  })
})
