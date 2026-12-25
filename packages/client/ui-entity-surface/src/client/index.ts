/**
 * Polymorphic entity surface client plugin (`@moonweaveai/orsus-client-ui-entity-surface`):
 * provides `ctx.entityRegistry` and `ctx.entityRouter`, occupies `entity.chip` and `entity.embed`
 * shell slots, registers `[[` and `@` entity autocomplete sources, and highlights `orsus://` / `[[...]]`
 * entity mentions in user conversation messages.
 * @module @moonweaveai/orsus-client-ui-entity-surface/client
 */

import { createElement } from 'react'
import type { Context as ClientContext } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/orsus-client-locale/client'
import type { UserTextNodeProps } from '@moonweaveai/orsus-client-ui-conversation/client'
import type { InputTriggerCandidate, InputTriggerCandidateIcon, InputTriggerSource } from '@moonweaveai/orsus-client-ui-input-trigger/client'
import type {} from '@moonweaveai/orsus-client-ui-layout/client'
import type {} from '@moonweaveai/orsus-client-ui-renderer/client'
import type {} from '@moonweaveai/orsus-client-ui-slots'
import { formatEntityMarkdownLink, formatEntityUri, parseEntityUri, scanEntityRefs } from '@moonweaveai/orsus-entity-ref/types'
import { EntityChip, entityIconKindOf, keyHint } from '@moonweaveai/orsus-client-ui-primitives'
import { en, NS, zh } from './locales.ts'
export type { EntitySurfaceKey } from './locales.ts'
import { EntityChipSlot, EntityEmbedSlot, type EntitySurfaceLabels } from './EntitySlots.tsx'
import { EntityRegistryService, EntityRouterService } from './registry.ts'

export { EntityRegistryService, EntityRouterService } from './registry.ts'
export type {
  EntityAdapter, EntityRenderProps, EntitySearchCandidate, EntitySnapshot,
} from './registry.ts'

declare module '@moonweaveai/cordis' {
  interface Context {
    /** Polymorphic client entity hydration and Tier 1/2/3 presentation registry. */
    entityRegistry: EntityRegistryService
    /** Shell-wide entity opener router (`peek` vs `main`). */
    entityRouter: EntityRouterService
  }
}

declare module '@moonweaveai/orsus-client-ui-conversation/client' {
  interface UserTextDataMap {
    /** Canonical `orsus://<kind>/<id>` entity mention rendered as a polymorphic inline chip. */
    'entity-ref': {
      readonly kind: string
      readonly id: string
      readonly spaceId?: string | undefined
      readonly anchor?: string | undefined
      readonly label?: string | undefined
    }
  }
}

function EntityUserTextNode({ node, interactive }: UserTextNodeProps<'entity-ref'>) {
  return createElement(EntityChip, {
    kind: node.data.kind,
    id: node.data.id,
    spaceId: node.data.spaceId,
    anchor: node.data.anchor,
    label: node.data.label,
    size: 'sm',
    interactive,
  })
}

const VALID_TRIGGER_ICONS = new Set<InputTriggerCandidateIcon>([
  'file', 'folder', 'session', 'doc', 'db', 'task', 'project', 'milestone', 'goal', 'run',
  'person', 'agent', 'team', 'role', 'group', 'message', 'block', 'entity',
])

function toTriggerIcon(kind: string): InputTriggerCandidateIcon {
  const icon = entityIconKindOf(kind) as InputTriggerCandidateIcon
  return VALID_TRIGGER_ICONS.has(icon) ? icon : 'entity'
}

/** Required browser services. */
export const inject = ['locale', 'slots']

/**
 * Mount the polymorphic entity surface plugin on the client Cordis context.
 * @param ctx - browser Cordis root context.
 */
