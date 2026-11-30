/** Browser entry of the Docs page: registers the main panel, its top-bar actions and path, and the page opener the Space tree uses. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type { MainPanelId } from '@moonweaveai/dsh-client-ui-layout/client'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-client-ui-space/client'
import type { Crumb } from '@moonweaveai/dsh-client-ui-layout/client'
import { createDerivedStore } from '@moonweaveai/dsh-client-store'
import type { Source } from '@moonweaveai/dsh-experimental-client-workspace-store/client'
import { DocsController } from './controller.ts'
import { Docs } from './Docs.tsx'
import { en, NS, zh, type DocsKey } from './locales.ts'
import { memberPage } from './member-page.ts'
import { DOCS_PANEL, DocsTopbar } from './Topbar.tsx'
import { flatten, buildTree } from './tree.ts'
import type { Person } from './types.ts'

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Docs page copy. */
    docs: DocsKey
  }
}

/**
 * Convert a Space member into the page's person.
 * @param member - member of the Space directory.
 * @returns the person the page names in shares and comments.
 */
const personOfMember = (member: ReturnType<Context['uiSpaceMembers']['getSnapshot']>['members'][number]): Person =>
  ({ id: member.principalId, name: member.name, kind: member.human ? 'human' : 'agent', self: member.self })

/** Browser services required before the Docs panel is mounted. */
export const inject = ['slots', 'locale', 'layout', 'breadcrumbs', 'workspaceStore', 'uiSpaceMemberAccess', 'uiSpaceMembers']

/**
 * Register the Docs panel, its top-bar actions, its path, and the opener of the Space tree.
 * @param ctx - browser context with the declared services.
 */
export function apply(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'client-ui-docs: dictionaries')
  const t = ctx.locale.bind(NS)
  const members = ctx.uiSpaceMembers
  let directory = members.getSnapshot()
  let people: readonly Person[] = directory.members.map(personOfMember)
  const peopleSource: Source<readonly Person[]> = {
    getSnapshot: () => {
      const next = members.getSnapshot()
      if (next !== directory) {
        directory = next
        people = next.members.map(personOfMember)
      }
      return people
    },
    subscribe: listener => members.subscribe(listener),
  }
  const commands = new DocsController(ctx.workspaceStore, peopleSource)
  ctx.effect(() => () => { commands.dispose() }, 'client-ui-docs: controller')
  ctx.effect(() => { commands.start(); return () => undefined }, 'client-ui-docs: load docs and comments')
  const lang = (): string => ctx.locale.getLocale().active
  const injected = () => ({ hooks: { model: commands.source }, commands, lang, now: () => Date.now() })
  const Authorized = memberPage(ctx.uiSpaceMemberAccess, Docs, () => t('error.unauthenticated'))
  const panel = DOCS_PANEL as MainPanelId
  ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: panel, locale: NS, inject: injected }, Authorized))
  ctx.slots.inject('shell.topbar', () => ctx.slots.register({
    name: 'shell.topbar', id: 'docs.actions', locale: NS, order: -10,
    inject: () => ({ commands, hooks: { model: commands.source, panel: ctx.layout.panelInfo } }),
  }, DocsTopbar))
  ctx.effect(() => {
    const path = createDerivedStore<readonly Crumb[]>(() => {
      const model = commands.source.getSnapshot()
      const rows = flatten(buildTree(model.docs))
      const row = rows.find(item => item.node.doc.id === model.ui.docId)
      if (row === undefined) return []
      return [{ id: 'docs:space', label: t('crumb.space') }, ...[...row.parents, row.node].map(node => ({ id: `docs:${node.doc.id}`, label: node.doc.title, select: () => { commands.select(node.doc.id) } }))]
    }, crumbs => JSON.stringify(crumbs.map(crumb => [crumb.id, crumb.label])), [
      listener => commands.source.subscribe(listener), listener => ctx.locale.subscribe(listener),
    ])
    const unregister = ctx.breadcrumbs.register(panel, path.source)
    return () => { unregister(); path.dispose() }
  }, 'client-ui-docs: breadcrumbs')
  ctx.effect(() => {
    let shown: string | null = null
    return commands.source.subscribe(() => {
      const { docId } = commands.source.getSnapshot().ui
      if (docId === null || docId === shown) return
      shown = docId
      ctx.get('uiSpaceShowPage')?.(docId)
    })
  }, 'client-ui-docs: sidebar highlight')
  ctx.effect(() => ctx.provide('uiSpaceDocsOpener', (pageId: string) => {
    if (!commands.opens(pageId)) return false
    commands.select(pageId)
    ctx.layout.selectPanel(panel)
    return true
  }), 'client-ui-docs: page opener')
}
