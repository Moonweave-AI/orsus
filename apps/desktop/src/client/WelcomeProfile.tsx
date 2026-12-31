/** Display name and picture of a person this device meets for the first time. */
import { useEffect, useRef, useState } from 'react'
import { drawPicture, PictureChoice, PicturePreview, type AccountPicture, type PictureCopyKey, type PictureValue } from '@moonweaveai/orsus-client-ui-primitives/src/avatar/PictureChoice.tsx'
import type { WelcomeApi } from '../welcome-api.ts'

/**
 * Offer the name and picture of the sign-in account, or others that only Orsus shows.
 * @param props.api - isolated read and save operations of the finished sign-in.
 * @param props.t - text of the picture choice.
 * @param props.onFace - told which character is chosen, or null without one.
 * @returns the profile form.
 */
export function WelcomeProfile({ api, t, onFace }: {
  readonly api: WelcomeApi
  readonly t: (key: PictureCopyKey) => string
  readonly onFace?: (assetId: string | null) => void
}) {
  const { messages: m } = api
  const [name, setName] = useState('')
  const [accountName, setAccountName] = useState<string>()
  const [account, setAccount] = useState<AccountPicture>()
  const [picture, setPicture] = useState<PictureValue>({ kind: 'letter', color: 0 })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const named = useRef(false)
  const chosen = useRef(false)
  const accountWithoutPicture = useRef(false)

  useEffect(() => {
    let current = true
    void api.readProfile().then(async (profile) => {
      if (!current) return
      setAccountName(profile.name)
      if (!named.current) setName(profile.name)
      accountWithoutPicture.current = !profile.picture
      if (!profile.picture) return
      setAccount({ src: undefined, provider: profile.provider })
      if (!chosen.current) setPicture({ kind: 'account' })
      const src = await api.readAccountPicture().catch((_unreachable: unknown) => null)
      // oxlint-disable-next-line typescript/no-unnecessary-condition -- The form can close while the picture is loading.
      if (!current) return
      setAccount(src === null ? undefined : { src, provider: profile.provider })
      if (src === null) setPicture(value => value.kind === 'account' ? { kind: 'letter', color: 0 } : value)
    }).catch((_error: unknown) => {
      // The person can enter a name or continue with the existing one.
    })
    return () => { current = false }
  }, [api])

  function choose(next: PictureValue): void {
    chosen.current = next.kind !== 'account'
    setPicture(next)
    onFace?.(next.kind === 'character' ? next.seat.assetId : null)
  }

  async function finish(skip: boolean): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(false)
    try {
      if (skip) {
        await api.finishProfile(null)
        return
      }
      const trimmed = name.trim()
      // What the person left alone stays that of the account, so a later change there also shows in Orsus. The letter
      // that stands in for an account picture that did not load is not a choice.
      const avatar = chosen.current || accountWithoutPicture.current ? await drawPicture(picture, trimmed) : null
      await api.finishProfile({ name: trimmed === accountName ? null : trimmed, avatar })
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return <form className="key-form profile-form" onSubmit={(event) => { event.preventDefault(); void finish(false) }}>
    <header className="key-heading">
      <h1 id="profile-title">{m.welcomeProfileTitle}</h1>
      <p>{account?.provider === undefined ? m.welcomeProfileDescription
        : m.welcomeProfileFromAccount.replace('{account}', account.provider === 'google' ? 'Google' : 'GitHub')}</p>
    </header>
    <div className="profile-person">
      <PicturePreview value={picture} name={name} account={account} size={64} />
      <div className="key-field">
        <label htmlFor="profile-name">{m.welcomeProfileName}</label>
        <input id="profile-name" maxLength={200} required autoComplete="nickname" value={name}
          onChange={(event) => { named.current = true; setName(event.target.value) }} disabled={busy} />
      </div>
    </div>
    <PictureChoice value={picture} onChange={choose} name={name} account={account} chinese={api.id === 'zh-CN'} disabled={busy} t={t} />
    {error && <p role="alert" className="key-error">{m.welcomeProfileFailed}</p>}
    <div className="actions">
      <button className="primary" type="submit" disabled={busy || name.trim() === ''}>{m.welcomeProfileSave}</button>
      <button className="back" type="button" disabled={busy} onClick={() => { void finish(true) }}>{m.welcomeProfileSkip}</button>
    </div>
  </form>
}
