/**
 * Calendar page chrome: workspace toolbar actions (`...` More menu for ICS/Activity and primary `+ New` menu)
 * plus the 52px Calendar sub-bar (period title, `< Today >`, timezone tag, `Day | Week | Month`, Filter popover,
 * and right-rail toggle).
 */

import { useRef, useState } from 'react'
import {
  CalendarClock, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Diamond, History, ListChecks, ListFilter,
  Ellipsis, PanelRight, Plus,
} from 'lucide-react'
import { Button, IconButton, Switch, kit } from '@moonweaveai/orsus-client-ui-primitives'
import { ApprovalBanners } from '../projects/Activity.tsx'
import type { CalMode } from './slots.ts'
import { projectIcon, Who } from '../projects/parts.tsx'
import { useL, useName, useT, useWork, type Id, type Project } from '../projects/model.tsx'
import { ALL_CALENDAR_LAYERS, ProjectToolbar, type CalendarLayer } from '../projects/Workspace.tsx'
import sharedCss from '../projects/projects.module.css'
import css from './calendar.module.css'

const { Menu, Popover, Segmented, cx } = kit
const UNASSIGNED = 'none'

/** Props of {@link CalendarChrome}. */
export interface CalendarChromeProps {
  readonly useShared: boolean
  readonly emptyWorkspace: boolean
  readonly periodTitle: string
  readonly mode: CalMode
  readonly tzShort: string
  readonly railOpen: boolean
  readonly activeProjects: readonly Project[]
  readonly proj: ReadonlySet<Id>
  readonly who: ReadonlySet<Id>
  readonly layers: ReadonlySet<CalendarLayer>
  readonly onSetMode: (mode: CalMode) => void
  readonly onStepPeriod: (dir: 1 | -1) => void
  readonly onToday: () => void
  readonly onToggleRail: () => void
  readonly onToggleProj: (id: Id) => void
  readonly onToggleWho: (id: Id) => void
  readonly onFlipLayer: (layer: CalendarLayer) => void
  readonly onClearFilters: () => void
  readonly onNewTimeBlock: () => void
  readonly onNewAgentRun: () => void
  readonly onNewTask: () => void
  readonly onOpenMilestones: () => void
  readonly onOpenIcs: () => void
  readonly onOpenActivity: () => void
}

/**
 * Render the workspace toolbar controls (portaled when embedded, inline when standalone) and the Calendar sub-bar.
 * @param props - active period, mode, filter sets, and navigation/creation callbacks.
 * @returns fragment containing toolbar and Calendar header bar.
 */
