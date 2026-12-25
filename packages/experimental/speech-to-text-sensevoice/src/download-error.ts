/** Download failures retain their cause locally and expose only safe, structured diagnostics to clients. */
import type { SpeechDownloadFailure } from '@moonweaveai/orsus-experimental-speech-to-text/types'

export { classifyDownloadFailure } from '@moonweaveai/orsus-experimental-speech-to-text'

/** A preparation error whose public details exclude raw causes, credentials, signed URLs and local paths. */
export class SpeechDownloadError extends Error {
  constructor(readonly download: SpeechDownloadFailure, options?: ErrorOptions) {
    super(`Unable to prepare ${download.resource} from ${download.source}: ${download.reason}${download.code ? ` (${download.code})` : ''}${download.status === undefined ? '' : ` (HTTP ${download.status})`}`, options)
  }
}
