import { capabilityEntryId, type CapabilityEntry, type CapabilityKind, type CapabilitySource, type RankingSettings, type SourceReading } from '../src/index.ts'

export const RANKING: RankingSettings = {
  weights: { relevance: 0.6, evaluator: 0.2, trust: 0.2 },
  fieldWeights: { nameToken: 1, nameSubstring: 0.8, description: 0.5, publisher: 0.4 },
  publishers: { cantilune: 'official', acme: 'verified', hobby: 'listed' },
  defaultLevel: 'unknown',
  levelWeights: { official: 1, verified: 0.75, listed: 0.4, unknown: 0 },
}

export function entry(name: string, overrides: Partial<CapabilityEntry> = {}): CapabilityEntry {
  const kind: CapabilityKind = overrides.kind ?? 'plugin'
  const version = overrides.version ?? '1.0.0'
  return {
    id: capabilityEntryId(kind, name, version),
    kind,
    name,
    description: '',
    publisher: 'nobody',
    publisherEvidence: 'signature',
    version,
    digest: undefined,
    permissions: [],
    network: [],
    credentials: [],
    costNotes: '',
    ...overrides,
  }
}

/** Source whose reads the test controls: each `read` call takes the next scripted outcome. */
type Outcome = SourceReading | Error | ((signal: AbortSignal) => Promise<SourceReading>)

export function scripted(name: string, outcomes: Outcome[]): CapabilitySource & { reads: number } {
  const source = {
    name,
    reads: 0,
    read(signal: AbortSignal): Promise<SourceReading> {
      const outcome = outcomes[Math.min(source.reads, outcomes.length - 1)]
      source.reads += 1
      if (outcome instanceof Error) return Promise.reject(outcome)
      if (typeof outcome === 'function') return outcome(signal)
      return Promise.resolve(outcome ?? { entries: [], rejected: [] })
    },
  }
  return source
}
