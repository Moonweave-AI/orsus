/** Human & agent avatar renderer supporting HTTP(S) and data:image/* photo URLs with graceful monogram fallback. */
import { useEffect, useState, type ReactNode } from 'react'
import { kit } from '@moonweaveai/orsus-client-ui-primitives'
import css from './Org.module.css'

const { PersonAvatar } = kit

/**
 * Whether `value` is a supported HTTP(S) or `data:image/*` avatar URL.
 * @param value - candidate avatar string.
 * @returns true when `value` should render as an `<img>` element.
 */
export function isImageAvatarUrl(value: string | undefined): value is string {
  if (value === undefined) return false
  const trimmed = value.trim()
  return /^https?:\/\//iu.test(trimmed) || /^data:image\//iu.test(trimmed)
}

/**
 * Render a person or agent avatar. For humans with an HTTP(S) or `data:image/*` avatar URL,
 * renders a real `<img>` element and falls back to the monogram {@link PersonAvatar} on load failure.
 * @param props - identity, optional avatar URL/spec, size, and presence props.
 * @returns the rendered avatar element.
 */
export function MemberAvatar({
  id,
  name,
  kind = 'human',
  avatar,
  size = 28,
  online = false,
  presence = false,
  live,
  holdsAtRest,
}: {
  readonly id?: string | undefined
  readonly name: string
  readonly kind?: 'human' | 'agent' | undefined
  readonly avatar?: string | undefined
  readonly size?: number | undefined
  readonly online?: boolean | undefined
  readonly presence?: boolean | undefined
  readonly live?: boolean | undefined
  readonly holdsAtRest?: boolean | undefined
}): ReactNode {
  const [imgFailed, setImgFailed] = useState(false)
  useEffect(() => {
    setImgFailed(false)
  }, [avatar])

  if (kind === 'human' && isImageAvatarUrl(avatar) && !imgFailed) {
    return (
      <span
        className={css.photoAvatarWrap}
        style={{ width: size, height: size }}
        role="img"
        aria-label={name}
      >
        <img
          src={avatar}
          alt=""
          className={css.photoAvatar}
          width={size}
          height={size}
          draggable={false}
          referrerPolicy="no-referrer"
          onError={() => { setImgFailed(true) }}
        />
      </span>
    )
  }

  return (
    <PersonAvatar
      id={id}
      kind={kind}
      name={name}
      avatar={avatar}
      size={size}
      online={online}
      presence={presence}
      {...(live === undefined ? {} : { live })}
      {...(holdsAtRest === undefined ? {} : { holdsAtRest })}
    />
  )
}
