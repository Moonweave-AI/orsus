import { describe, expect, it } from 'vitest'
import { createGoogleProvider, Config } from '../src/google.ts'
import { timerSleep } from '../src/http.ts'
import { e2eEnabled, envCredentials } from './e2e-gate.ts'

const deps = { fetch: (url: string, init: RequestInit) => fetch(url, init), sleep: timerSleep, credentials: envCredentials }

// Spends money: one image and one short speech clip. Needs CANTILUNE_MEDIA_CLOUD_E2E=1 and GEMINI_API_KEY.
describe.skipIf(!e2eEnabled('GEMINI_API_KEY'))('google media adapter (real API)', () => {
  const provider = createGoogleProvider(Config({}), deps)
  const signal = AbortSignal.timeout(120_000)

  it('generates one image with Gemini', async () => {
    const result = await provider.generateImage({
      model: 'gemini-2.5-flash-image', prompt: 'a plain red circle on a white background', size: '1024x1024', count: 1, format: 'image/png', style: undefined, references: [],
    }, signal)
    expect(result.outputs).toHaveLength(1)
  })

  it('synthesizes a short clip', async () => {
    const speech = await provider.synthesizeSpeech({ model: 'gemini-2.5-flash-preview-tts', text: 'Hello.', voice: 'Kore', format: 'wav' }, signal)
    expect(speech.mediaType).toBe('audio/wav')
    expect(speech.bytes.byteLength).toBeGreaterThan(100)
  })
})
