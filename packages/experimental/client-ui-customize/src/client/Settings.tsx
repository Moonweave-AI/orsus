/* oxlint-disable @stylistic/max-len -- one-line handlers keep the port diffable against the design lab page */
/** Settings page: agent autonomy with active allowances, and credential references, over the workspace store. */
import { useState, type ReactNode } from 'react'
import {
  Dialog, IconCheckCircleOutlineRegular, IconPlusOutlineRegular, IconRefreshOutlineRegular, IconTrashOutlineRegular, Toast, lab,
} from '@moonweaveai/dsh-client-ui-primitives'
import type { SnapshotSelectorHook } from '@moonweaveai/dsh-client-ui-slots'
import type { Outcome } from './controller.ts'
import type { CustomizeT } from './locales.ts'
import type { SettingsController, SettingsModel } from './settings-controller.ts'
import type { CredentialEntity } from './types.ts'
import css from './Settings.module.css'

const { Avatar, Button, EmptyState, ErrorState, Field, Input, PageFrame, PageHeader, Segmented, Skeleton } = lab

/** Services the registration injects. */
export interface SettingsInjected {
  readonly commands: SettingsController
}

/** Props of the page; `useModel` is bound by the renderer from the `model` source of the `hooks` compartment. */
export interface SettingsProps extends SettingsInjected {
  readonly t: CustomizeT
  readonly useModel: SnapshotSelectorHook<SettingsModel>
}

type Section = 'agents' | 'credentials'
type Dlg = { readonly kind: 'add' } | { readonly kind: 'delete'; readonly credential: CredentialEntity }
type Notice = { readonly text: string; readonly undo?: (() => Promise<Outcome>) | undefined }

const REF = /^cred:[a-z0-9][a-z0-9-]{1,40}$/

function Group({ title, note, action, children }: { readonly title: string; readonly note?: string; readonly action?: ReactNode; readonly children: ReactNode }): ReactNode {
  return <section className={css.group}><div className={css.gh}><h3>{title}</h3>{note !== undefined && <span className={css.n}>{note}</span>}<span className={css.grow} />{action}</div>{children}</section>
}

function SRow({ lead, label, desc, children }: { readonly lead?: ReactNode; readonly label: ReactNode; readonly desc?: ReactNode; readonly children?: ReactNode }): ReactNode {
  return <div className={css.srow}>{lead}<div className={css.stxt}><div className={css.label}>{label}</div>{desc !== undefined && <div className={css.sdesc}>{desc}</div>}</div>{children !== undefined && <div className={css.ctl}>{children}</div>}</div>
}

function AgentsSection({ t, model, onAutonomy, onRevoke }: { readonly t: CustomizeT; readonly model: SettingsModel; readonly onAutonomy: (agent: string, autonomy: 'ask' | 'full' | null) => void; readonly onRevoke: (id: string) => void }): ReactNode {
  const name = (id: string): string => model.agents.find(agent => agent.id === id)?.name ?? id
  const left = (expiresAt: number | undefined): string => (expiresAt === undefined ? t('untilTheSessionEnds') : t('minLeft', { n: Math.max(1, Math.round((expiresAt - Date.now()) / 60000)) }))
  return (
    <>
      <Group title={t('perAgent')} note={t('defaultFollowsTheWorkspaceSetting')}>
        {model.agents.length === 0 && <p className={css.muted}>{t('noActiveAgents')}</p>}
        {model.agents.map(agent => (
          <SRow key={agent.id} lead={<Avatar kind="agent" name={agent.name} size={24} />} label={agent.name}>
            <Segmented variant="light" aria-label={t('autonomyFor', { name: agent.name })} value={agent.autonomy ?? 'default'} onChange={(value) => { onAutonomy(agent.id, value === 'default' ? null : value) }}
              items={[{ id: 'default', label: t('default') }, { id: 'ask', label: t('askForSensitiveActions') }, { id: 'full', label: t('fullAutonomy') }]} />
          </SRow>
        ))}
      </Group>
      <Group title={t('activeAllowances')} note={String(model.allowances.length)}>
        {model.allowances.length === 0 ? <EmptyState icon={IconCheckCircleOutlineRegular} title={t('noActiveAllowances')} desc={t('allowForThisSessionOr')} /> : model.allowances.map(grant => (
          <SRow key={grant.id} lead={<Avatar kind="agent" name={name(grant.agent)} size={24} />} label={grant.capability}
            desc={`${name(grant.agent)} · ${grant.scope === 'hour' ? t('hour') : t('thisSession')} · ${left(grant.expiresAt)}`}>
            <Button size="xs" onClick={() => { onRevoke(grant.id) }}>{t('revoke')}</Button>
          </SRow>
        ))}
      </Group>
      <p className={css.muted}>{t('nobodyCanSpendMoneyRead')}</p>
    </>
  )
}

