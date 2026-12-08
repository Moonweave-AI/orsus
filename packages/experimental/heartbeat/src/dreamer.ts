/**
 * Cold-start Parent / Dreamer split: read-only background explorer writing structured checkpoint notes to
 * `$ORSUS_HOME/agent_notes/` (never sending direct messages to the user), paired with the Parent synthesis hook
 * that turns unconsumed Dreamer notes and top reservoir thoughts into a concise, actionable check-in card.
 * @module @moonweaveai/orsus-experimental-heartbeat/dreamer
 */

import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { randomUUID } from 'node:crypto'
import type { Clock } from '@moonweaveai/orsus-util-time'
import { HeartbeatError } from './errors.ts'

/** One structured read-only checkpoint note produced by {@link HeartbeatDreamer}. */
export interface DreamNote {
  readonly id: string
  /** Monotonic checkpoint revision starting at 1. */
  readonly revision: number
  /** Epoch milliseconds when this note was created. */
  readonly createdAt: number
  /** Epoch milliseconds of the latest update. */
  readonly updatedAt: number
  /** Short focus topic of the dream exploration cycle. */
  readonly topic: string
  /** Concise synthesis of what the read-only sweep discovered. */
  readonly summary: string
  /** Individual verified read-only findings. */
  readonly findings: readonly string[]
  /** Authorized workspace files, git refs, or inbox snapshots inspected read-only. */
  readonly sources: readonly string[]
  /** Whether the Parent synthesis hook has already consumed this note. */
  readonly consumed: boolean
  /** Epoch milliseconds when consumed by Parent synthesis. */
  readonly consumedAt?: number | undefined
  /** Persisted checkpoint markdown path on disk, when persistence is enabled. */
  readonly filePath?: string | undefined
}

/** Live status of the background {@link HeartbeatDreamer}. */
export interface DreamStatus {
  readonly phase: 'idle' | 'dreaming' | 'ready' | 'error'
  /** Epoch milliseconds when the latest dream cycle finished. */
  readonly lastRunAt?: number | undefined
  /** Total completed dream cycles in this lifetime. */
  readonly totalCycles: number
  /** Count of unconsumed notes awaiting Parent synthesis. */
  readonly unconsumedNotes: number
  /** Directory storing persisted checkpoint markdown notes. */
  readonly notesDir: string
  /** Last contained error message, if any. */
  readonly lastError?: string | undefined
}

/** Read-only observation contributed by an external context provider (for example git, docs, or inbox summary). */
export interface DreamContextFinding {
  readonly source: string
  readonly finding: string
}

/** Read-only workspace probe supplied to {@link HeartbeatDreamer}. */
export interface DreamContextProvider {
  readonly name: string
  /**
   * Collect read-only observations without mutating state or notifying users.
   * @param now - current instant.
   * @returns zero or more read-only findings.
   */
  inspect(now: Date): readonly DreamContextFinding[] | Promise<readonly DreamContextFinding[]>
}

/** Options for one {@link HeartbeatDreamer.runDreamCycle} execution. */
export interface DreamCycleOptions {
  /** Optional focus label for the note. */
  readonly topic?: string | undefined
  /** Authorized read-only workspace roots to scan for README/docs/package/git metadata. */
  readonly workspaceRoots?: readonly string[] | undefined
  /** Additional read-only observations injected for this cycle. */
  readonly extraFindings?: readonly DreamContextFinding[] | undefined
}

/** Read-only thought preview supplied from the Inner Thoughts reservoir into Parent synthesis. */
export interface ReservoirThoughtPreview {
  readonly id: string
  readonly topic: string
  readonly summary: string
  readonly effectiveScore: number
}

/** Concise actionable check-in card synthesized by the Parent hook from Dreamer notes and top thoughts. */
export interface IcebreakerCard {
  readonly id: string
  readonly createdAt: number
  readonly title: string
  readonly summary: string
  readonly highlights: readonly string[]
  readonly suggestedActions: readonly string[]
  readonly sourceNoteIds: readonly string[]
  readonly sourceThoughtIds: readonly string[]
}

/** Optional LLM synthesis hook used by Parent when a model provider is available. */
export type IcebreakerSynthesizer = (input: {
  readonly notes: readonly DreamNote[]
  readonly thoughts: readonly ReservoirThoughtPreview[]
  readonly highlights: readonly string[]
}) => Promise<{
  readonly title: string
  readonly summary: string
  readonly highlights?: readonly string[] | undefined
  readonly suggestedActions?: readonly string[] | undefined
} | undefined>

