/** Root of the app document (device iframe or standalone `?embed=1`). */
import { useEffect } from 'react'
import { DsHost, DsLabelsProvider, type DsLabels } from '../ds/index.ts'
import './global.css'
import { shared } from '../shared.ts'
import { resumeRuns } from '../store/index.ts'
import { useT } from '../i18n/index.ts'
import { AppFrame } from './AppFrame.tsx'
import { useGlobalKeyboard } from './keyboard.ts'
import { bindPrefs } from './prefsApply.ts'
import { navigate } from './router.ts'

function useDsLabelsFromI18n(): Partial<DsLabels> {
  const t = useT()
  return {
    close: t('common.close'), clear: t('common.clear'), search: t('common.search'), noResults: t('common.noResults'), loading: t('common.loading'), required: t('common.required'), more: t('common.more'),
    conflictTitle: t('common.conflictTitle'), conflictBody: t('common.conflictBody'), reload: t('common.reload'), keepMine: t('common.keepMine'), cancel: t('common.cancel'), confirm: t('common.confirm'), holdHint: t('common.holdHint'), dismiss: t('common.dismiss'),
  }
}

export function AppRoot() {
  const labels = useDsLabelsFromI18n()
  useGlobalKeyboard()
  useEffect(() => bindPrefs(document), [])
  useEffect(() => { resumeRuns() }, [])
  useEffect(() => shared.lab.onGo((path) => { navigate(path) }), [])
  return <DsLabelsProvider labels={labels}><AppFrame /><DsHost /></DsLabelsProvider>
}
