/** Register the organization template affordance through the generated Host Remote. */
import type { Context } from '@moonweaveai/cordis'
import type {} from '@moonweaveai/dsh-client-locale/client'
import type {} from '@moonweaveai/dsh-client-ui-layout/client'
import { PANEL_ID as WORKFORCE_PANEL_ID } from '../workforce/mount.ts'
import type {} from '@moonweaveai/dsh-client-ui-renderer/client'
import type {} from '@moonweaveai/dsh-experimental-client-ui-org/remote'
import { TeamTemplates } from './TeamTemplates.tsx'
import { en, NS, zh, type TemplateKey } from './locales.ts'

/** Source selection supplied by an organization page to the template affordance. */
export interface TemplateOwner {
  readonly initialResidentId?: string | undefined
  readonly circleId?: string | undefined
}

declare module '@moonweaveai/dsh-client-ui-slots' {
  interface LocaleNamespaceMap {
    /** Portable team template labels and messages. */
    'org-team-templates': TemplateKey
  }
  interface SlotMap {
    /** Team template affordance shown in organization pages. */
    'org.templates': {
      kind: 'single'
      scope: 'root'
      owner: TemplateOwner
    }
    /** Team template affordance shown in the Members & Agents directory. */
    'org.templates.directory': {
      kind: 'single'
      scope: 'root'
      owner: TemplateOwner
    }
  }
}

/**
 * Mount templates when the authenticated Host namespace is present.
 * @param ctx - browser context owning locale and organization slots.
 */
export function registerTemplates(ctx: Context): void {
  ctx.effect(() => ctx.locale.register(NS, { en, zh }), 'org-team-templates: dictionaries')
  ctx.inject(['remote.orgTeamTemplates'], (scope) => {
    for (const name of ['org.templates', 'org.templates.directory'] as const) {
      scope.slots.inject(name, () => scope.slots.register({
        name,
        locale: NS,
        inject: () => {
          const layout = scope.get('layout')
          return {
            port: scope.remote.orgTeamTemplates,
            openWorkforce: layout === undefined ? undefined : () => { layout.selectPanel(WORKFORCE_PANEL_ID) },
          }
        },
      }, TeamTemplates))
    }
  })
}
