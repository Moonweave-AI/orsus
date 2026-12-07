/**
 * Static hygiene gate enforcing multi-Space tenant isolation invariants:
 * 1. Experimental domain packages must not bypass Space filtering with `spaceId === undefined ||` or
 *    `scoped === undefined ||` wildcards.
 * 2. Partitioned entity tables in `workspace-work` and `workspace-people` must access storage through
 *    `scopedTable`, `scopedTxTable`, or `scopedKey` rather than unpartitioned bare-key `domain.table(...).get/put/delete`.
 * @module scripts/verify-tenant-isolation
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

/** One tenant-isolation violation reported by this gate. */
export interface TenantIsolationViolation {
  readonly file: string
  readonly rule: 'no-space-wildcard-bypass' | 'require-scoped-table-key'
  readonly detail: string
}

const WILDCARD_PATTERNS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  {
    pattern: /(?:\b[a-zA-Z0-9_]+\.spaceId|\bscoped)\s*===\s*undefined\s*\|\|\s*[a-zA-Z0-9_.]+\s*===\s*(?!['"])[a-zA-Z_]/u,
    label: 'wildcard `<record>.spaceId === undefined || <record>.spaceId === spaceId` bypass leaks records across Spaces',
  },
]

const PARTITIONED_PACKAGES: readonly {
  readonly dir: string
  readonly exemptTables: ReadonlySet<string>
}[] = [
  {
    dir: 'packages/experimental/workspace-work/src',
    // `counter` uses `actor.spaceId` directly as its table key (1 row per Space).
    exemptTables: new Set(['counter']),
  },
  {
    dir: 'packages/experimental/workspace-people/src',
    exemptTables: new Set(),
  },
]

const DIRECT_UNSCOPED_TABLE_OP_RE = /\b(?:domain|tx|source)\.table\(\s*['"]([a-z0-9_]+)['"]\s*\)\.(get|put|delete)\(\s*([^,)]+)/gu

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
 * Check one TypeScript source file for forbidden `spaceId === undefined ||` wildcard bypasses.
 * @param source - file source text.
 * @param file - repository-relative path for reporting.
 * @returns violations found in `source`.
 */
export function checkSpaceWildcardSource(source: string, file: string): TenantIsolationViolation[] {
  const violations: TenantIsolationViolation[] = []
  const lines = source.split('\n')
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    const trimmed = line.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue
    for (const check of WILDCARD_PATTERNS) {
      if (check.pattern.test(line)) {
        violations.push({
          file: `${file}:${i + 1}`,
          rule: 'no-space-wildcard-bypass',
          detail: check.label,
        })
      }
    }
  }
  return violations
}

/**
 * Check one source file in a partitioned workspace package for direct bare-key `table(name).get/put/delete` calls.
 * @param source - file source text.
 * @param file - repository-relative path for reporting.
 * @param exemptTables - tables whose primary key IS `spaceId` itself (e.g. `counter`).
 * @returns violations found in `source`.
 */
export function checkPartitionedTableSource(
  source: string,
  file: string,
  exemptTables: ReadonlySet<string> = new Set(),
): TenantIsolationViolation[] {
  const violations: TenantIsolationViolation[] = []
  DIRECT_UNSCOPED_TABLE_OP_RE.lastIndex = 0
  for (let match = DIRECT_UNSCOPED_TABLE_OP_RE.exec(source); match !== null; match = DIRECT_UNSCOPED_TABLE_OP_RE.exec(source)) {
    const tableName = match[1] ?? ''
    const op = match[2] ?? ''
    const firstArg = (match[3] ?? '').trim()
    if (exemptTables.has(tableName)) continue
    if (firstArg.startsWith('scopedKey(') || firstArg.includes('\\0') || firstArg.includes('`${')) continue
    const lineNo = source.slice(0, match.index).split('\n').length
    violations.push({
      file: `${file}:${lineNo}`,
      rule: 'require-scoped-table-key',
      detail: `direct table('${tableName}').${op}(${firstArg}) bypasses scopedTable/scopedKey partitioning`,
    })
  }
  return violations
}

/**
 * Run all tenant-isolation static checks across `root`.
 * @param root - repository root directory.
 * @returns all discovered violations.
 */
export function verifyTenantIsolation(root = ROOT): TenantIsolationViolation[] {
  const violations: TenantIsolationViolation[] = []

  const expRoot = join(root, 'packages/experimental')
  if (existsSync(expRoot)) {
    for (const pkg of readdirSync(expRoot)) {
      const srcDir = join(expRoot, pkg, 'src')
      for (const filePath of walkTsFiles(srcDir)) {
        const rel = relative(root, filePath).replaceAll('\\', '/')
        const source = readFileSync(filePath, 'utf8')
        violations.push(...checkSpaceWildcardSource(source, rel))
      }
    }
  }

  for (const pkg of PARTITIONED_PACKAGES) {
    const absDir = join(root, pkg.dir)
    for (const filePath of walkTsFiles(absDir)) {
      const rel = relative(root, filePath).replaceAll('\\', '/')
      if (rel.endsWith('/schema.ts')) continue
      const source = readFileSync(filePath, 'utf8')
      violations.push(...checkPartitionedTableSource(source, rel, pkg.exemptTables))
    }
  }

  return violations
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const violations = verifyTenantIsolation()
  if (violations.length > 0) {
    console.error(`verify-tenant-isolation: ${violations.length} violation(s):`)
    for (const v of violations) {
      console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`)
    }
    process.exit(1)
  }
  console.log('verify-tenant-isolation: OK')
}
