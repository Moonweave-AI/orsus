/** Shared test helpers: fixtures and ledger entries. */

import { readFileSync } from 'node:fs'
import { Config, resolveConfig, type ResolvedConfig } from '../src/config.ts'
import { makeEntry, type LedgerEntry, type ParseOptions } from '../src/ledger/types.ts'

/**
 * Read a synthetic fixture.
 * @param name - file name under `tests/fixtures`.
 * @returns the file text.
 */
export function fixture(name: string): string {
  return readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')
}

/** Parse options used by the parser tests. */
export const OPTIONS: ParseOptions = { currency: 'USD', slashDateOrder: 'mdy', maxRows: 100 }

/**
 * Build a paid charge entry.
 * @param merchant - merchant name.
 * @param date - `YYYY-MM-DD`.
 * @param amountMinor - amount in minor units.
 * @param extra - fields that override the defaults.
 * @returns the entry.
 */
export function charge(merchant: string, date: string, amountMinor: number, extra: Partial<Omit<LedgerEntry, 'id'>> = {}): LedgerEntry {
  return makeEntry({ kind: 'charge', source: 'bank-csv', merchant, description: merchant, date, amountMinor, currency: 'USD', paid: true, ...extra })
}

/**
 * Validate a config the way the loader does.
 * @param input - fields that override the defaults.
 * @returns the resolved configuration.
 */
export function resolved(input: Parameters<typeof Config>[0] = {}): ResolvedConfig {
  return resolveConfig(Config(input))
}
