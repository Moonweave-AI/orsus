/** Owner-entered phone verification keeps provider challenges and SMS acceptance as separate steps. */
import { ErrorBar, Button, Input } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { FeedAccountResult, BeRealNativeAuthorization, BeRealNativeAuthorizationState,
  BeRealNativeCompletion, BeRealNativeConnection } from '@moonweaveai/orsus-feed-collector/types'
import { useReplaceablePhoneSignIn } from './account-requests.ts'
import { ConnectedAccountActions, PhoneEntryForm, SmsCodeForm } from './AccountSignInControls.tsx'
import { BeRealPreludeChallenge } from './BeRealPreludeChallenge.tsx'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  connection: BeRealNativeConnection | null
  begin: (phone: string, reconnect: boolean) => Promise<FeedAccountResult<BeRealNativeAuthorization>>
  completeWidget: (state: BeRealNativeAuthorizationState, validation: string)
  => Promise<FeedAccountResult<BeRealNativeAuthorization>>
  finish: (state: BeRealNativeAuthorizationState, code: string) => Promise<FeedAccountResult<BeRealNativeCompletion>>
  cancel: (state: BeRealNativeAuthorizationState) => Promise<FeedAccountResult<boolean>>
  disconnect: () => Promise<FeedAccountResult<boolean>>
  onUncertain?: () => void
  onConnected: (connection: BeRealNativeConnection | null) => void
}

function assertNever(value: never): never { throw new Error(`Unsupported BeReal completion: ${String(value)}`) }

/** Collect phone and SMS input only after explicit gestures; cancelled replacement never clears an older grant.
 * @param props - Safe provider views and owner-only native issuer operations.
 * @returns Phone, official verification and SMS controls with visible provider/storage failures.
 */
export function BeRealNativeLogin({ connection, begin, completeWidget, finish, cancel, disconnect, onConnected, onUncertain, t }: Props) {
  const { attempt, challengeVersion, view, discard, perform, busy, error, setError,
    phone, setPhone, code, setCode, reconnect, setReconnect, clear, toggleReconnect } =
    useReplaceablePhoneSignIn<BeRealNativeAuthorization>(cancel, 'BeReal', onUncertain)
  return <div>
    {connection && <ConnectedAccountActions account={connection.account} busy={busy} reconnect={reconnect} t={t}
      onReconnect={() => {
        if (attempt) perform(() => cancel(attempt.state), (closed) => {
          toggleReconnect()
          if (!closed) { setError('accountUnavailable'); onUncertain?.() }
        })
        else toggleReconnect()
      }}
      onDisconnect={() => { perform(disconnect, (removed) => {
        if (removed) { clear(); setReconnect(false); onConnected(null) }
        else { setError('accountStorage'); onUncertain?.() }
      }) }} />}
    {(!connection || reconnect) && <>
      {!attempt && <PhoneEntryForm phone={phone} onSubmit={(entered) => {
        perform(() => begin(entered, reconnect), (value) => { setPhone(''); view(value) }, discard)
      }}>
        <p>{t('beRealPhoneHelp')}</p>
        <label className={css.field}>{t('maimaiPhone')}
          <Input type="tel" autoComplete="tel" value={phone} onChange={(event) => { setPhone(event.currentTarget.value) }} />
        </label>
        <Button size="sm" variant="secondary" type="submit" disabled={busy || !/^\+[1-9]\d{7,14}$/.test(phone.trim())}>{t('beRealPrepare')}</Button>
      </PhoneEntryForm>}
      {attempt?.status === 'challenge' && attempt.challenge?.kind === 'prelude' && <BeRealPreludeChallenge
        key={`${attempt.state}:${challengeVersion}`} state={attempt.state} sdkKey={attempt.challenge.sdkKey} disabled={busy} t={t}
        onVerified={(result) => { perform(() => completeWidget(attempt.state, result), view, discard) }}
        onFailure={() => { setError('beRealWidgetUnavailable') }} />}
      {attempt?.status === 'otp-sent' && <SmsCodeForm code={code} onCodeChange={setCode} pattern={/^\d{6}$/} busy={busy} t={t}
        onSubmit={(entered) => {
          perform(() => finish(attempt.state, entered), (result) => {
            clear()
            switch (result.kind) {
              case 'connected': setReconnect(false); onConnected(result.connection); break
              case 'registration-required': setError('beRealRegistrationRequired'); break
              case 'verification-required': setError('beRealVerificationRequired'); break
              /* v8 ignore next -- closed-union exhaustiveness guard */
              default: assertNever(result)
            }
          })
        }} />}
      {attempt?.status === 'challenge' && !attempt.challenge && <ErrorBar>{t('beRealWidgetUnavailable')}</ErrorBar>}
      {attempt && <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
        perform(() => cancel(attempt.state), (closed) => { clear(); if (!closed) { setError('accountUnavailable'); onUncertain?.() } })
      }}>{t('closeAuthorization')}</Button>}
    </>}
    {error && <ErrorBar>{t(error)}</ErrorBar>}
  </div>
}
