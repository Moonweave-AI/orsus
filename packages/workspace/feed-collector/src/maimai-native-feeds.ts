/** Map Maimai's exact personal feed lanes to the native phone-authenticated reader. */
import type { FeedFlow } from './types.ts'
import type { MaimaiNativeCollection } from './maimai-native-protocol.ts'

/** Select a native collection without substituting browser Friends or Discovery pages.
 * @param name - Catalog source name.
 * @param flow - Requested feed lane.
 * @returns The exact native method, or undefined outside native personal lanes.
 */
export function maimaiNativeCollection(name: string | undefined, flow: FeedFlow): MaimaiNativeCollection | undefined {
  if (name === '脉脉' || name === '脉脉职场动态') return flow === 'F1' ? 'recommendations' : flow === 'F2' ? 'following' : undefined
  if (name === '脉脉招聘') return flow === 'F1' ? 'job-recommendations' : flow === 'F2' ? 'job-subscriptions' : undefined
}
