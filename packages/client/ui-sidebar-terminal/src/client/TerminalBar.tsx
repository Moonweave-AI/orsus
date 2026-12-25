/** The row under a terminal that switches between the Session's terminal tabs. */
import { Button } from '@moonweaveai/orsus-client-ui-primitives'
import type { ReactNode } from 'react'
import type { TabId } from '@moonweaveai/orsus-client-ui-dockkit'
import type { InjectFace, PropsLocale, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import type { TerminalBodyInjected } from './face.ts'
import type {} from './locales.ts'
import css from './terminal.module.css'

/** What the row reads from the terminal body's props. */
export type TerminalBarProps = Pick<
  PropsRuntime<'sidebar.right.pane.tab'> & PropsLocale<'sidebarTerminal'> & InjectFace<TerminalBodyInjected>,
  'sessionId' | 'useOpenTabs' | 'useTerminal' | 'focusTerminal' | 't'
> & {
  readonly current: TabId
  /** The terminal glyph, supplied by the entry chunk. */
  readonly glyph?: ReactNode
}

function Chip({ tabId, current, useTerminal, focusTerminal, glyph, t }: Pick<TerminalBarProps, 'current' | 'useTerminal' | 'focusTerminal' | 'glyph' | 't'> & { readonly tabId: TabId }): ReactNode {
  // An unrenamed shell is told apart by the folder it started in.
  const title = useTerminal(tabId, (state) => {
    const info = state?.info
    if (info === undefined) return state?.title
    const folder = info.cwd.split(/[\\/]/).findLast(part => part !== '')
    return info.title === info.shell.name && folder !== undefined ? `${info.title} · ${folder}` : info.title
  }) ?? t('title')
  return (
    <Button size="xs" className={css.chip} aria-pressed={tabId === current} icon={glyph} onClick={() => { focusTerminal(tabId) }}>
      <span>{title}</span>
    </Button>
  )
}

/**
 * Render one button for each terminal tab of the Session.
 * @param props - open tabs, their terminal state and the focus command.
 * @returns the row, or nothing before the tab inventory lists a terminal.
 */
export function TerminalBar({ sessionId, useOpenTabs, ...chip }: TerminalBarProps): ReactNode {
  const tabs = useOpenTabs(all => all.filter(tab => tab.sessionId === sessionId && tab.kind === 'terminal').map(tab => tab.tabId).join('\n'))
  if (tabs === '') return null
  return (
    <div className={css.bar} role="group" aria-label={chip.t('terminals')}>
      {tabs.split('\n').map(tabId => <Chip key={tabId} tabId={tabId as TabId} {...chip} />)}
    </div>
  )
}
