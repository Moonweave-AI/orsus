/**
 * Static hygiene gate enforcing workspace-domain v2 declarative contracts:
 * 1. `workspace-domain/src/tools.ts` must never re-introduce procedural `if (action === ...)` input-patching ladders
 *    or hardcoded alias tables (`DOC_ACTION_ALIASES`, `sanitizeActionInput`, `normalizeWorkspaceAction`).
 * 2. Every workspace-domain `registerKind(...)` owner must provide a `descriptor` with `summarize`.
 * @module scripts/verify-workspace-contracts
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

/** One workspace-contract violation reported by this gate. */
export interface WorkspaceContractViolation {
  readonly file: string
  readonly rule: 'no-procedural-action-ladder' | 'missing-kind-descriptor'
  readonly detail: string
}

const FORBIDDEN_TOOLS_PATTERNS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  { pattern: /\bif\s*\(\s*(?:action|actionName|args\.action)\s*===?\s*['"][^'"]+['"]/u, label: 'procedural `if (action === ...)` branch' },
  { pattern: /\b(?:DOC_ACTION_ALIASES|sanitizeActionInput|normalizeWorkspaceAction)\b/u, label: 'legacy procedural action sanitizer symbol' },
]

const KIND_PROVIDER_PACKAGES = [
  'packages/experimental/workspace-domain/src',
  'packages/experimental/workspace-knowledge/src',
  'packages/experimental/workspace-work/src',
  'packages/experimental/workspace-comms/src',
  'packages/experimental/workspace-people/src',
  'packages/experimental/client-ui-goals-dashboards/src/goals',
  'packages/experimental/client-ui-home-inbox/src/home',
] as const

function walkTsFiles(dir: string): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...walkTsFiles(full))
    else if (entry.endsWith('.ts') && !entry.endsWith('.d.ts')) out.push(full)
  }
  return out
}

/**
 * Inspect `tools.ts` text for forbidden procedural action normalization ladders.
 * @param source - file contents of `workspace-domain/src/tools.ts`.
 * @param file - relative file path for reporting.
 * @returns violations found in `source`.
 */
export function checkToolsSource(source: string, file: string): WorkspaceContractViolation[] {
  const violations: WorkspaceContractViolation[] = []
  for (const check of FORBIDDEN_TOOLS_PATTERNS) {
    if (check.pattern.test(source)) {
      violations.push({
        file,
        rule: 'no-procedural-action-ladder',
        detail: `Found forbidden ${check.label}; action aliasing and input normalization belong declaratively in schemaKit and ActionDefinition.`,
      })
    }
  }
  return violations
}

/**
 * Inspect one domain provider source file to verify that every `registerKind(...)` registration declares a
 * `descriptor` (either inline or via a helper function like `adapterOf`).
 * @param source - TypeScript source text.
 * @param file - relative file path for reporting.
 * @returns violations found in `source`.
 */
export function checkKindRegistrationsSource(source: string, file: string): WorkspaceContractViolation[] {
  if (!source.includes('.registerKind(')) return []
  const violations: WorkspaceContractViolation[] = []
  const fileDefinesDescriptor = /\bdescriptor\s*:/u.test(source) && /\bsummarize\s*(?:\(|:)/u.test(source)
  const callRe = /\.registerKind\s*\(\s*([^,\n]+)\s*,\s*([^)\n]+)/gu
  for (let m = callRe.exec(source); m !== null; m = callRe.exec(source)) {
    const kindExpr = m[1]?.trim() ?? '<unknown>'
    const adapterArg = m[2]?.trim() ?? ''
    const windowText = source.slice(m.index, Math.min(source.length, m.index + 1600))
    const hasInlineDescriptor = /\bdescriptor\s*:/u.test(windowText) && /\bsummarize\s*(?:\(|:)/u.test(windowText)
    const usesDescriptorHelper = /\badapterOf\s*\(/u.test(windowText) || /\bkindAdapter\s*\(/u.test(windowText)
    const delegatesToLocalBuilder = !adapterArg.startsWith('{') && fileDefinesDescriptor
    if (!hasInlineDescriptor && !usesDescriptorHelper && !delegatesToLocalBuilder) {
      violations.push({
        file,
        rule: 'missing-kind-descriptor',
        detail: `registerKind(${kindExpr}, ...) must declare a KindDescriptor with summarize() so entities never fall back to opaque IDs.`,
      })
    }
  }
  return violations
}

/**
 * Run all workspace-contract static checks across the repository root.
 * @param rootDir - repository root directory.
 * @returns list of violations (empty when compliant).
 */
export function verifyWorkspaceContracts(rootDir: string = ROOT): WorkspaceContractViolation[] {
  const violations: WorkspaceContractViolation[] = []
  const toolsFile = join(rootDir, 'packages/experimental/workspace-domain/src/tools.ts')
  if (existsSync(toolsFile)) {
    violations.push(...checkToolsSource(readFileSync(toolsFile, 'utf8'), relative(rootDir, toolsFile)))
  }
  for (const relDir of KIND_PROVIDER_PACKAGES) {
    for (const absFile of walkTsFiles(join(rootDir, relDir))) {
      violations.push(...checkKindRegistrationsSource(readFileSync(absFile, 'utf8'), relative(rootDir, absFile)))
    }
  }
  return violations
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const violations = verifyWorkspaceContracts(ROOT)
  if (violations.length > 0) {
    console.error(`verify-workspace-contracts: ${violations.length} violation(s):`)
    for (const v of violations) console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`)
    process.exit(1)
  }
  console.log('verify-workspace-contracts: OK')
}
