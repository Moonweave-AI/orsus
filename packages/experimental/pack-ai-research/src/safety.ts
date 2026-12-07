/**
 * Action-class safety classifier for `@moonweaveai/cantilune-experimental-pack-ai-research`.
 * Classifies external publication actions (arXiv, Hugging Face Hub, OpenReview, Zenodo,
 * GitHub releases, campaign release packaging) AND pull requests or pushes targeting
 * repositories outside configured `ownedRepositories` as human-approved `publish` via `ctx.autonomy`.
 * @module @moonweaveai/cantilune-experimental-pack-ai-research/safety
 */

import type { ActionClassification, ClassifierCall } from '@moonweaveai/cantilune-experimental-autonomy'

/** High-level safety verdict returned by {@link evaluateAiResearchCallSafety}. */
export type AiResearchSafetyCategory =
  | 'publish-release'
  | 'foreign-repo-pr'
  | 'foreign-repo-push'
  | 'owned-repo-git'
  | 'unclassified'

/** Detailed safety decision for a pending AI research tool call. */
export interface AiResearchSafetyDecision {
  /** Categorized AI research safety verdict. */
  readonly category: AiResearchSafetyCategory
  /** Classification forwarded to `ctx.autonomy`, or `undefined` to defer to other classifiers. */
  readonly classification: ActionClassification | undefined
  /** Normalized `owner/repo` extracted from the call, when a repository target was identified. */
  readonly targetRepository?: string | undefined
  /** Actionable diagnostic explanation when a rule matched. */
  readonly reason?: string | undefined
}

/** Resolved options passed to {@link evaluateAiResearchCallSafety} and {@link classifyAiResearchCall}. */
export interface AiResearchSafetyOptions {
  /** Normalized lowercase `owner/repo` or `owner/*` patterns owned by this workspace. */
  readonly ownedRepositories: readonly string[]
  /** Normalized lowercase external publication hostnames. */
  readonly publishHosts: ReadonlySet<string>
  /** Lowercase tool names treated as shell or script execution tools. */
  readonly shellTools: ReadonlySet<string>
  /** Argument property names inspected for shell or script text. */
  readonly commandArguments: readonly string[]
}

const PUBLISH_TOOL_PATTERNS: readonly RegExp[] = [
  /(?:^|[_-])(?:arxiv|openreview|zenodo)[_-]?(?:submit|upload|publish|deposit|release|create_submission|post_note)(?:$|[_-])/iu,
  /(?:^|[_-])(?:hf|huggingface|huggingface_hub)[_-]?(?:upload|push|publish|create_repo|create_commit|create_tag|create_pr)(?:$|[_-])/iu,
  /(?:^|[_-])(?:hf|huggingface|huggingface_hub)[_-]?(?:upload_file|upload_folder)(?:$|[_-])/iu,
  /(?:^|[_-])(?:github|gh)[_-]?(?:create_release|publish_release|upload_release_asset|release_create)(?:$|[_-])/iu,
  /(?:^|[_-])(?:publish_paper|publish_model|publish_dataset|publish_artifact|release_package)(?:$|[_-])/iu,
]

const PR_TOOL_PATTERNS: readonly RegExp[] = [
  /(?:^|[_-])(?:create|open|submit|merge|update)[_-]?(?:pull_request|pullrequest|pr)(?:$|[_-])/iu,
  /(?:^|[_-])(?:github|gh)[_-]?(?:pr_create|pr_merge|pull_request_create)(?:$|[_-])/iu,
]

const PUSH_TOOL_PATTERNS: readonly RegExp[] = [
  /(?:^|[_-])(?:push_files|push_branch|git_push|create_or_update_file|update_ref|force_push)(?:$|[_-])/iu,
  /(?:^|[_-])(?:github|gh)[_-]?(?:push|commit_files)(?:$|[_-])/iu,
]

