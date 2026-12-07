/**
 * The bills ledger service: imports documents into the Space database, reads it back, and turns the checks into
 * heartbeat agenda items.
 * @module @moonweaveai/cantilune-experimental-pack-life/ledger/service
 */

import type { AgendaProvider } from '@moonweaveai/cantilune-experimental-duty'
import type { WorkspaceActor } from '@moonweaveai/cantilune-experimental-workspace-domain'
import type { ResidentId } from '@moonweaveai/cantilune-experimental-resident/types'
import type { ResolvedConfig } from '../config.ts'
import { PackLifeError } from '../errors.ts'
import { runChecks } from './checks.ts'
import { parseDocument } from './parse.ts'
import type { LedgerStore } from './store.ts'
import type { ImportFormat, LedgerEntryId, LedgerFinding } from './types.ts'

/** What `importText` did. */
export interface LedgerImportResult {
  /** Format that read the text. */
  readonly format: Exclude<ImportFormat, 'auto'>
  /** Entries written to the ledger. */
  readonly imported: number
  /** Entries the ledger already held. */
  readonly duplicates: number
  /** Lines or rows that are not charges, and entries beyond the import limit. */
  readonly skipped: number
  /** Short descriptions of lines that looked like charges but could not be read. */
  readonly problems: readonly string[]
}

/** Extracts text from a document the ledger cannot read directly, such as a PDF statement. */
export interface DocumentTextPort {
  /** Media types the port serves, lower case. */
  readonly mediaTypes: readonly string[]
  /**
   * Extract the text of one document.
   * @param document - the bytes and their media type.
   * @param signal - cancels the extraction.
   * @returns the text in reading order, one transaction or labeled field per line.
   */
  extractText(document: { readonly mediaType: string; readonly data: Uint8Array }, signal: AbortSignal): Promise<string>
}

/** Public service interface provided at `ctx.billsLedger`. */
export interface LedgerService {
  /**
   * Parse text and add the new entries to the ledger.
   * @param text - CSV, statement text, receipt, or invoice text.
   * @param format - format name, or `auto`.
   * @param actor - writer; its Space holds the ledger.
   * @param currency - currency of a document that names none; defaults to the configured currency.
   * @returns the counts of the import.
   * @throws PackLifeError `LEDGER_INVALID_INPUT` for empty or oversized text, `LEDGER_UNSUPPORTED_FORMAT` when `auto` finds no
   *   format, and `LEDGER_STORE_FAILED` when the Space does not apply the write.
   */
  importText(text: string, format: ImportFormat, actor: WorkspaceActor, currency?: string): Promise<LedgerImportResult>
  /**
   * Extract the text of a document with a registered port, then import it.
   * @param document - the document bytes and media type.
   * @param format - format name, or `auto`.
   * @param actor - writer.
   * @param signal - cancels the extraction.
   * @returns the counts of the import.
   * @throws PackLifeError `LEDGER_NO_DOCUMENT_PARSER` when no port serves the media type, plus the errors of `importText`.
   */
  importDocument(
    document: { readonly mediaType: string; readonly data: Uint8Array }, format: ImportFormat, actor: WorkspaceActor, signal: AbortSignal,
  ): Promise<LedgerImportResult>
  /**
   * Add a document text extractor.
   * @param port - the extractor.
   * @returns a disposer that removes it.
   */
  registerDocumentText(port: DocumentTextPort): () => void
  /**
   * List what the checks find today, minus what was already handled.
   * @param actor - reader.
   * @param today - the local calendar day, `YYYY-MM-DD`.
   * @returns the open findings, at most `maxAgendaItems`.
   */
  findings(actor: WorkspaceActor, today: string): Promise<readonly LedgerFinding[]>
  /**
   * Mark a finding handled so later ticks stop reporting it.
   * @param actor - writer.
   * @param ref - entry the finding is about.
   * @param key - the finding's key.
   * @returns false when the ledger holds no such entry.
   */
  acknowledge(actor: WorkspaceActor, ref: LedgerEntryId, key: string): Promise<boolean>
  /**
   * Build the heartbeat `check` agenda provider over the ledger.
   * @param actorOf - the Space actor of a resident, or `undefined` when it has none.
   * @param todayOf - the resident's local calendar day.
   * @returns the provider for `ctx.heartbeat.registerAgenda('check', provider)`.
   */
  agenda(
    actorOf: (resident: ResidentId) => WorkspaceActor | undefined, todayOf: (resident: ResidentId, now: Date) => string,
  ): AgendaProvider
}

