/** The "CLI agents" settings page: state, sign-in, model, permission mode, on/off and the member's own commands. */
import { useState } from 'react'
import type { ObservableSnapshot } from '@moonweaveai/orsus-client-store'
import { ErrorBar, Button, Input, SegmentedControl, Switch } from '@moonweaveai/orsus-client-ui-primitives'
import type { InjectFace, PropsLocale, PropsRuntime, TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type {} from '@moonweaveai/orsus-client-ui-settings/client'
import type { HarnessDescriptor, HarnessPermissionMode } from '@moonweaveai/orsus-subagent/harness-types'
import type { NS } from '../locales.ts'
import type { WorkerActions, WorkersState } from './store.ts'
import { agentProblem, ownRulesNote } from './mentions.ts'
import { CliLogo } from './CliLogo.tsx'
import { ModelChoice } from './ModelChoice.tsx'
import { commandWords } from './command-words.ts'
import css from './workers.module.css'

/** Injected into the settings page. */
export type AgentsSectionInjected = { readonly hooks: { readonly workers: ObservableSnapshot<WorkersState> } }
  & Pick<WorkerActions, 'check' | 'update' | 'add' | 'remove' | 'dismissError'> & {
    /** Open a terminal with the command typed; undefined when no conversation can hold one. */
    readonly signIn: (command: string) => boolean
  }

const MODES: readonly HarnessPermissionMode[] = ['ask', 'auto', 'full']

function AgentRow({ agent, update, remove, onSignIn, t }: {
  readonly agent: HarnessDescriptor
  readonly onSignIn: (command: string) => void
  readonly t: TranslateNS<typeof NS>
} & Pick<WorkerActions, 'update' | 'remove'>) {
  const problem = agentProblem(agent)
  const status = t(`worker.agent.${problem ?? 'ready'}`)
  const note = ownRulesNote(agent)
  return (
    <div className={css.agentRow} data-agent={agent.id}>
      <CliLogo id={agent.id} />
      <div>
        <div className={css.agentName}>{agent.displayName}</div>
        <div className={css.agentMeta}>{[status, agent.version].filter(Boolean).join(' · ')}</div>
        {problem === 'needsUpdate' && agent.updateCommand !== undefined && (
          <div className={css.agentMeta}><code>{agent.updateCommand}</code></div>
        )}
        {note !== undefined && <div className={css.agentMeta}>{t(note)}</div>}
      </div>
      <div className={css.agentControls}>
        {problem === 'unauthenticated' && agent.signInCommand !== undefined && (
          <Button size="sm" variant="secondary" onClick={() => { onSignIn(agent.signInCommand ?? '') }}>{t('worker.signIn')}</Button>
        )}
        {problem === 'needsUpdate' && agent.updateCommand !== undefined && (
          <Button size="sm" variant="secondary" onClick={() => { onSignIn(agent.updateCommand ?? '') }}>{t('worker.update')}</Button>
        )}
        {agent.custom && <Button size="sm" variant="ghost" onClick={() => { void remove(agent.id) }}>{t('worker.remove')}</Button>}
        <Switch checked={agent.enabled} label={t('worker.enabled', { name: agent.displayName })}
          onChange={(enabled: boolean) => { void update(agent.id, { enabled }) }} />
      </div>
      {agent.enabled && (
        <div className={css.agentDetail}>
          {agent.takesModel === true && (
            <span className={css.field}>{t('worker.model')}
              <ModelChoice value={agent.model} models={agent.models} label={t('worker.model')} defaultLabel={t('worker.model.default')}
                onChange={(model) => { void update(agent.id, { model }) }} />
            </span>
          )}
          <span className={css.field}>{t('worker.read')}
            <Switch checked={agent.readConversation === true} label={t('worker.read.default', { name: agent.displayName })}
              onChange={(readConversation: boolean) => { void update(agent.id, { readConversation }) }} />
          </span>
          {agent.canOnlyRead === true && (
            <SegmentedControl<'ask' | 'full'> id={`cli-access-${agent.id}`} label={t('worker.access')}
              value={agent.permissionMode === 'full' ? 'full' : 'ask'}
              options={[{ value: 'ask', label: t('worker.access.read') }, { value: 'full', label: t('worker.access.write') }]}
              onChange={(permissionMode) => { void update(agent.id, { permissionMode }) }} />
          )}
          {/* A CLI that cannot ask Orsus runs under its own rules; the choice would do nothing. */}
          {agent.capabilities.approvalForwarding && (
            <SegmentedControl<HarnessPermissionMode> id={`cli-permission-${agent.id}`} label={t('worker.permission')}
              value={agent.permissionMode ?? 'ask'}
              options={MODES.map(mode => ({ value: mode, label: t(`worker.permission.${mode}`) }))}
              onChange={(permissionMode) => { void update(agent.id, { permissionMode }) }} />
          )}
          {agent.docsUrl !== undefined && <a href={agent.docsUrl} target="_blank" rel="noreferrer">{t('worker.docs')}</a>}
        </div>
      )}
    </div>
  )
}

/** The settings page. */
export function AgentsSection({
  close, useWorkers, check, update, add, remove, dismissError, signIn, t,
}: PropsRuntime<'settings.section'> & InjectFace<AgentsSectionInjected> & PropsLocale<typeof NS>) {
  const agents = useWorkers(state => state.agents).filter(agent => agent.id !== 'orsus')
  const checking = useWorkers(state => state.checking)
  const error = useWorkers(state => state.error)
  const [adding, setAdding] = useState(false)
  const [name, setName] = useState('')
  const [command, setCommand] = useState('')
  const [manual, setManual] = useState<string>()
  const present = agents.filter(agent => agent.installed || agent.custom)
  const absent = agents.filter(agent => !agent.installed && !agent.custom)
  const onSignIn = (value: string): void => {
    if (signIn(value)) close()
    else setManual(value)
  }
  const submit = async (): Promise<void> => {
    const [binary, ...args] = commandWords(command)
    const id = name.trim().toLowerCase().replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '')
      || `agent-${String(agents.length)}`
    if (binary === undefined || binary === '') return
    if (await add({ id, displayName: name.trim() || binary, command: binary, args, protocol: 'cli' })) {
      setAdding(false)
      setName('')
      setCommand('')
    }
  }
  return (
    <section className={css.agents}>
      <header className={css.pageHead}>
        <Button size="sm" variant="secondary" loading={checking} onClick={() => { void check(true) }}>{t('worker.check')}</Button>
      </header>
      {error !== undefined && (
        <ErrorBar onDismiss={dismissError}>{error === 'worker.actionFailed' ? t('worker.actionFailed') : error}</ErrorBar>
      )}
      {manual !== undefined && <div className={css.agentDetail}>{t('worker.signIn.manual')} <code>{manual}</code></div>}
      {present.map(agent => <AgentRow key={agent.id} agent={agent} update={update} remove={remove} onSignIn={onSignIn} t={t} />)}
      {absent.length > 0 && (
        <details className={css.absent} open={present.length === 0}>
          <summary>{t('worker.notInstalled', { count: String(absent.length) })}</summary>
          {absent.map(agent => (
            <div key={agent.id} className={css.agentRow} data-agent={agent.id}>
              <CliLogo id={agent.id} />
              <div>
                <div className={css.agentName}>{agent.displayName}</div>
                {agentProblem(agent) === 'wslOnly' && <div className={css.agentMeta}>{t('worker.agent.wslOnly')}</div>}
              </div>
              <div className={css.agentControls}>
                {agent.docsUrl !== undefined && <a href={agent.docsUrl} target="_blank" rel="noreferrer">{t('worker.docs')}</a>}
              </div>
            </div>
          ))}
        </details>
      )}
      {adding
        ? (
          <form className={css.addForm} onSubmit={(event) => { event.preventDefault(); void submit() }}>
            <Input value={name} placeholder={t('worker.add.name')} aria-label={t('worker.add.name')} autoFocus
              onChange={(event) => { setName(event.currentTarget.value) }} />
            <Input value={command} placeholder={t('worker.add.command')} aria-label={t('worker.add.command')}
              onChange={(event) => { setCommand(event.currentTarget.value) }} />
            <Button size="sm" variant="primary" type="submit" disabled={command.trim() === ''}>{t('worker.add.save')}</Button>
            <Button size="sm" variant="ghost" onClick={() => { setAdding(false) }}>{t('worker.add.cancel')}</Button>
          </form>
        )
        : (
          <div className={css.addForm}>
            <Button size="sm" variant="ghost" onClick={() => { setAdding(true) }}>{t('worker.add')}</Button>
          </div>
        )}
    </section>
  )
}
