/** Profile picture of a person: the picture of their sign-in account, a character, a letter or an image of their own. */
import { useId, useRef, useState, type CSSProperties, type DragEvent, type PointerEvent, type ReactElement } from 'react'
import { ImagePlus, Link2, Shuffle } from 'lucide-react'
import { ProviderMark } from '../ProviderMark.tsx'
import { ANIME_AVATAR_ROSTER, AnimeAvatar, drawAnimeAvatar, type AnimeAvatarDef } from './anime-avatar.tsx'
import { useLabTheme } from './Bot.tsx'
import { drawingImage, StillFace } from './still-face.tsx'
import css from './PictureChoice.module.css'

/** Text keys of the picker; the caller owns the dictionaries. */
export type PictureCopyKey =
  | 'pictureChoice' | 'pictureAccount' | 'pictureCharacter' | 'pictureLetter' | 'pictureImage' | 'pictureFrom' | 'pictureFromAccount'
  | 'pictureColor' | 'picturePurple' | 'pictureBlue' | 'pictureGreen' | 'pictureGold' | 'pictureRed' | 'picturePink'
  | 'pictureShuffle' | 'pictureDrop' | 'pictureDropHint' | 'pictureOther' | 'pictureZoom' | 'pictureMove' | 'pictureUnreadable'

/** Picture of the account the person signed in with. */
export interface AccountPicture {
  /** Address of the picture, or undefined while it is loading. */
  readonly src: string | undefined
  /** Account it belongs to, or undefined when several are linked. */
  readonly provider?: 'google' | 'github' | undefined
}

/** What the person chose. An image keeps its own size and the part of it that shows. */
export type PictureValue =
  | { readonly kind: 'account' }
  | { readonly kind: 'character'; readonly seat: AnimeAvatarDef }
  | { readonly kind: 'letter'; readonly color: number }
  | {
    readonly kind: 'image'
    readonly src: string
    readonly width: number
    readonly height: number
    readonly zoom: number
    readonly x: number
    readonly y: number
  }

type OwnImage = Extract<PictureValue, { kind: 'image' }>

const LETTER_COLORS = [
  ['#7559D6', 'picturePurple'], ['#247BBD', 'pictureBlue'], ['#138270', 'pictureGreen'],
  ['#9A6A26', 'pictureGold'], ['#AF4D46', 'pictureRed'], ['#AD527F', 'picturePink'],
] as const
/** Edge of the frame in which an own image is moved. */
const FRAME = 132
/** Edge of a saved picture. */
const SAVED = 192

const letterColor = (index: number): string => (LETTER_COLORS[index] ?? LETTER_COLORS[0])[0]
const firstLetter = (name: string): string => Array.from(name.trim())[0]?.toLocaleUpperCase() ?? ''

/** Size and position of an image that fills a square of the given edge. */
function placement(image: OwnImage, edge: number): { width: number; height: number; left: number; top: number } {
  const scale = Math.max(edge / image.width, edge / image.height) * image.zoom
  const width = image.width * scale
  const height = image.height * scale
  return { width, height, left: (edge - width) / 2 + image.x * edge, top: (edge - height) / 2 + image.y * edge }
}

/** Keep the frame filled after the image was moved or zoomed. */
function kept(image: OwnImage): OwnImage {
  const { width, height } = placement(image, 1)
  const [x, y] = [Math.max(0, (width - 1) / 2), Math.max(0, (height - 1) / 2)]
  return { ...image, x: Math.min(x, Math.max(-x, image.x)), y: Math.min(y, Math.max(-y, image.y)) }
}

async function loaded(src: string): Promise<HTMLImageElement> {
  const image = new Image()
  image.src = src
  await image.decode()
  return image
}

function fileAddress(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => { resolve(typeof reader.result === 'string' ? reader.result : '') }
    reader.onerror = () => { reject(new Error('picture: file unreadable')) }
    reader.readAsDataURL(file)
  })
}

/**
 * Draw the chosen picture as a small image that can be stored.
 * @param value - the choice.
 * @param name - display name whose first letter a letter picture shows.
 * @returns a PNG or JPEG `data:` address, or null to show the picture of the account.
 */
export async function drawPicture(value: PictureValue, name: string): Promise<string | null> {
  if (value.kind === 'account') return null
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = SAVED
  const context = canvas.getContext('2d')
  if (context === null) throw new Error('picture: canvas unavailable')
  if (value.kind === 'letter') {
    context.fillStyle = letterColor(value.color)
    context.fillRect(0, 0, SAVED, SAVED)
    context.fillStyle = '#ffffff'
    context.font = `600 ${SAVED * 0.42}px system-ui`
    context.textAlign = 'center'
    context.textBaseline = 'middle'
    context.fillText(firstLetter(name), SAVED / 2, SAVED / 2)
    return canvas.toDataURL('image/png')
  }
  if (value.kind === 'character') {
    const { seat } = value
    const image = await loaded(drawingImage(`profile|${seat.assetId}`, () => drawAnimeAvatar({ seat, size: SAVED, theme: 'light', mood: 'happy' }, 'profile')))
    context.drawImage(image, 0, 0, SAVED, SAVED)
    return canvas.toDataURL('image/png')
  }
  const { left, top, width, height } = placement(value, SAVED)
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, SAVED, SAVED)
  context.drawImage(await loaded(value.src), left, top, width, height)
  return canvas.toDataURL('image/jpeg', 0.86)
}