/** Options accepted by {@link HeartbeatDreamer.synthesizeIcebreaker}. */
export interface SynthesizeIcebreakerOptions {
  /** Top eligible reservoir thoughts to weave alongside Dreamer notes. */
  readonly thoughts?: readonly ReservoirThoughtPreview[] | undefined
  /** Interrupt-gate check; synthesis yields `undefined` when false unless `force` is true. */
  readonly isOpportuneMoment?: (() => boolean) | undefined
  /** Bypass the opportune-moment check (for explicit user-triggered synthesis). */
  readonly force?: boolean | undefined
  /** Maximum findings/thoughts included in highlights. */
  readonly maxHighlights?: number | undefined
  /** Optional LLM synthesis override for this call; falls back to constructor synthesizer and structured synthesis. */
  readonly llmSynthesizer?: IcebreakerSynthesizer | undefined
  /** Optional Parent delivery sink invoked only when synthesis succeeds. */
  readonly deliver?: ((card: IcebreakerCard) => void | Promise<void>) | undefined
}

/** Options constructing {@link HeartbeatDreamer}. */
export interface HeartbeatDreamerOptions {
  readonly clock: Clock
  /** Directory for persisted checkpoint notes; defaults to `$ORSUS_HOME/agent_notes`. */
  readonly notesDir?: string | undefined
  /** Default authorized read-only workspace roots inspected during cold start. */
  readonly workspaceRoots?: readonly string[] | undefined
  /** Maximum checkpoint notes retained in memory and disk listing. */
  readonly maxNotes?: number | undefined
  /** Optional LLM synthesizer invoked during Parent `synthesizeIcebreaker`; keyless deployments fall back cleanly. */
  readonly llmSynthesizer?: IcebreakerSynthesizer | undefined
  /** Optional Parent delivery callback invoked when an icebreaker card is synthesized. */
  readonly onDeliverIcebreaker?: ((card: IcebreakerCard) => void | Promise<void>) | undefined
  /** Optional notification callback whenever notes or status change. */
  readonly onChange?: (() => void) | undefined
}