export function CalendarChrome({
  useShared, emptyWorkspace, periodTitle, mode, tzShort, railOpen, activeProjects, proj, who, layers,
  onSetMode, onStepPeriod, onToday, onToggleRail, onToggleProj, onToggleWho, onFlipLayer, onClearFilters,
  onNewTimeBlock, onNewAgentRun, onNewTask, onOpenMilestones, onOpenIcs, onOpenActivity,
}: CalendarChromeProps) {
  const t = useT(); const l = useL(); const nm = useName(); const work = useWork()
  const [filterOpen, setFilterOpen] = useState(false)
  const filterRef = useRef<HTMLButtonElement>(null)

  const nOff = ALL_CALENDAR_LAYERS.filter(k => !layers.has(k)).length
  const filterCount = proj.size + who.size + nOff
  const layerL: Record<CalendarLayer, string> = {
    due: t('cal.dueTasks'), milestone: t('cal.milestones'), own: t('cal.focusAndEvents'), run: t('cal.agentRuns'),
  }

  const toolbarControls = (
    <>
      <Menu
        align="end"
        label={t('cal.more2')}
        trigger={({ ref, onClick }) => <IconButton ref={ref} icon={Ellipsis} label={t('cal.more2')} onClick={onClick} />}
        items={[
          { id: 'ics', label: t('cal.importAndExport'), icon: CalendarDays, onSelect: onOpenIcs },
          { id: 'activity', label: t('activityMenu'), icon: History, onSelect: onOpenActivity },
        ]}
      />
      {!useShared && <Button variant="ghost" size="sm" onClick={() => { work.openProjects?.() }}>{t('cal.openInProjects')}</Button>}
      <Menu
        align="end"
        width={240}
        trigger={({ ref, onClick }) => (
          <Button ref={ref} variant={emptyWorkspace ? 'secondary' : 'primary'} size="sm" disabled={work.readOnly} onClick={onClick}>
            <Plus size={14} />{t('cal.new')}<ChevronDown size={12} />
          </Button>
        )}
        items={[
          { id: 'block', label: t('cal.timeBlock'), icon: CalendarClock, onSelect: onNewTimeBlock },
          { id: 'run', label: t('cal.scheduleAnAgentRun'), icon: CalendarClock, onSelect: onNewAgentRun },
          { id: 'task', label: t('cal.task2'), icon: ListChecks, onSelect: onNewTask },
          { id: 'ms', label: t('cal.milestone'), icon: Diamond, onSelect: onOpenMilestones },
        ]}
      />
    </>
  )

  return (
    <>
      {useShared ? (
        <ProjectToolbar>{toolbarControls}</ProjectToolbar>
      ) : (
        <div className={sharedCss['pj-head']} style={{ minHeight: 48, alignItems: 'center' }}>
          <h1 className={sharedCss['pj-sr']}>{t('cal.calendar')}</h1>
          <ApprovalBanners />
          <span className={sharedCss['grow']} />
          {toolbarControls}
        </div>
      )}

      <div className={css['calBar']}>
        <h2 className={css['calTitle']} data-testid="cal-heading">{periodTitle}</h2>
        <span className={css['navGroup']}>
          <IconButton icon={ChevronLeft} label={t('cal.previous')} onClick={() => { onStepPeriod(-1) }} />
          <Button variant="secondary" size="sm" onClick={onToday}>{t('cal.today')}</Button>
          <IconButton icon={ChevronRight} label={t('cal.next')} onClick={() => { onStepPeriod(1) }} />
        </span>
        {mode !== 'month' && <span className={css['tzTag']}>{tzShort}</span>}
        <span className={css['barSpacer']} />
        <div className={css['barRight']}>
          <Segmented
            value={mode}
            onChange={onSetMode}
            items={[{ id: 'day', label: t('cal.day') }, { id: 'week', label: t('cal.week') }, { id: 'month', label: t('cal.month') }]}
          />
          <Button
            ref={filterRef}
            variant="ghost"
            size="sm"
            data-testid="cal-filter"
            aria-expanded={filterOpen}
            aria-label={t('cal.filterPeopleProjectAndLayers')}
            onClick={() => { setFilterOpen(o => !o) }}
          >
            <ListFilter size={16} />
            {filterCount > 0 && <span className={css['tnum']}>{filterCount}</span>}
          </Button>
          <Popover anchor={filterRef} open={filterOpen} onClose={() => { setFilterOpen(false) }} role="listbox" width={280} align="end" label={t('cal.filter')}>
            <div className={sharedCss['pj-fpanel']}>
              <span className={cx(sharedCss['t-caption-m'], sharedCss['c3'])}>{t('cal.project')}</span>
              {activeProjects.map(p => (
                <label key={p.id} className={sharedCss['pj-fcheck']}>
                  <input type="checkbox" checked={proj.has(p.id)} onChange={() => { onToggleProj(p.id) }} />
                  <kit.I icon={projectIcon(p.id)} size={14} />{l(p.name)}
                </label>
              ))}
              <span className={cx(sharedCss['t-caption-m'], sharedCss['c3'])} style={{ paddingTop: 6 }}>{t('cal.people')}</span>
              <label className={sharedCss['pj-fcheck']}>
                <input type="checkbox" checked={who.has(UNASSIGNED)} onChange={() => { onToggleWho(UNASSIGNED) }} />
                {t('calendarUnassigned')}
              </label>
              {work.people.filter(p => p.status === 'active' || who.has(p.id)).map(p => (
                <label key={p.id} className={sharedCss['pj-fcheck']}>
                  <input type="checkbox" checked={who.has(p.id)} onChange={() => { onToggleWho(p.id) }} />
                  <Who id={p.id} size={16} />{nm(p)}
                </label>
              ))}
              <span className={cx(sharedCss['t-caption-m'], sharedCss['c3'])} style={{ paddingTop: 6 }}>{t('cal.layers')}</span>
              {ALL_CALENDAR_LAYERS.map(k => (
                <label key={k} className={sharedCss['pj-fcheck']}>
                  <Switch checked={layers.has(k)} onChange={() => { onFlipLayer(k) }} label={layerL[k]} />{layerL[k]}
                </label>
              ))}
              {filterCount > 0 && <Button variant="ghost" size="xs" onClick={onClearFilters}>{t('cal.clear')}</Button>}
            </div>
          </Popover>
          <IconButton icon={PanelRight} label={t('cal.toggleSideColumn')} aria-pressed={railOpen} onClick={onToggleRail} />
        </div>
      </div>
    </>
  )
}
