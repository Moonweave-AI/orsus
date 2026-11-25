/** Local display profile setup after account registration. */
import { useEffect, useRef, useState } from 'react'
import type { WelcomeApi } from '../welcome-api.ts'

const colors = ['#7559D6', '#247BBD', '#138270', '#9A6A26', '#AF4D46', '#AD527F'] as const

function avatar(name: string, color: (typeof colors)[number]): string {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 96
  const context = canvas.getContext('2d')
  if (context === null) throw new Error('desktop welcome: avatar canvas unavailable')
  context.fillStyle = color
  context.fillRect(0, 0, 96, 96)
  context.fillStyle = '#ffffff'
  context.font = '600 40px system-ui'
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  context.fillText(Array.from(name)[0]?.toLocaleUpperCase() ?? '', 48, 48)
  return canvas.toDataURL('image/png')
}

/**
 * Let the newly registered person keep the default profile or customize it on this device.
 * @param props.api - isolated read and save operations for the active registration.
 * @returns the profile setup form.
 */
export function WelcomeProfile({ api }: { api: WelcomeApi }) {
  const { messages: m } = api
  const colorLabels = [m.welcomeProfilePurple, m.welcomeProfileBlue, m.welcomeProfileGreen,
    m.welcomeProfileGold, m.welcomeProfileRed, m.welcomeProfilePink]
  const [name, setName] = useState('')
  const [color, setColor] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  const changed = useRef(false)

  useEffect(() => {
    let current = true
    void api.readProfile().then((value) => {
      if (current && !changed.current) setName(value)
    }).catch((_error: unknown) => {
      // The user can enter a name or continue with the existing one.
    })
    return () => { current = false }
  }, [api])

  async function finish(skip: boolean): Promise<void> {
    if (busy) return
    setBusy(true)
    setError(false)
    try {
      const trimmed = name.trim()
      const selectedColor = color === null ? undefined : colors[color]
      await api.finishProfile(skip ? null : {
        name: trimmed,
        ...(selectedColor === undefined ? {} : { avatar: avatar(trimmed, selectedColor) }),
      })
    } catch {
      setError(true)
    } finally {
      setBusy(false)
    }
  }

  return <form className="key-form profile-form" onSubmit={(event) => { event.preventDefault(); void finish(false) }}>
    <header className="key-heading">
      <h1 id="profile-title">{m.welcomeProfileTitle}</h1>
      <p>{m.welcomeProfileDescription}</p>
    </header>
    <div className="key-field">
      <span className={`profile-preview profile-color-${color ?? 0}`} aria-hidden="true">{Array.from(name.trim())[0]?.toLocaleUpperCase()}</span>
      <label htmlFor="profile-name">{m.welcomeProfileName}</label>
      <input id="profile-name" maxLength={200} required autoComplete="nickname" value={name}
        onChange={(event) => { changed.current = true; setName(event.target.value) }} disabled={busy} />
    </div>
    <fieldset className="profile-colors" disabled={busy}>
      <legend>{m.welcomeProfileColor}</legend>
      {colors.map((value, index) => <label key={value} className={`profile-color-${index}`}>
        <input type="radio" name="profile-color" aria-label={colorLabels[index]} checked={(color ?? 0) === index}
          onChange={() => { setColor(index) }} onClick={() => { setColor(index) }} />
      </label>)}
    </fieldset>
    {error && <p role="alert" className="key-error">{m.welcomeProfileFailed}</p>}
    <div className="actions">
      <button className="primary" type="submit" disabled={busy || name.trim() === ''}>{m.welcomeProfileSave}</button>
      <button className="back" type="button" disabled={busy} onClick={() => { void finish(true) }}>{m.welcomeProfileSkip}</button>
    </div>
  </form>
}
