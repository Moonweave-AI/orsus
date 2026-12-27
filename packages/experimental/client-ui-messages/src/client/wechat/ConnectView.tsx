/** Shown while no account is readable: discovery, account choice and every reason a step is refused. */
import { Button, EmptyState } from '@moonweaveai/orsus-client-ui-primitives'
import type { WechatSetupCandidateId, WechatSetupUnavailableReason } from '@moonweaveai/orsus-feed-collector/types'
import type { SetupView } from './controller.ts'
import type { WechatT } from './format.ts'
import type { WechatKey } from './locales.ts'
import css from './WeChat.module.css'

const reasons: Record<WechatSetupUnavailableReason, WechatKey> = {
  'unsupported-host': 'reasonUnsupportedHost',
  'native-runtime-missing': 'reasonRuntimeMissing',
  'permission-required': 'reasonPermission',
  'no-local-account': 'reasonNoAccount',
  'setup-failed': 'reasonSetupFailed',
  'authorization-required': 'reasonAuthorization',
  'provider-disabled': 'reasonDisabled',
  'restart-required': 'reasonRestart',
  'profile-read-only': 'reasonReadOnly',
  'profile-conflict': 'reasonConflict',
  'needs-supported-authorization': 'reasonNeedsAuthorization',
  'configured-not-connected': 'reasonNotConnected',
}

/** Props of {@link ConnectView}. */
export interface ConnectViewProps {
  readonly t: WechatT
  readonly setup: SetupView
  readonly onChoose: (candidate: WechatSetupCandidateId) => void
  readonly onConnect: () => void
  readonly onCheck: () => void
  readonly onSettings: () => void
}

/**
 * Render the connect flow.
 * @param props - discovery state and commands.
 * @returns the view.
 */
export function ConnectView({ t, setup, onChoose, onConnect, onCheck, onSettings }: ConnectViewProps) {
  const busy = setup.busy !== 'idle'
  const blocked = setup.reason !== undefined || setup.failed
  return (
    <div className={css.connect}>
      <EmptyState
        centered
        illustration={blocked ? 'locked' : 'messages'}
        title={t('connectTitle')}
        body={t('connectBody')}
        hint={(
          <span aria-live="polite">
            {setup.busy === 'discovering' && t('discovering')}
            {setup.busy === 'connecting' && t('connecting')}
            {!busy && setup.reason !== undefined && t(reasons[setup.reason])}
            {!busy && setup.failed && t('requestFailed')}
            {!busy && setup.connected && t('connectedWaiting')}
          </span>
        )}
        action={setup.candidates.length > 0
          ? <Button variant="primary" loading={setup.busy === 'connecting'} disabled={busy || setup.selected === undefined} onClick={onConnect}>{t('connect')}</Button>
          : <Button variant="primary" loading={setup.busy === 'discovering'} onClick={onCheck}>{t('checkAgain')}</Button>}
        secondary={(
          <>
            {setup.candidates.length > 0 && <Button variant="secondary" disabled={busy} onClick={onCheck}>{t('checkAgain')}</Button>}
            <Button variant="ghost" onClick={onSettings}>{t('settings')}</Button>
          </>
        )}
      />
      {setup.candidates.length > 0 && (
        <fieldset className={css.candidates} disabled={busy}>
          <legend>{t('chooseAccount')}</legend>
          {setup.candidates.map(candidate => (
            <label key={candidate.id} className={css.candidate}>
              <input type="radio" name="wechat-account" checked={setup.selected === candidate.id} onChange={() => { onChoose(candidate.id) }} />
              <span>{candidate.label}</span>
            </label>
          ))}
        </fieldset>
      )}
    </div>
  )
}