export function apply(ctx: ClientContext): void {
  ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'entity-surface: locale')
  const t = ctx.locale.bind(NS)
  const getLabels = (): EntitySurfaceLabels => ({
    deleted: t('deleted'),
    missing: t('missing'),
    clickToPeek: t('clickToPeek', { click: keyHint(t('modifierClick')) }),
    open: t('open'),
    peek: t('peek'),
  })

  const registry = new EntityRegistryService()
  const router = new EntityRouterService(registry)

  ctx.effect(() => {
    const disposeRegistry = ctx.reflect.provide('entityRegistry', registry)
    const disposeRouter = ctx.reflect.provide('entityRouter', router)
    return () => {
      void disposeRouter()
      void disposeRegistry()
    }
  }, 'entity-surface: core')

  ctx.slots.inject('entity.chip', function* () {
    yield ctx.slots.register({
      name: 'entity.chip',
      inject: () => ({ registry, router, labels: getLabels() }),
    }, EntityChipSlot)
  })

  ctx.slots.inject('entity.embed', function* () {
    yield ctx.slots.register({
      name: 'entity.embed',
      inject: () => ({ registry, router, labels: getLabels() }),
    }, EntityEmbedSlot)
  })

  ctx.inject(['inputTriggers'], (scope) => {
    const makeSource = (trigger: '[[' | '@', name: string, order: number, offers: (kind: string) => boolean): InputTriggerSource => ({
      trigger,
      name,
      order,
      async candidates(_session, req): Promise<readonly InputTriggerCandidate[]> {
        const isAborted = (): boolean => req.signal.aborted
        if (isAborted()) return []
        const items = await registry.search(req.query, 18)
        if (isAborted()) return []
        return items.filter(item => offers(item.kind)).map((item) => {
          const uri = formatEntityUri({ kind: item.kind, id: item.id, spaceId: item.spaceId })
          return {
            name: item.title,
            ...(item.subtitle === undefined ? {} : { description: item.subtitle }),
            ...(item.badge === undefined ? {} : { hint: item.badge }),
            icon: toTriggerIcon(item.icon ?? item.kind),
            value: uri,
          }
        })
      },
      onPick(pick) {
        const uri = pick.candidate.value
        if (uri === undefined) return undefined
        const parsed = parseEntityUri(uri)
        if (parsed === undefined) return undefined
        return {
          text: `${formatEntityMarkdownLink({
            kind: parsed.kind,
            id: parsed.id,
            spaceId: parsed.spaceId,
            anchor: parsed.anchor,
            label: pick.candidate.name,
          })} `,
        }
      },
    })

    scope.effect(function* () {
      yield scope.inputTriggers.registerSource(makeSource('[[', t('triggerWikilink'), 1, () => true))
      // The `@` menu already lists Sessions through the reference source, whose picks attach the conversation.
      yield scope.inputTriggers.registerSource(makeSource('@', t('triggerEntities'), 25, kind => kind !== 'session'))
    }, 'entity-surface: triggers')
  })

  ctx.inject(['uiConversation'], (scope) => {
    scope.effect(() => scope.uiConversation.userText.register({
      id: 'entity-ref',
      order: 15,
      match(text, from) {
        const hit = scanEntityRefs(text, { includeShorthand: false }).find(m => m.start >= from)
        if (hit === undefined) return undefined
        return {
          id: 'entity-ref',
          start: hit.start,
          end: hit.end,
          data: {
            kind: hit.ref.kind,
            id: hit.ref.id,
            ...(hit.ref.spaceId === undefined ? {} : { spaceId: hit.ref.spaceId }),
            ...(hit.ref.anchor === undefined ? {} : { anchor: hit.ref.anchor }),
            ...(hit.ref.label === undefined ? {} : { label: hit.ref.label }),
          },
        }
      },
    }), 'entity-surface: user-text-rule')
    scope.slots.inject('conversation.user.text.node', function* () {
      yield scope.slots.register({
        name: 'conversation.user.text.node',
        key: 'entity-ref',
        priority: 100,
      }, EntityUserTextNode)
    })
  })
}
