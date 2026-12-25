import { memo, useCallback, useMemo, type KeyboardEvent } from 'react'
import type { Context } from '@moonweaveai/cordis'
import clsx from 'clsx'
import { Button,
  IconApiOutlineRegular, IconChevronDownOutlineRegular, IconChevronRightOutlineRegular, IconChevronUpOutlineRegular,
  IconCloseCircleFillRegular, IconInspectOutlineRegular, IconTerminalOutlineRegular,
  CommandText, TerminalBlock, TextShimmer,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import type {} from '@moonweaveai/orsus-api-remotes/client'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { ToolCallViewProps } from '../../contract/slots.ts'
import {
  isBackgroundShellCall,
  isSettledPersistentShellCall,
  isSpilledShellCall,
  localizeTerminalCardModel,
  terminalBlockLabels,
  terminalCardModel,
  terminalFailed,
  terminalExitLabel,
} from '../models/terminal-card-model.ts'
import { refusedFolder } from '../models/refused-folder.ts'
import { SandboxRefusal, type AllowFolder } from '../components/SandboxRefusal.tsx'
import { formatToolBody, toolRowModel, toolTiming, type ToolRowState } from '../models/tool-call-model.ts'
import { CONVERSATION_NS as NS } from '../../locale.ts'
import { ExitCodeBadge } from '../components/ExitCodeBadge.tsx'
import { ToolStatus } from '../components/ToolStatus.tsx'
import { useErrorAutoOpen } from '../components/useErrorAutoOpen.ts'
import css from './bash-sample.module.css'

/** What the shell row needs from the Host to act on a sandbox refusal. */
export interface BashRowInjected {
  readonly allowFolder?: AllowFolder | undefined
}

type BashRowProps = ToolCallViewProps & PropsLocale<'conversation'> & BashRowInjected

const BASH_ICON = <IconApiOutlineRegular size={14} />

/** Visually hidden status for the color-only running sweep and error tone. */
function stateStatus(state: ToolRowState, t: BashRowProps['t']): string | null {
  switch (state) {
    case 'preparing': return t('row.preparing')
    case 'running': return t('bash.running')
    case 'error': return t('bash.failed')
    case 'stopped': return t('bash.stopped')
    default: return null
  }
}

/**
 * Render expandable Bash output with an accessible lifecycle label. While the
 * call is preparing the row shows the description streamed so far and cannot expand.
 * @param props - tool call, Session sources, locale, and inspection callback.
 * @returns the Bash output row.
 */
export const BashRow = memo(function BashRow({
  toolName, block, sessionId, useSessions, useProjection, inspect, useDisclosure, allowFolder, t,
}: BashRowProps) {
  const model = useMemo(() => toolRowModel(toolName, block), [toolName, block])
  // An omitted shell workdir is the session workspace; relative values resolve
  // against it before reaching the terminal primitive.
  const cwd = useSessions(list => list.byId[sessionId]?.cwd)
  const terminalModel = useMemo(() => terminalCardModel(block, cwd), [block, cwd])
  const addedFolders = useProjection('sandboxWritableFolders')
  const terminal = useMemo(() => terminalModel === null ? null : localizeTerminalCardModel(terminalModel, t), [terminalModel, t])
  const labels = useMemo(() => terminalBlockLabels(t), [t])
  // Exit failures are result data even when the tool call itself succeeds.
  const state = model.state === 'ok' && terminalModel !== null && terminalFailed(terminalModel)
    ? 'error'
    : model.state
  const status = stateStatus(state, t)
  const { expanded, toggle: toggleDisclosure } = useDisclosure()
  const background = isBackgroundShellCall(block)
  // Failed or interrupted background launches retain raw input/output, as do
  // other execution failures, persistent results, and spill previews.
  const genericBody = terminal === null
    && (model.state === 'error' || isSettledPersistentShellCall(block) || isSpilledShellCall(block) || background)
    && (model.bodyRaw !== null || model.output !== null)
  const expandable = terminal !== null || genericBody
  // A failed command opens by itself until the reader toggles it.
  const { open: effectiveOpen, toggle: toggleExpand } = useErrorAutoOpen(expanded, toggleDisclosure, state === 'error')
  const open = effectiveOpen && expandable
  const body = useMemo(
    () => open && genericBody && model.bodyRaw !== null
      ? formatToolBody(model.variant, model.bodyRaw)
      : null,
    [genericBody, model.bodyRaw, model.variant, open],
  )
  const normalSummary = terminal?.description ?? model.summary
  const exitLabel = terminalExitLabel(terminalModel, t)
  const settlementLine = exitLabel !== null ? null : state === 'error'
    ? model.errorSummary ?? normalSummary
    : state === 'stopped' ? t('bash.stopped') : null
  const running = state === 'running' || state === 'preparing'
  const toggleFromKeyboard = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (!expandable || (event.key !== 'Enter' && event.key !== ' ')) return
    event.preventDefault()
    toggleExpand()
  }, [expandable, toggleExpand])
  // A command the sandbox refused names the tool and the command, and shows only what the refusal printed.
  const denied = terminalModel?.sandboxDenied === true && terminalModel.copy.kind === 'shell' ? terminalModel : null
  const folder = denied === null ? undefined : refusedFolder(denied.card.output ?? '', cwd)
  const leading = denied !== null
    ? <IconTerminalOutlineRegular size={16} />
    : open
      ? <IconChevronUpOutlineRegular className={css.chevron} />
      : expandable
        ? (
          <>
            <span className={css.iconIdle}>{BASH_ICON}</span>
            <IconChevronDownOutlineRegular className={clsx(css.chevron, css.chevronHover)} />
          </>
        )
        : BASH_ICON
  return (
    <div className={css.card} data-sandbox-refusal={folder === undefined ? undefined : ''}>
      <div
        className={css.root}
        data-sample="bash"
        data-variant="bash"
        data-state={state}
        data-expandable={expandable || undefined}
        role={expandable ? 'button' : undefined}
        tabIndex={expandable ? 0 : undefined}
        aria-expanded={expandable ? open : undefined}
        onClick={expandable ? toggleExpand : undefined}
        onKeyDown={expandable ? toggleFromKeyboard : undefined}
      >
        <span className={css.leading}>{leading}</span>
        {status !== null && <span className={css.visuallyHidden}>{status}</span>}
        {denied !== null && denied.copy.kind === 'shell' ? (
          <>
            <span className={css.title}>{toolName}</span>
            <span className={css.deniedCommand}>{denied.copy.command}</span>
            <span className={css.deniedStatus}><IconCloseCircleFillRegular size={14} />{exitLabel}</span>
            {open
              ? <IconChevronDownOutlineRegular size={14} className={css.deniedChevron} />
              : <IconChevronRightOutlineRegular size={14} className={css.deniedChevron} />}
          </>
        ) : <TextShimmer active={running}>
          <TextShimmer className={css.title}>{t(model.titleKey)}</TextShimmer>
          <span className={css.sep} data-shimmer-decoration aria-hidden />
          <span className={clsx(
            css.summary,
            exitLabel === null && state === 'error' && css.errorSummary,
            exitLabel === null && state === 'stopped' && css.stoppedSummary,
          )}>
            <TextShimmer>{settlementLine ?? normalSummary}</TextShimmer>
          </span>
          {exitLabel !== null && <ExitCodeBadge label={exitLabel} />}
          <ToolStatus state={state} timing={toolTiming(block)} t={t} />
        </TextShimmer>}
      </div>
      {terminalModel?.secretReadUnprotected === true && (
        <div className={css.notice} role="note">{t('terminal.secretReadUnprotected')}</div>
      )}
      {open && (
        <div className={css.bodyWrap}>
          {denied !== null
            ? folder === undefined
              ? <pre className={css.deniedOutput}>{denied.card.output}</pre>
              : <SandboxRefusal folder={folder} added={addedFolders === undefined ? [] : addedFolders} allow={allowFolder} t={t} />
            : terminal !== null
              ? (
                <TerminalBlock
                  {...terminal.card}
                  maxLines={Infinity}
                  labels={labels}
                  className={css.terminal}
                />
              )
              : (
                <div className={css.ioCard}>
                  {body !== null && (
                    <div className={css.ioSection}>
                      <span className={css.ioLabel}>{t('row.input')}</span>
                      {background
                        ? <CommandText className={css.commandInput} text={body} label={t('row.commandArguments')} />
                        : <span className={css.ioText}>{body}</span>}
                    </div>
                  )}
                  {body !== null && model.output !== null && (
                    <span className={css.ioDivider} aria-hidden />
                  )}
                  {model.output !== null && (
                    <div className={css.ioSection}>
                      <span className={css.ioLabel}>{t('row.output')}</span>
                      <span className={css.ioText} data-error={state === 'error' || undefined}>
                        {model.output}
                      </span>
                    </div>
                  )}
                </div>
              )}
          {inspect !== undefined && (
            <Button variant="secondary" size="xs" className={css.inspectButton} onClick={inspect}>
              <IconInspectOutlineRegular />
              {t('row.inspect')}
            </Button>
          )}
        </div>
      )}
    </div>
  )
})

/** Registers the standalone Bash conversation-row sample. */
export const bashToolviewSample = {
  name: 'bash-toolview-sample',
  inject: ['slots'],
  apply(ctx: Context): void {
    const injected = (sessionId: SessionId): BashRowInjected => ({
      allowFolder: async (path) => {
        const remote = ctx.get('remote.session') as Context['remote']['session'] | undefined
        const result = await remote?.allowFolder({ sessionId, path })
        if (result?.ok === true) return null
        return result?.error.code === 'session/writable-folder-refused' ? result.error.details.reason : 'failed'
      },
    })
    ctx.slots.inject('tool.call.toolview', () =>
      ctx.slots.register({ name: 'tool.call.toolview', key: 'bash', locale: NS, inject: injected }, BashRow))
  },
}
