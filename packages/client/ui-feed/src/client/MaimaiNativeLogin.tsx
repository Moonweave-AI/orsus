/** Owner-driven phone, image challenge and SMS verification for the native Maimai feeds. */
import { useState } from 'react'
import { ErrorBar, Button, Input } from '@moonweaveai/orsus-client-ui-primitives'
import type { FeedAccountResult, MaimaiNativeAuthorization, MaimaiNativeAuthorizationState, MaimaiNativeCompletion,
  MaimaiNativeConnection } from '@moonweaveai/orsus-feed-collector/types'
import type { PropsLocale } from '@moonweaveai/orsus-client-ui-slots'
import css from './FeedPage.module.css'
import { usePhoneSignIn } from './account-requests.ts'
import { ConnectedAccountActions, SmsCodeForm } from './AccountSignInControls.tsx'
import { MaimaiYidunChallenge } from './MaimaiYidunChallenge.tsx'

interface Props extends PropsLocale<'feed'> {
  connection: MaimaiNativeConnection | null
  begin: (countryCode: string, phone: string, reconnect: boolean) => Promise<FeedAccountResult<MaimaiNativeAuthorization>>
  answer: (state: MaimaiNativeAuthorizationState, answer: string) => Promise<FeedAccountResult<MaimaiNativeAuthorization>>
  finish: (state: MaimaiNativeAuthorizationState, code: string) => Promise<FeedAccountResult<MaimaiNativeCompletion>>
  disconnect: () => Promise<FeedAccountResult<boolean>>
  cancel: (state: MaimaiNativeAuthorizationState) => Promise<FeedAccountResult<boolean>>
  completeWidget: (state: MaimaiNativeAuthorizationState, validation: string) => Promise<FeedAccountResult<MaimaiNativeAuthorization>>
  onConnected: (connection: MaimaiNativeConnection | null) => void
}

function imageSource(image: string): string | undefined {
  if (/^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/=]+$/.test(image)) return image
  if (/^[A-Za-z0-9+/=]+$/.test(image)) {
    const mime = image.startsWith('iVBORw0KGgo') ? 'png' : image.startsWith('/9j/') ? 'jpeg'
      : image.startsWith('R0lGOD') ? 'gif' : image.startsWith('UklGR') ? 'webp' : undefined
    if (mime) return `data:image/${mime};base64,${image}`
  }
}

/** Render native phone verification without collecting platform passwords or technical verification tokens.
 * @param props - Verified account and owner-only verification methods.
 * @returns Native sign-in and cleanup controls; widget results still require provider acceptance and an SMS code.
 */
export function MaimaiNativeLogin({ connection, begin, answer, finish, disconnect, cancel, completeWidget, onConnected, t }: Props) {
  const [countryCode, setCountryCode] = useState('86')
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [imageText, setImageText] = useState('')
  const [reconnect, setReconnect] = useState(false)
  const { attempt, view, discard, perform: run, busy, error, setError } = usePhoneSignIn<MaimaiNativeAuthorization>(cancel, 'Maimai')
  const image = attempt?.challenge?.kind === 'image' ? imageSource(attempt.challenge.image) : undefined
  const unsupported = attempt?.status === 'challenge' && attempt.challenge?.kind !== 'yidun' && !image
  return <div>
    {connection && <ConnectedAccountActions account={connection.account} busy={busy} reconnect={reconnect} t={t}
      onReconnect={() => {
        const close = () => { setReconnect(value => !value); view(undefined); setError(undefined) }
        if (attempt) run(() => cancel(attempt.state), close)
        else close()
      }}
      onDisconnect={() => { run(disconnect, (gone) => {
        if (gone) { onConnected(null); view(undefined); setReconnect(false) }
        else setError('accountStorage')
      }) }} />}
    {(!connection || reconnect) && <>
      {!attempt && <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        const enteredPhone = phone.trim()
        run(() => begin(countryCode.trim(), enteredPhone, reconnect), (value) => { setPhone(''); view(value) }, discard)
      }}>
        <p>{t('maimaiPhoneHelp')}</p>
        <label className={css.field}>{t('maimaiCountryCode')}
          <Input autoComplete="tel-country-code" inputMode="numeric" value={countryCode}
            onChange={(event) => { setCountryCode(event.currentTarget.value) }} />
        </label>
        <label className={css.field}>{t('maimaiPhone')}
          <Input type="tel" autoComplete="tel-national" value={phone} onChange={(event) => { setPhone(event.currentTarget.value) }} />
        </label>
        <Button size="sm" type="submit" variant="secondary" disabled={busy || !countryCode.trim() || !phone.trim()}>{t('maimaiSendCode')}</Button>
      </form>}
      {attempt?.status === 'challenge' && image && <form className={css.form} onSubmit={(event) => {
        event.preventDefault()
        const text = imageText.trim()
        setImageText('')
        run(() => answer(attempt.state, text), view, discard)
      }}>
        <img className={css.authorizationQr} src={image} alt={t('maimaiImageChallenge')}
          onError={() => { setError('maimaiImageUnavailable') }} />
        <label className={css.field}>{t('maimaiImageText')}
          <Input autoComplete="off" value={imageText} onChange={(event) => { setImageText(event.currentTarget.value) }} />
        </label>
        <Button size="sm" variant="secondary" type="submit" disabled={busy || !imageText.trim()}>{t('maimaiContinue')}</Button>
      </form>}
      {attempt?.status === 'challenge' && attempt.challenge?.kind === 'yidun' && <MaimaiYidunChallenge
        key={attempt.state} state={attempt.state} captchaId={attempt.challenge.captchaId} t={t}
        onVerified={(validation) => { run(() => completeWidget(attempt.state, validation), view, discard) }}
        onFailure={() => { setError('maimaiWidgetUnavailable') }} />}
      {unsupported && <ErrorBar>{t('maimaiImageUnavailable')}</ErrorBar>}
      {attempt?.status === 'otp-sent' && <SmsCodeForm code={code} onCodeChange={setCode} pattern={/^\d{4,8}$/} busy={busy} variant="outline" t={t}
        onSubmit={(entered) => {
          run(() => finish(attempt.state, entered), (result) => {
            if (result.kind === 'connected') { onConnected(result.connection); view(undefined); setReconnect(false) }
            else { view(undefined); setError(result.kind === 'registration-required' ? 'maimaiRegistrationRequired' : 'maimaiVerificationRequired') }
          })
        }} />}
      {attempt && <Button size="sm" variant="ghost" disabled={busy} onClick={() => {
        run(() => cancel(attempt.state), () => { view(undefined); setCode(''); setImageText('') })
      }}>{t('closeAuthorization')}</Button>}
    </>}
    {error && <ErrorBar>{t(error)}</ErrorBar>}
  </div>
}
