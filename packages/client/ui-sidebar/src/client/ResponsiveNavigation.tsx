/** Web navigation header and phone tabs, driven by the sidebar registrations. */
import { IconFlatListOutlineRegular } from '@moonweaveai/dsh-client-ui-primitives'
import type { SidebarRootComponentProps } from './contract/slots.ts'
import css from './SidebarRoot.module.css'

const TAB_IDS = ['home', 'inbox', 'teams', 'space-chat']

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
  const drawerButton = (
    <button type="button" className={mobile ? css.tab : css.drawerTrigger} aria-expanded={open}
      aria-label={t('drawer.open')} onClick={openDrawer}>
      <IconFlatListOutlineRegular size={mobile ? 20 : 18} />
      {mobile && <span>{t('drawer.more')}</span>}
    </button>
  )
  if (!mobile) return <div className={css.tabletBar} data-window-drag>{drawerButton}<span>{t('brand.localBuild')}</span></div>
  return (
    <nav className={css.tabBar} aria-label={t('panels.label')}>
      {TAB_IDS.map((id) => {
        const panel = panels.find(candidate => candidate.id === id)
        if (panel === undefined) return null
        const active = panel.id === activeId
        return (
          <button key={panel.id} type="button" className={css.tab} aria-current={active ? 'page' : undefined}
            onClick={() => { selectPanel(panel.id) }}>
            {renderSlot('sidebar.panellist', { size: 20, active }, { only: panel.id })}
            <span>{panel.label}</span>
          </button>
        )
      })}
      {drawerButton}
    </nav>
  )
}
