/**
 * arXiv release package builder, deterministic LaTeX flattener/comment cleaner,
 * subprocess ports (`latexpand`, `arxiv_latex_cleaner` / `ALC-NG`, arXiv TeX Live compiler),
 * and fail-loud post-assembly hygiene scanner (`scanArxivPackage`).
 * @module @moonweaveai/cantilune-experimental-research-loop/release/arxiv
 */

import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, posix } from 'node:path'
import { SubprocessExecutableNotFoundError, type SubprocessRuntime } from '@moonweaveai/cantilune-subprocess'
import { ResearchLoopError } from '../errors.ts'
import type { ArxivHygieneViolationKind } from '../ids.ts'

const TEXT_TEX_EXTENSIONS = new Set(['.tex', '.sty', '.cls', '.bbl', '.def', '.cfg'])
const GRAPHICS_EXTENSIONS = ['.pdf', '.png', '.jpg', '.jpeg', '.eps', '.svg'] as const
const VERBATIM_ENVIRONMENTS = new Set(['verbatim', 'verbatim*', 'lstlisting', 'minted'])
const HIDDEN_METADATA_BASENAMES = new Set(['.ds_store', 'thumbs.db', '.gitignore', '.gitattributes', '.env'])
const HIDDEN_METADATA_SEGMENTS = new Set(['.git', '.svn', '.hg', '__macosx'])
const COMPILER_GRACE_MS = 5000
const COMPILER_MAX_OUTPUT_BYTES = 262_144

const TEX_METADATA_PATTERNS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  { pattern: /\\pdfinfo\b/u, label: '\\pdfinfo metadata directive' },
  { pattern: /\b(?:pdfauthor|pdfcreator|pdfproducer)\s*=/iu, label: 'hyperref PDF author/creator metadata' },
  { pattern: /<x:xmpmeta\b/iu, label: 'embedded XMP metadata block' },
  { pattern: /http:\/\/ns\.adobe\.com\/xap\//iu, label: 'embedded Adobe XMP namespace' },
  { pattern: /BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY/u, label: 'embedded private key material' },
  { pattern: /\b(?:ghp_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,})\b/u, label: 'embedded credential token' },
]

const BINARY_METADATA_PATTERNS: readonly { readonly pattern: RegExp; readonly label: string }[] = [
  { pattern: /<x:xmpmeta\b/iu, label: 'embedded XMP metadata block' },
  { pattern: /http:\/\/ns\.adobe\.com\/xap\//iu, label: 'embedded Adobe XMP namespace' },
  { pattern: /Exif\u0000\u0000/u, label: 'embedded EXIF metadata header' },
  { pattern: /\/Author\s*\([^)]+\)/u, label: 'PDF /Author metadata entry' },
  { pattern: /\/Creator\s*\([^)]+\)/u, label: 'PDF /Creator metadata entry' },
  { pattern: /BEGIN\s+(?:RSA\s+|EC\s+|OPENSSH\s+)?PRIVATE\s+KEY/u, label: 'embedded private key material' },
  { pattern: /\b(?:ghp_[A-Za-z0-9]{20,}|hf_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9]{20,})\b/u, label: 'embedded credential token' },
]

/** One file entry participating in a release package (UTF-8 text or raw bytes). */
export interface ReleaseFileEntry {
  /** Workspace-relative POSIX path (for example `main.tex`, `figures/plot.pdf`, or `scripts/reproduce.sh`). */
  readonly path: string
  /** UTF-8 text or binary content. */
  readonly content: string | Uint8Array
}

/** Deterministic SHA-256 digest and byte size of one packaged file. */
export interface ReleaseFileDigest {
  /** Normalized POSIX path inside the release bundle. */
  readonly path: string
  /** Lowercase hex SHA-256 digest of the file bytes. */
  readonly sha256: string
  /** Byte length of the packaged file. */
  readonly bytes: number
}

/** One hygiene violation discovered by {@link scanArxivPackage}. */
export interface ArxivHygieneFinding {
  /** Violation category. */
  readonly kind: ArxivHygieneViolationKind
  /** Path of the offending file inside the assembled package. */
  readonly file: string
  /** Optional 1-based line number for TeX source findings. */
  readonly line?: number | undefined
  /** Actionable human-readable description of the violation. */
  readonly message: string
}

/** Report returned by {@link scanArxivPackage}. */
export interface ArxivHygieneReport {
  /** `true` when zero hygiene violations were found. */
  readonly clean: boolean
  /** All findings discovered across the assembled package. */
  readonly findings: readonly ArxivHygieneFinding[]
  /** Sorted list of files scanned. */
  readonly scannedFiles: readonly string[]
  /** Sorted list of referenced files resolved from the entrypoint manuscript. */
  readonly referencedFiles: readonly string[]
}

/** Request passed to {@link ArxivFlattenerPort.flatten} (for example `latexpand`). */
export interface ArxivFlattenRequest {
  /** Normalized entrypoint TeX path (for example `main.tex`). */
  readonly entrypoint: string
  /** All available TeX source files keyed by normalized POSIX path. */
  readonly files: ReadonlyMap<string, string>
  /** Cooperative abort signal. */
  readonly signal: AbortSignal
}

/** Optional external flattener port (for example `latexpand` in the environment). */
export interface ArxivFlattenerPort {
  /**
   * Flatten `\input` and `\include` directives starting from `entrypoint`.
   * @param request - entrypoint path, source map, and abort signal.
   * @returns flattened UTF-8 LaTeX document text.
   */
  flatten(request: ArxivFlattenRequest): Promise<string>
}

/** Request passed to {@link ArxivCleanerPort.clean} (for example `arxiv_latex_cleaner` or `ALC-NG`). */
export interface ArxivCleanRequest {
  /** Normalized TeX file path being cleaned. */
  readonly filePath: string
  /** Raw UTF-8 LaTeX source text. */
  readonly tex: string
  /** Cooperative abort signal. */
  readonly signal: AbortSignal
}

