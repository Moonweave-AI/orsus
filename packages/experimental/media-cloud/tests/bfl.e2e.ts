import { describe, expect, it } from 'vitest'
import { createBflProvider, Config } from '../src/bfl.ts'
import { timerSleep } from '../src/http.ts'
import { e2eEnabled, envCredentials } from './e2e-gate.ts'

const deps = { fetch: (url: string, init: RequestInit) => fetch(url, init), sleep: timerSleep, credentials: envCredentials }
const generate = {
  model: 'flux-pro-1.1', prompt: 'a plain red circle on a white background', size: '1024x1024', count: 1, format: 'image/png', style: undefined, references: [],
} as const

// Spends money: one image per route. Needs CANTILUNE_MEDIA_CLOUD_E2E=1 and BFL_API_KEY (direct) or FAL_KEY (fal).
describe.skipIf(!e2eEnabled('BFL_API_KEY'))('bfl media adapter, direct route (real API)', () => {
  it('generates one image', async () => {
    const result = await createBflProvider(Config({}), deps).generateImage(generate, AbortSignal.timeout(180_000))
    expect(result.outputs).toHaveLength(1)
  })
})

describe.skipIf(!e2eEnabled('FAL_KEY'))('bfl media adapter, fal route (real API)', () => {
  it('generates one image', async () => {
    const result = await createBflProvider(Config({ route: 'fal' }), deps).generateImage(generate, AbortSignal.timeout(180_000))
    expect(result.outputs).toHaveLength(1)
  })
})
