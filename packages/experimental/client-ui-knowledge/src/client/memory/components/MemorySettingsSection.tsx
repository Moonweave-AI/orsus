/** Global Settings → Memory page, sharing engine operations with the workspace dialog. */

import { useCallback, useRef, useState } from 'react'
import type { ReactElement } from 'react'
import { Toast, Button } from '@moonweaveai/orsus-client-ui-primitives'
import { failureKey } from '../../failure.ts'
import type { KnowledgePort } from '../../port.ts'
import type { KnowledgeTranslate } from '../../QuestionMode.tsx'
import { downloadMemoryExport, useMemoryEngineSettings } from '../state/engine-settings.ts'
import { MemoryEnginePanels } from './MemoryEnginePanels.tsx'
import css from './MemoryWorkspace.module.css'

/** Props for {@link MemorySettingsSection}. */
export interface MemorySettingsSectionProps {
  /** Authenticated Remote port to `knowledgePage`. */
  readonly port: KnowledgePort
  /** Active member access lease; aborts in-flight calls when revoked. */
  readonly lease: AbortSignal
  /** Namespace-bound translator for the knowledge locale dictionary. */
  readonly t: KnowledgeTranslate
  /** Optional handler navigating to Settings -> Models. */
  readonly onOpenOrsusModelSettings?: (() => void) | undefined
  /** Optional handler navigating to the Memory Explorer main panel. */
  readonly onOpenWorkspace?: (() => void) | undefined
}

interface SettingsToast {
  readonly seq: number
  readonly text: string
  readonly tone?: 'success' | undefined
}

/**
 * Render the standalone Settings → Memory section.
 * @param props - Remote port, member access lease, translator, and navigation callbacks.
 * @returns Settings section container element.
 */
export function MemorySettingsSection({
  port,
  lease,
  t,
  onOpenOrsusModelSettings,
  onOpenWorkspace,
}: MemorySettingsSectionProps): ReactElement {
  const [notice, setNotice] = useState<SettingsToast | null>(null)
  const toastSeqRef = useRef(0)

  const showToast = useCallback((text: string, tone?: 'success'): void => {
    toastSeqRef.current += 1
    setNotice({ seq: toastSeqRef.current, text, ...(tone === undefined ? {} : { tone }) })
  }, [])

  const engine = useMemoryEngineSettings({ port, lease, t, showToast, active: true })

  const handleExport = useCallback((format: 'json' | 'markdown'): void => {
    void port.exportMemories({ format, includeArchived: true }, lease).then((res) => {
      if (lease.aborted) return
      if (!res.ok) {
        showToast(t(failureKey(res.error)))
        return
      }
      downloadMemoryExport(res.value)
      showToast(t('memory.toast.exported', { count: res.value.factCount }), 'success')
    }).catch(() => {
      if (!lease.aborted) showToast(t('memory.settings.exportError'))
    })
  }, [port, lease, showToast, t])

  return (
    <section
      className={css.settingsSectionRoot}
      aria-label={t('memory.settings.sectionTitle')}
      aria-busy={engine.status === null && engine.loadError === null}
      data-settings-memory-section=""
    >
      <div className={css.settingsSectionHeader}>
        <div>
          <h2 className={css.settingsSectionTitle}>{t('memory.settings.sectionTitle')}</h2>
          <p className={css.settingsSectionDesc}>{t('memory.settings.sectionDesc')}</p>
        </div>
        {onOpenWorkspace !== undefined && (
          <Button size="sm" variant="secondary" onClick={onOpenWorkspace}>
            {t('memory.settings.openWorkspace')}
          </Button>
        )}
      </div>

      <MemoryEnginePanels
        t={t}
        engine={engine}
        idPrefix="settings-mem"
        page
        onExport={handleExport}
        onOpenOrsusModelSettings={onOpenOrsusModelSettings}
      />

      {notice !== null && (
        <Toast
          key={notice.seq}
          text={notice.text}
          {...(notice.tone === undefined ? {} : { tone: notice.tone })}
          onDone={() => { setNotice(cur => (cur?.seq === notice.seq ? null : cur)) }}
        />
      )}
    </section>
  )
}
