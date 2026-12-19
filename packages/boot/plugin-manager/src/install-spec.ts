/**
 * Reading an install spec before pnpm sees it: which of pnpm's spec forms it
 * takes, and for a registry name whether it is one the registry can accept.
 * @module @moonweaveai/orsus-plugin-manager/install-spec
 */

import { homedir } from 'node:os'
import { isAbsolute, resolve } from 'node:path'

/**
 * One spec read into its form and the parts an inspection needs. A git spec
 * and a tarball URL carry the `host` pnpm fetches them from, which no registry
 * stands in for; only their dependencies come from the registry.
 */
export type ParsedInstallSpec =
  | { readonly kind: 'registry'; readonly spec: string; readonly name: string; readonly range?: string }
  | { readonly kind: 'path'; readonly spec: string; readonly path: string }
  | { readonly kind: 'tarball'; readonly spec: string; readonly path?: string; readonly host?: string }
  | {
    readonly kind: 'git'
    readonly spec: string
    readonly host: string
    readonly ref?: string
    readonly subpath?: string
  }

/** Manifest shape detected in a pasted JSON document. */
export type PastedManifestKind = 'agent-plugin' | 'mcp-servers' | 'mcp-server' | 'claude-plugin' | 'package-json' | 'unknown'

/** File kind inferred for a direct raw HTTP(S) document URL. */
export type RawFileUrlKind = 'agent-plugin' | 'skill-md' | 'claude-plugin' | 'mcp-json' | 'package-json' | 'manifest'

/**
 * Any extension source pasted by a user or agent: GitHub shorthand/URLs (including `/tree` and `/blob`),
 * raw `SKILL.md`/manifest URLs, Git URLs, npm/npx specs, PyPI/uvx specs, MCP HTTP endpoints,
 * tarballs, absolute local paths, or pasted JSON manifests.
 */
export type ParsedInternetSource =
  | {
    readonly kind: 'json-manifest'
    readonly raw: string
    readonly parsed: Readonly<Record<string, unknown>>
    readonly manifestKind: PastedManifestKind
  }
  | {
    readonly kind: 'npx'
    readonly raw: string
    readonly command: 'npx'
    readonly packageName: string
    readonly args: readonly string[]
  }
  | {
    readonly kind: 'uvx'
    readonly raw: string
    readonly command: 'uvx'
    readonly packageName: string
    readonly args: readonly string[]
  }
  | {
    readonly kind: 'github'
    readonly raw: string
    readonly host: string
    readonly owner: string
    readonly repo: string
    readonly ref?: string
    readonly subpath?: string
    readonly filePath?: string
    readonly cloneUrl: string
    readonly rawUrl?: string
  }
  | {
    readonly kind: 'raw-url'
    readonly raw: string
    readonly url: string
    readonly host: string
    readonly fileKind: RawFileUrlKind
  }
  | {
    readonly kind: 'mcp-url'
    readonly raw: string
    readonly url: string
    readonly host: string
  }
  | { readonly kind: 'git'; readonly raw: string; readonly spec: string; readonly host: string }
  | { readonly kind: 'npm'; readonly raw: string; readonly spec: string; readonly name: string; readonly range?: string }
  | { readonly kind: 'tarball'; readonly raw: string; readonly spec: string; readonly path?: string; readonly host?: string }
  | { readonly kind: 'path'; readonly raw: string; readonly spec: string; readonly path: string }

