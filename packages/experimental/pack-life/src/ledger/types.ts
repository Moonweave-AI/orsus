/**
 * Vocabulary of the bills ledger: entries, sources, import requests, and heartbeat findings.
 * @module @moonweaveai/cantilune-experimental-pack-life/ledger/types
 */

import { createHash } from 'node:crypto'
import type { Branded } from '@moonweaveai/cantilune-brand'
import { brandString } from '@moonweaveai/cantilune-brand'
import type { SlashDateOrder } from '../money.ts'

/** Stable identity of one ledger entry; the same purchase imported twice has the same id. */
export type LedgerEntryId = Branded<'LedgerEntryId'>

/** What an entry records. */
export const LEDGER_KINDS = ['charge', 'receipt', 'invoice'] as const
/** One of {@link LEDGER_KINDS}: a statement line, a paid receipt, or a bill that may still be open. */
export type LedgerKind = (typeof LEDGER_KINDS)[number]

/** Where an entry came from. */
export const LEDGER_SOURCES = ['bank-csv', 'card-csv', 'alipay', 'wechat', 'statement-text', 'email-receipt', 'email-invoice'] as const
/** One of {@link LEDGER_SOURCES}. */
export type LedgerSource = (typeof LEDGER_SOURCES)[number]

/** Billing cycles the checks recognize. */
export const RECURRENCES = ['weekly', 'monthly', 'quarterly', 'yearly'] as const
/** One of {@link RECURRENCES}. */
export type Recurrence = (typeof RECURRENCES)[number]

/** One bill, receipt, or statement charge. Amounts are minor units; a positive amount is money spent. */
export interface LedgerEntry {
  readonly id: LedgerEntryId
  readonly kind: LedgerKind
  readonly source: LedgerSource
  readonly merchant: string
  readonly description: string
  /** `YYYY-MM-DD`. */
  readonly date: string
  readonly amountMinor: number
  /** Upper-case ISO 4217 code. */
  readonly currency: string
  /** False for an invoice that has not been paid. */
  readonly paid: boolean
  readonly dueDate?: string
  /** Date a free trial ends and the charge starts. */
  readonly trialEnds?: string
  readonly recurrence?: Recurrence
  /** Invoice, order, or transaction number. */
  readonly reference?: string
}

/** Formats `ledger_import` reads; `auto` picks one from the text. */
export const IMPORT_FORMATS = ['auto', 'bank-csv', 'card-csv', 'alipay', 'wechat', 'statement-text', 'receipt', 'invoice'] as const
/** One of {@link IMPORT_FORMATS}. */
export type ImportFormat = (typeof IMPORT_FORMATS)[number]

/** Options every parser takes. */
export interface ParseOptions {
  /** Currency of a document that names none. */
  readonly currency: string
  readonly slashDateOrder: SlashDateOrder
  /** Most entries one parse returns; the rest count as skipped. */
  readonly maxRows: number
}

/** What a parser found in one document. */
export interface ParseResult {
  readonly entries: readonly LedgerEntry[]
  /** Lines or rows that were read but are not charges: income, refunds, failed payments, headers, totals. */
  readonly skipped: number
  /** Short, path-free descriptions of lines that looked like charges but could not be read. */
  readonly problems: readonly string[]
}

/** The checks that read the ledger. */
export const CHECK_KINDS = ['renewal', 'price-increase', 'duplicate', 'trial-converting', 'due-date'] as const
/** One of {@link CHECK_KINDS}. */
export type CheckKind = (typeof CHECK_KINDS)[number]

/** One thing the ledger wants a resident to look at. */
export interface LedgerFinding {
  readonly check: CheckKind
  /** Stable key; it changes when the situation changes, for example at the next renewal date. */
  readonly key: string
  /** Entry the finding is about. */
  readonly ref: LedgerEntryId
  /** One line; it contains merchant text from imported documents and is untrusted. */
  readonly summary: string
  /** `YYYY-MM-DD` the finding is due, or the date of the charge it is about. */
  readonly dueAt: string
}

/**
 * Brand an id.
 * @param value - id text.
 * @returns the branded id.
 */
export function ledgerEntryId(value: string): LedgerEntryId {
  return brandString<LedgerEntryId>(value)
}

/**
 * Normalize a merchant name for grouping: case, width, spacing, and trailing reference numbers do not matter.
 * @param merchant - name as printed on a statement or receipt.
 * @returns the grouping key.
 */
export function merchantKey(merchant: string): string {
  return merchant.normalize('NFKC').toLowerCase().replaceAll(/[*#]\s*\w+$/gu, '').replaceAll(/[^\p{L}\p{N}]+/gu, ' ').trim().slice(0, 60)
}

/**
 * Derive the identity of an entry from what makes a purchase the same purchase.
 * @param entry - the entry without its id.
 * @param occurrence - 1 for the first line of a document that matches these fields, 2 for the second, so two equal
 *   purchases on one day stay two entries.
 * @returns a stable id.
 */
export function entryIdOf(entry: Omit<LedgerEntry, 'id'>, occurrence = 1): LedgerEntryId {
  const key = [entry.date, merchantKey(entry.merchant), entry.amountMinor, entry.currency, entry.reference ?? entry.description.slice(0, 40), occurrence].join('|')
  return ledgerEntryId(createHash('sha256').update(key).digest('hex').slice(0, 20))
}

/**
 * Build an entry with its id.
 * @param fields - every field except the id.
 * @param occurrence - see {@link entryIdOf}.
 * @returns the entry.
 */
export function makeEntry(fields: Omit<LedgerEntry, 'id'>, occurrence = 1): LedgerEntry {
  return { id: entryIdOf(fields, occurrence), ...fields }
}