const PUBLISH_COMMAND_PATTERNS: readonly RegExp[] = [
  /\b(?:huggingface-cli|hf)\s+(?:upload|upload-large-folder|repo\s+create)\b/iu,
  /\bgh\s+release\s+(?:create|upload|edit)\b/iu,
  /\b(?:twine|uv\s+publish|poetry\s+publish)\s+(?:upload)?/iu,
  /\b(?:openreview|zenodo|arxiv)[a-z0-9_-]*\s+(?:submit|upload|publish|deposit)\b/iu,
  /\b(?:push_to_hub|upload_folder|upload_file|create_commit)\s*\(/iu,
]

const GITHUB_REPO_SLUG_PATTERN = /^([a-z0-9](?:[a-z0-9-]{0,38}))\/([a-z0-9._-]{1,100})$/iu
const GITHUB_URL_REPO_PATTERN = /(?:github\.com[:/]|repos\/)([a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100}?)(?:\.git)?(?:[/?#\s"']|$)/iu
const GH_PR_CMD_PATTERN = /\bgh\s+pr\s+(?:create|merge|comment|review|edit|ready)\b/iu
const GH_REPO_FLAG_PATTERN = /(?:--repo|-R)\s+(?:["']?)([a-z0-9](?:[a-z0-9-]{0,38})\/[a-z0-9._-]{1,100})(?:["']?)/iu
const GIT_PUSH_CMD_PATTERN = /\bgit\s+(?:-\S+\s+)*push\b/iu
const CURL_POST_PATTERN = /\b(?:curl|http|wget)\b[^\n]*(?:-X\s*(?:POST|PUT|PATCH)|--data|--form|-F\b|--upload-file|-T\b)/iu

function parseMcpToolName(toolName: string): { readonly server: string | undefined; readonly rawName: string } {
  const parts = toolName.split('__')
  if (parts.length === 3 && parts[0] === 'mcp' && parts[1] !== undefined && parts[2] !== undefined) {
    return { server: parts[1].toLowerCase(), rawName: parts[2] }
  }
  return { server: undefined, rawName: toolName }
}

function asObjectRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined
  return value as Readonly<Record<string, unknown>>
}

function extractStringFields(record: Readonly<Record<string, unknown>>, keys: readonly string[]): string[] {
  const values: string[] = []
  for (const key of keys) {
    const raw = record[key]
    if (typeof raw === 'string' && raw.trim() !== '') values.push(raw.trim())
  }
  return values
}

/**
 * Parse a repository specifier (`owner/repo`, HTTPS/SSH GitHub URL, or API path) into a normalized
 * lowercase `owner/repo` slug.
 * @param raw - raw repository identifier or URL.
 * @returns normalized `owner/repo`, or `undefined` when no valid repository slug is present.
 */
export function normalizeRepositorySlug(raw: string): string | undefined {
  const trimmed = raw.trim().replace(/\.git$/iu, '')
  if (trimmed === '') return undefined
  const direct = GITHUB_REPO_SLUG_PATTERN.exec(trimmed)
  if (direct !== null) return `${direct[1]}/${direct[2]}`.toLowerCase()
  const fromUrl = GITHUB_URL_REPO_PATTERN.exec(trimmed)
  if (fromUrl !== null && fromUrl[1] !== undefined) return fromUrl[1].toLowerCase()
  return undefined
}

/**
 * Determine whether a target `owner/repo` is covered by configured `ownedRepositories`
 * (supporting exact `owner/repo` and wildcard `owner/*` entries).
 * @param targetRepo - normalized `owner/repo` slug.
 * @param ownedRepositories - configured owned repository patterns.
 * @returns `true` when `targetRepo` is owned by this workspace.
 */
export function isOwnedRepository(targetRepo: string, ownedRepositories: readonly string[]): boolean {
  const normalized = normalizeRepositorySlug(targetRepo)
  if (normalized === undefined) return false
  const slash = normalized.indexOf('/')
  const targetOwner = normalized.slice(0, slash)
  for (const pattern of ownedRepositories) {
    const normalizedPattern = pattern.trim().toLowerCase()
    if (normalizedPattern === normalized) return true
    if (normalizedPattern.endsWith('/*')) {
      const patternOwner = normalizedPattern.slice(0, -2)
      if (patternOwner === targetOwner) return true
    }
  }
  return false
}

function extractTargetRepositoryFromArgs(input: unknown): string | undefined {
  const record = asObjectRecord(input)
  if (record === undefined) return undefined

  // Prefer explicit combined fields (`baseRepo`, `targetRepo`, `repository`, `repo`, `url`, `remote`).
  for (const key of ['baseRepo', 'base_repo', 'targetRepo', 'target_repo', 'repository', 'repo', 'repoFullName', 'repo_full_name', 'remote', 'remoteUrl', 'url']) {
    const value = record[key]
    if (typeof value === 'string') {
      const slug = normalizeRepositorySlug(value)
      if (slug !== undefined) return slug
    }
  }

  // Combine separate `owner` + `repo`/`name` fields (standard GitHub MCP schema).
  const owner = typeof record['owner'] === 'string'
    ? record['owner'].trim()
    : typeof record['baseOwner'] === 'string'
      ? record['baseOwner'].trim()
      : ''
  const repoName = typeof record['repo'] === 'string'
    ? record['repo'].trim()
    : typeof record['repoName'] === 'string'
      ? record['repoName'].trim()
      : typeof record['name'] === 'string'
        ? record['name'].trim()
        : ''
  if (owner !== '' && repoName !== '' && !repoName.includes('/')) {
    return normalizeRepositorySlug(`${owner}/${repoName}`)
  }

  return undefined
}

function matchPublishHostUpload(commandText: string, publishHosts: ReadonlySet<string>): string | undefined {
  if (!CURL_POST_PATTERN.test(commandText)) return undefined
  for (const host of publishHosts) {
    if (commandText.toLowerCase().includes(host)) return host
  }
  return undefined
}

function evaluateRepoAction(
  kind: 'foreign-repo-pr' | 'foreign-repo-push',
  toolName: string,
  targetRepo: string | undefined,
  ownedRepositories: readonly string[],
): AiResearchSafetyDecision {
  if (targetRepo !== undefined && isOwnedRepository(targetRepo, ownedRepositories)) {
    return {
      category: 'owned-repo-git',
      classification: undefined,
      targetRepository: targetRepo,
      reason: `repository "${targetRepo}" is listed in ownedRepositories; deferring to default autonomy rules`,
    }
  }
  const verb = kind === 'foreign-repo-pr' ? 'pull request' : 'push'
  const detail = targetRepo !== undefined
    ? `${verb} targeting "${targetRepo}" (outside ownedRepositories)`
    : `${verb} with unspecified target repository (cannot verify ownership)`
  return {
    category: kind,
    classification: { kind: 'class', actionClass: 'publish' },
    targetRepository: targetRepo,
    reason: `tool "${toolName}" requires human-approved publish: ${detail}`,
  }
}

/**
 * Evaluate a pending tool call under the AI research pack safety classifier.
 * External publications (`arXiv`, Hugging Face Hub, OpenReview, Zenodo, GitHub releases,
 * `campaign` `package`) and pull requests or pushes targeting repositories outside
 * `ownedRepositories` classify as human-approved `publish`.
 * @param call - tool name, parsed arguments, and optional tool definition.
 * @param options - resolved safety configuration (`ownedRepositories`, `publishHosts`, `shellTools`, `commandArguments`).
 * @returns structured safety verdict with the `ctx.autonomy` classification.
 */
export function evaluateAiResearchCallSafety(
  call: Pick<ClassifierCall, 'toolName' | 'input' | 'tool'>,
  options: AiResearchSafetyOptions,
): AiResearchSafetyDecision {
  const toolName = call.toolName.trim()
  const parsedMcp = parseMcpToolName(toolName)
  const rawName = parsedMcp.rawName
  const lowerTool = toolName.toLowerCase()
  const lowerRaw = rawName.toLowerCase()
  const mcpServer = call.tool?.mcpServer?.trim().toLowerCase() || parsedMcp.server || ''
  const record = asObjectRecord(call.input)

  // 1. Campaign release packaging (`campaign` tool with `action: 'package'`).
  if (lowerRaw === 'campaign' && typeof record?.['action'] === 'string' && record['action'].toLowerCase() === 'package') {
    return {
      category: 'publish-release',
      classification: { kind: 'class', actionClass: 'publish' },
      reason: `tool "${toolName}" packages a research release bundle and requires human-approved publish`,
    }
  }

  // 2. Direct publication / upload / release tools (arXiv, Hugging Face Hub, OpenReview, Zenodo, GitHub Release).
  if (
    PUBLISH_TOOL_PATTERNS.some(pattern => pattern.test(rawName))
    || (mcpServer === 'huggingface-hub' && /(?:upload|push|publish|create_repo|create_commit|create_tag|create_pr)/iu.test(rawName))
  ) {
    return {
      category: 'publish-release',
      classification: { kind: 'class', actionClass: 'publish' },
      reason: `tool "${toolName}" publishes or uploads research artifacts to an external platform`,
    }
  }

  // 3. GitHub / Git pull-request tools: compare target `owner/repo` against `ownedRepositories`.
  if (
    PR_TOOL_PATTERNS.some(pattern => pattern.test(rawName))
    || (mcpServer === 'github' && /(?:pull_request|create_pr|merge_pr|pr_review)/iu.test(rawName))
  ) {
    const targetRepo = extractTargetRepositoryFromArgs(call.input)
    return evaluateRepoAction('foreign-repo-pr', toolName, targetRepo, options.ownedRepositories)
  }

  // 4. GitHub / Git push or remote commit tools: compare target `owner/repo` against `ownedRepositories`.
  if (
    PUSH_TOOL_PATTERNS.some(pattern => pattern.test(rawName))
    || (mcpServer === 'github' && /(?:push|create_or_update_file|update_ref|create_branch)/iu.test(rawName))
  ) {
    const targetRepo = extractTargetRepositoryFromArgs(call.input)
    return evaluateRepoAction('foreign-repo-push', toolName, targetRepo, options.ownedRepositories)
  }

  // 5. Shell / script commands invoking publication CLIs, `gh pr`, or `git push`.
  if (options.shellTools.has(lowerTool) || options.shellTools.has(lowerRaw)) {
    const commandText = typeof call.input === 'string'
      ? call.input
      : record !== undefined ? extractStringFields(record, options.commandArguments).join('\n') : ''

    if (commandText !== '') {
      const pubMatch = PUBLISH_COMMAND_PATTERNS.find(pattern => pattern.test(commandText))
      if (pubMatch !== undefined) {
        return {
          category: 'publish-release',
          classification: { kind: 'class', actionClass: 'publish' },
          reason: `shell command in "${toolName}" invokes external publication CLI matching ${pubMatch.source}`,
        }
      }

      const hostUpload = matchPublishHostUpload(commandText, options.publishHosts)
      if (hostUpload !== undefined) {
        return {
          category: 'publish-release',
          classification: { kind: 'class', actionClass: 'publish' },
          reason: `shell command in "${toolName}" uploads data to publication host "${hostUpload}"`,
        }
      }

      if (GH_PR_CMD_PATTERN.test(commandText)) {
        const flagMatch = GH_REPO_FLAG_PATTERN.exec(commandText)
        const urlMatch = GITHUB_URL_REPO_PATTERN.exec(commandText)
        const targetRepo = normalizeRepositorySlug(flagMatch?.[1] ?? urlMatch?.[1] ?? '')
        return evaluateRepoAction('foreign-repo-pr', toolName, targetRepo, options.ownedRepositories)
      }

      if (GIT_PUSH_CMD_PATTERN.test(commandText)) {
        const urlMatch = GITHUB_URL_REPO_PATTERN.exec(commandText)
        const targetRepo = urlMatch?.[1] !== undefined ? normalizeRepositorySlug(urlMatch[1]) : undefined
        if (targetRepo !== undefined) {
          return evaluateRepoAction('foreign-repo-push', toolName, targetRepo, options.ownedRepositories)
        }
      }
    }
  }

  return { category: 'unclassified', classification: undefined }
}

/**
 * Autonomy classifier callback registered via `ctx.autonomy.registerClassifier()`.
 * @param call - tool call inspected by `ctx.autonomy`.
 * @param options - resolved safety configuration.
 * @returns `ActionClassification` (`publish` for external releases and foreign-repo PRs/pushes), or `undefined` to defer.
 */
export function classifyAiResearchCall(
  call: Pick<ClassifierCall, 'toolName' | 'input' | 'tool'>,
  options: AiResearchSafetyOptions,
): ActionClassification | undefined {
  return evaluateAiResearchCallSafety(call, options).classification
}
