/**
 * Static hygiene gate enforcing polymorphic entity surface coverage and zero raw `.sessionId` JSX text leaks:
 * 1. `@moonweaveai/cantilune-client-ui-entity-surface` must register `entity.chip` and `entity.embed` slots.
 * 2. Core domain UI packages (`ui-reference`, `client-ui-docs`, `client-ui-files`, `client-ui-work`,
 *    `client-ui-comms`, `client-ui-people`, `client-ui-goals-dashboards`) must register adapters on `entityRegistry`.
 * 3. Client TSX views under `packages/experimental/client-ui-*` must not render raw `{*.sessionId}` directly as
 *    user-visible JSX text instead of `<EntityChip kind="session" id={...} />`.
 * @module scripts/verify-entity-surface-coverage
 */

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))

/** One entity-surface coverage violation reported by this gate. */
export interface EntitySurfaceViolation {
  readonly file: string
  readonly rule: 'missing-surface-slots' | 'missing-entity-adapter' | 'raw-session-id-jsx'
  readonly detail: string
}

const REQUIRED_ADAPTER_PACKAGES: readonly { readonly dir: string; readonly kinds: readonly string[] }[] = [
  { dir: 'packages/client/ui-reference/src', kinds: ['session'] },
  { dir: 'packages/experimental/client-ui-docs/src', kinds: ['doc', 'db'] },
  { dir: 'packages/experimental/client-ui-files/src', kinds: ['file'] },
  { dir: 'packages/experimental/client-ui-work/src', kinds: ['task', 'project'] },
  { dir: 'packages/experimental/client-ui-comms/src', kinds: ['session', 'group', 'message'] },
  { dir: 'packages/experimental/client-ui-people/src', kinds: ['person', 'agent', 'team', 'role'] },
  { dir: 'packages/experimental/client-ui-goals-dashboards/src/client', kinds: ['goal'] },
]

function walkFiles(dir: string, exts: readonly string[]): string[] {
  if (!existsSync(dir)) return []
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry)
    const st = statSync(full)
    if (st.isDirectory()) out.push(...walkFiles(full, exts))
    else if (exts.some(ext => entry.endsWith(ext))) out.push(full)
  }
  return out
}

/**
 * Scan one TSX source file for bare `{expr.sessionId}` rendered directly inside JSX element children.
 * @param source - TSX file contents.
 * @param file - relative file path for reporting.
 * @returns violations found in `source`.
 */
export function checkRawSessionIdJsx(source: string, file: string): EntitySurfaceViolation[] {
  const violations: EntitySurfaceViolation[] = []
  // Match `>{foo.sessionId}<` (bare text interpolation between JSX tags, excluding props like `id={foo.sessionId}`).
  const bareJsxSessionIdRe = />\s*\{[A-Za-z0-9_?.]+\.sessionId(?:\s*\?\?\s*[^}]+)?\}\s*</gu
  for (let m = bareJsxSessionIdRe.exec(source); m !== null; m = bareJsxSessionIdRe.exec(source)) {
    violations.push({
      file,
      rule: 'raw-session-id-jsx',
      detail: `Bare sessionId interpolation '${m[0].trim()}' rendered as JSX text; use <EntityChip kind="session" id={...} /> instead.`,
    })
  }
  return violations
}

/**
 * Run all entity-surface coverage checks across the repository root.
 * @param rootDir - repository root directory.
 * @returns list of violations (empty when compliant).
 */
export function verifyEntitySurfaceCoverage(rootDir: string = ROOT): EntitySurfaceViolation[] {
  const violations: EntitySurfaceViolation[] = []

  const coreFile = join(rootDir, 'packages/client/ui-entity-surface/src/client/index.ts')
  if (!existsSync(coreFile)) {
    violations.push({
      file: 'packages/client/ui-entity-surface/src/client/index.ts',
      rule: 'missing-surface-slots',
      detail: 'Missing @moonweaveai/cantilune-client-ui-entity-surface client entrypoint.',
    })
  } else {
    const content = readFileSync(coreFile, 'utf8')
    if (!content.includes("'entity.chip'") || !content.includes("'entity.embed'")) {
      violations.push({
        file: relative(rootDir, coreFile),
        rule: 'missing-surface-slots',
        detail: 'ui-entity-surface must register both entity.chip and entity.embed slots.',
      })
    }
  }

  for (const req of REQUIRED_ADAPTER_PACKAGES) {
    const files = walkFiles(join(rootDir, req.dir), ['.ts', '.tsx'])
    const combined = files.map(f => readFileSync(f, 'utf8')).join('\n')
    const registersEntity = /\b(?:entityRegistry|registry)\??\.register\s*\(/u.test(combined)
    if (!registersEntity) {
      violations.push({
        file: req.dir,
        rule: 'missing-entity-adapter',
        detail: `Expected entityRegistry.register(...) covering [${req.kinds.join(', ')}].`,
      })
      continue
    }
    for (const kind of req.kinds) {
      const kindRe = new RegExp(`kind\\s*:\\s*['"\`]${kind}['"\`]`, 'u')
      if (!kindRe.test(combined)) {
        violations.push({
          file: req.dir,
          rule: 'missing-entity-adapter',
          detail: `Missing entityRegistry adapter for kind '${kind}'.`,
        })
      }
    }
  }

  const expDir = join(rootDir, 'packages/experimental')
  if (existsSync(expDir)) {
    for (const pkg of readdirSync(expDir)) {
      if (!pkg.startsWith('client-ui-')) continue
      for (const tsxFile of walkFiles(join(expDir, pkg, 'src'), ['.tsx'])) {
        violations.push(...checkRawSessionIdJsx(readFileSync(tsxFile, 'utf8'), relative(rootDir, tsxFile)))
      }
    }
  }

  return violations
}

if (resolve(process.argv[1] ?? '') === fileURLToPath(import.meta.url)) {
  const violations = verifyEntitySurfaceCoverage(ROOT)
  if (violations.length > 0) {
    console.error(`verify-entity-surface-coverage: ${violations.length} violation(s):`)
    for (const v of violations) console.error(`  - [${v.rule}] ${v.file}: ${v.detail}`)
    process.exit(1)
  }
  console.log('verify-entity-surface-coverage: OK')
}
