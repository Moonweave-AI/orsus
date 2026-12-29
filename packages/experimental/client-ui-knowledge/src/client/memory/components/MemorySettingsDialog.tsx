/**
 * Three-tab Memory Settings Dialog:
 * 1. Engine & models (delegates to shared {@link MemoryEnginePanels})
 * 2. Sync & maintenance (workspace backfill, consolidation, JSON/Markdown export, Backup & tombstone-safe restore)
 * 3. Client access (per-client ACL read/write/pause controls)
 */

import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { EmptyState, Modal, Button, Tabs } from '@moonweaveai/orsus-client-ui-primitives'
import type { MemoryExplorerClientAcl } from '../../../types.ts'
import type { MemoryEngineSettings } from '../state/engine-settings.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { MemoryBackupPanel, MemoryEnginePanels, MemoryExportActions } from './MemoryEnginePanels.tsx'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemorySettingsDialog}. */
export interface MemorySettingsDialogProps {
  readonly t: KnowledgeTranslate
  readonly open: boolean
  readonly clientAcls: readonly MemoryExplorerClientAcl[]
  readonly engine: MemoryEngineSettings
  readonly onClose: () => void
  readonly onSyncWorkspace: (force: boolean) => void
  readonly onConsolidate: () => void
  readonly onExport: (format: 'json' | 'markdown') => void
  readonly onSetClientAcl: (clientId: string, patch: { paused?: boolean; canRead?: boolean; canWrite?: boolean }) => void
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
}

/**
 * Render the Memory Settings modal housing engine/model configuration (bound to Orsus Settings with zero
 * separate API keys), maintenance tools, and per-client ACLs.
 * @param props - current preferences, engine status, client ACL records, and mutation handlers.
 * @returns modal dialog element.
 */
export function MemorySettingsDialog({
  t,
  open,
  clientAcls,
  engine,
  onClose,
  onSyncWorkspace,
  onConsolidate,
  onExport,
  onSetClientAcl,
  onOpenOrsusModelSettings,
}: MemorySettingsDialogProps): ReactElement {
  const [tab, setTab] = useState<'runtime' | 'engine' | 'clients'>('runtime')
  // A link to the settings leads to the first tab, whichever one was last open.
  useEffect(() => { if (open) setTab('runtime') }, [open])
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('memory.settings.title')}
      closeLabel={t('memory.detail.close')}
      style={{ maxWidth: 580, width: '100%' }}
    >
      <Tabs
        className={css.settingsTabs}
        ariaLabel={t('memory.settings.title')}
        value={tab}
        onChange={(next) => {
          if (next === 'runtime' || next === 'engine' || next === 'clients') setTab(next)
        }}
        tabs={[
          { id: 'runtime', label: t('memory.settings.tabRuntime') },
          { id: 'engine', label: t('memory.settings.tabEngine') },
          { id: 'clients', label: t('memory.settings.tabClients') },
        ]}
      />

      {tab === 'runtime' && (
        <div className={css.settingsScroll} data-memory-engine-settings="">
          <MemoryEnginePanels
            t={t}
            engine={engine}
            idPrefix="mem"
            onOpenOrsusModelSettings={onOpenOrsusModelSettings === undefined
              ? undefined
              : () => {
                onClose()
                onOpenOrsusModelSettings()
              }}
          />
        </div>
      )}

      {tab === 'engine' && (
        <div className={css.dialogForm}>
          <section className={css.formField}>
            <span className={css.formLabel}>{t('memory.toolbar.syncNow')}</span>
            <p className={css.inspSub}>{t('memory.settings.syncDesc')}</p>
            <div className={css.actionRow}>
              <Button size="sm" variant="secondary" onClick={() => { onSyncWorkspace(false) }}>
                {t('memory.settings.syncIncremental')}
              </Button>
              <Button size="sm" variant="secondary" onClick={() => { onSyncWorkspace(true) }}>
                {t('memory.settings.syncForce')}
              </Button>
            </div>
          </section>

          <section className={css.inspSection}>
            <span className={css.formLabel}>{t('memory.toolbar.consolidate')}</span>
            <p className={css.inspSub}>{t('memory.settings.consolidateDesc')}</p>
            <div className={css.actionRow}>
              <Button size="sm" variant="secondary" onClick={onConsolidate}>
                {t('memory.toolbar.consolidate')}
              </Button>
            </div>
          </section>

          <section className={css.inspSection}>
            <span className={css.formLabel}>{t('memory.toolbar.exportJson')}</span>
            <p className={css.inspSub}>{t('memory.settings.exportDesc')}</p>
            <MemoryExportActions t={t} onExport={onExport} />
          </section>

          <MemoryBackupPanel t={t} engine={engine} idPrefix="mem" />
        </div>
      )}

      {tab === 'clients' && (
        <div className={css.dialogForm}>
          {clientAcls.length > 0 && <p className={css.inspSub}>{t('memory.settings.clientsDesc')}</p>}
          {clientAcls.length === 0 ? (
            <EmptyState compact illustration="keys" title={t('memory.settings.clientsEmpty')} body={t('memory.settings.clientsDesc')} />
          ) : (
            clientAcls.map((acl) => {
              const { clientId } = acl
              return (
                <div key={clientId} className={css.aclRow}>
                  <span className={css.propMono}>{clientId}</span>
                  <div className={css.aclToggles}>
                    <label className={css.inspSub}>
                      <input
                        type="checkbox"
                        checked={acl.canRead}
                        onChange={(e) => { onSetClientAcl(clientId, { canRead: e.target.checked }) }}
                      />{' '}
                      {t('memory.settings.clientCanRead')}
                    </label>
                    <label className={css.inspSub}>
                      <input
                        type="checkbox"
                        checked={acl.canWrite}
                        onChange={(e) => { onSetClientAcl(clientId, { canWrite: e.target.checked }) }}
                      />{' '}
                      {t('memory.settings.clientCanWrite')}
                    </label>
                    <label className={css.inspSub}>
                      <input
                        type="checkbox"
                        checked={acl.paused}
                        onChange={(e) => { onSetClientAcl(clientId, { paused: e.target.checked }) }}
                      />{' '}
                      {t('memory.settings.clientPaused')}
                    </label>
                  </div>
                </div>
              )
            })
          )}
        </div>
      )}
    </Modal>
  )
}
