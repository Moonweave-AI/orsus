/** Owner-entered phone verification keeps provider challenges and SMS acceptance as separate steps. */
import { ErrorBar, Button, Input } from '@moonweaveai/orsus-client-ui-primitives'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import type { FeedAccountResult, YangshipinNativeAuthorization, YangshipinNativeAuthorizationState, YangshipinNativeChallengeAnswer,
  YangshipinNativeCompletion, YangshipinNativeConnection } from '@moonweaveai/orsus-feed-collector/types'
import { useReplaceablePhoneSignIn } from './account-requests.ts'
import { ConnectedAccountActions, PhoneEntryForm, SmsCodeForm } from './AccountSignInControls.tsx'
import { YangshipinTencentChallenge } from './YangshipinTencentChallenge.tsx'
import css from './FeedPage.module.css'

interface Props extends PropsLocale<'feed'> {
  connection: YangshipinNativeConnection | null
  begin: (countryCode: string, phone: string, reconnect: boolean) => Promise<FeedAccountResult<YangshipinNativeAuthorization>>
  answer: (state: YangshipinNativeAuthorizationState, answer: YangshipinNativeChallengeAnswer)
  => Promise<FeedAccountResult<YangshipinNativeAuthorization>>
  finish: (state: YangshipinNativeAuthorizationState, code: string) => Promise<FeedAccountResult<YangshipinNativeCompletion>>
  cancel: (state: YangshipinNativeAuthorizationState) => Promise<FeedAccountResult<boolean>>
  disconnect: () => Promise<FeedAccountResult<boolean>>
  onConnected: (connection: YangshipinNativeConnection | null) => void
  onUncertain?: () => void
}

/** Collect phone and SMS input only after explicit gestures; cancelled replacement never clears an older grant.
 * @param props - Safe provider views and owner-only native issuer operations.
 * @returns Phone, official verification and SMS controls with visible provider/storage failures.
 */
export function YangshipinNativeLogin({ connection, begin, answer, finish, cancel, disconnect, onConnected, onUncertain, t }: Props) {
  const { attempt, challengeVersion, view, discard, perform, busy, error, setError,
    phone, setPhone, code, setCode, reconnect, setReconnect, clear, toggleReconnect } =
    useReplaceablePhoneSignIn<YangshipinNativeAuthorization>(cancel, 'Yangshipin', onUncertain)
  return <div>
    {connection && <ConnectedAccountActions account={connection.account} busy={busy} reconnect={reconnect} t={t}
      onReconnect={() => {
        if (attempt) perform(() => cancel(attempt.state), (closed) => { if (closed) toggleReconnect(); else setError('accountUnavailable') })
        else toggleReconnect()
      }}
      onDisconnect={() => { perform(disconnect, (removed) => {
        if (removed) { clear(); setReconnect(false); onConnected(null) }
        else { onUncertain?.(); setError('accountStorage') }
      }) }} />}
    {(!connection || reconnect) && <>
      {!attempt && <PhoneEntryForm phone={phone} onSubmit={(entered) => {
        perform(() => begin('86', entered, reconnect), (value) => { setPhone(''); view(value) }, discard)
      }}>
        <p>{t('yangshipinPhoneHelp')}</p>
        <label className={css.field}>{t('maimaiCountryCode')}
          <Input autoComplete="tel-country-code" inputMode="numeric" value="86" readOnly />
        </label>
        <label className={css.field}>{t('maimaiPhone')}
          <Input type="tel" autoComplete="tel-national" value={phone} onChange={(event) => { setPhone(event.currentTarget.value) }} />
        </label>
        <Button size="sm" variant="secondary" type="submit" disabled={busy || !/^\d{11}$/.test(phone.trim())}>{t('maimaiSendCode')}</Button>
      </PhoneEntryForm>}
      {attempt?.status === 'challenge' && attempt.challenge?.kind === 'tencent' && <YangshipinTencentChallenge
        key={`${attempt.state}:${challengeVersion}`} state={attempt.state} t={t}
        onVerified={(result) => { perform(() => answer(attempt.state, result), view, discard) }}
        onFailure={() => { setError('yangshipinWidgetUnavailable') }} />}
      {attempt?.status === 'otp-sent' && <SmsCodeForm code={code} onCodeChange={setCode} pattern={/^\d{4,8}$/} busy={busy} t={t}
        onSubmit={(entered) => {
          perform(() => finish(attempt.state, entered), (result) => {
            clear()
            if (result.kind === 'connected') { setReconnect(false); onConnected(result.connection) }
            else setError(result.kind === 'registration-required' ? 'yangshipinRegistrationRequired' : 'yangshipinVerificationRequired')
          })
        }} />}
      {attempt?.status === 'challenge' && !attempt.challenge && <ErrorBar>{t('yangshipinWidgetUnavailable')}</ErrorBar>}
      {attempt && <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
        perform(() => cancel(attempt.state), (closed) => { if (closed) clear(); else setError('accountUnavailable') })
      }}>{t('closeAuthorization')}</Button>}
    </>}
    {error && <ErrorBar>{t(error)}</ErrorBar>}
  </div>
}
