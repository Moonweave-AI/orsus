import { describe, expect, it } from 'vitest'
import { createOpenAiProvider, Config } from '../src/openai.ts'
import { timerSleep } from '../src/http.ts'
import { e2eEnabled, envCredentials } from './e2e-gate.ts'

const deps = { fetch: (url: string, init: RequestInit) => fetch(url, init), sleep: timerSleep, credentials: envCredentials }

// Spends money: one low-quality image and one short speech clip. Needs CANTILUNE_MEDIA_CLOUD_E2E=1 and OPENAI_API_KEY.
describe.skipIf(!e2eEnabled('OPENAI_API_KEY'))('openai media adapter (real API)', () => {
  const provider = createOpenAiProvider(Config({ imageQuality: 'low' }), deps)
  const signal = AbortSignal.timeout(120_000)

  it('generates one image', async () => {
    const result = await provider.generateImage({
      model: 'gpt-image-1', prompt: 'a plain red circle on a white background', size: '1024x1024', count: 1, format: 'image/png', style: undefined, references: [],
    }, signal)
    expect(result.outputs).toHaveLength(1)
    expect(result.outputs[0]?.mediaType).toBe('image/png')
  })

  it('synthesizes a short clip', async () => {
    const speech = await provider.synthesizeSpeech({ model: 'gpt-4o-mini-tts', text: 'Hello.', voice: 'alloy', format: 'mp3' }, signal)
    expect(speech.bytes.byteLength).toBeGreaterThan(100)
  })
})
