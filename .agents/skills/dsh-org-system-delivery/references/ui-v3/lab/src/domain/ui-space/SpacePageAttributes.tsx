/** SpacePageAttributes: share / audience sheet (private, Space, link) with the link field and a short access summary. */
import { useState } from 'react'
import { Button, IconCopy, IconGlobe, IconLock, IconUsers, Notice, RadioGroup, Sheet, TextInput, toast } from '../../ds/index.ts'
import { actions, useCurrentSpace, type Page } from '../../store/index.ts'
import { useLoc, useT } from '../../i18n/index.ts'
import { copyText, reportError } from '../../screens/space/model.ts'
import css from './panels.module.css'

export function SpacePageShare({ page, open, onClose, readOnly = false }: { page: Page; open: boolean; onClose: () => void; readOnly?: boolean }) {
  const t = useT()
  const loc = useLoc()
  const space = useCurrentSpace()
  const [busy, setBusy] = useState(false)
  const link = actions.spaceExt.pageLink(page.id)
  const set = async (audience: Page['audience']): Promise<void> => {
    setBusy(true)
    try { await actions.space.updatePage(page.id, { audience }); toast({ title: t('space.share.updated'), tone: 'success' }) } catch (e) { reportError(e, () => { void set(audience) }) } finally { setBusy(false) }
  }
  const copy = async (): Promise<void> => { const ok = await copyText(link); toast({ title: ok ? t('space.invite.copied') : t('space.invite.copyFailed'), tone: ok ? 'success' : 'warn' }) }
  return (
    <Sheet open={open} onClose={onClose} title={t('space.share.title')} subtitle={loc(page.title) || t('space.page.untitled')}
      footer={<Button variant="primary" onClick={onClose}>{t('common.done')}</Button>}>
      {readOnly && <Notice tone="info">{t('space.page.readOnlyBody')}</Notice>}
      <RadioGroup name="audience" label={t('space.share.title')} value={page.audience} onChange={(v) => { if (!busy && !readOnly) void set(v as Page['audience']) }} appearance="card"
        options={[
          { value: 'private', label: t('space.share.private'), description: t('space.share.privateDesc'), icon: <IconLock size={16} />, disabled: readOnly },
          { value: 'space', label: t('space.share.space', { name: space ? loc(space.name) : '' }), description: t('space.share.spaceDesc'), icon: <IconUsers size={16} />, disabled: readOnly },
          { value: 'link', label: t('space.share.link'), description: t('space.share.linkDesc'), icon: <IconGlobe size={16} />, disabled: readOnly },
        ]} />
      {page.audience === 'link' && (
        <div className={css.linkBox}>
          <TextInput readOnly value={link} aria-label={t('space.share.linkLabel')} onFocus={(e) => { e.currentTarget.select() }} trailing={<Button size="sm" variant="ghost" icon={<IconCopy size={14} />} onClick={() => { void copy() }}>{t('space.invite.copy')}</Button>} />
          <p className={css.muted}>{t('space.share.linkNote')}</p>
        </div>
      )}
    </Sheet>
  )
}
