/**
 * Desk `⋯` context menu (`Wake`, `Sleep`, `Restart`, `Reset`, `Remove`) with confirmation dialogs
 * for destructive actions (`DK-2` / `DK-3`).
 * @module @moonweaveai/orsus-experimental-client-ui-environment-view/client/DeskLifecycleMenu
 */

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { Ellipsis } from 'lucide-react'
import {
  ConfirmDialog, MenuSurface, useAnchoredPosition, useDismissOnOutsidePointer, isComposingKey, Button,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { DeskItem, DeskLifecycleRequest } from '../types.ts'
import { deskTitle } from './desk-title.ts'
import type { EnvironmentTranslate } from './SshProfileModal.tsx'
import css from './environment-view.module.css'

/** Props of {@link DeskLifecycleMenu}. */
export interface DeskLifecycleMenuProps {
  /** Agent virtual computer desk item. */
  readonly desk: DeskItem
  /** Whether a lifecycle mutation is currently in flight. */
  readonly busy: boolean
  /** Dispatches the selected lifecycle operation. */
  readonly onAction: (request: DeskLifecycleRequest) => Promise<boolean>
  /** Localized translator bound to the `environmentView` namespace. */
  readonly t: EnvironmentTranslate
}

/**
 * Render the `⋯` context menu on an agent virtual computer desk tile with {@link ConfirmDialog}
 * confirmations for destructive `Reset` and `Remove` operations.
 * @param props - Desk item, busy flag, lifecycle callback, and translator.
 * @returns Context menu trigger, popover, and destructive confirmation modal.
 */
export function DeskLifecycleMenu(props: DeskLifecycleMenuProps): ReactNode {
  const { desk, busy, onAction, t } = props
  const [open, setOpen] = useState(false)
  const [confirmAction, setConfirmAction] = useState<'reset' | 'remove' | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuRef = useRef<HTMLDivElement>(null)

  useDismissOnOutsidePointer(rootRef, open, setOpen, menuRef)
  const menuPosition = useAnchoredPosition({
    open,
    anchorRef: triggerRef,
    panelRef: menuRef,
    side: 'bottom',
    align: 'end',
    gap: 4,
    margin: 8,
  })

  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape' && !isComposingKey(event)) {
        event.preventDefault()
        setOpen(false)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => { window.removeEventListener('keydown', onKeyDown) }
  }, [open])

  if (desk.place !== 'own' || desk.environmentId === undefined) return null
  const environmentId = desk.environmentId
  const isRunning = desk.status === 'running'

  const triggerAction = async (request: DeskLifecycleRequest): Promise<void> => {
    setOpen(false)
    await onAction(request)
  }

  return (
    <div ref={rootRef} className={css.deskMenuWrap} data-desk-menu-wrap={desk.id}>
      <Button
        ref={triggerRef}
        size="xs"
        className={css.deskMenuTrigger}
        aria-label={t('strip.deskActions', { label: deskTitle(desk, t) })}
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={busy}
        data-desk-menu-trigger={desk.id}
        onClick={(event) => {
          event.stopPropagation()
          setOpen(prev => !prev)
        }}
        icon={<Ellipsis size={14} aria-hidden="true" />}
      />
      {open && createPortal(
        <MenuSurface
          ref={menuRef}
          className={css.deskMenuPopover}
          style={menuPosition ?? undefined}
          role="menu"
          compact
          data-desk-menu={desk.id}
        >
          {!isRunning ? (
            <button
              type="button"
              role="menuitem"
              className={css.menuItem}
              disabled={busy}
              data-desk-action="wake"
              onClick={() => { void triggerAction({ action: 'wake', environmentId }) }}
            >
              <span>{t('lifecycle.wake')}</span>
            </button>
          ) : (
            <>
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                disabled={busy}
                data-desk-action="sleep"
                onClick={() => { void triggerAction({ action: 'sleep', environmentId }) }}
              >
                <span>{t('lifecycle.sleep')}</span>
              </button>
              <button
                type="button"
                role="menuitem"
                className={css.menuItem}
                disabled={busy}
                data-desk-action="restart"
                onClick={() => { void triggerAction({ action: 'restart', environmentId }) }}
              >
                <span>{t('lifecycle.restart')}</span>
              </button>
            </>
          )}
          <div className={css.deskMenuDivider} role="separator" />
          <button
            type="button"
            role="menuitem"
            className={css.menuItem}
            disabled={busy}
            data-desk-action="reset"
            onClick={() => {
              setOpen(false)
              setConfirmAction('reset')
            }}
          >
            <span>{t('lifecycle.reset')}</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className={`${css.menuItem} ${css.menuItemDanger}`}
            disabled={busy}
            data-desk-action="remove"
            onClick={() => {
              setOpen(false)
              setConfirmAction('remove')
            }}
          >
            <span>{t('lifecycle.remove')}</span>
          </button>
        </MenuSurface>,
        document.body,
      )}
      {confirmAction === 'reset' && (
        <ConfirmDialog
          title={t('lifecycle.resetConfirmTitle', { label: deskTitle(desk, t) })}
          confirmLabel={t('lifecycle.resetConfirmAction')}
          cancelLabel={t('lifecycle.cancel')}
          closeLabel={t('lifecycle.close')}
          danger
          onClose={() => { setConfirmAction(null) }}
          onConfirm={() => {
            setConfirmAction(null)
            void onAction({ action: 'reset', environmentId, confirmed: true })
          }}
        >
          {t('lifecycle.resetConfirmBody')}
        </ConfirmDialog>
      )}
      {confirmAction === 'remove' && (
        <ConfirmDialog
          title={t('lifecycle.removeConfirmTitle', { label: deskTitle(desk, t) })}
          confirmLabel={t('lifecycle.removeConfirmAction')}
          cancelLabel={t('lifecycle.cancel')}
          closeLabel={t('lifecycle.close')}
          danger
          onClose={() => { setConfirmAction(null) }}
          onConfirm={() => {
            setConfirmAction(null)
            void onAction({
              action: 'remove',
              ...(desk.residentId === undefined ? {} : { residentId: desk.residentId }),
              environmentId,
              confirmed: true,
            })
          }}
        >
          {t('lifecycle.removeConfirmBody')}
        </ConfirmDialog>
      )}
    </div>
  )
}