/** Default implementation of {@link LedgerService}. */
export class LedgerServiceImpl implements LedgerService {
  private readonly ports = new Set<DocumentTextPort>()

  /**
   * @param store - ledger storage.
   * @param config - validated configuration.
   * @param warn - reports rows the ledger could not read.
   */
  constructor(
    private readonly store: LedgerStore, private readonly config: ResolvedConfig, private readonly warn: (message: string) => void,
  ) {}

  async importText(text: string, format: ImportFormat, actor: WorkspaceActor, currency?: string): Promise<LedgerImportResult> {
    if (text.trim() === '') throw new PackLifeError('The text to import is empty.', 'LEDGER_INVALID_INPUT')
    if (text.length > this.config.maxImportChars) {
      throw new PackLifeError(`The text is longer than the ${String(this.config.maxImportChars)} characters one import accepts.`, 'LEDGER_INVALID_INPUT')
    }
    const code = currency?.toUpperCase() ?? this.config.defaultCurrency
    if (!/^[A-Z]{3}$/u.test(code)) throw new PackLifeError('The currency must be a three-letter ISO 4217 code.', 'LEDGER_INVALID_INPUT')
    const parsed = parseDocument(text, format, {
      currency: code, slashDateOrder: this.config.slashDateOrder, maxRows: this.config.maxImportRows,
    })
    const held = new Set((await this.store.list(actor, this.config.maxLedgerRows)).entries.map(entry => entry.id))
    const fresh = [...new Map(parsed.entries.filter(entry => !held.has(entry.id)).map(entry => [entry.id, entry])).values()]
    if (fresh.length > 0) await this.store.add(actor, fresh)
    return {
      format: parsed.format, imported: fresh.length, duplicates: parsed.entries.length - fresh.length,
      skipped: parsed.skipped, problems: parsed.problems,
    }
  }

  async importDocument(
    document: { readonly mediaType: string; readonly data: Uint8Array }, format: ImportFormat, actor: WorkspaceActor, signal: AbortSignal,
  ): Promise<LedgerImportResult> {
    const mediaType = document.mediaType.toLowerCase()
    const port = [...this.ports].find(candidate => candidate.mediaTypes.includes(mediaType))
    if (port === undefined) throw new PackLifeError(`No document parser is registered for ${mediaType}.`, 'LEDGER_NO_DOCUMENT_PARSER')
    return this.importText(await port.extractText({ ...document, mediaType }, signal), format, actor)
  }

  registerDocumentText(port: DocumentTextPort): () => void {
    this.ports.add(port)
    return () => { this.ports.delete(port) }
  }

  async findings(actor: WorkspaceActor, today: string): Promise<readonly LedgerFinding[]> {
    const stored = await this.store.list(actor, this.config.maxLedgerRows)
    if (stored.unreadable > 0) this.warn(`The bills ledger has ${String(stored.unreadable)} rows that are not ledger entries; the checks ignore them.`)
    return runChecks(stored.entries, today, this.config)
      .filter(finding => stored.acknowledged.get(finding.ref)?.includes(finding.key) !== true)
      .slice(0, this.config.maxAgendaItems)
  }

  acknowledge(actor: WorkspaceActor, ref: LedgerEntryId, key: string): Promise<boolean> {
    return this.store.acknowledge(actor, ref, key)
  }

  agenda(
    actorOf: (resident: ResidentId) => WorkspaceActor | undefined, todayOf: (resident: ResidentId, now: Date) => string,
  ): AgendaProvider {
    return {
      name: 'bills-ledger',
      collect: async (resident, now) => {
        const actor = actorOf(resident)
        if (actor === undefined) return []
        return (await this.findings(actor, todayOf(resident, now))).map(finding => ({
          kind: finding.check, summary: finding.summary, ref: `ledger:${finding.ref}:${finding.key}`,
          dueAt: new Date(`${finding.dueAt}T00:00:00Z`).toISOString(),
        }))
      },
    }
  }
}