/** Optional external LaTeX comment cleaner port (for example `arxiv_latex_cleaner` or `ALC-NG`). */
export interface ArxivCleanerPort {
  /**
   * Strip LaTeX `%` comments while preserving escaped `\%` and verbatim environments.
   * @param request - file path, LaTeX source text, and abort signal.
   * @returns cleaned UTF-8 LaTeX source text.
   */
  clean(request: ArxivCleanRequest): Promise<string>
}

/** Request passed to {@link ArxivCompilerPort.compile} to verify compilation in an arXiv-compatible TeX Live environment. */
export interface ArxivCompileRequest {
  /** Configured arXiv-compatible TeX Live container image tag or digest. */
  readonly texImage: string
  /** Configured compiler argv prefix executed inside the arXiv TeX Live environment. */
  readonly compilerCommand: readonly [string, ...string[]]
  /** Entrypoint TeX file inside the assembled package (for example `main.tex`). */
  readonly entrypoint: string
  /** Complete assembled arXiv submission file tree to compile. */
  readonly files: readonly ReleaseFileEntry[]
  /** Cooperative timeout budget in milliseconds. */
  readonly timeoutMs: number
  /** Cooperative abort signal. */
  readonly signal: AbortSignal
}

/** Result returned by {@link ArxivCompilerPort.compile}. */
export interface ArxivCompileResult {
  /** Compiler exit code (`0` indicates a clean arXiv TeX Live build). */
  readonly exitCode: number | null
  /** Full TeX compiler transcript or `.log` output. */
  readonly logText: string
  /** Container image or environment identifier reported by the compiler run. */
  readonly texImage: string
  /** Optional rendered PDF path produced by the arXiv build. */
  readonly pdfPath?: string | undefined
}

/** Injectable port compiling the assembled arXiv package inside an arXiv-compatible TeX Live environment. */
export interface ArxivCompilerPort {
  /**
   * Compile the assembled arXiv package inside the configured arXiv-compatible TeX Live environment.
   * @param request - TeX Live image, compiler command, entrypoint, assembled files, timeout, and abort signal.
   * @returns compiler exit status, log transcript, and image metadata.
   */
  compile(request: ArxivCompileRequest): Promise<ArxivCompileResult>
}

/** Input to {@link buildArxivPackage}. */
export interface BuildArxivPackageInput {
  /** Entrypoint TeX file (for example `main.tex`). */
  readonly entrypoint: string
  /** Candidate manuscript files (`.tex`, `.bbl`, figures, style files, and possibly unreferenced/scratch assets). */
  readonly files: readonly ReleaseFileEntry[]
  /** Optional override for the arXiv TeX Live image; defaults to `settings.arxivTexImage`. */
  readonly texImage?: string | undefined
  /** Optional override for the compiler argv prefix; defaults to `settings.arxivCompilerCommand`. */
  readonly compilerCommand?: readonly [string, ...string[]] | undefined
  /** Cooperative timeout budget in milliseconds. */
  readonly timeoutMs?: number | undefined
  /** Cooperative abort signal. */
  readonly signal?: AbortSignal | undefined
}

/** Dependencies accepted by {@link buildArxivPackage}. */
export interface BuildArxivPackageDeps {
  /** Default arXiv-compatible TeX Live image from validated config. */
  readonly texImage: string
  /** Default arXiv compiler argv prefix from validated config. */
  readonly compilerCommand: readonly [string, ...string[]]
  /** Default cooperative timeout in milliseconds from validated config. */
  readonly timeoutMs: number
  /** Optional external flattener (`latexpand`); falls back to built-in {@link flattenLatexSources}. */
  readonly flattener?: ArxivFlattenerPort | undefined
  /** Optional external comment cleaner (`arxiv_latex_cleaner` / `ALC-NG`); falls back to built-in {@link stripLatexComments}. */
  readonly cleaner?: ArxivCleanerPort | undefined
  /** Compiler port verifying compilation in the arXiv-compatible TeX Live environment. */
  readonly compiler?: ArxivCompilerPort | undefined
}

/** Output of {@link buildArxivPackage}. */
export interface ArxivPackageResult {
  /** Normalized entrypoint TeX path inside the assembled package. */
  readonly entrypoint: string
  /** Clean assembled submission files (flattened entrypoint, `.bbl`, and referenced assets only). */
  readonly files: readonly ReleaseFileEntry[]
  /** Per-file SHA-256 digests and sizes in deterministic sorted path order. */
  readonly digests: readonly ReleaseFileDigest[]
  /** Overall SHA-256 digest of the sorted `(path, sha256)` table. */
  readonly packageSha256: string
  /** Source `.tex` files inlined during flattening. */
  readonly inlinedFiles: readonly string[]
  /** Referenced asset paths included alongside the entrypoint (`.bbl`, figures, local `.sty`/`.cls`/`.bst`). */
  readonly referencedAssets: readonly string[]
  /** Unreferenced or excluded workspace files omitted from the assembled package. */
  readonly excludedFiles: readonly string[]
  /** Compilation verification result from the arXiv-compatible TeX Live environment. */
  readonly compile: ArxivCompileResult
  /** Passing hygiene scan report produced after assembly. */
  readonly hygiene: ArxivHygieneReport
}

/**
 * Convert text or binary file content to UTF-8 bytes.
 * @param content - UTF-8 string or raw `Uint8Array`.
 * @returns raw byte buffer.
 */
export function releaseFileBytes(content: string | Uint8Array): Uint8Array {
  return typeof content === 'string' ? Buffer.from(content, 'utf8') : content
}

/**
 * Compute lowercase hex SHA-256 over a string or byte array.
 * @param data - input content.
 * @returns 64-character lowercase hex digest.
 */
export function sha256Hex(data: string | Uint8Array): string {
  return createHash('sha256').update(releaseFileBytes(data)).digest('hex')
}

