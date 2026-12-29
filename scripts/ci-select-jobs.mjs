/**
 * Selects which CI jobs must run for a set of changed repository paths.
 *
 * Design invariant: fail safe. Any unrecognized root file, workflow/config change,
 * manual dispatch, or missing git base runs the full matrix. Narrowing only skips
 * jobs that cannot be affected by the changed paths.
 */
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const ZERO_SHA = /^0+$/u

const FULL_TRIGGER_EXACT = new Set([
  '.github/workflows/ci.yml',
  'scripts/ci-select-jobs.mjs',
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'vitest.config.ts',
  'vitest.e2e.config.ts',
  'vitest.coverage.config.ts',
])

const FULL_TRIGGER_PREFIXES = [
  'vendor/',
  'packages/test-support/',
]

const COMPUTER_E2E_PREFIXES = [
  'packages/experimental/environment-docker/',
  'packages/experimental/environment-images/',
  'packages/experimental/environment-egress/',
  'packages/experimental/environment/',
  'packages/experimental/cua/',
  'packages/experimental/browser-use-env/',
  'packages/ssh/',
  'packages/sandbox/',
  'packages/util/http-proxy/',
  'apps/desktop/scripts/computer-image',
]

const WINDOWS_HOST_EXTRA_PREFIXES = [
  'packages/experimental/computer-use-host-screen/',
  'packages/experimental/environment-ssh/',
  'packages/subagent/',
  'packages/subprocess/',
]

const PYTHON_AND_SERVICES_PREFIXES = [
  'python/',
  'services/feed-auth/',
  'packages/sdk/',
  'packages/core/',
  'packages/session/',
  'packages/interaction/',
  'packages/guard/',
  'snapshots/sdk/',
  'scripts/snapshots/python-sdk-single-exe/',
]

const WINDOWS_HOST_TEST_FILES = new Set([
  'packages/experimental/environment-docker/tests/windows-host.spec.ts',
  'packages/experimental/environment-docker/tests/computer-image.spec.ts',
  'packages/experimental/environment-docker/tests/wsl-proxy.spec.ts',
  'packages/experimental/environment-egress/tests/proxy-names.spec.ts',
  'packages/experimental/environment-egress/tests/windows-sockets.spec.ts',
  'packages/util/http-proxy/tests/follow.spec.ts',
  'packages/experimental/cua/tests/windows-real.spec.ts',
  'packages/experimental/computer-use-host-screen/tests/windows-real.spec.ts',
  'packages/experimental/environment-ssh/tests/windows-real-ssh.spec.ts',
  'packages/experimental/environment-ssh/tests/windows-openssh.spec.ts',
  'packages/experimental/environment-docker/tests/windows-real.spec.ts',
  'packages/subagent/subagent-codex/tests/windows-real.spec.ts',
])

const isDocPath = (path) =>
  path.startsWith('docs/')
  || path.startsWith('website/')
  || path.startsWith('.agents/')
  || path.endsWith('.md')
  || path.endsWith('.i18n.yaml')

const isUnitSpecPath = (path) =>
  /\.(?:client\.)?(?:spec|test)\.(?:ts|tsx|mts|js|mjs)$/u.test(path)
  && !path.endsWith('.e2e.ts')
  && !path.startsWith('python/')
  && !path.startsWith('services/')

const isKnownCodeRoot = (path) =>
  path.startsWith('packages/')
  || path.startsWith('apps/')
  || path.startsWith('scripts/')
  || path.startsWith('native/')
  || path.startsWith('memory-system/')
  || path.startsWith('python/')
  || path.startsWith('services/')
  || path.startsWith('snapshots/')
  || path.startsWith('benchmarks/')

const isFullTrigger = (path) =>
  FULL_TRIGGER_EXACT.has(path)
  || path.startsWith('tsconfig')
  || path.startsWith('oxlint')
  || path.startsWith('vitest')
  || FULL_TRIGGER_PREFIXES.some(prefix => path.startsWith(prefix))
  || (!isDocPath(path) && !isKnownCodeRoot(path))

const matchesAnyPrefix = (path, prefixes) => prefixes.some(prefix => path.startsWith(prefix))

/**
 * Full-matrix selection used on workflow_dispatch, config/workflow edits, or unknown git diff bases.
 * @returns {Record<string, unknown>} All jobs enabled.
 */
export function fullSelection() {
  return {
    full: true,
    static_job: true,
    static_code: true,
    static_docs: true,
    build: true,
    unit_mode: 'full',
    unit_targets: '[]',
    python: true,
    computer_e2e: true,
    windows_host: true,
    windows_smoke: true,
  }
}

/**
 * Computes the minimal sound CI job matrix for the given changed repository paths.
 * @param {readonly string[] | null} changedFiles - Repository-relative POSIX paths, or null if diff could not be determined.
 * @param {string} [eventName] - GitHub Actions event name (`pull_request`, `push`, `workflow_dispatch`).
 * @param {(path: string) => boolean} [fileExists] - Predicate checking whether a spec path still exists on disk.
 * @returns {Record<string, unknown>} Job activation flags and targeted vitest JSON array when applicable.
 */
