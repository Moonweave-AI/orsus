/** Durable source policy and personal story triage for the radar. */
import { defineDomain, domainTable, type Domain } from '@moonweaveai/dsh-storage-domain'
import { z } from 'zod'

const source = z.object({ spaceId: z.string(), id: z.string(), muted: z.boolean(), custom: z.boolean() })
const disposition = z.object({ ignored: z.boolean(), saved: z.boolean().optional() })
const link = z.object({ taskId: z.string() })
const risk = z.object({ spaceId: z.string(), objectiveId: z.string(), storyId: z.string(), title: z.string() })

/** Radar settings. Keys combine the Space with the source or with the viewer and story. */
export const radarPreferences = defineDomain({
  name: 'signal_radar_preferences',
  version: 1,
  tables: {
    sources: domainTable<string, z.infer<typeof source>>(source),
    dismissals: domainTable<string, z.infer<typeof disposition>>(disposition),
    links: domainTable<string, z.infer<typeof link>>(link),
    risks: domainTable<string, z.infer<typeof risk>>(risk),
  },
})

/** Storage opened by the controller for the lifetime of its Cordis scope. */
export type RadarPreferences = Domain<typeof radarPreferences>

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Open radar preference tables shared by authorized radar and dashboard readers. */
    signalRadarPreferences: RadarPreferences
  }
}

/** Build a storage key from its Space and allocation identities.
 * @param parts - Space ID and source, viewer, or story IDs.
 * @returns a collision-free record key.
 */
export function radarKey(...parts: string[]): string {
  return JSON.stringify(parts)
}

/** Return the IDs muted by editors in one Space.
 * @param preferences - open radar configuration.
 * @param spaceId - verified target Space.
 * @returns its muted source identities.
 */
export function mutedRadarSources(preferences: RadarPreferences, spaceId: string): ReadonlySet<string> {
  return new Set([...preferences.table('sources').entries()].flatMap(([, row]) => row.spaceId === spaceId && row.muted ? [row.id] : []))
}