function compareAscii(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Compute a deterministic tree SHA-256 digest over sorted `(path, sha256)` entries.
 * @param digests - per-file digest entries.
 * @returns 64-character lowercase hex tree digest.
 */
export function computeTreeSha256(digests: readonly ReleaseFileDigest[]): string {
  const canonical = [...digests]
    .sort((a, b) => compareAscii(a.path, b.path))
    .map(entry => `${entry.path}\t${entry.sha256}\t${entry.bytes}`)
    .join('\n')
  return sha256Hex(canonical)
}

/**
 * Normalize and validate a workspace-relative POSIX path, rejecting absolute paths, NUL bytes, and `..` traversals.
 * @param raw - raw candidate path.
 * @returns clean POSIX path without leading `./`.
 * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` when the path is empty or unsafe.
 */
export function normalizeReleasePath(raw: string): string {
  if (raw.includes('\0')) {
    throw new ResearchLoopError(`release file path "${raw}" contains a NUL byte`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  const replaced = raw.trim().replaceAll('\\', '/')
  if (replaced.length === 0 || replaced.startsWith('/')) {
    throw new ResearchLoopError(`release file path "${raw}" must be a non-empty relative path`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  const segments = replaced.split('/').filter(segment => segment.length > 0 && segment !== '.')
  if (segments.length === 0 || segments.some(segment => segment === '..')) {
    throw new ResearchLoopError(`release file path "${raw}" must not traverse parent directories`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  return segments.join('/')
}

function isUnsafeRawPath(raw: string): boolean {
  if (raw.includes('\0')) return true
  const replaced = raw.trim().replaceAll('\\', '/')
  if (replaced.length === 0 || replaced.startsWith('/')) return true
  const segments = replaced.split('/')
  return segments.some(segment => segment === '..')
}

function isHiddenOrVcsPath(normalizedPath: string): boolean {
  const segments = normalizedPath.split('/')
  for (const segment of segments) {
    const lower = segment.toLowerCase()
    if (HIDDEN_METADATA_SEGMENTS.has(lower) || HIDDEN_METADATA_BASENAMES.has(lower)) return true
    if (segment.startsWith('.')) return true
  }
  return false
}

function fileExtension(path: string): string {
  const base = posix.basename(path)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toLowerCase()
}

function matchBeginEnv(line: string): string | undefined {
  const match = /\\begin\{([^}]+)\}/u.exec(line)
  return match?.[1]?.trim()
}

function matchEndEnv(line: string): string | undefined {
  const match = /\\end\{([^}]+)\}/u.exec(line)
  return match?.[1]?.trim()
}

function countPrecedingBackslashes(line: string, index: number): number {
  let count = 0
  let cursor = index - 1
  while (cursor >= 0 && line[cursor] === '\\') {
    count += 1
    cursor -= 1
  }
  return count
}

/**
 * Find the index of the first unescaped `%` comment marker on a LaTeX line, skipping `\verb<d>...<d>` spans.
 * Even numbers of preceding backslashes (`%`, `\\%`) start a comment; odd numbers (`\%`, `\\\%`) are literal percents.
 */
function findUnescapedPercent(line: string): number {
  let index = 0
  while (index < line.length) {
    if (line.startsWith('\\verb', index)) {
      const afterVerb = index + 5
      const starOffset = line[afterVerb] === '*' ? afterVerb + 1 : afterVerb
      const delimiter = line[starOffset]
      if (delimiter !== undefined && !/[A-Za-z]/u.test(delimiter)) {
        const closing = line.indexOf(delimiter, starOffset + 1)
        if (closing !== -1) {
          index = closing + 1
          continue
        }
      }
    }
    if (line[index] === '%') {
      if (countPrecedingBackslashes(line, index) % 2 === 0) {
        return index
      }
    }
    index += 1
  }
  return -1
}

/**
 * Deterministically strip all LaTeX `%` comments (both full-line and inline) and `\begin{comment}...\end{comment}`
 * blocks while strictly preserving escaped `\%`, `\verb|...|`, and verbatim/code environments (`verbatim`, `lstlisting`, `minted`).
 * @param source - raw UTF-8 LaTeX document text.
 * @returns comment-free LaTeX document text.
 */
export function stripLatexComments(source: string): string {
  const normalized = source.replaceAll('\r\n', '\n')
  const lines = normalized.split('\n')
  const output: string[] = []
  let activeVerbatim: string | undefined
  let inCommentEnv = false

  for (const line of lines) {
    if (inCommentEnv) {
      if (matchEndEnv(line) === 'comment') {
        inCommentEnv = false
      }
      continue
    }

    if (activeVerbatim !== undefined) {
      output.push(line)
      if (matchEndEnv(line) === activeVerbatim) {
        activeVerbatim = undefined
      }
      continue
    }

    const percentIdx = findUnescapedPercent(line)
    const codePart = percentIdx === -1 ? line : line.slice(0, percentIdx)

    if (matchBeginEnv(codePart) === 'comment') {
      if (matchEndEnv(codePart) !== 'comment') {
        inCommentEnv = true
      }
      continue
    }

    const begun = matchBeginEnv(codePart)
    if (begun !== undefined && VERBATIM_ENVIRONMENTS.has(begun)) {
      output.push(line)
      if (matchEndEnv(line) !== begun) {
        activeVerbatim = begun
      }
      continue
    }

    if (percentIdx === -1) {
      output.push(line)
      continue
    }

    // Pure comment line: remove entirely instead of inserting a paragraph-breaking blank line.
    if (codePart.trim().length === 0) {
      continue
    }

    output.push(codePart.replace(/[ \t]+$/u, ''))
  }

  return output.join('\n')
}

function resolveTexCandidate(
  rawTarget: string,
  currentFile: string,
  available: ReadonlySet<string>,
): string | undefined {
  const trimmed = rawTarget.trim()
  if (trimmed.length === 0) return undefined
  const currentDir = posix.dirname(currentFile)
  const rawCandidates = [
    trimmed,
    trimmed.endsWith('.tex') ? trimmed : `${trimmed}.tex`,
    ...(currentDir === '.' ? [] : [
      posix.join(currentDir, trimmed),
      posix.join(currentDir, trimmed.endsWith('.tex') ? trimmed : `${trimmed}.tex`),
    ]),
  ]
  for (const candidate of rawCandidates) {
    if (isUnsafeRawPath(candidate)) {
      throw new ResearchLoopError(
        `LaTeX include target "${rawTarget}" in "${currentFile}" resolves outside the workspace`,
        'RESEARCH_LOOP_PACKAGE_DIRTY',
      )
    }
    const normalized = normalizeReleasePath(candidate)
    if (available.has(normalized)) return normalized
  }
  return undefined
}

/**
 * Deterministically flatten `\input{...}` and `\include{...}` directives from `entrypoint` across `files`,
 * skipping directives inside `%` comments or verbatim environments and detecting cyclic includes loudly.
 * @param entrypoint - workspace-relative entrypoint `.tex` path.
 * @param files - UTF-8 TeX files keyed by normalized POSIX path.
 * @returns flattened TeX content and the ordered list of inlined `.tex` paths.
 * @throws ResearchLoopError `RESEARCH_LOOP_INPUT_INVALID` on missing entrypoint/target or `RESEARCH_LOOP_PACKAGE_DIRTY` on include cycles.
 */
export function flattenLatexSources(
  entrypoint: string,
  files: ReadonlyMap<string, string>,
): { readonly flattenedTex: string; readonly inlinedFiles: readonly string[] } {
  const entry = normalizeReleasePath(entrypoint)
  if (!files.has(entry)) {
    throw new ResearchLoopError(`arXiv entrypoint "${entry}" not found in manuscript files`, 'RESEARCH_LOOP_INPUT_INVALID')
  }
  const available = new Set<string>(files.keys())
  const inlined = new Set<string>()
  const visiting = new Set<string>()

  const expandFile = (filePath: string): string => {
    if (visiting.has(filePath)) {
      throw new ResearchLoopError(`cyclic LaTeX \\input/\\include detected at "${filePath}"`, 'RESEARCH_LOOP_PACKAGE_DIRTY')
    }
    const text = files.get(filePath)
    if (text === undefined) {
      throw new ResearchLoopError(`referenced LaTeX file "${filePath}" not found`, 'RESEARCH_LOOP_INPUT_INVALID')
    }
    visiting.add(filePath)
    const lines = text.replaceAll('\r\n', '\n').split('\n')
    const out: string[] = []
    let activeVerbatim: string | undefined

    for (const line of lines) {
      if (activeVerbatim !== undefined) {
        out.push(line)
        if (matchEndEnv(line) === activeVerbatim) activeVerbatim = undefined
        continue
      }
      const percentIdx = findUnescapedPercent(line)
      const codePart = percentIdx === -1 ? line : line.slice(0, percentIdx)
      const commentPart = percentIdx === -1 ? '' : line.slice(percentIdx)
      const begun = matchBeginEnv(codePart)
      if (begun !== undefined && VERBATIM_ENVIRONMENTS.has(begun)) {
        out.push(line)
        if (matchEndEnv(line) !== begun) activeVerbatim = begun
        continue
      }

      const directivePattern = /\\(input|include)\{([^}]+)\}/gu
      let cursor = 0
      let rebuilt = ''
      let matchedAny = false
      let match = directivePattern.exec(codePart)
      while (match !== null) {
        matchedAny = true
        const kind = match[1]
        const target = match[2] ?? ''
        rebuilt += codePart.slice(cursor, match.index)
        const resolved = resolveTexCandidate(target, filePath, available)
        if (resolved !== undefined && fileExtension(resolved) === '.tex') {
          inlined.add(resolved)
          const expanded = expandFile(resolved)
          rebuilt += kind === 'include' ? `\\clearpage\n${expanded}\n\\clearpage` : expanded
        } else if (resolved !== undefined) {
          // Non-`.tex` file (e.g. `.bbl` or `.tikz`): keep directive intact so it is packaged as a referenced asset.
          rebuilt += match[0]
        } else {
          throw new ResearchLoopError(
            `unresolved LaTeX \\${kind ?? 'input'}{${target}} referenced by "${filePath}"`,
            'RESEARCH_LOOP_INPUT_INVALID',
          )
        }
        cursor = match.index + match[0].length
        match = directivePattern.exec(codePart)
      }
      if (matchedAny) {
        rebuilt += codePart.slice(cursor) + commentPart
        out.push(rebuilt)
      } else {
        out.push(line)
      }
    }

    visiting.delete(filePath)
    return out.join('\n')
  }

  const flattenedTex = expandFile(entry)
  return { flattenedTex, inlinedFiles: [...inlined].sort() }
}

function parseGraphicsPaths(tex: string): readonly string[] {
  const dirs: string[] = ['']
  const gpPattern = /\\graphicspath\{((?:\{[^{}]*\})+)\}/gu
  let match = gpPattern.exec(tex)
  while (match !== null) {
    const inner = match[1] ?? ''
    const bracePattern = /\{([^{}]+)\}/gu
    let innerMatch = bracePattern.exec(inner)
    while (innerMatch !== null) {
      const dir = (innerMatch[1] ?? '').trim().replaceAll('\\', '/').replace(/^\.\//u, '').replace(/\/+$/u, '')
      if (dir.length > 0 && !dirs.includes(dir)) dirs.push(dir)
      innerMatch = bracePattern.exec(inner)
    }
    match = gpPattern.exec(tex)
  }
  return dirs
}

function resolveAssetMatch(
  rawTarget: string,
  searchDirs: readonly string[],
  extensions: readonly string[],
  available: ReadonlySet<string>,
): string | undefined {
  const trimmed = rawTarget.trim().replaceAll('\\', '/').replace(/^\.\//u, '')
  if (trimmed.length === 0) return undefined
  for (const dir of searchDirs) {
    const base = dir.length === 0 ? trimmed : `${dir}/${trimmed}`
    const candidates = [base, ...extensions.map(ext => (base.endsWith(ext) ? base : `${base}${ext}`))]
    for (const candidate of candidates) {
      if (isUnsafeRawPath(candidate)) continue
      const normalized = normalizeReleasePath(candidate)
      if (available.has(normalized)) return normalized
    }
  }
  return undefined
}

/**
 * Parse a LaTeX source document (outside `%` comments and verbatim blocks) to determine every asset path
 * referenced via `\includegraphics`, `\includepdf`, `\input`, `\include`, `\documentclass`, `\usepackage`,
 * `\bibliographystyle`, and the entrypoint's `.bbl` bibliography output.
 * @param tex - LaTeX document text.
 * @param entrypoint - normalized entrypoint `.tex` path.
 * @param availablePaths - set of all normalized file paths present in the candidate tree.
 * @returns sorted list of referenced workspace-relative asset paths (excluding `entrypoint` itself).
 */
export function collectReferencedLatexAssets(
  tex: string,
  entrypoint: string,
  availablePaths: ReadonlySet<string>,
): readonly string[] {
  const cleaned = stripLatexComments(tex)
  const searchDirs = parseGraphicsPaths(cleaned)
  const referenced = new Set<string>()

  // Include matching compiled `.bbl` file when present (standard arXiv requirement).
  const entryNormalized = normalizeReleasePath(entrypoint)
  const entryStem = entryNormalized.endsWith('.tex') ? entryNormalized.slice(0, -4) : entryNormalized
  const defaultBbl = `${entryStem}.bbl`
  if (availablePaths.has(defaultBbl)) {
    referenced.add(defaultBbl)
  }

  // `\includegraphics[opts]{path}`
  const graphicsPattern = /\\includegraphics(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/gu
  let match = graphicsPattern.exec(cleaned)
  while (match !== null) {
    const found = resolveAssetMatch(match[1] ?? '', searchDirs, GRAPHICS_EXTENSIONS, availablePaths)
    if (found !== undefined) referenced.add(found)
    match = graphicsPattern.exec(cleaned)
  }

  // `\includepdf[opts]{path}`
  const pdfPattern = /\\includepdf(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/gu
  match = pdfPattern.exec(cleaned)
  while (match !== null) {
    const found = resolveAssetMatch(match[1] ?? '', searchDirs, ['.pdf'], availablePaths)
    if (found !== undefined) referenced.add(found)
    match = pdfPattern.exec(cleaned)
  }

  // Remaining `\input{...}` / `\include{...}`
  const inputPattern = /\\(?:input|include)\s*\{([^}]+)\}/gu
  match = inputPattern.exec(cleaned)
  while (match !== null) {
    const found = resolveAssetMatch(match[1] ?? '', [''], ['.tex', '.bbl', '.tikz', '.pgf'], availablePaths)
    if (found !== undefined) referenced.add(found)
    match = inputPattern.exec(cleaned)
  }

  // Local `\documentclass[opts]{cls}`, `\usepackage[opts]{pkg1,pkg2}`, `\bibliographystyle{bst}`
  const clsPattern = /\\documentclass(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/gu
  match = clsPattern.exec(cleaned)
  while (match !== null) {
    const found = resolveAssetMatch(match[1] ?? '', [''], ['.cls'], availablePaths)
    if (found !== undefined) referenced.add(found)
    match = clsPattern.exec(cleaned)
  }

  const pkgPattern = /\\usepackage(?:\s*\[[^\]]*\])?\s*\{([^}]+)\}/gu
  match = pkgPattern.exec(cleaned)
  while (match !== null) {
    for (const pkg of (match[1] ?? '').split(',')) {
      const found = resolveAssetMatch(pkg, [''], ['.sty'], availablePaths)
      if (found !== undefined) referenced.add(found)
    }
    match = pkgPattern.exec(cleaned)
  }

  const bstPattern = /\\bibliographystyle\s*\{([^}]+)\}/gu
  match = bstPattern.exec(cleaned)
  while (match !== null) {
    const found = resolveAssetMatch(match[1] ?? '', [''], ['.bst'], availablePaths)
    if (found !== undefined) referenced.add(found)
    match = bstPattern.exec(cleaned)
  }

  // `\bibliography{foo,bar}`: include `<name>.bbl` if present alongside entrypoint `.bbl`.
  const bibPattern = /\\bibliography\s*\{([^}]+)\}/gu
  match = bibPattern.exec(cleaned)
  while (match !== null) {
    for (const bib of (match[1] ?? '').split(',')) {
      const foundBbl = resolveAssetMatch(bib, [''], ['.bbl'], availablePaths)
      if (foundBbl !== undefined) referenced.add(foundBbl)
    }
    match = bibPattern.exec(cleaned)
  }

  referenced.delete(entryNormalized)
  return [...referenced].sort()
}

function scanTexSourceForHygiene(filePath: string, text: string, findings: ArxivHygieneFinding[]): void {
  const lines = text.replaceAll('\r\n', '\n').split('\n')
  let activeVerbatim: string | undefined

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? ''
    const lineNum = i + 1
    if (activeVerbatim !== undefined) {
      if (matchEndEnv(line) === activeVerbatim) activeVerbatim = undefined
      continue
    }
    const percentIdx = findUnescapedPercent(line)
    if (percentIdx !== -1) {
      const snippet = line.slice(percentIdx, percentIdx + 60).trim()
      findings.push({
        kind: 'leftover-comment',
        file: filePath,
        line: lineNum,
        message: `leftover LaTeX % comment at ${filePath}:${lineNum} ("${snippet}")`,
      })
    }
    const codePart = percentIdx === -1 ? line : line.slice(0, percentIdx)
    for (const { pattern, label } of TEX_METADATA_PATTERNS) {
      if (pattern.test(codePart)) {
        findings.push({
          kind: 'hidden-metadata',
          file: filePath,
          line: lineNum,
          message: `forbidden ${label} detected at ${filePath}:${lineNum}`,
        })
      }
    }
    const begun = matchBeginEnv(codePart)
    if (begun !== undefined && VERBATIM_ENVIRONMENTS.has(begun) && matchEndEnv(line) !== begun) {
      activeVerbatim = begun
    }
  }
}

function scanBinaryAssetForHygiene(filePath: string, bytes: Uint8Array, findings: ArxivHygieneFinding[]): void {
  const latin1 = Buffer.from(bytes).toString('latin1')
  for (const { pattern, label } of BINARY_METADATA_PATTERNS) {
    if (pattern.test(latin1)) {
      findings.push({
        kind: 'hidden-metadata',
        file: filePath,
        message: `forbidden ${label} detected in asset "${filePath}"`,
      })
    }
  }
}

/**
 * Post-assembly arXiv package hygiene scanner.
 * Verifies zero leftover `%` comments (preserving escaped `\%` and verbatim environments), zero hidden metadata
 * (`.git/`, `.DS_Store`, `\pdfinfo` author leaks, XMP/EXIF secrets), and zero unreferenced files.
 * Fails loud with `RESEARCH_LOOP_PACKAGE_DIRTY` by default when any violation is present.
 * @param pkg - assembled entrypoint and files to inspect.
 * @param options - set `throwOnDirty: false` to return a dirty report instead of throwing.
 * @returns hygiene scan report.
 * @throws ResearchLoopError `RESEARCH_LOOP_PACKAGE_DIRTY` when violations exist and `throwOnDirty !== false`.
 */
export function scanArxivPackage(
  pkg: { readonly entrypoint: string; readonly files: readonly ReleaseFileEntry[] },
  options: { readonly throwOnDirty?: boolean | undefined } = {},
): ArxivHygieneReport {
  const findings: ArxivHygieneFinding[] = []
  const normalizedMap = new Map<string, ReleaseFileEntry>()

  if (isUnsafeRawPath(pkg.entrypoint)) {
    findings.push({
      kind: 'unsafe-path',
      file: pkg.entrypoint,
      message: `unsafe entrypoint path "${pkg.entrypoint}"`,
    })
  }
  const normalizedEntry = isUnsafeRawPath(pkg.entrypoint) ? pkg.entrypoint : normalizeReleasePath(pkg.entrypoint)

  for (const entry of pkg.files) {
    if (isUnsafeRawPath(entry.path)) {
      findings.push({
        kind: 'unsafe-path',
        file: entry.path,
        message: `unsafe file path "${entry.path}" in arXiv package`,
      })
      continue
    }
    const normalized = normalizeReleasePath(entry.path)
    normalizedMap.set(normalized, { path: normalized, content: entry.content })
    if (isHiddenOrVcsPath(normalized)) {
      findings.push({
        kind: 'hidden-metadata',
        file: normalized,
        message: `hidden or VCS/OS metadata file "${normalized}" is forbidden in arXiv packages`,
      })
    }
  }

  for (const [filePath, entry] of normalizedMap) {
    const ext = fileExtension(filePath)
    if (TEXT_TEX_EXTENSIONS.has(ext)) {
      const text = typeof entry.content === 'string'
        ? entry.content
        : Buffer.from(entry.content).toString('utf8')
      scanTexSourceForHygiene(filePath, text, findings)
    } else {
      scanBinaryAssetForHygiene(filePath, releaseFileBytes(entry.content), findings)
    }
  }

  const entryFile = normalizedMap.get(normalizedEntry)
  const availablePaths = new Set<string>(normalizedMap.keys())
  let referencedFiles: readonly string[] = []
  if (entryFile === undefined) {
    findings.push({
      kind: 'unreferenced-file',
      file: normalizedEntry,
      message: `declared arXiv entrypoint "${normalizedEntry}" is missing from assembled package`,
    })
  } else {
    const entryText = typeof entryFile.content === 'string'
      ? entryFile.content
      : Buffer.from(entryFile.content).toString('utf8')
    const reachable = new Set<string>([normalizedEntry])
    const queue: string[] = [normalizedEntry]
    while (queue.length > 0) {
      const current = queue.shift()
      if (current === undefined) continue
      const currentEntry = normalizedMap.get(current)
      if (currentEntry === undefined) continue
      const currentExt = fileExtension(current)
      if (current !== normalizedEntry && currentExt !== '.tex') continue
      const text = current === normalizedEntry
        ? entryText
        : typeof currentEntry.content === 'string'
          ? currentEntry.content
          : Buffer.from(currentEntry.content).toString('utf8')
      const refs = collectReferencedLatexAssets(text, current, availablePaths)
      for (const ref of refs) {
        if (!reachable.has(ref)) {
          reachable.add(ref)
          if (fileExtension(ref) === '.tex') queue.push(ref)
        }
      }
    }
    referencedFiles = [...reachable].filter(p => p !== normalizedEntry).sort()
    for (const filePath of [...normalizedMap.keys()].sort()) {
      if (!reachable.has(filePath) && !isHiddenOrVcsPath(filePath)) {
        findings.push({
          kind: 'unreferenced-file',
          file: filePath,
          message: `unreferenced file "${filePath}" must not be shipped in the arXiv package`,
        })
      }
    }
  }

  const report: ArxivHygieneReport = {
    clean: findings.length === 0,
    findings,
    scannedFiles: [...normalizedMap.keys()].sort(),
    referencedFiles,
  }

  if (!report.clean && options.throwOnDirty !== false) {
    const summary = findings.slice(0, 5).map(f => `[${f.kind}] ${f.message}`).join('; ')
    throw new ResearchLoopError(
      `arXiv release package failed hygiene scan (${findings.length} violation(s)): ${summary}`,
      'RESEARCH_LOOP_PACKAGE_DIRTY',
    )
  }
  return report
}

async function runSubprocessCollected(
  subprocess: Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'>,
  program: string,
  args: readonly string[],
  cwd: string,
  timeoutMs: number,
  signal: AbortSignal,
  errorCode: 'RESEARCH_LOOP_MANUSCRIPT_ERROR' | 'RESEARCH_LOOP_PACKAGE_COMPILE_FAILED',
): Promise<{ readonly exitCode: number | null; readonly stdout: string; readonly stderr: string }> {
  let executable: string
  try {
    executable = await subprocess.resolveExecutable(program, undefined, signal)
  } catch (cause: unknown) {
    if (cause instanceof SubprocessExecutableNotFoundError) {
      throw new ResearchLoopError(`executable "${program}" not found in environment`, errorCode, { cause })
    }
    throw cause
  }
  const timeout = new AbortController()
  const timer = setTimeout(() => { timeout.abort() }, timeoutMs)
  try {
    const handle = subprocess.spawn({
      argv: [executable, ...args],
      cwd,
      stdio: {
        stdin: 'ignore',
        stdout: { maxBytes: COMPILER_MAX_OUTPUT_BYTES },
        stderr: { maxBytes: COMPILER_MAX_OUTPUT_BYTES },
      },
      graceMs: COMPILER_GRACE_MS,
      signal: AbortSignal.any([signal, timeout.signal]),
    })
    const outcome = await handle.done
    await handle.waitForExit()
    return {
      exitCode: outcome.exitCode,
      stdout: handle.collected.stdout?.readFrom(0).text ?? '',
      stderr: handle.collected.stderr?.readFrom(0).text ?? '',
    }
  } finally {
    clearTimeout(timer)
  }
}

/**
 * Create an {@link ArxivFlattenerPort} invoking `latexpand` through `ctx.subprocess`.
 * @param getSubprocess - lazy lookup for `ctx.subprocess`.
 * @param executable - flattener executable name; defaults to `'latexpand'`.
 * @returns flattener port backed by `latexpand`.
 */
export function createSubprocessLatexpandPort(
  getSubprocess: () => Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> | undefined,
  executable = 'latexpand',
): ArxivFlattenerPort {
  return {
    async flatten(request) {
      const subprocess = getSubprocess()
      if (subprocess === undefined) {
        throw new ResearchLoopError('latexpand flattener requires ctx.subprocess', 'RESEARCH_LOOP_MANUSCRIPT_ERROR')
      }
      const workDir = await mkdtemp(join(tmpdir(), 'dsh-latexpand-'))
      try {
        for (const [relPath, content] of request.files) {
          const full = join(workDir, relPath)
          await mkdir(dirname(full), { recursive: true })
          await writeFile(full, content, 'utf8')
        }
        const result = await runSubprocessCollected(
          subprocess,
          executable,
          ['--keep-comments', request.entrypoint],
          workDir,
          60_000,
          request.signal,
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
        )
        if (result.exitCode !== 0) {
          throw new ResearchLoopError(
            `latexpand failed with exit code ${String(result.exitCode)}: ${result.stderr.trim()}`,
            'RESEARCH_LOOP_MANUSCRIPT_ERROR',
          )
        }
        return result.stdout
      } finally {
        await rm(workDir, { recursive: true, force: true })
      }
    },
  }
}

/**
 * Create an {@link ArxivCleanerPort} invoking `arxiv_latex_cleaner` or `ALC-NG` through `ctx.subprocess`.
 * @param getSubprocess - lazy lookup for `ctx.subprocess`.
 * @param executable - cleaner executable name (`arxiv_latex_cleaner` or `alc-ng`).
 * @returns comment cleaner port backed by the configured environment binary.
 */
export function createSubprocessArxivCleanerPort(
  getSubprocess: () => Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> | undefined,
  executable = 'arxiv_latex_cleaner',
): ArxivCleanerPort {
  return {
    async clean(request) {
      const subprocess = getSubprocess()
      if (subprocess === undefined) {
        throw new ResearchLoopError(`${executable} cleaner requires ctx.subprocess`, 'RESEARCH_LOOP_MANUSCRIPT_ERROR')
      }
      const workDir = await mkdtemp(join(tmpdir(), 'dsh-arxiv-clean-'))
      const srcDir = join(workDir, 'src')
      const outDir = join(workDir, 'src_arXiv')
      try {
        const target = join(srcDir, request.filePath)
        await mkdir(dirname(target), { recursive: true })
        await writeFile(target, request.tex, 'utf8')
        const result = await runSubprocessCollected(
          subprocess,
          executable,
          [srcDir],
          workDir,
          60_000,
          request.signal,
          'RESEARCH_LOOP_MANUSCRIPT_ERROR',
        )
        if (result.exitCode !== 0) {
          throw new ResearchLoopError(
            `${executable} failed with exit code ${String(result.exitCode)}: ${result.stderr.trim()}`,
            'RESEARCH_LOOP_MANUSCRIPT_ERROR',
          )
        }
        return await readFile(join(outDir, request.filePath), 'utf8')
      } finally {
        await rm(workDir, { recursive: true, force: true })
      }
    },
  }
}

/**
 * Create an {@link ArxivCompilerPort} compiling the assembled arXiv package through `ctx.subprocess`
 * using the configured arXiv-compatible TeX Live compiler command.
 * @param getSubprocess - lazy lookup for `ctx.subprocess`.
 * @returns arXiv TeX Live compiler port.
 */
export function createSubprocessArxivCompilerPort(
  getSubprocess: () => Pick<SubprocessRuntime, 'resolveExecutable' | 'spawn'> | undefined,
): ArxivCompilerPort {
  return {
    async compile(request) {
      const subprocess = getSubprocess()
      if (subprocess === undefined) {
        throw new ResearchLoopError(
          'arXiv package compilation requires ctx.subprocess or an injected arxivCompiler port',
          'RESEARCH_LOOP_PACKAGE_COMPILE_FAILED',
        )
      }
      const [executable, ...baseArgs] = request.compilerCommand
      const workDir = await mkdtemp(join(tmpdir(), 'dsh-arxiv-compile-'))
      try {
        for (const entry of request.files) {
          const full = join(workDir, entry.path)
          await mkdir(dirname(full), { recursive: true })
          await writeFile(full, releaseFileBytes(entry.content))
        }
        const result = await runSubprocessCollected(
          subprocess,
          executable,
          [...baseArgs, request.entrypoint],
          workDir,
          request.timeoutMs,
          request.signal,
          'RESEARCH_LOOP_PACKAGE_COMPILE_FAILED',
        )
        const stem = request.entrypoint.endsWith('.tex')
          ? request.entrypoint.slice(0, -4)
          : request.entrypoint
        const logPath = join(workDir, `${stem}.log`)
        let logText: string
        try {
          logText = await readFile(logPath, 'utf8')
        } catch {
          // Compiler may fail before emitting a `.log` file; fall back to captured output streams.
          logText = [result.stdout, result.stderr].filter(part => part.length > 0).join('\n')
        }
        return {
          exitCode: result.exitCode,
          logText,
          texImage: request.texImage,
          pdfPath: `${stem}.pdf`,
        }
      } catch (error) {
        if (error instanceof ResearchLoopError) throw error
        throw new ResearchLoopError(
          `arXiv package compilation failed: ${error instanceof Error ? error.message : String(error)}`,
          'RESEARCH_LOOP_PACKAGE_COMPILE_FAILED',
          { cause: error },
        )
      } finally {
        await rm(workDir, { recursive: true, force: true })
      }
    },
  }
}

/**
 * Assemble, clean, compile, and hygiene-scan an arXiv submission package:
 * 1. Flattens `\input`/`\include` directives (via `latexpand` port or deterministic flattener).
 * 2. Strips all `%` comments (via `arxiv_latex_cleaner` / `ALC-NG` port or deterministic cleaner).
 * 3. Includes `.bbl` and ONLY actually referenced figures/style files, excluding all unreferenced assets.
 * 4. Compiles inside the configured arXiv-compatible TeX Live environment (`texImage` + `compilerCommand`).
 * 5. Runs {@link scanArxivPackage} and fails loud with `RESEARCH_LOOP_PACKAGE_DIRTY` on any residual defect.
 * @param input - entrypoint, candidate workspace files, and optional overrides.
 * @param deps - validated config defaults and optional flattener, cleaner, and compiler ports.
 * @returns assembled clean package, SHA-256 digests, excluded files, compile transcript, and hygiene report.
 */
export async function buildArxivPackage(
  input: BuildArxivPackageInput,
  deps: BuildArxivPackageDeps,
): Promise<ArxivPackageResult> {
  const signal = input.signal ?? new AbortController().signal
  const entrypoint = normalizeReleasePath(input.entrypoint)
  const texImage = input.texImage ?? deps.texImage
  const compilerCommand = input.compilerCommand ?? deps.compilerCommand
  const timeoutMs = input.timeoutMs ?? deps.timeoutMs

  const candidateMap = new Map<string, ReleaseFileEntry>()
  const texMap = new Map<string, string>()
  for (const entry of input.files) {
    const normalized = normalizeReleasePath(entry.path)
    candidateMap.set(normalized, { path: normalized, content: entry.content })
    if (fileExtension(normalized) === '.tex') {
      const text = typeof entry.content === 'string'
        ? entry.content
        : Buffer.from(entry.content).toString('utf8')
      texMap.set(normalized, text)
    }
  }

  if (!texMap.has(entrypoint)) {
    throw new ResearchLoopError(`arXiv entrypoint "${entrypoint}" not found in source files`, 'RESEARCH_LOOP_INPUT_INVALID')
  }

  // 1. Flatten \input and \include directives.
  let flattenedTex: string
  let inlinedFiles: readonly string[]
  if (deps.flattener !== undefined) {
    flattenedTex = await deps.flattener.flatten({ entrypoint, files: texMap, signal })
    const localPlan = flattenLatexSources(entrypoint, texMap)
    inlinedFiles = localPlan.inlinedFiles
  } else {
    const localPlan = flattenLatexSources(entrypoint, texMap)
    flattenedTex = localPlan.flattenedTex
    inlinedFiles = localPlan.inlinedFiles
  }

  // 2. Strip LaTeX % comments.
  const cleanedEntryTex = deps.cleaner !== undefined
    ? await deps.cleaner.clean({ filePath: entrypoint, tex: flattenedTex, signal })
    : stripLatexComments(flattenedTex)

  // 3. Collect ONLY referenced assets (including `.bbl` and referenced figures/styles).
  const availablePaths = new Set<string>(candidateMap.keys())
  const referencedAssets = collectReferencedLatexAssets(cleanedEntryTex, entrypoint, availablePaths)

  const assembledFiles: ReleaseFileEntry[] = [{ path: entrypoint, content: cleanedEntryTex }]
  const includedSet = new Set<string>([entrypoint])

  for (const assetPath of referencedAssets) {
    const sourceEntry = candidateMap.get(assetPath)
    if (sourceEntry === undefined) continue
    includedSet.add(assetPath)
    if (TEXT_TEX_EXTENSIONS.has(fileExtension(assetPath))) {
      const rawText = typeof sourceEntry.content === 'string'
        ? sourceEntry.content
        : Buffer.from(sourceEntry.content).toString('utf8')
      const cleanedAsset = deps.cleaner !== undefined
        ? await deps.cleaner.clean({ filePath: assetPath, tex: rawText, signal })
        : stripLatexComments(rawText)
      assembledFiles.push({ path: assetPath, content: cleanedAsset })
    } else {
      assembledFiles.push(sourceEntry)
    }
  }

  assembledFiles.sort((a, b) => compareAscii(a.path, b.path))
  const inlinedSet = new Set<string>(inlinedFiles)
  const excludedFiles = [...candidateMap.keys()]
    .filter(path => !includedSet.has(path) && !inlinedSet.has(path))
    .sort()

  // 4. Post-assembly hygiene scan BEFORE and AFTER compilation so dirty sources never even enter TeX Live.
  const hygiene = scanArxivPackage({ entrypoint, files: assembledFiles }, { throwOnDirty: true })

  // 5. Compile inside the configured arXiv-compatible TeX Live environment.
  if (deps.compiler === undefined) {
    throw new ResearchLoopError(
      'arXiv package verification requires an arxivCompiler port or mounted ctx.subprocess',
      'RESEARCH_LOOP_PACKAGE_COMPILE_FAILED',
    )
  }
  const compile = await deps.compiler.compile({
    texImage,
    compilerCommand,
    entrypoint,
    files: assembledFiles,
    timeoutMs,
    signal,
  })
  if (compile.exitCode !== 0) {
    throw new ResearchLoopError(
      `arXiv TeX Live build (${compile.texImage}) exited with code ${String(compile.exitCode)}`,
      'RESEARCH_LOOP_PACKAGE_COMPILE_FAILED',
    )
  }

  // 6. Compute deterministic SHA-256 digests.
  const digests: ReleaseFileDigest[] = assembledFiles.map((entry) => {
    const bytes = releaseFileBytes(entry.content)
    return {
      path: entry.path,
      sha256: sha256Hex(bytes),
      bytes: bytes.byteLength,
    }
  })
  const packageSha256 = computeTreeSha256(digests)

  return {
    entrypoint,
    files: assembledFiles,
    digests,
    packageSha256,
    inlinedFiles,
    referencedAssets,
    excludedFiles,
    compile,
    hygiene,
  }
}
