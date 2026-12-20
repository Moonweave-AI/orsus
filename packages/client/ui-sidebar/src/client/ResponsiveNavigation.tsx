/** Web navigation header and phone tabs, driven by the sidebar registrations. */
import { IconFlatListOutlineRegular } from '@moonweaveai/orsus-client-ui-primitives'
import type { SidebarRootComponentProps } from './contract/slots.ts'
import css from './SidebarRoot.module.css'

const TAB_IDS = ['home', 'comms-inbox', 'work-projects', 'comms-messages']

type NavigationSeat = NonNullable<SidebarRootComponentProps['responsiveNavigation']>
type Props = Pick<NavigationSeat, 'mobile' | 'open' | 'openDrawer'>
  & Pick<SidebarRootComponentProps, 'usePanelInfo' | 'usePanels' | 'selectPanel' | 'renderSlot' | 't'>

/**
 * Render the installed personal navigation on phones, or the drawer entry on tablets.
 * @param props - Responsive layout state, panel registrations and navigation callbacks.
 * @returns The visible narrow-screen navigation.
 */
export function ResponsiveNavigation({ mobile, open, openDrawer, usePanelInfo, usePanels, selectPanel, renderSlot, t }: Props) {
  const panels = usePanels(value => value)
  const activeId = usePanelInfo(info => info.activePanelId)
  return (
    <nav className={mobile ? css.tabBar : css.tabletBar} aria-label={t('panels.label')}
      data-window-drag={!mobile || undefined}>
      {mobile && TAB_IDS.map((id) => {
        const panel = panels.find(candidate => candidate.id === id)
        if (panel === undefined) return null
        const active = panel.id === activeId
        const tabLabel = panel.id === 'work-projects' ? t('tab.workProjects') : panel.label
        return (
          <button key={panel.id} type="button" className={css.tab} aria-label={panel.label} aria-current={active ? 'page' : undefined}
            onClick={() => { selectPanel(panel.id) }}>
            {renderSlot('sidebar.panellist', { size: 20, active }, { only: panel.id })}
            <span>{tabLabel}</span>
          </button>
        )
      })}
      <button type="button" className={mobile ? css.tab : css.drawerTrigger} aria-expanded={open}
        aria-label={t('drawer.open')} onClick={openDrawer}>
        <IconFlatListOutlineRegular size={mobile ? 20 : 18} />
        {mobile && <span>{t('drawer.more')}</span>}
      </button>
      {!mobile && <span>{t('brand.localBuild')}</span>}
    </nav>
  )
}
