import { clientBundle } from '../../client/tsdown.client.ts'
import { openUiCutPlugin } from './bundle-plugin.ts'

const faces = clientBundle(import.meta.dirname, ['lib/types/index.js'], { hostPhase: true })

export default (inline: Parameters<typeof faces>[0]) => faces(inline).map(config => ({
  ...config,
  plugins: [openUiCutPlugin, config.plugins],
}))