/**
 * Show a choice as a round picture.
 * @param props.value - the choice.
 * @param props.name - display name.
 * @param props.account - picture of the sign-in account.
 * @param props.size - diameter in pixels.
 * @returns the picture, decorative for assistive technology.
 */
export function PicturePreview({ value, name, account, size }: {
  readonly value: PictureValue
  readonly name: string
  readonly account?: AccountPicture | undefined
  readonly size: number
}): ReactElement {
  const theme = useLabTheme()
  const mark = value.kind === 'account' ? account?.provider : undefined
  return (
    <span className={css.preview} style={{ '--size': `${size}px` } as CSSProperties} data-kind={value.kind} aria-hidden="true">
      <span className={css.round} key={value.kind === 'character' ? value.seat.assetId : value.kind}>
        {value.kind === 'account'
          ? account?.src === undefined ? <span className={css.loading} /> : <img src={account.src} alt="" referrerPolicy="no-referrer" draggable={false} />
          : value.kind === 'character' ? <AnimeAvatar seat={value.seat} size={size} theme={theme} mood="happy" live activity="idle" />
            : value.kind === 'letter' ? <span className={css.letter} style={{ background: letterColor(value.color) }}>{firstLetter(name)}</span>
              : <img src={value.src} alt="" draggable={false} style={placement(value, size)} />}
      </span>
      {mark === undefined ? null : <span className={css.mark}><ProviderMark provider={mark} size={Math.round(size * 0.18)} /></span>}
    </span>
  )
}

/**
 * Let a person choose their profile picture.
 * @param props.value - current choice, or undefined while the person has not chosen anything yet.
 * @param props.onChange - receives a new choice.
 * @param props.name - display name for the letter pictures.
 * @param props.account - picture of the sign-in account; without one that source is not offered.
 * @param props.chinese - whether character names are shown in Chinese.
 * @param props.disabled - whether a save is running.
 * @param props.t - text of the picker.
 * @returns the four sources and the choices of the open one.
 */
