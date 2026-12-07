/** Compose static feed source declarations. */
import { isLegacyFeedFlowExcluded } from '@moonweaveai/cantilune-feed-collector/legacy-flow-exclusions'
import { hostMailboxSupersedesLegacy } from '@moonweaveai/cantilune-feed-collector/desktop-provider'
import type { FeedFlow } from '@moonweaveai/cantilune-feed-collector/types'
import type { FeedCommand, OpenCliFeedDescriptor } from '../feed-descriptor.ts'
import { baseFeeds } from './base.ts'
import { developerFeeds } from './developer.ts'
import { financeFeeds } from './finance.ts'
import { globalSocialFeeds } from './global-social.ts'
import { chinaSocialFeeds } from './china-social.ts'
import { chinaContentFeeds } from './china-content.ts'
import { workFeeds } from './work.ts'
import { publishingFeeds } from './publishing.ts'
import { batch01Feeds } from './batch-01.ts'
import { batch02Feeds } from './batch-02.ts'
import { batch03Feeds } from './batch-03.ts'
import { batch04Feeds } from './batch-04.ts'
import { batch05Feeds } from './batch-05.ts'
import { batch07Feeds } from './batch-07.ts'
import { batch08Feeds } from './batch-08.ts'
import { batch09Feeds } from './batch-09.ts'
import { batch10Feeds } from './batch-10.ts'
import { batch12Feeds } from './batch-12.ts'
import { wave1Feeds } from './wave1/registry.ts'
import { wave2Feeds } from './wave2/registry.ts'
import { wave3Feeds } from './wave3/registry.ts'
import { wave4Feeds } from './wave4/registry.ts'
import { wave5Feeds } from './wave5/registry.ts'
import { wave6Feeds } from './wave6/registry.ts'
import { wave7Feeds } from './wave7/registry.ts'

/** Merge distinct flows while rejecting inconsistent declarations.
 * @param groups - Lists of source declarations.
 * @returns One descriptor per catalog source.
 */
export function mergeFeedSources(groups: readonly (readonly OpenCliFeedDescriptor[])[]): readonly OpenCliFeedDescriptor[] {
  const sources = new Map<string, OpenCliFeedDescriptor>()
  for (const group of groups) {
    for (const source of group) {
      const previous = sources.get(source.id)
      if (!previous) { sources.set(source.id, source); continue }
      if (previous.origin !== source.origin || previous.sourceName !== source.sourceName) throw new Error(`Conflicting feed source: ${source.sourceName}`)
      for (const flow of Object.keys(source.commands)) {
        if (flow in previous.commands) throw new Error(`Duplicate feed flow: ${source.sourceName}/${flow}`)
      }
      if (previous.search && source.search) throw new Error(`Duplicate feed search: ${source.sourceName}`)
      if (previous.detail && source.detail) throw new Error(`Duplicate feed detail: ${source.sourceName}`)
      if (previous.loginUrl && source.loginUrl && previous.loginUrl !== source.loginUrl) throw new Error(`Conflicting feed login: ${source.sourceName}`)
      if (previous.browserViewport && source.browserViewport
        && (previous.browserViewport.width !== source.browserViewport.width
          || previous.browserViewport.height !== source.browserViewport.height)) {
        throw new Error(`Conflicting feed viewport: ${source.sourceName}`)
      }
      const previousVerification = previous.publicVerificationUrl ?? previous.publicVerificationRoute
      const sourceVerification = source.publicVerificationUrl ?? source.publicVerificationRoute
      if (previousVerification && sourceVerification && previousVerification !== sourceVerification) {
        throw new Error(`Conflicting public feed verification page: ${source.sourceName}`)
      }
      sources.set(source.id, {
        ...previous,
        ...(source.loginUrl && { loginUrl: source.loginUrl }),
        ...(source.browserUserAgent && { browserUserAgent: source.browserUserAgent }),
        ...(source.browserViewport && { browserViewport: source.browserViewport }),
        ...(source.publicVerificationUrl && { publicVerificationUrl: source.publicVerificationUrl }),
        ...(source.publicVerificationRoute && { publicVerificationRoute: source.publicVerificationRoute }),
        ...(source.search && { search: source.search }),
        ...(source.detail && { detail: source.detail }),
        commands: { ...previous.commands, ...source.commands },
      })
    }
  }
  return [...sources.values()]
}

const legacyGroups = [
  baseFeeds, developerFeeds, financeFeeds, globalSocialFeeds, chinaSocialFeeds, chinaContentFeeds, workFeeds, publishingFeeds,
  batch01Feeds, batch02Feeds, batch03Feeds, batch04Feeds, batch05Feeds, batch07Feeds, batch08Feeds, batch09Feeds,
  batch10Feeds, batch12Feeds, wave1Feeds, wave2Feeds, wave3Feeds,
]

function withoutSupersededMailboxFlows(source: OpenCliFeedDescriptor): readonly OpenCliFeedDescriptor[] {
  const { commands, search, ...descriptor } = source
  const remaining = Object.entries(commands).filter(([flow, command]) => {
    const fixedMailbox = command.input?.argument === 'mailbox' ? command.input.pattern : undefined
    return !hostMailboxSupersedesLegacy(source.sourceName, flow as FeedFlow, fixedMailbox)
  })
  const remainingSearch = search && !hostMailboxSupersedesLegacy(source.sourceName, search.flow) ? search : undefined
  if (remaining.length === Object.keys(commands).length && remainingSearch === search) return [source]
  if (remaining.length === 0 && !remainingSearch) return []
  return [{ ...descriptor, commands: Object.fromEntries(remaining), ...(remainingSearch && { search: remainingSearch }) }]
}

/** All bundled read-only feed sources with corrected legacy stream semantics. */
export const openCliFeedDescriptors = mergeFeedSources([
  ...legacyGroups.map(group => group.flatMap((source) => {
    const commands: Partial<Record<FeedFlow, FeedCommand>> = {}
    for (const [flow, command] of Object.entries(source.commands) as [FeedFlow, NonNullable<OpenCliFeedDescriptor['commands'][FeedFlow]>][]) {
      if (!isLegacyFeedFlowExcluded('desktop', source.sourceName, flow)) commands[flow] = command
    }
    return Object.keys(commands).length || source.search || source.detail || source.loginUrl ? [{ ...source, commands }] : []
  })),
  wave4Feeds,
  wave5Feeds,
  wave6Feeds,
  wave7Feeds,
]).flatMap(withoutSupersededMailboxFlows)
