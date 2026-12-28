/** The raw error behind a plain sentence, kept where a person can open it. */
import type { ReactNode } from 'react'
import css from './Summary.module.css'

/**
 * Error text of a failed request, with URL sign-ins and access tokens masked.
 * @param reason - thrown value or reported error text.
 * @returns at most 600 characters; empty when there is nothing to show.
 */
export function causeText(reason: unknown): string {
  const raw = reason instanceof Error ? reason.message : typeof reason === 'string' ? reason : ''
  return raw
    .replace(/(\w:\/\/)[^/\s@]+@/gu, '$1•••@')
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{8,}/gu, '$1 •••')
    .replace(/\b(?:sk|ghp|gho|ghs|github_pat)[-_][A-Za-z0-9_-]{8,}/gu, '•••')
    .trim()
    .slice(0, 600)
}

/**
 * Closed details holding an error's own words.
 * @param props - the masked error text and the label that opens it.
 * @returns the disclosure, or nothing without a text.
 */
export function Cause({ cause, label }: { readonly cause: string; readonly label: string }): ReactNode {
  return cause === '' ? null : <details className={css.cause}><summary>{label}</summary>{cause}</details>
}
