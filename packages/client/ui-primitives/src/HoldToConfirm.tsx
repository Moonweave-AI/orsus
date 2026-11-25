/** Destructive action requiring an uninterrupted pointer or keyboard hold. */
import { useEffect, useRef, useState } from 'react'
import { Button } from './Button.tsx'
import css from './Button.module.css'

/** Render an accessible hold action. Releasing the control early cancels confirmation.
 * @param props - localized hold instruction, availability, and confirmed action.
 * @returns a focusable confirmation button.
 */
export function HoldToConfirm({ label, disabled = false, onConfirm }: {
  label: string
  disabled?: boolean
  onConfirm: () => void
}) {
  const timer = useRef<ReturnType<typeof setTimeout>>()
  const current = useRef(onConfirm)
  current.current = onConfirm
  const [holding, setHolding] = useState(false)
  function cancel() {
    clearTimeout(timer.current)
    timer.current = undefined
    setHolding(false)
  }
  function start() {
    if (disabled || timer.current !== undefined) return
    setHolding(true)
    timer.current = setTimeout(() => {
      cancel()
      current.current()
    }, 1000)
  }
  useEffect(() => {
    if (disabled) cancel()
    window.addEventListener('blur', cancel)
    return () => { clearTimeout(timer.current); window.removeEventListener('blur', cancel) }
  }, [disabled])
  return <Button className={css.hold} data-holding={holding} disabled={disabled}
    onPointerDown={(event) => { if (event.button === 0) start() }} onPointerUp={cancel}
    onPointerCancel={cancel} onPointerLeave={cancel} onBlur={cancel}
    onKeyDown={(event) => {
      if (event.key === ' ' || event.key === 'Enter') {
        event.preventDefault()
        if (!event.repeat) start()
      }
    }} onKeyUp={(event) => { if (event.key === ' ' || event.key === 'Enter') cancel() }}>
    {label}
  </Button>
}