export function selectCiJobs(changedFiles, eventName = 'push', fileExists = () => true) {
  if (eventName === 'workflow_dispatch' || changedFiles === null || changedFiles.length === 0) {
    return fullSelection()
  }

  const files = [...new Set(changedFiles.map(file => file.replaceAll('\\', '/').trim()).filter(Boolean))]
  if (files.length === 0 || files.some(isFullTrigger)) {
    return fullSelection()
  }

  // Docs-only changes only need documentation checks, skipping typecheck, lint, build, unit tests, and E2E.
  if (files.every(isDocPath)) {
    return {
      full: false,
      static_job: true,
      static_code: false,
      static_docs: true,
      build: false,
      unit_mode: 'none',
      unit_targets: '[]',
      python: false,
      computer_e2e: false,
      windows_host: false,
      windows_smoke: false,
    }
  }

  // Pure Python / feed-auth service changes only need Python & services tests (plus docs if any .md changed).
  const isPythonOrServiceOnly = files.every(
    file => file.startsWith('python/') || file.startsWith('services/feed-auth/') || isDocPath(file),
  )
  if (isPythonOrServiceOnly) {
    const hasDocs = files.some(isDocPath)
    return {
      full: false,
      static_job: hasDocs,
      static_code: false,
      static_docs: hasDocs,
      build: false,
      unit_mode: 'none',
      unit_targets: '[]',
      python: true,
      computer_e2e: false,
      windows_host: false,
      windows_smoke: false,
    }
  }

  // Changes strictly limited to Vitest spec files (and optionally docs) can run targeted vitest instead of all shards.
  const specFiles = files.filter(isUnitSpecPath)
  const isSpecOnly = specFiles.length > 0
    && files.every(file => isUnitSpecPath(file) || isDocPath(file))
  if (isSpecOnly && specFiles.length <= 25) {
    const existingSpecs = specFiles.filter(fileExists)
    const hasDocs = files.some(isDocPath)
    const needsWindowsHost = specFiles.some(file => WINDOWS_HOST_TEST_FILES.has(file))
    const needsPython = specFiles.some(file => matchesAnyPrefix(file, PYTHON_AND_SERVICES_PREFIXES))
    return {
      full: false,
      static_job: true,
      static_code: true,
      static_docs: hasDocs,
      build: false,
      unit_mode: existingSpecs.length > 0 ? 'targeted' : 'none',
      unit_targets: JSON.stringify(existingSpecs),
      python: needsPython,
      computer_e2e: false,
      windows_host: needsWindowsHost,
      windows_smoke: needsWindowsHost,
    }
  }

  // General code changes: run static, build, full sharded unit tests, and Windows typecheck,
  // while running heavy E2E / Windows host / Python suites only when their owned areas changed.
  const nonDocFiles = files.filter(file => !isDocPath(file))
  const computerE2e = nonDocFiles.some(file => matchesAnyPrefix(file, COMPUTER_E2E_PREFIXES))
  const windowsHost = computerE2e
    || nonDocFiles.some(file => matchesAnyPrefix(file, WINDOWS_HOST_EXTRA_PREFIXES))
  const python = nonDocFiles.some(
    file => matchesAnyPrefix(file, PYTHON_AND_SERVICES_PREFIXES) || file.startsWith('scripts/'),
  )

  return {
    full: false,
    static_job: true,
    static_code: true,
    static_docs: true,
    build: true,
    unit_mode: 'full',
    unit_targets: '[]',
    python,
    computer_e2e: computerE2e,
    windows_host: windowsHost,
    windows_smoke: true,
  }
}

function readChangedFilesFromGit(eventName, baseSha, headSha) {
  if (eventName === 'workflow_dispatch') return null
  if (!baseSha || ZERO_SHA.test(baseSha)) return null
  const head = headSha || 'HEAD'
  try {
    const hasBase = (() => {
      try {
        execFileSync('git', ['cat-file', '-e', `${baseSha}^{commit}`], { stdio: 'ignore' })
        return true
      } catch {
        return false
      }
    })()
    if (!hasBase) {
      execFileSync('git', ['fetch', '--no-tags', '--depth=50', 'origin', baseSha], { stdio: 'ignore' })
    }
    const range = eventName === 'pull_request' ? `${baseSha}...${head}` : `${baseSha}..${head}`
    const output = execFileSync('git', ['diff', '--name-only', range], { encoding: 'utf8' })
    return output.split(/\r?\n/u).map(line => line.trim()).filter(Boolean)
  } catch {
    return null
  }
}

function main() {
  const eventName = process.env.GITHUB_EVENT_NAME ?? 'push'
  const baseSha = process.env.CI_BASE_SHA ?? ''
  const headSha = process.env.CI_HEAD_SHA ?? 'HEAD'
  const changed = readChangedFilesFromGit(eventName, baseSha, headSha)
  const selected = selectCiJobs(changed, eventName, file => existsSync(file))
  const lines = Object.entries(selected).map(([key, value]) => `${key}=${String(value)}`)
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`)
  }
  const summary = [
    `CI job selection (event=${eventName}, changed=${changed === null ? 'unknown -> full' : String(changed.length)}):`,
    ...lines.map(line => `  ${line}`),
  ].join('\n')
  console.log(summary)
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\`\`\`\n${summary}\n\`\`\`\n`)
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