function CredentialsSection({ t, model, onAdd, onRotate, onDelete }: { readonly t: CustomizeT; readonly model: SettingsModel; readonly onAdd: () => void; readonly onRotate: (id: string) => void; readonly onDelete: (credential: CredentialEntity) => void }): ReactNode {
  const day = (stamp: number): string => new Date(stamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return (
    <Group title={t('credentialReferences')} note={String(model.credentials.length)} action={<Button size="xs" v="ghost" icon={IconPlusOutlineRegular} onClick={onAdd}>{t('addCredential')}</Button>}>
      <div className={css.note}>{t('pluginsConnectorsAndAgentsHold')}</div>
      {model.credentials.length === 0 && <p className={css.muted}>{t('noCredentialsYetTheyAre')}</p>}
      {model.credentials.map(credential => (
        <SRow key={credential.id} label={<span className={css.refName}><span className={css.mono}>{credential.name}</span></span>}
          desc={<>{credential.provider} · {day(credential.rotatedAt)}<div>{credential.usedBy.length === 0 ? t('notUsed') : t('usedBy2', { names: credential.usedBy.map(id => model.plugins.get(id) ?? id).join(t('list.sep')) })}</div></>}>
          <Button size="xs" icon={IconRefreshOutlineRegular} onClick={() => { onRotate(credential.id) }}>{t('rotate')}</Button>
          <Button size="xs" v="ghost" icon={IconTrashOutlineRegular} aria-label={t('delete2', { name: credential.name })} onClick={() => { onDelete(credential) }} />
        </SRow>
      ))}
    </Group>
  )
}

function AddDialog({ t, model, onClose, onAdd }: { readonly t: CustomizeT; readonly model: SettingsModel; readonly onClose: () => void; readonly onAdd: (name: string, provider: string) => void }): ReactNode {
  const [name, setName] = useState('')
  const [provider, setProvider] = useState('')
  const clash = model.credentials.some(credential => credential.name.toLowerCase() === name.toLowerCase())
  const error = name === '' ? undefined : !REF.test(name) ? t('formatCredLowercaseName') : clash ? t('thisReferenceAlreadyExists') : undefined
  const ok = name !== '' && error === undefined && provider.trim() !== ''
  const add = (): void => { if (ok) onAdd(name, provider.trim()) }
  const discard = { title: t('discardUnsavedChanges'), body: t('yourEditsToThisCredential'), confirm: t('discard'), cancel: t('keepEditing') }
  return (
    <Dialog title={t('addACredential')} description={t('afterSavingOnlyTheReference')} size="sm" closeLabel={t('close')} onClose={onClose} onSubmit={add}
      dirty={name !== '' || provider !== ''} discard={discard}
      footer={<><Button v="ghost" onClick={onClose}>{t('cancel')}</Button><Button v="primary" disabled={!ok} onClick={add}>{t('add')}</Button></>}>
      <div className={css.form}>
        <Field label={t('referenceName')} {...error === undefined ? { hint: t('agentsUseThisNameTo') } : { error }}><Input value={name} onChange={(event) => { setName(event.target.value) }} placeholder="cred:github-pat" /></Field>
        <Field label={t('provider')}><Input value={provider} onChange={(event) => { setProvider(event.target.value) }} placeholder="GitHub" /></Field>
      </div>
    </Dialog>
  )
}

/**
 * Settings page.
 * @param props - copy, the model hook, and the commands.
 * @returns the page.
 */
export function Settings({ t, useModel, commands }: SettingsProps): ReactNode {
  const model = useModel(state => state)
  const [section, setSection] = useState<Section>('agents')
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const [notice, setNotice] = useState<Notice | null>(null)
  const report = (outcome: Outcome, done: string): void => {
    if (outcome.ok) setNotice({ text: done, undo: outcome.undo })
    else setNotice({ text: t(outcome.key) })
  }
  const run = (work: Promise<Outcome>, done: string): void => { void work.then((outcome) => { report(outcome, done) }) }
  let body: ReactNode
  if (model.status === 'error') body = <ErrorState title={t('couldNotLoadSettings')} desc={t('theConnectionToTheWorkspace')} retryLabel={t('retry')} onRetry={() => { commands.reload() }} />
  else if (model.status === 'loading') body = <div className={css.skeleton} aria-busy="true" aria-label={t('loading')}>{[0, 1, 2].map(row => <Skeleton key={row} h={44} r={8} />)}</div>
  else if (section === 'agents') body = <AgentsSection t={t} model={model} onAutonomy={(agent, autonomy) => { run(commands.setAutonomy(agent, autonomy), t('updated')) }} onRevoke={(id) => { run(commands.revokeAllowance(id), t('revoked')) }} />
  else body = <CredentialsSection t={t} model={model} onAdd={() => { setDialog({ kind: 'add' }) }} onRotate={(id) => { run(commands.rotateCredential(id), t('rotated')) }} onDelete={(credential) => { setDialog({ kind: 'delete', credential }) }} />
  const sections = [{ id: 'agents' as const, label: t('agents') }, { id: 'credentials' as const, label: t('credentials') }]
  return (
    <PageFrame width="wide" style={{ boxSizing: 'border-box' }}>
      <PageHeader title={t('settings')} desc={t('agentAutonomyAllowancesAndCredential')} />
      {!model.online && <div className={css.banner} role="status">{t('youAreOfflineChangesSync')}</div>}
      <div className={css.layout}>
        <nav className={css.nav} aria-label={t('settingsSections')}>
          {sections.map(item => <button key={item.id} type="button" className={css.navItem} aria-current={section === item.id ? 'page' : undefined} onClick={() => { setSection(item.id) }}>{item.label}</button>)}
        </nav>
        <div className={css.content}>{body}</div>
      </div>
      {dialog?.kind === 'add' && <AddDialog t={t} model={model} onClose={() => { setDialog(null) }} onAdd={(name, provider) => { setDialog(null); run(commands.addCredential(name, provider), t('credentialAdded')) }} />}
      {dialog?.kind === 'delete' && (
        <Dialog title={t('delete3', { name: dialog.credential.name })} size="sm" closeLabel={t('close')} onClose={() => { setDialog(null) }}
          footer={<><Button v="ghost" onClick={() => { setDialog(null) }}>{t('cancel')}</Button><Button v="danger" onClick={() => { const { credential } = dialog; setDialog(null); run(commands.deleteCredential(credential.id, credential.usedBy.length > 0), t('credentialDeleted')) }}>{t('delete')}</Button></>}>
          <ul className={css.cons}>{dialog.credential.usedBy.length > 0 && <li data-v="danger">{t('loseAccessAtOnceAnd', { names: dialog.credential.usedBy.map(id => model.plugins.get(id) ?? id).join(t('list.sep')) })}</li>}<li>{t('theReferenceIsRemovedThe')}</li></ul>
        </Dialog>
      )}
      {notice !== null && <Toast text={notice.text} tone="success" {...notice.undo === undefined ? {} : { actions: [{ label: t('undo'), onClick: () => { void notice.undo?.().then((outcome) => { report(outcome, t('undone')) }) } }] }} onDone={() => { setNotice(null) }} />}
    </PageFrame>
  )
}
