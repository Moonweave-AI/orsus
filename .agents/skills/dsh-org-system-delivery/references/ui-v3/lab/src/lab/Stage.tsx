/** Device stage: the app runs in an iframe so media queries, dialogs and portals see the device viewport. */
import { appUrl } from '../shared.ts'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { DEVICE_SIZES, shared } from '../shared.ts'
import { useT } from '../i18n/index.ts'
import { usePrefs } from '../app/usePrefs.ts'
import css from './Lab.module.css'

export function Stage() {
  const t = useT()
  const prefs = usePrefs()
  const box = useRef<HTMLDivElement>(null)
  const [avail, setAvail] = useState<[number, number]>([0, 0])
  const [src] = useState(() => appUrl(location.hash || '#/home'))
  useLayoutEffect(() => {
    const el = box.current
    if (!el) return
    const ro = new ResizeObserver(() => { setAvail([el.clientWidth, el.clientHeight]) })
    ro.observe(el)
    setAvail([el.clientWidth, el.clientHeight])
    return () => { ro.disconnect() }
  }, [])
  useEffect(() => shared.lab.subscribe(() => { if (shared.lab.state.route && location.hash.slice(1) !== shared.lab.state.route) history.replaceState(null, '', '#' + shared.lab.state.route) }), [])
  const fit = prefs.device === 'fit'
  const [w, h] = fit ? avail : DEVICE_SIZES[prefs.device as Exclude<typeof prefs.device, 'fit'>]
  const pad = 24
  const scale = fit ? 1 : Math.min(1, (avail[0] - pad) / w, (avail[1] - pad - 22) / h)
  return (
    <div className={css.stage} ref={box} data-fit={fit || undefined}>
      <div className={css.deviceWrap} style={fit ? undefined : { width: w * scale, height: h * scale + 22 }}>
        <div className={css.deviceScale} style={fit ? undefined : { width: w, height: h, transform: `scale(${scale})` }}>
          <iframe className={css.frame} data-device={prefs.device} title={t('lab.title')} src={src} />
        </div>
        {!fit && <div className={css.deviceLabel}>{w}×{h}{scale < 1 ? ` · ${Math.round(scale * 100)}%` : ''}</div>}
      </div>
    </div>
  )
}
