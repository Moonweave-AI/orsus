/** Public Meta document Relay preloader declarations and initial response roots. */
import { record } from './d01-transport.ts'

function array(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : []
}

/** Read only initial roots associated with the selected native operation.
 * @param scripts - Inert provider JSON scripts that mention the operation.
 * @param operation - Exact Relay query name.
 * @param fragment - Optional exact label and path of a deferred response field to collect.
 * @returns The provider's preloader declarations and selected response data keyed by preloader ID.
 */
export function publicRelayDocument(scripts: readonly string[], operation: string, fragment?: {
  readonly label: string
  readonly path: readonly (string | number)[]
}) {
  const prefix = `adp_${operation}RelayPreloader_`
  const preloads: Record<string, unknown>[] = []
  const roots = new Map<string, Record<string, unknown>>()
  const fragments = new Map<string, Record<string, unknown>>()
  for (const script of scripts) {
    const payload = record(JSON.parse(script))
    for (const value of array(payload.require)) {
      const scheduled = array(value)
      if (scheduled[0] !== 'ScheduledServerJS' || scheduled[1] !== 'handle') continue
      for (const argument of array(scheduled[3])) {
        for (const row of array(record(record(argument).__bbox).require)) {
          const [module, action, , rawArgs] = array(row)
          const args = array(rawArgs)
          if (module === 'CometPlatformRootClient' && action === 'initialize') {
            for (const value of array(record(args[0]).expectedPreloaders)) {
              const preload = record(value)
              if (preload.queryName === operation && typeof preload.preloaderID === 'string' && preload.preloaderID.startsWith(prefix)) {
                preloads.push(preload)
              }
            }
          }
          const [key, envelope] = args
          if (typeof module !== 'string' || !/^RelayPrefetchedStreamCache(?:@[a-f0-9]{32})?$/.test(module)
            || action !== 'next' || typeof key !== 'string' || !key.startsWith(prefix)) continue
          const result = record(record(record(envelope).__bbox).result)
          if (!result.data) continue
          const path = result.path
          const isFragment = fragment && result.label === fragment.label && Array.isArray(path)
            && path.length === fragment.path.length && fragment.path.every((segment, index) => path[index] === segment)
          if (path != null && !isFragment) continue
          const response = isFragment ? fragments : roots
          if (response.has(key)) throw new Error('Duplicate Meta Relay response')
          response.set(key, record(result.data))
        }
      }
    }
  }
  return { preloads, roots, fragments }
}