const DEFAULT_MAX_NOTES = 40
const MAX_DOCS_ENTRIES = 8
const MECHANICAL_INVENTORY_RE = /^workspace\s+(?:tasks|goals|projects)\s*\(/iu

function isMechanicalInventoryText(text: string): boolean {
  const trimmed = text.trim()
  return trimmed === '' || MECHANICAL_INVENTORY_RE.test(trimmed) || trimmed.includes('Workspace tasks (')
}

function isColdStartDebugTopic(topic: string): boolean {
  const normalized = topic.trim().toLowerCase()
  return normalized === 'cold-start' || normalized === 'idle-exploration'
}

/**
 * Resolve the default checkpoint directory `$ORSUS_HOME/agent_notes` (falling back to `~/.orsus/agent_notes`).
 * @param override - optional explicit directory path.
 * @returns resolved absolute path.
 */
export function resolveDreamerNotesDir(override?: string): string {
  if (override !== undefined && override.trim() !== '') return resolve(override.trim())
  const home = process.env['ORSUS_HOME']?.trim()
  const base = home !== undefined && home !== '' ? home : join(homedir(), '.orsus')
  return join(base, 'agent_notes')
}

function safeReadText(filePath: string, maxBytes: number): string | undefined {
  try {
    const stat = statSync(filePath)
    if (!stat.isFile()) return undefined
    return readFileSync(filePath, 'utf8').slice(0, maxBytes)
  } catch (_error: unknown) {
    // Missing or unreadable metadata file is skipped cleanly in read-only exploration.
    return undefined
  }
}

function scanWorkspaceRootReadOnly(rootDir: string): DreamContextFinding[] {
  const root = resolve(rootDir)
  if (!existsSync(root)) return []
  const findings: DreamContextFinding[] = []
  const pkgRaw = safeReadText(join(root, 'package.json'), 4096)
  if (pkgRaw !== undefined) {
    try {
      const parsed = JSON.parse(pkgRaw) as { name?: unknown; description?: unknown }
      const name = typeof parsed.name === 'string' ? parsed.name : ''
      const desc = typeof parsed.description === 'string' ? parsed.description : ''
      if (name !== '' || desc !== '') {
        findings.push({
          source: join(root, 'package.json'),
          finding: `Package ${name || 'workspace'}${desc === '' ? '' : `: ${desc.slice(0, 120)}`}`,
        })
      }
    } catch (_error: unknown) {
      // Malformed package.json is ignored without failing the read-only sweep.
    }
  }
  const gitHead = safeReadText(join(root, '.git', 'HEAD'), 256)
  if (gitHead !== undefined) {
    const ref = gitHead.trim().replace(/^ref:\s*refs\/heads\//u, '')
    if (ref !== '') {
      findings.push({ source: join(root, '.git', 'HEAD'), finding: `Active git branch: ${ref}` })
    }
  }
  const readme = safeReadText(join(root, 'README.md'), 1024)
  if (readme !== undefined) {
    const heading = readme.split('\n').map(line => line.trim()).find(line => line.startsWith('#'))
    if (heading !== undefined) {
      findings.push({ source: join(root, 'README.md'), finding: `Workspace README heading: ${heading.replace(/^#+\s*/u, '')}` })
    }
  }
  const docsDir = join(root, 'docs')
  try {
    if (existsSync(docsDir) && statSync(docsDir).isDirectory()) {
      const entries = readdirSync(docsDir)
        .filter(name => !name.startsWith('.'))
        .sort()
        .slice(0, MAX_DOCS_ENTRIES)
      if (entries.length > 0) {
        findings.push({ source: docsDir, finding: `Docs available: ${entries.join(', ')}` })
      }
    }
  } catch (_error: unknown) {
    // Unreadable docs directory is skipped safely.
  }
  return findings
}

function serializeDreamNote(note: DreamNote): string {
  const lines = [
    '---',
    `id: ${note.id}`,
    `revision: ${note.revision}`,
    `createdAt: ${note.createdAt}`,
    `updatedAt: ${note.updatedAt}`,
    `topic: ${JSON.stringify(note.topic)}`,
    `consumed: ${String(note.consumed)}`,
    ...(note.consumedAt === undefined ? [] : [`consumedAt: ${note.consumedAt}`]),
    `sources: ${JSON.stringify(note.sources)}`,
    '---',
    '',
    `# ${note.topic}`,
    '',
    note.summary,
    '',
    '## Findings',
    ...note.findings.map(entry => `- ${entry}`),
    '',
  ]
  return lines.join('\n')
}

function parseDreamNoteFile(filePath: string, content: string): DreamNote | undefined {
  const match = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/u.exec(content)
  if (match?.[1] === undefined || match[2] === undefined) return undefined
  const headerLines = match[1].split('\n')
  const meta = new Map<string, string>()
  for (const line of headerLines) {
    const sep = line.indexOf(':')
    if (sep <= 0) continue
    meta.set(line.slice(0, sep).trim(), line.slice(sep + 1).trim())
  }
  const id = meta.get('id')
  const revision = Number(meta.get('revision'))
  const createdAt = Number(meta.get('createdAt'))
  const updatedAt = Number(meta.get('updatedAt'))
  if (id === undefined || !Number.isInteger(revision) || !Number.isFinite(createdAt) || !Number.isFinite(updatedAt)) return undefined
  const parseJsonString = (raw: string | undefined, fallback: string): string => {
    if (raw === undefined) return fallback
    try {
      const parsed: unknown = JSON.parse(raw)
      return typeof parsed === 'string' ? parsed : fallback
    } catch (_error: unknown) {
      // Fall back to raw text if an older note did not JSON-quote the topic.
      return raw
    }
  }
  const parseJsonArray = (raw: string | undefined): string[] => {
    if (raw === undefined) return []
    try {
      const parsed: unknown = JSON.parse(raw)
      return Array.isArray(parsed) ? parsed.filter((entry): entry is string => typeof entry === 'string') : []
    } catch (_error: unknown) {
      // Ignore malformed source arrays in persisted files.
      return []
    }
  }
  const body = match[2].trim()
  const sections = body.split(/^## Findings\s*$/mu)
  const summaryLines = (sections[0] ?? '').split('\n').filter(line => !line.trim().startsWith('#')).map(line => line.trim()).filter(Boolean)
  const findings = (sections[1] ?? '')
    .split('\n')
    .map(line => line.trim())
    .filter(line => line.startsWith('- '))
    .map(line => line.slice(2).trim())
    .filter(Boolean)
  const consumed = meta.get('consumed') === 'true'
  const consumedAtRaw = meta.get('consumedAt')
  const consumedAt = consumedAtRaw !== undefined && Number.isFinite(Number(consumedAtRaw)) ? Number(consumedAtRaw) : undefined
  return {
    id,
    revision,
    createdAt,
    updatedAt,
    topic: parseJsonString(meta.get('topic'), 'Workspace Exploration'),
    summary: summaryLines.join(' ') || 'Read-only workspace exploration note.',
    findings,
    sources: parseJsonArray(meta.get('sources')),
    consumed,
    ...(consumedAt === undefined ? {} : { consumedAt }),
    filePath,
  }
}

/**
 * Read-only cold-start explorer and Parent icebreaker synthesizer.
 * By construction, {@link HeartbeatDreamer} holds NO messaging or notification delivery ports — it can ONLY read
 * authorized metadata and persist structured checkpoint notes under `notesDir`.
 */
export class HeartbeatDreamer {
  /** Directory where read-only Dreamer checkpoint notes are persisted. */
  readonly notesDir: string
  private readonly providers = new Set<DreamContextProvider>()
  private readonly notes = new Map<string, DreamNote>()
  private readonly maxNotes: number
  private phase: DreamStatus['phase'] = 'idle'
  private lastRunAt: number | undefined
  private totalCycles = 0
  private lastError: string | undefined
  private latestIcebreaker: IcebreakerCard | undefined
  private revisionCounter = 0

  /** @param options - clock, checkpoint directory, authorized roots, and change sink. */
  constructor(private readonly options: HeartbeatDreamerOptions) {
    this.notesDir = resolveDreamerNotesDir(options.notesDir)
    this.maxNotes = options.maxNotes ?? DEFAULT_MAX_NOTES
    this.loadPersistedNotes()
  }

  /**
   * Register a read-only context provider invoked during each dream cycle.
   * @param provider - read-only inspector (for example workspace inbox or docs summary).
   * @returns an idempotent disposer removing the provider.
   */
  registerContextProvider(provider: DreamContextProvider): () => void {
    this.providers.add(provider)
    return () => { this.providers.delete(provider) }
  }

  /**
   * Run one read-only background exploration cycle, writing a revisioned checkpoint note to `notesDir`.
   * Never sends direct messages to the user.
   * @param options - optional focus topic, authorized roots, and supplemental read-only findings.
   * @returns the persisted checkpoint note, or `undefined` when nothing was discovered.
   */
  async runDreamCycle(options: DreamCycleOptions = {}): Promise<DreamNote | undefined> {
    this.phase = 'dreaming'
    this.lastError = undefined
    this.options.onChange?.()
    const now = this.options.clock.now()
    const nowMs = now.getTime()
    try {
      const collected: DreamContextFinding[] = [...(options.extraFindings ?? [])]
      const roots = options.workspaceRoots ?? this.options.workspaceRoots ?? []
      for (const root of roots) collected.push(...scanWorkspaceRootReadOnly(root))
      for (const provider of this.providers) {
        const provided = await provider.inspect(now)
        collected.push(...provided)
      }
      this.totalCycles += 1
      this.lastRunAt = nowMs
      if (collected.length === 0) {
        this.phase = this.unconsumedCount() > 0 ? 'ready' : 'idle'
        this.options.onChange?.()
        return undefined
      }
      const uniqueFindings = [...new Set(
        collected
          .map(entry => entry.finding.trim())
          .filter(finding => !isMechanicalInventoryText(finding)),
      )]
      if (uniqueFindings.length === 0) {
        this.phase = this.unconsumedCount() > 0 ? 'ready' : 'idle'
        this.options.onChange?.()
        return undefined
      }
      const uniqueSources = [...new Set(collected.map(entry => entry.source.trim()).filter(Boolean))]
      this.revisionCounter += 1
      const id = `dream-${nowMs}-${randomUUID().slice(0, 8)}`
      const rawTopic = options.topic?.trim() ?? ''
      const topic = rawTopic === '' || isColdStartDebugTopic(rawTopic) ? 'Workspace briefing' : rawTopic
      const summary = uniqueFindings.slice(0, 3).join(' · ')
      const filePath = join(this.notesDir, `${String(this.revisionCounter).padStart(4, '0')}-${id}.md`)
      const note: DreamNote = {
        id,
        revision: this.revisionCounter,
        createdAt: nowMs,
        updatedAt: nowMs,
        topic,
        summary,
        findings: uniqueFindings,
        sources: uniqueSources,
        consumed: false,
        filePath,
      }
      this.persistNote(note)
      this.notes.set(note.id, note)
      this.trimNotes()
      this.phase = 'ready'
      this.options.onChange?.()
      return note
    } catch (error: unknown) {
      this.phase = 'error'
      this.lastError = error instanceof Error ? error.message : String(error)
      this.options.onChange?.()
      throw new HeartbeatError(`dreamer cycle failed: ${this.lastError}`, 'HEARTBEAT_DREAMER_FAILED', { cause: error })
    }
  }

  /**
   * List Dreamer checkpoint notes newest first.
   * @param options - filter whether consumed notes are included and maximum count.
   * @returns matching checkpoint notes.
   */
  listDreamNotes(
    options: { readonly includeConsumed?: boolean | undefined; readonly limit?: number | undefined } = {},
  ): readonly DreamNote[] {
    const includeConsumed = options.includeConsumed ?? true
    const limit = options.limit ?? 20
    return [...this.notes.values()]
      .filter(note => includeConsumed || !note.consumed)
      .sort((left, right) => right.revision - left.revision || right.createdAt - left.createdAt)
      .slice(0, limit)
  }

  /**
   * Read the current Dreamer lifecycle status.
   * @returns phase, cycle count, note counts, and notes directory.
   */
  getDreamStatus(): DreamStatus {
    return {
      phase: this.phase,
      ...(this.lastRunAt === undefined ? {} : { lastRunAt: this.lastRunAt }),
      totalCycles: this.totalCycles,
      unconsumedNotes: this.unconsumedCount(),
      notesDir: this.notesDir,
      ...(this.lastError === undefined ? {} : { lastError: this.lastError }),
    }
  }

  /**
   * Mark specific (or all unconsumed) Dreamer notes as consumed by the Parent agent and update checkpoints on disk.
   * @param noteIds - optional list of note ids; omits to consume every unconsumed note.
   * @returns the newly consumed notes in revision order.
   */
  consumeDreamNotes(noteIds?: readonly string[]): Promise<readonly DreamNote[]> {
    const nowMs = this.options.clock.now().getTime()
    const targetSet = noteIds === undefined ? undefined : new Set(noteIds)
    const consumed: DreamNote[] = []
    for (const note of [...this.notes.values()].sort((left, right) => left.revision - right.revision)) {
      if (note.consumed) continue
      if (targetSet !== undefined && !targetSet.has(note.id)) continue
      const updated: DreamNote = { ...note, consumed: true, updatedAt: nowMs, consumedAt: nowMs }
      this.notes.set(updated.id, updated)
      this.persistNote(updated)
      consumed.push(updated)
    }
    if (consumed.length > 0) {
      this.phase = this.unconsumedCount() > 0 ? 'ready' : 'idle'
      this.options.onChange?.()
    }
    return Promise.resolve(consumed)
  }

  /**
   * Parent synthesis hook: at an opportune idle moment, synthesize unconsumed Dreamer notes and top reservoir
   * thoughts into one concise, high-value, actionable check-in card.
   * @param options - reservoir thoughts, opportune-moment gate, and highlight limits.
   * @returns the synthesized card, or `undefined` when gated or nothing is available.
   */
  async synthesizeIcebreaker(options: SynthesizeIcebreakerOptions = {}): Promise<IcebreakerCard | undefined> {
    if (options.force !== true && options.isOpportuneMoment !== undefined && !options.isOpportuneMoment()) {
      return undefined
    }
    const unconsumed = this.listDreamNotes({ includeConsumed: false, limit: 10 })
    const thoughts = [...(options.thoughts ?? [])]
      .filter(thought => !isColdStartDebugTopic(thought.topic) && !isMechanicalInventoryText(thought.summary))
      .sort((left, right) => right.effectiveScore - left.effectiveScore)
    if (unconsumed.length === 0 && thoughts.length === 0) return undefined
    const maxHighlights = options.maxHighlights ?? 5
    const highlights: string[] = []
    for (const thought of thoughts) {
      if (highlights.length >= maxHighlights) break
      highlights.push(`[${thought.topic}] ${thought.summary}`)
    }
    for (const note of unconsumed) {
      for (const finding of note.findings) {
        if (highlights.length >= maxHighlights) break
        if (!isMechanicalInventoryText(finding) && !highlights.includes(finding)) highlights.push(finding)
      }
      if (highlights.length >= maxHighlights) break
    }
    const nowMs = this.options.clock.now().getTime()
    const synthesizer = options.llmSynthesizer ?? this.options.llmSynthesizer
    let synthesizedTitle: string | undefined
    let synthesizedSummary: string | undefined
    let finalHighlights = highlights
    let finalActions: string[] = []
    if (synthesizer !== undefined) {
      try {
        const llmResult = await synthesizer({ notes: unconsumed, thoughts, highlights })
        if (llmResult !== undefined) {
          const llmTitle = llmResult.title.trim()
          const llmSummary = llmResult.summary.trim()
          if (llmTitle !== '' && llmSummary !== '' && !isColdStartDebugTopic(llmTitle) && !isMechanicalInventoryText(llmSummary)) {
            synthesizedTitle = llmTitle
            synthesizedSummary = llmSummary
            if (llmResult.highlights !== undefined && llmResult.highlights.length > 0) {
              finalHighlights = llmResult.highlights.slice(0, maxHighlights)
            }
            if (llmResult.suggestedActions !== undefined && llmResult.suggestedActions.length > 0) {
              finalActions = [...llmResult.suggestedActions]
            }
          }
        }
      } catch (_error: unknown) {
        // LLM synthesis failure does not emit raw mechanical cold-start debug fallbacks.
      }
    }
    if (synthesizedTitle === undefined || synthesizedSummary === undefined) {
      const firstThought = thoughts[0]
      if (firstThought === undefined) return undefined
      synthesizedTitle = firstThought.topic.trim()
      synthesizedSummary = thoughts.slice(0, 2).map(thought => thought.summary.trim()).filter(Boolean).join(' · ')
      if (synthesizedTitle === '' || synthesizedSummary === '') return undefined
      finalActions = ['Review top proactive insights and promote any urgent follow-ups']
    }
    const consumedNotes = await this.consumeDreamNotes(unconsumed.map(note => note.id))
    const card: IcebreakerCard = {
      id: `icebreaker-${nowMs}-${randomUUID().slice(0, 8)}`,
      createdAt: nowMs,
      title: synthesizedTitle,
      summary: synthesizedSummary,
      highlights: finalHighlights,
      suggestedActions: finalActions,
      sourceNoteIds: consumedNotes.map(note => note.id),
      sourceThoughtIds: thoughts.map(thought => thought.id),
    }
    this.latestIcebreaker = card
    this.options.onChange?.()
    const deliver = options.deliver ?? this.options.onDeliverIcebreaker
    if (deliver !== undefined) {
      try {
        await deliver(card)
      } catch (_error: unknown) {
        // Delivery failure keeps the synthesized card available in the Home proactive feed.
      }
    }
    return card
  }

  /**
   * Read the most recently synthesized Parent check-in card, if any.
   * @returns latest check-in card or `undefined`.
   */
  getLatestIcebreaker(): IcebreakerCard | undefined {
    return this.latestIcebreaker
  }

  private unconsumedCount(): number {
    let count = 0
    for (const note of this.notes.values()) if (!note.consumed) count += 1
    return count
  }

  private persistNote(note: DreamNote): void {
    if (note.filePath === undefined) return
    mkdirSync(this.notesDir, { recursive: true })
    writeFileSync(note.filePath, serializeDreamNote(note), 'utf8')
  }

  private loadPersistedNotes(): void {
    if (!existsSync(this.notesDir)) return
    let files: string[]
    try {
      files = readdirSync(this.notesDir).filter(name => name.endsWith('.md')).sort()
    } catch (_error: unknown) {
      // Unreadable notes directory starts with an empty in-memory index until a cycle writes.
      return
    }
    for (const name of files) {
      const filePath = join(this.notesDir, name)
      const content = safeReadText(filePath, 65_536)
      if (content === undefined) continue
      const parsed = parseDreamNoteFile(filePath, content)
      if (parsed === undefined) continue
      if (isColdStartDebugTopic(parsed.topic) || isMechanicalInventoryText(parsed.summary)) continue
      this.notes.set(parsed.id, parsed)
      if (parsed.revision > this.revisionCounter) this.revisionCounter = parsed.revision
    }
    this.trimNotes()
    if (this.unconsumedCount() > 0) this.phase = 'ready'
  }

  private trimNotes(): void {
    if (this.notes.size <= this.maxNotes) return
    const ordered = [...this.notes.values()].sort((left, right) => left.revision - right.revision)
    for (const drop of ordered.slice(0, this.notes.size - this.maxNotes)) this.notes.delete(drop.id)
  }
}
