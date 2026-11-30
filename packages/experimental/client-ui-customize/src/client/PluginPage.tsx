/** Plugin detail page: header with enable and uninstall, an Overview tab, and the agents that hold a grant. */
import { useState, type ReactNode } from 'react'
import { IconChevronLeftOutlineRegular, IconDownloadOutlineRegular, IconLinkOutlineRegular, IconPluginPinwheelOutlineRegular, lab } from '@moonweaveai/dsh-client-ui-primitives'
import type { CustomizeModel } from './controller.ts'
import type { CustomizeT } from './locales.ts'
import type { PluginEntity } from './types.ts'
import css from './Customize.module.css'

const { Avatar, Badge, Button, EmptyState, I, PageFrame, Switch, Tabs } = lab

/** Props of {@link PluginPage}. */
export interface PluginPageProps {
  readonly t: CustomizeT
  readonly model: CustomizeModel
  /** The plugin or connector, absent when it no longer exists. */
  readonly item: PluginEntity | undefined
  /** Label of the list the page was opened from, shown on the back button. */
  readonly backLabel: string
  readonly onBack: () => void
  readonly onEnable: (id: string, on: boolean) => void
  readonly onInstall: (id: string) => void
  readonly onRemove: (item: PluginEntity) => void
}

/**
 * Detail page of one plugin or connector.
 * @param props - the entity, the model for agent names, and the handlers.
 * @returns the page.
 */
export function PluginPage({ t, model, item, backLabel, onBack, onEnable, onInstall, onRemove }: PluginPageProps): ReactNode {
  const [tab, setTab] = useState<'overview' | 'agents'>('overview')
  const back = <Button v="ghost" size="sm" icon={IconChevronLeftOutlineRegular} onClick={onBack}>{backLabel}</Button>
  if (item === undefined) {
    return <div className={css.main}><PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>{back}<EmptyState icon={IconPluginPinwheelOutlineRegular} title={t('pluginNotFound')} desc={t('itMayHaveBeenRemoved')} /></PageFrame></div>
  }
  const connector = item.kind === 'connector'
  const core = item.tier === 'core'
  const names = (item.agents ?? []).map(id => ({ id, name: model.agents.find(agent => agent.id === id)?.name ?? id }))
  return (
    <div className={css.main} role="region" aria-label={item.name}>
      <PageFrame width="wide" className={css.in} style={{ boxSizing: 'border-box' }}>
        {back}
        <div className={css.dh}>
          <span className={css.glyph} data-size="lg"><I icon={connector ? IconLinkOutlineRegular : IconPluginPinwheelOutlineRegular} size={20} /></span>
          <div className={css.grow}>
            <h1 className={css.dTitle}>{item.name}</h1>
            <div className={css.badges}>
              <Badge v="outline">{connector ? t('connector') : t('plugin')}</Badge>
              {core && <Badge>{t('builtIn')}</Badge>}
              {item.tier === 'workspace' && <Badge v="outline">{t('space')}</Badge>}
              {item.version !== undefined && <span className={`${css.tnum} ${css.caption}`}>{item.version}</span>}
            </div>
          </div>
          <div className={css.dact}>
            {item.installed ? (
              <>
                {core ? <span className={css.always}>{t('alwaysOn')}</span> : <span className={css.dswitch}><Switch label={t('enabled')} checked={item.on} onChange={(on) => { onEnable(item.id, on) }} />{item.on ? t('enabled') : t('disabled')}</span>}
                {!core && <Button v="danger" onClick={() => { onRemove(item) }}>{connector ? t('removeAction') : t('uninstall')}</Button>}
              </>
            ) : <Button v="primary" icon={IconDownloadOutlineRegular} onClick={() => { onInstall(item.id) }}>{connector ? t('connect') : t('install')}</Button>}
          </div>
        </div>
        <Tabs value={tab} onChange={(id) => { setTab(id as 'overview' | 'agents') }} items={[{ id: 'overview', label: t('overview') }, { id: 'agents', label: t('agents'), count: names.length }]} />
        <div className={css.dgrid}>
          <div className={css.dmain}>
            {tab === 'overview' ? <p className={css.dlong}>{item.desc}</p> : names.length === 0 ? <p className={css.dlong}>{t('noAgentUsesItYet')}</p> : (
              <div className={css.list}>{names.map(agent => <div key={agent.id} className={css.drow}><Avatar kind="agent" name={agent.name} size={24} /><span>{agent.name}</span></div>)}</div>
            )}
          </div>
          <aside className={css.dside} aria-label={t('details')}>
            <div className={css.props}>
              <div className={css.k}>{t('status')}</div><div className={css.v}>{core ? t('alwaysOn') : item.installed && item.on ? (connector ? t('connected') : t('enabled')) : (connector ? t('notConnected') : t('disabled'))}</div>
              {item.version !== undefined && <><div className={css.k}>{t('version')}</div><div className={`${css.v} ${css.tnum}`}>{item.version}</div></>}
              <div className={css.k}>{t('source')}</div><div className={css.v}>{item.tier === 'workspace' ? t('space') : core ? t('builtIn') : t('official')}</div>
            </div>
          </aside>
        </div>
      </PageFrame>
    </div>
  )
}