/** The forms pnpm resolves through a git host: a host shorthand, a git URL, or a hosted repository URL. */
const GIT_SHORTHAND = /^(?:github|gitlab|bitbucket|gist):/i
const GIT_URL = /^git(?:\+[a-z]+)?:\/\/|^git@[^:]+:/i
const HOSTED_REPOSITORY_URL = /^https?:\/\/[^/]+\/[^/]+\/[^/#]+(?:\.git)?(?:#.*)?$/i
/** A GitHub web URL with an explicit `/tree/<branch>[/<subpath>]` or `/blob/<branch>/<filePath>` suffix. */
const GITHUB_WEB_URL = new RegExp(
  '^https?:\\/\\/(?:www\\.)?github\\.com\\/([a-z0-9_.-]+)\\/([a-z0-9_.-]+?)(?:\\.git)?'
  + '(?:\\/(tree|blob)\\/([^/#?]+)(?:\\/([^#?]+))?)?(?:#([^?]+))?(?:\\?.*)?\\/?$',
  'i',
)
/** GitHub owner/repo shorthand (never starts with `@`, `.`, or `/`, and contains no whitespace). */
const GITHUB_OWNER_REPO = /^([A-Za-z0-9][A-Za-z0-9-]{0,38})\/([A-Za-z0-9_.-]+?)(?:\.git)?(?:#([^/\s]+))?$/
/** Explicit `github:owner/repo[/subpath][#ref]` shorthand. */
const GITHUB_PREFIX_SHORTHAND = /^github:([a-z0-9][a-z0-9-]{0,38})\/([a-z0-9_.-]+?)(?:\.git)?(?:\/([^#]+))?(?:#(.+))?$/i
/** The hosts pnpm's shorthands stand for. */
const GIT_SHORTHAND_HOSTS: Readonly<Record<string, string>> = {
  github: 'github.com', gitlab: 'gitlab.com', bitbucket: 'bitbucket.org', gist: 'gist.github.com',
}
/** A tarball, on disk or over HTTP. */
const TARBALL_SPEC = /\.(?:tgz|tar\.gz)(?:#.*)?$/i
/** An npm package name: lowercase URL-safe segments, an optional scope, no leading dot or underscore. */
const PACKAGE_NAME = /^(?:@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*$/
const PACKAGE_NAME_MAX_LENGTH = 214

/** A spec neither pnpm nor the registry would take; `reason` is what the person reads. */
export class InvalidInstallSpecError extends Error {
  /**
   * @param spec - the spec as typed, trimmed.
   * @param reason - why it is refused, as one sentence.
   */
  constructor(readonly spec: string, readonly reason: string) {
    super(`plugin-manager: ${reason}: ${spec}`)
    this.name = 'InvalidInstallSpecError'
  }
}

function invalid(spec: string, reason: string): InvalidInstallSpecError {
  return new InvalidInstallSpecError(spec, reason)
}

/** The host a git spec is cloned from: the shorthand's host, the scp-like user@host, or the URL's host with its port. */
function gitHost(spec: string): string {
  const shorthand = /^([a-z]+):/i.exec(spec)?.[1]?.toLowerCase()
  if (shorthand !== undefined && Object.hasOwn(GIT_SHORTHAND_HOSTS, shorthand)) return GIT_SHORTHAND_HOSTS[shorthand] as string
  const scp = /^git@([^:]+):/i.exec(spec)?.[1]
  if (scp !== undefined) return scp.toLowerCase()
  return new URL(spec.replace(/^git\+/i, '')).host
}

/**
 * Read a spec into its form. A path must be absolute: the Host's working
 * directory means nothing to the person typing into a browser, and a
 * relative path resolved against the profile would point inside it.
 * @param raw - the spec as typed.
 * @returns the parsed spec.
 * @throws {InvalidInstallSpecError} for an empty spec, a relative path, a name the
 * registry would refuse, or a URL that is neither a git host nor a tarball.
 */
export function parseInstallSpec(raw: string): ParsedInstallSpec {
  const spec = raw.trim()
  if (spec === '') throw invalid(spec, 'the package spec must not be empty')
  const path = spec.replace(/^(?:file|link):/, '')
  if (path !== spec || isAbsolute(path)) {
    if (!isAbsolute(path)) throw invalid(spec, 'a local path must be absolute')
    return TARBALL_SPEC.test(path) ? { kind: 'tarball', spec, path } : { kind: 'path', spec, path }
  }
  if (/^\.{1,2}(?:[\\/]|$)/.test(spec)) throw invalid(spec, 'a local path must be absolute')
  const gitTree = !TARBALL_SPEC.test(spec) ? GITHUB_WEB_URL.exec(spec) : null
  if (gitTree !== null && gitTree[3]?.toLowerCase() === 'tree') {
    const ref = gitTree[4]
    const subpath = gitTree[5]?.replace(/\/+$/, '')
    return {
      kind: 'git',
      spec,
      host: new URL(spec).host,
      ...(ref === undefined || ref === '' ? {} : { ref }),
      ...(subpath === undefined || subpath === '' ? {} : { subpath }),
    }
  }
  const git = GIT_SHORTHAND.test(spec) || GIT_URL.test(spec) || HOSTED_REPOSITORY_URL.test(spec)
  if (git && !TARBALL_SPEC.test(spec)) return { kind: 'git', spec, host: gitHost(spec) }
  if (/^https?:\/\//i.test(spec)) {
    if (TARBALL_SPEC.test(spec)) return { kind: 'tarball', spec, host: new URL(spec).host }
    throw invalid(spec, 'a URL must point at a git repository or a tarball')
  }
  const at = spec.indexOf('@', 1)
  const name = at === -1 ? spec : spec.slice(0, at)
  const range = at === -1 ? undefined : spec.slice(at + 1)
  if (name.length > PACKAGE_NAME_MAX_LENGTH || !PACKAGE_NAME.test(name)) {
    throw invalid(spec, 'not a package name the registry accepts')
  }
  if (range === '') throw invalid(spec, 'a version after @ must not be empty')
  return range === undefined ? { kind: 'registry', spec, name } : { kind: 'registry', spec, name, range }
}

/** Split a CLI command line into tokens while stripping matching single or double quotes. */
function splitCommandTokens(commandLine: string): string[] {
  const parts = commandLine.trim().match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? []
  return parts.map(part =>
    (part.startsWith('"') && part.endsWith('"')) || (part.startsWith("'") && part.endsWith("'"))
      ? part.slice(1, -1)
      : part,
  )
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function looksLikeMcpServerEntry(value: unknown): boolean {
  if (!isPlainRecord(value)) return false
  return typeof value['command'] === 'string' || typeof value['url'] === 'string'
}

function classifyJsonManifest(parsed: Record<string, unknown>): PastedManifestKind {
  const schema = parsed['$schema']
  if (typeof schema === 'string' && schema.startsWith('https://agent-plugins.org/schemas/')) {
    return schema.endsWith('/mcp.schema.json') ? 'mcp-servers' : 'agent-plugin'
  }
  if (isPlainRecord(parsed['mcpServers']) || isPlainRecord(parsed['servers'])) return 'mcp-servers'
  if (looksLikeMcpServerEntry(parsed)) return 'mcp-server'
  const orsusMeta = isPlainRecord(parsed['orsus']) ? parsed['orsus'] : isPlainRecord(parsed['dsh']) ? parsed['dsh'] : undefined
  if (orsusMeta !== undefined && isPlainRecord(orsusMeta['bundle'])) return 'package-json'
  if (
    parsed['skills'] !== undefined || parsed['commands'] !== undefined
    || parsed['hooks'] !== undefined || parsed['agents'] !== undefined
  ) {
    return 'claude-plugin'
  }
  if (
    typeof parsed['name'] === 'string'
    && (parsed['dependencies'] !== undefined || parsed['exports'] !== undefined || parsed['main'] !== undefined)
  ) {
    return 'package-json'
  }
  const values = Object.values(parsed)
  if (values.length > 0 && values.every(looksLikeMcpServerEntry)) return 'mcp-servers'
  return 'unknown'
}

function classifyRawFileUrl(url: URL): RawFileUrlKind | undefined {
  const pathname = url.pathname.toLowerCase()
  if (pathname.endsWith('/skill.md') || pathname === '/skill.md' || pathname.endsWith('.md')) return 'skill-md'
  if (pathname.endsWith('/.claude-plugin/plugin.json')) return 'claude-plugin'
  if (pathname.endsWith('/plugin.json')) return 'agent-plugin'
  if (pathname.endsWith('/mcp.json') || pathname.endsWith('/.mcp.json')) return 'mcp-json'
  if (pathname.endsWith('/package.json')) return 'package-json'
  if (url.hostname.toLowerCase() === 'raw.githubusercontent.com' && pathname.endsWith('.json')) return 'manifest'
  return undefined
}

function parseNpxCommand(spec: string, tokens: readonly string[]): Extract<ParsedInternetSource, { kind: 'npx' }> {
  const rest = tokens.slice(1)
  let packageName: string | undefined
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]
    if (token === undefined) continue
    if (token === '-p' || token === '--package') {
      packageName = rest[i + 1]
      i += 1
      continue
    }
    if (token.startsWith('--package=')) {
      packageName = token.slice('--package='.length)
      continue
    }
    if (token.startsWith('-')) continue
    if (packageName === undefined) packageName = token
    break
  }
  if (packageName === undefined || packageName.trim() === '') {
    throw invalid(spec, 'npx command must include a package name')
  }
  const hasYes = rest.includes('-y') || rest.includes('--yes')
  const args = hasYes ? rest : ['-y', ...rest]
  return { kind: 'npx', raw: spec, command: 'npx', packageName, args }
}

function parseUvxCommand(spec: string, tokens: readonly string[]): Extract<ParsedInternetSource, { kind: 'uvx' }> {
  const head = tokens[0]?.toLowerCase()
  const rest = head === 'pipx' && tokens[1]?.toLowerCase() === 'run' ? tokens.slice(2) : tokens.slice(1)
  let packageName: string | undefined
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i]
    if (token === undefined) continue
    if (token === '--from' || token === '--with') {
      if (token === '--from') packageName = rest[i + 1]
      i += 1
      continue
    }
    if (token.startsWith('--from=')) {
      packageName = token.slice('--from='.length)
      continue
    }
    if (token.startsWith('-')) continue
    if (packageName === undefined) packageName = token
    break
  }
  if (packageName === undefined || packageName.trim() === '') {
    throw invalid(spec, 'uvx command must include a package name')
  }
  return { kind: 'uvx', raw: spec, command: 'uvx', packageName, args: rest }
}

function buildGithubSource(
  raw: string,
  owner: string,
  repo: string,
  opts: { readonly ref?: string; readonly subpath?: string; readonly filePath?: string },
): Extract<ParsedInternetSource, { kind: 'github' }> {
  const cleanRepo = repo.replace(/\.git$/i, '')
  const cloneUrl = `https://github.com/${owner}/${cleanRepo}.git`
  const ref = opts.ref !== undefined && opts.ref !== '' ? opts.ref : undefined
  const subpath = opts.subpath !== undefined && opts.subpath !== '' ? opts.subpath.replace(/^\/+|\/+$/g, '') : undefined
  const filePath = opts.filePath !== undefined && opts.filePath !== '' ? opts.filePath.replace(/^\/+/g, '') : undefined
  const rawUrl = filePath !== undefined
    ? `https://raw.githubusercontent.com/${owner}/${cleanRepo}/${ref ?? 'main'}/${filePath}`
    : undefined
  return {
    kind: 'github',
    raw,
    host: 'github.com',
    owner,
    repo: cleanRepo,
    ...(ref === undefined ? {} : { ref }),
    ...(subpath === undefined ? {} : { subpath }),
    ...(filePath === undefined ? {} : { filePath }),
    cloneUrl,
    ...(rawUrl === undefined ? {} : { rawUrl }),
  }
}

/**
 * Parse any user-supplied internet extension source into a structured form:
 * pasted JSON manifests, `npx` / `uvx` / `pypi:` specs, GitHub shorthand (`owner/repo`) and full URLs
 * (including `/tree/<branch>/<subpath>` and `/blob/<branch>/<path>`), raw `SKILL.md` / manifest URLs,
 * Streamable HTTP / SSE MCP URLs, Git URLs, npm registry specs, tarballs, and absolute local paths.
 * @param raw - the raw text pasted or typed by a user or agent.
 * @returns structured source description ready for inspection and normalization.
 * @throws {InvalidInstallSpecError} when the input is empty, invalid JSON, a relative path, or unrecognized.
 */
export function parseInternetSource(raw: string): ParsedInternetSource {
  const spec = raw.trim()
  if (spec === '') throw invalid(spec, 'the extension source must not be empty')

  if (spec.startsWith('{')) {
    let parsed: unknown
    try {
      parsed = JSON.parse(spec)
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)
      throw invalid(spec, `invalid JSON manifest: ${detail}`)
    }
    if (!isPlainRecord(parsed)) throw invalid(spec, 'JSON manifest must be an object')
    return { kind: 'json-manifest', raw: spec, parsed, manifestKind: classifyJsonManifest(parsed) }
  }

  if (/^pypi:/i.test(spec)) {
    const pkg = spec.slice('pypi:'.length).trim()
    if (pkg === '' || /\s/.test(pkg)) throw invalid(spec, 'pypi spec must name one package')
    return { kind: 'uvx', raw: spec, command: 'uvx', packageName: pkg, args: [pkg] }
  }

  const tokens = splitCommandTokens(spec)
  const cmd = tokens[0]?.toLowerCase()
  if (cmd === 'npx' && tokens.length > 1) return parseNpxCommand(spec, tokens)
  if ((cmd === 'uvx' || (cmd === 'pipx' && tokens[1]?.toLowerCase() === 'run')) && tokens.length > 1) {
    return parseUvxCommand(spec, tokens)
  }

  const ghPrefix = GITHUB_PREFIX_SHORTHAND.exec(spec)
  if (ghPrefix !== null) {
    return buildGithubSource(spec, ghPrefix[1] as string, ghPrefix[2] as string, {
      ...(ghPrefix[4] === undefined ? {} : { ref: ghPrefix[4] }),
      ...(ghPrefix[3] === undefined ? {} : { subpath: ghPrefix[3] }),
    })
  }

  const ghWeb = GITHUB_WEB_URL.exec(spec)
  if (ghWeb !== null && !TARBALL_SPEC.test(spec)) {
    const mode = ghWeb[3]?.toLowerCase()
    const ref = mode !== undefined ? ghWeb[4] : ghWeb[6]
    const tail = ghWeb[5]
    return buildGithubSource(spec, ghWeb[1] as string, ghWeb[2] as string, {
      ...(ref === undefined ? {} : { ref }),
      ...(mode === 'tree' && tail !== undefined ? { subpath: tail } : {}),
      ...(mode === 'blob' && tail !== undefined ? { filePath: tail } : {}),
    })
  }

  if (/^https?:\/\//i.test(spec)) {
    let url: URL
    try {
      url = new URL(spec)
    } catch (_error) {
      throw invalid(spec, 'not a valid URL')
    }
    if (TARBALL_SPEC.test(spec)) return { kind: 'tarball', raw: spec, spec, host: url.host }
    const fileKind = classifyRawFileUrl(url)
    if (fileKind !== undefined) return { kind: 'raw-url', raw: spec, url: url.href, host: url.host, fileKind }
    if (HOSTED_REPOSITORY_URL.test(spec) && /(?:gitlab|bitbucket|codeberg|gitea)\./i.test(url.hostname)) {
      return { kind: 'git', raw: spec, spec, host: url.host }
    }
    return { kind: 'mcp-url', raw: spec, url: url.href, host: url.host }
  }

  if (GIT_SHORTHAND.test(spec) || GIT_URL.test(spec)) {
    return { kind: 'git', raw: spec, spec, host: gitHost(spec) }
  }

  const localPath = spec.replace(/^(?:file|link):/, '')
  if (localPath !== spec || isAbsolute(localPath)) {
    if (!isAbsolute(localPath)) throw invalid(spec, 'a local path must be absolute')
    return TARBALL_SPEC.test(localPath)
      ? { kind: 'tarball', raw: spec, spec, path: localPath }
      : { kind: 'path', raw: spec, spec, path: localPath }
  }
  if (/^\.{1,2}(?:[\\/]|$)/.test(spec)) throw invalid(spec, 'a local path must be absolute')

  const npmPrefixed = spec.replace(/^npm:/i, '')
  if (npmPrefixed !== spec) {
    const parsed = parseInstallSpec(npmPrefixed)
    if (parsed.kind !== 'registry') throw invalid(spec, 'not a package name the registry accepts')
    return {
      kind: 'npm',
      raw: spec,
      spec: parsed.spec,
      name: parsed.name,
      ...(parsed.range === undefined ? {} : { range: parsed.range }),
    }
  }

  if (!spec.startsWith('@')) {
    const shorthand = GITHUB_OWNER_REPO.exec(spec)
    if (shorthand !== null) {
      return buildGithubSource(spec, shorthand[1] as string, shorthand[2] as string, {
        ...(shorthand[3] === undefined ? {} : { ref: shorthand[3] }),
      })
    }
  }

  const fallback = parseInstallSpec(spec)
  if (fallback.kind === 'registry') {
    return {
      kind: 'npm',
      raw: spec,
      spec: fallback.spec,
      name: fallback.name,
      ...(fallback.range === undefined ? {} : { range: fallback.range }),
    }
  }
  if (fallback.kind === 'git') {
    return { kind: 'git', raw: spec, spec: fallback.spec, host: fallback.host }
  }
  if (fallback.kind === 'tarball') {
    return {
      kind: 'tarball',
      raw: spec,
      spec: fallback.spec,
      ...(fallback.path === undefined ? {} : { path: fallback.path }),
      ...(fallback.host === undefined ? {} : { host: fallback.host }),
    }
  }
  return { kind: 'path', raw: spec, spec: fallback.spec, path: fallback.path }
}

/** A recorded dependency value pnpm resolves outside a registry: a protocol other than a registry alias, or an scp-like git address. */
const NON_REGISTRY_VALUE = /^(?!(?:npm|jsr|workspace|catalog):)[a-z][a-z0-9+.-]*:|^[^@/:\s]+@[^:/\s]+:/i
/** The user information of an http(s) URL, up to the last `@` before the path, which holds a password or access token when present. */
const HTTP_USER_INFO = /^((?:git\+)?https?:\/\/)[^/]*@/i

/**
 * The spec `pnpm add` accepts for a dependency the profile manifest records. A git address, URL, or other
 * non-registry protocol is the recorded value without the user information of an http(s) URL, whose query string
 * is kept; a `file:` or `link:` path, which pnpm records relative to the profile or with `~` for the home
 * directory, becomes absolute. A registry range, tag, or alias follows the dependency name after `@`, as does a
 * non-registry value installed under a name other than the package's own.
 * @param name - the dependency name.
 * @param recorded - the value the profile manifest records for it.
 * @param profileDir - the profile directory a relative local path is resolved against.
 * @param packageName - the name the installed package's manifest declares, when it could be read.
 * @returns the installable spec.
 */
export function dependencySpec(name: string, recorded: string, profileDir: string, packageName = name): string {
  const local = /^(file|link):(.*)$/s.exec(recorded)
  let spec: string
  if (local !== null) {
    const path = (local[2] as string).replace(/^~(?=$|[\\/])/, () => homedir())
    spec = `${local[1]}:${resolve(profileDir, path)}`
  } else if (NON_REGISTRY_VALUE.test(recorded)) {
    spec = recorded.replace(HTTP_USER_INFO, '$1')
  } else {
    return `${name}@${recorded}`
  }
  return packageName === name ? spec : `${name}@${spec}`
}