export function PictureChoice({ value, onChange, name, account, chinese, disabled = false, t }: {
  readonly value: PictureValue | undefined
  readonly onChange: (next: PictureValue) => void
  readonly name: string
  readonly account?: AccountPicture | undefined
  readonly chinese: boolean
  readonly disabled?: boolean | undefined
  readonly t: (key: PictureCopyKey) => string
}): ReactElement {
  const theme = useLabTheme()
  const group = useId()
  const file = useRef<HTMLInputElement>(null)
  const faces = useRef<HTMLFieldSetElement>(null)
  const drag = useRef<{ x: number; y: number; from: OwnImage } | null>(null)
  const [source, setSource] = useState<PictureValue['kind']>()
  const [image, setImage] = useState<OwnImage | null>(value?.kind === 'image' ? value : null)
  const [over, setOver] = useState(false)
  const [unreadable, setUnreadable] = useState(false)
  // The account's own picture stops being offered when it cannot be loaded.
  const open = (source === 'account' && account === undefined ? undefined : source) ?? value?.kind ?? 'character'
  const brand = account?.provider === 'google' ? 'Google' : account?.provider === 'github' ? 'GitHub' : undefined

  function place(next: OwnImage): void {
    const fitted = kept(next)
    setImage(fitted)
    onChange(fitted)
  }
  async function take(chosen: File | undefined): Promise<void> {
    if (chosen === undefined || disabled) return
    setUnreadable(false)
    try {
      const src = await fileAddress(chosen)
      const { naturalWidth: width, naturalHeight: height } = await loaded(src)
      if (width < 1 || height < 1) throw new Error('picture: empty image')
      place({ kind: 'image', src, width, height, zoom: 1, x: 0, y: 0 })
    } catch {
      setUnreadable(true)
    }
  }
  function openSource(next: PictureValue['kind']): void {
    setSource(next)
    if (next === 'account') onChange({ kind: 'account' })
    else if (next === 'image' && image !== null) onChange(image)
  }
  function shuffle(): void {
    const others = ANIME_AVATAR_ROSTER.filter(seat => value?.kind !== 'character' || seat !== value.seat)
    const seat = others[Math.floor(Math.random() * others.length)] as AnimeAvatarDef
    onChange({ kind: 'character', seat })
    faces.current?.querySelector(`[value="${seat.assetId}"]`)?.closest('label')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }
  function move(event: PointerEvent): void {
    const start = drag.current
    if (start === null || image === null) return
    place({ ...image, x: start.from.x + (event.clientX - start.x) / FRAME, y: start.from.y + (event.clientY - start.y) / FRAME })
  }
  const dropArea = {
    onDragOver: (event: DragEvent) => { event.preventDefault(); setOver(true) },
    onDragLeave: () => { setOver(false) },
    onDrop: (event: DragEvent) => { event.preventDefault(); setOver(false); void take(event.dataTransfer.files[0]) },
  }
  const sources = [
    ...account === undefined ? [] : [['account', brand ?? t('pictureAccount')] as const],
    ['character', t('pictureCharacter')] as const, ['letter', t('pictureLetter')] as const, ['image', t('pictureImage')] as const,
  ]

  return (
    <div className={css.choice}>
      <div className={css.sources} role="group" aria-label={t('pictureChoice')}>
        {sources.map(([kind, label]) => (
          <button key={kind} type="button" aria-pressed={open === kind} disabled={disabled} onClick={() => { openSource(kind) }}>
            {kind === 'account' && account?.provider !== undefined && <ProviderMark provider={account.provider} size={14} />}{label}
          </button>
        ))}
      </div>
      <div className={css.panel} data-source={open}>
        {open === 'account' && <div className={css.account}>
          <span className={css.badge} aria-hidden="true">{account?.provider === undefined ? <Link2 size={20} /> : <ProviderMark provider={account.provider} size={20} />}</span>
          <p>{brand === undefined ? t('pictureFromAccount') : t('pictureFrom').replace('{account}', brand)}</p>
        </div>}
        {open === 'character' && <fieldset ref={faces} className={css.faces} disabled={disabled}>
          <legend>{t('pictureCharacter')}</legend>
          <button type="button" className={css.shuffle} aria-label={t('pictureShuffle')} title={t('pictureShuffle')} onClick={shuffle}><Shuffle size={18} aria-hidden="true" /></button>
          {ANIME_AVATAR_ROSTER.map((seat) => {
            const chosen = value?.kind === 'character' && value.seat === seat
            return <label key={seat.assetId} title={chinese ? seat.nameZh : seat.nameEn}>
              <input type="radio" name={`${group}-face`} value={seat.assetId} aria-label={chinese ? seat.nameZh : seat.nameEn}
                checked={chosen} onChange={() => { onChange({ kind: 'character', seat }) }} />
              <StillFace seat={seat} size={60} theme={theme} mood="happy" />
            </label>
          })}
        </fieldset>}
        {open === 'letter' && <fieldset className={css.letters} disabled={disabled}>
          <legend>{t('pictureColor')}</legend>
          {LETTER_COLORS.map(([color, label], index) => <label key={color}>
            <input type="radio" name={`${group}-letter`} aria-label={t(label)} checked={value?.kind === 'letter' && value.color === index}
              onChange={() => { onChange({ kind: 'letter', color: index }) }} />
            <span className={css.letter} style={{ background: color }} aria-hidden="true">{firstLetter(name)}</span>
          </label>)}
        </fieldset>}
        {open === 'image' && <div className={css.own} data-over={over ? '' : undefined} {...dropArea}>
          {image === null
            ? <button type="button" className={css.drop} disabled={disabled} onClick={() => { file.current?.click() }}>
              <ImagePlus size={24} strokeWidth={1.6} aria-hidden="true" />
              <strong>{t('pictureDrop')}</strong>
              <span>{t('pictureDropHint')}</span>
            </button>
            : <>
              <div className={css.frame} title={t('pictureMove')}
                onPointerDown={(event) => {
                  if (disabled) return
                  event.currentTarget.setPointerCapture(event.pointerId)
                  drag.current = { x: event.clientX, y: event.clientY, from: image }
                }}
                onPointerMove={move} onPointerUp={() => { drag.current = null }} onPointerCancel={() => { drag.current = null }}>
                <img src={image.src} alt="" draggable={false} style={placement(image, FRAME)} />
              </div>
              <div className={css.tools}>
                <label>{t('pictureZoom')}
                  <input type="range" min={1} max={3} step={0.02} value={image.zoom} disabled={disabled}
                    onChange={(event) => { place({ ...image, zoom: Number(event.target.value) }) }} />
                </label>
                <button type="button" className={css.other} disabled={disabled} onClick={() => { file.current?.click() }}>
                  <ImagePlus size={14} aria-hidden="true" />{t('pictureOther')}
                </button>
              </div>
            </>}
          <input ref={file} hidden type="file" accept="image/*" aria-label={t('pictureDrop')}
            onChange={(event) => { void take(event.target.files?.[0]); event.target.value = '' }} />
        </div>}
        {open === 'image' && unreadable && <p role="alert" className={css.error}>{t('pictureUnreadable')}</p>}
      </div>
    </div>
  )
}
