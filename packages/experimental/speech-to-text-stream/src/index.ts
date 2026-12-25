/** Ultra-lightweight local Zipformer+Silero and opt-in cloud realtime streaming speech plugin. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-credentials'
import type {} from '@moonweaveai/orsus-experimental-speech-to-text'
import { Config, resolveConfig } from './config.ts'
import { CloudRealtimeSpeechProvider } from './cloud-provider.ts'
import { LocalStreamingSpeechProvider } from './local-provider.ts'

export { Config, resolveConfig, type ResolvedConfig } from './config.ts'
export { classifyDownloadFailure as classifyStreamDownloadFailure } from '@moonweaveai/orsus-experimental-speech-to-text'
export {
  downloadArtifact,
  inspectModels,
  loadModelManifest,
  orderDownloadUrls,
  parseModelManifest,
  prepareModels,
  removeModels,
  SpeechStreamDownloadError,
  type LocalModelPaths,
  type ModelArtifact,
  type StreamingModelManifest,
} from './manifest.ts'
export { PcmResampler, resamplePcm16, resamplePcm16ToFloat32 } from './resampler.ts'
export {
  createEnergyVadSession,
  VadSpeechStream,
  type StreamingDecoderSession,
  type StreamingRecognizerBackend,
  type StreamingVadSession,
  type VadSpeechStreamConfig,
} from './vad-stream.ts'
export {
  createSherpaStreamingBackend,
  LocalStreamingSpeechProvider,
  type LocalStreamingProviderOptions,
} from './local-provider.ts'
export { CloudRealtimeSpeechProvider } from './cloud-provider.ts'

export const name = 'experimental-speech-to-text-stream'
export const inject = ['speechToText']

/**
 * Register local bilingual streaming Zipformer+Silero and optional cloud realtime providers.
 * Activation inspects local model caches on disk only and performs zero downloads, model loads, or network calls.
 * @param ctx - Cordis context providing `speechToText` and optional `credentials`.
 * @param rawConfig - deployment configuration validated by {@link resolveConfig}.
 */
export function apply(ctx: Context, rawConfig: Config): void {
  const config = resolveConfig(rawConfig)
  const local = new LocalStreamingSpeechProvider(config)
  ctx.effect(() => {
    const unregister = ctx.speechToText.register(local)
    local.inspect()
    return async () => {
      const removing = unregister()
      await local.dispose()
      await removing
    }
  })

  if (config.enableCloudProvider) {
    const cloud = new CloudRealtimeSpeechProvider(ctx, config)
    ctx.effect(() => {
      const unregister = ctx.speechToText.register(cloud)
      return async () => {
        const removing = unregister()
        await cloud.dispose()
        await removing
      }
    })
  }
}
