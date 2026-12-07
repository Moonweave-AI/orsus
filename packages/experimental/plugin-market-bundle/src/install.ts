/**
 * Pack installation delegation through `capability_request`: validates catalog listing, digest pin, and target agent,
 * enforces agent-only scope, and translates approval denials or install failures into typed errors.
 * @module @moonweaveai/cantilune-experimental-plugin-market-bundle/install
 */

import { randomUUID } from 'node:crypto'
import { assertPinnedDigest, requireStage2PackEntry, STAGE2_MARKET_CATALOG } from './catalog.ts'
import { MarketBundleError } from './errors.ts'
import type {
  CapabilityRequestToolResult,
  Stage2PackInstallOutcome,
  Stage2PackInstallRequest,
  Stage2PackMarketEntry,
  TargetAgentRef,
} from './types.ts'

const APPROVAL_ERROR_PATTERN = /approval|rejected|denied|no approval channel|no approval is recorded/iu

function collectResultText(result: CapabilityRequestToolResult): string {
  return result.content
    .map(part => part.text ?? '')
    .filter(text => text !== '')
    .join('\n')
}

function parseInstalledPayload(
  text: string,
  entry: Stage2PackMarketEntry,
): { readonly packageName: string; readonly version: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch (error: unknown) {
    throw new MarketBundleError(
      `capability_request for ${entry.name} returned non-JSON output.`,
      'MARKET_INSTALL_FAILED',
      { cause: error, detail: { entry: entry.id } },
    )
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw new MarketBundleError(
      `capability_request for ${entry.name} returned an unexpected result object.`,
      'MARKET_INSTALL_FAILED',
      { detail: { entry: entry.id } },
    )
  }
  const record = parsed as Record<string, unknown>
  if (record.status !== 'installed' || record.scope !== 'agent') {
    throw new MarketBundleError(
      `capability_request for ${entry.name} did not confirm an agent-scoped installation.`,
      'MARKET_INSTALL_FAILED',
      { detail: { entry: entry.id } },
    )
  }
  const packageName = typeof record.packageName === 'string' && record.packageName !== '' ? record.packageName : entry.packageName
  const version = typeof record.version === 'string' && record.version !== '' ? record.version : entry.version
  return { packageName, version }
}

/**
 * Install one Stage 2 domain pack for a single target agent by delegating through `capability_request`.
 *
 * Validation runs before any approval prompt: unknown packs fail with `MARKET_ENTRY_NOT_FOUND`, unpinned or floating
 * digests fail with `MARKET_DIGEST_INVALID`, mismatched caller-expected digests fail with `MARKET_DIGEST_MISMATCH`,
 * and missing target agents fail with `MARKET_TARGET_AGENT_REQUIRED`. Installation always requests `scope: 'agent'`
 * so approved overlays apply to the target agent's preset alone and never modify sibling agents.
 * @param request - pack identifier, human-visible reason, target agent, optional expected digest, and tool executor.
 * @returns verified installation outcome after human approval and agent-scoped activation succeed.
 * @throws MarketBundleError when validation fails, human approval is missing or rejected, or installation fails.
 */
export async function installStage2PackThroughCapabilityRequest<TAgent extends TargetAgentRef>(
  request: Stage2PackInstallRequest<TAgent>,
): Promise<Stage2PackInstallOutcome> {
  const catalog = request.catalog ?? STAGE2_MARKET_CATALOG
  const entry = requireStage2PackEntry(request.pack, catalog)
  const pinnedDigest = assertPinnedDigest(entry.digest, `pack ${entry.name} digest`)
  if (request.expectedDigest !== undefined) {
    const expected = assertPinnedDigest(request.expectedDigest, 'expectedDigest')
    if (expected !== pinnedDigest) {
      throw new MarketBundleError(
        `Digest mismatch for ${entry.name}: expected ${expected}, catalog pins ${pinnedDigest}.`,
        'MARKET_DIGEST_MISMATCH',
        { detail: { pack: entry.name, expected, actual: pinnedDigest } },
      )
    }
  }
  if (request.agent === undefined || request.agent.id.trim() === '') {
    throw new MarketBundleError(
      `Installing ${entry.name} requires a target agent id so the pack installs into one agent's preset only.`,
      'MARKET_TARGET_AGENT_REQUIRED',
      { detail: { pack: entry.name } },
    )
  }
  const reason = request.reason.trim() === '' ? `Install ${entry.name} (${entry.version})` : request.reason.trim()
  const signal = request.signal ?? new AbortController().signal
  const result = await request.executeCapabilityRequest({
    callId: request.callId ?? randomUUID(),
    name: 'capability_request',
    arguments: { entry: entry.id, scope: 'agent', reason },
    agent: request.agent,
    signal,
  })
  const text = collectResultText(result)
  if (result.isError) {
    const code = APPROVAL_ERROR_PATTERN.test(text) ? 'MARKET_APPROVAL_REQUIRED' : 'MARKET_INSTALL_FAILED'
    throw new MarketBundleError(
      text === '' ? `capability_request failed for ${entry.name}.` : text,
      code,
      { detail: { pack: entry.name, entry: entry.id, agentId: request.agent.id } },
    )
  }
  const confirmed = parseInstalledPayload(text, entry)
  return {
    status: 'installed',
    entry,
    agentId: request.agent.id,
    scope: 'agent',
    digest: pinnedDigest,
    packageName: confirmed.packageName,
    version: confirmed.version,
  }
}
