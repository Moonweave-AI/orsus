/** Shared helpers for the Space screens: permissions, error reporting, accent and icon presets, page tree helpers. */
import { useMemo } from 'react'
import { toast } from '../../ds/index.ts'
import { t } from '../../i18n/index.ts'
import { navigate } from '../../app/router.ts'
import { actions, isRemoteError, useStore, type Accent, type Member, type Page, type Space } from '../../store/index.ts'
import { getSp, type Database } from '../../store/domains/space.ts'

export const ACCENTS: Accent[] = ['indigo', 'violet', 'teal', 'green', 'amber', 'rose']
export const ICON_PRESETS = ['🌙', '🪐', '🧭', '🧶', '🔭', '🌱', '⚙️', '📚', '🚀', '🎨']
export const ROUTES_SPACE = { home: '/space', all: '/space/all', settings: '/space/settings', members: '/space/members', pages: '/space/pages', trash: '/space/trash', databases: '/space/databases', join: '/space/join', page: (id: string) => `/space/page/${id}`, db: (id: string) => `/space/db/${id}` } as const

/** Toast for a failed write; the retry action is hidden for forbidden errors. */
export function reportError(e: unknown, retry?: () => void): void {
  const kind = isRemoteError(e) ? e.kind : 'error'
  const msg = isRemoteError(e) && kind === 'error' && e.message && e.message !== 'The Host returned an error' ? e.message : ''
  const body = kind === 'offline' ? t('space.err.offline') : kind === 'forbidden' ? t('space.err.forbidden') : kind === 'missing' ? t('common.missingMethod') : kind === 'conflict' ? t('common.conflictBody') : msg || t('space.err.generic')
  toast({ title: t('space.err.title'), body, tone: kind === 'offline' || kind === 'forbidden' ? 'warn' : 'danger', ...(retry && kind !== 'forbidden' ? { action: { label: t('common.retry'), onClick: retry } } : {}) })
}
/** Message of a failed write for inline form errors. */
export function errorText(e: unknown): string {
  if (isRemoteError(e)) {
    if (e.kind === 'offline') return t('space.err.offline')
    if (e.kind === 'forbidden') return t('space.err.forbidden')
    if (e.kind === 'missing') return t('common.missingMethod')
    if (e.kind === 'error' && e.message !== 'The Host returned an error') return e.message
  }
  return t('space.err.generic')
}

/** The signed-in person's member row in the current Space: by member id (demo Space) or account email (Spaces created here). */
export function useMe(): Member | undefined {
  return useStore((s) => s.c.members.find((m) => m.spaceId === s.currentSpaceId && !m.deletedAt && (m.id === s.meId || (s.account !== null && m.email === s.account.email))))
}
/** Owners and admins manage members and settings. */
export function useCanManage(): boolean { const me = useMe(); return me?.role === 'owner' || me?.role === 'admin' }

export function useSpaces(): { live: Space[]; archived: Space[]; deleted: Space[] } {
  const all = useStore((s) => s.c.spaces)
  return useMemo(() => ({ live: all.filter((x) => !x.deletedAt && !x.archivedAt), archived: all.filter((x) => !x.deletedAt && x.archivedAt), deleted: all.filter((x) => x.deletedAt) }), [all])
}
export function useSpacePages(): { live: Page[]; trashed: Page[] } {
  const all = useStore((s) => s.c.pages)
  const sid = useStore((s) => s.currentSpaceId)
  return useMemo(() => {
    const here = all.filter((p) => p.spaceId === sid)
    return { live: here.filter((p) => !p.deletedAt).sort((a, b) => b.updatedAt - a.updatedAt), trashed: here.filter((p) => p.deletedAt).sort((a, b) => (b.deletedAt ?? 0) - (a.deletedAt ?? 0)) }
  }, [all, sid])
}
export function useDatabases(): Database[] {
  const sp = useStore((s) => s.sp)
  const sid = useStore((s) => s.currentSpaceId)
  return useMemo(() => getSp(sp).databases.filter((d) => d.spaceId === sid), [sp, sid])
}
export function useDatabase(id: string | undefined): Database | undefined { return useDatabases().find((d) => d.id === id) }

/** First line of a page for list subtitles. */
export function pageSnippet(p: Page, tx: (x: Page['title']) => string): string {
  const b = p.blocks.find((x) => (x.type === 'p' || x.type === 'ul' || x.type === 'ol' || x.type === 'quote' || x.type === 'callout') && tx(x.text).trim())
  return b ? tx(b.text) : ''
}

/** Create an untitled page (optionally from a template) and open it in the editor. */
export async function createPageAndOpen(template: 'blank' | 'meeting' | 'plan' = 'blank'): Promise<void> {
  try {
    const p = await actions.spaceExt.createPage({ title: t('space.page.untitled'), template })
    navigate(ROUTES_SPACE.page(p.id) + '?new=1')
  } catch (e) { reportError(e, () => { void createPageAndOpen(template) }) }
}

/** Last invite created in this session (credentials for the "preview invitee sign-in" shortcut). In-memory only. */
export const lastInvite: { email: string; password: string } = { email: '', password: '' }
/** Copy text to the clipboard; false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try { await navigator.clipboard.writeText(text); return true } catch (e) { void e /* clipboard unavailable (insecure context or denied) */; return false }
}
