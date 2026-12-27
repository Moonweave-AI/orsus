/** First-start guide: a greeting and a few short cards, shown once per version. */

import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReactNode } from 'react'
import type { SnapshotStore } from '@moonweaveai/orsus-client-store'
import type { InjectFace, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import {
  Button, CharacterScene, CliMark, ErrorBar, IconCalendarOutlineRegular, IconDocumentOutlineRegular, IconFolderKanbanOutlineRegular,
  IconFolderOpenOutlineRegular, IconHomeOutlineRegular, IconInboxOutlineRegular, IconMessagesOutlineRegular, IconSearchOutlineRegular,
  IconSendOutlineRegular, IconShieldCheckOutlineRegular, IconStopFillRegular,
} from '@moonweaveai/orsus-client-ui-primitives'
import type { SceneGuest, SceneTile } from '@moonweaveai/orsus-client-ui-primitives'
import type { WelcomeNoticeState, WelcomeNoticeStore } from './welcome-store.ts'
import type { en } from './locales.ts'
import { OnboardingModal } from './OnboardingModal.tsx'
import css from './WelcomeNotice.module.css'

/** Registration-side dependencies of {@link WelcomeNotice}. */
export interface WelcomeNoticeInjected {
  hooks: {
    /** Durable acknowledgement state. */
    welcome: SnapshotStore<WelcomeNoticeState>
  }
  /** Welcome acknowledgement controller. */
  controller: WelcomeNoticeStore
  /** Onboarding copy. */
  t: (key: keyof typeof en, params?: Record<string, number>) => string
}

/** Coordinator owner props plus this step's injected face. */
export type WelcomeNoticeProps =
  PropsRuntime<'settings.onboarding'> & InjectFace<WelcomeNoticeInjected>

interface GuideCard {
  readonly speechKey: keyof typeof en
  readonly titleKey: keyof typeof en
  readonly bodyKey: keyof typeof en
  readonly guests: readonly SceneGuest[]
  readonly tiles: readonly SceneTile[]
}

const CARDS: readonly [GuideCard, ...GuideCard[]] = [
  {
    speechKey: 'welcomeHello', titleKey: 'welcomeTitle', bodyKey: 'welcomeBody', tiles: [],
    guests: [
      { id: 'av20', size: 84, x: -196, y: 34, tilt: -6 }, { id: 'av09', size: 84, x: -100, y: 46, tilt: 4 },
      { id: 'av30', size: 84, x: 104, y: 46, tilt: -4 }, { id: 'av25', size: 84, x: 200, y: 34, tilt: 6 },
      { id: 'av05', size: 104, x: -242, y: -18, tilt: -8 }, { id: 'av19', size: 108, x: -146, y: -14, tilt: -3 },
      { id: 'av36', size: 124, x: -48, y: -10, tilt: 2 }, { id: 'av38', size: 118, x: 56, y: -12, tilt: -2 },
      { id: 'av40', size: 108, x: 152, y: -14, tilt: 4 }, { id: 'av22', size: 104, x: 244, y: -18, tilt: 8 },
    ],
  },
  {
    speechKey: 'guideModelSpeech', titleKey: 'guideModelTitle', bodyKey: 'guideModelBody',
    guests: [{ id: 'av36', size: 138, x: 0, y: -14 }],
    tiles: [
      { key: 'claude-code', x: -176, y: 58, icon: <CliMark id="claude-code" size={24} /> }, { key: 'codex', x: -116, y: 116, icon: <CliMark id="codex" size={24} /> },
      { key: 'gemini-cli', x: 116, y: 116, icon: <CliMark id="gemini-cli" size={24} /> }, { key: 'cursor', x: 176, y: 58, icon: <CliMark id="cursor" size={24} /> },
    ],
  },
  {
    speechKey: 'guideWorkSpeech', titleKey: 'guideWorkTitle', bodyKey: 'guideWorkBody',
    guests: [{ id: 'av22', size: 126, x: -58, y: -14, tilt: -3 }, { id: 'av20', size: 126, x: 58, y: -14, tilt: 3 }],
    tiles: [
      { key: 'folder', x: -168, y: 86, icon: <IconFolderOpenOutlineRegular size={22} /> },
      { key: 'send', x: 168, y: 86, icon: <IconSendOutlineRegular size={22} /> },
    ],
  },
  {
    speechKey: 'guideFriendsSpeech', titleKey: 'guideFriendsTitle', bodyKey: 'guideFriendsBody', tiles: [],
    guests: [
      { id: 'av10', size: 92, x: -132, y: 26, tilt: -5 }, { id: 'av28', size: 92, x: 132, y: 26, tilt: 5 },
      { id: 'av09', size: 116, x: -190, y: -14, tilt: -5 }, { id: 'av11', size: 116, x: -72, y: -14, tilt: -2 },
      { id: 'av12', size: 116, x: 72, y: -14, tilt: 2 }, { id: 'av13', size: 116, x: 190, y: -14, tilt: 5 },
    ],
  },
  {
    speechKey: 'guidePlacesSpeech', titleKey: 'guidePlacesTitle', bodyKey: 'guidePlacesBody',
    guests: [{ id: 'av05', size: 130, x: 0, y: -14 }],
    tiles: [
      { key: 'home', x: -214, y: 48, icon: <IconHomeOutlineRegular size={22} /> }, { key: 'inbox', x: -152, y: 80, icon: <IconInboxOutlineRegular size={22} /> },
      { key: 'messages', x: -98, y: 126, icon: <IconMessagesOutlineRegular size={22} /> }, { key: 'projects', x: 98, y: 126, icon: <IconFolderKanbanOutlineRegular size={22} /> },
      { key: 'pages', x: 152, y: 80, icon: <IconDocumentOutlineRegular size={22} /> }, { key: 'calendar', x: 214, y: 48, icon: <IconCalendarOutlineRegular size={22} /> },
      { key: 'search', x: 226, y: 122, icon: <IconSearchOutlineRegular size={22} /> },
    ],
  },
  {
    speechKey: 'guideRulesSpeech', titleKey: 'guideRulesTitle', bodyKey: 'guideRulesBody',
    guests: [{ id: 'av40', size: 126, x: -58, y: -14, tilt: -3 }, { id: 'av38', size: 126, x: 58, y: -14, tilt: 3 }],
    tiles: [
      { key: 'access', x: -168, y: 86, icon: <IconShieldCheckOutlineRegular size={22} /> },
      { key: 'stop', x: 168, y: 86, icon: <IconStopFillRegular size={22} /> },
    ],
  },
]

/**
 * Render the guide until its version is acknowledged. Finishing and skipping both acknowledge it.
 * @param props - settings-shell owner state and welcome dependencies.
 * @returns the guide or null while the step decides not to show.
 */
export function WelcomeNotice(props: WelcomeNoticeProps): ReactNode {
  const { complete, controller, useWelcome, t } = props
  const state = useWelcome(snapshot => snapshot)
  const [at, setAt] = useState(0)
  const finished = useRef(false)
  const finish = useCallback((): void => {
    if (finished.current) return
    finished.current = true
    complete()
  }, [complete])

  useEffect(() => {
    if (state.status === 'idle') void controller.load()
  }, [controller, state.status])

  useEffect(() => {
    if (state.acknowledged) finish()
  }, [finish, state.acknowledged])

  if (state.status === 'idle' || state.status === 'loading' || state.acknowledged) return null

  const acknowledge = async (): Promise<void> => {
    if (await controller.acknowledge()) finish()
  }
  const card = CARDS[at] ?? CARDS[0]
  const last = at === CARDS.length - 1
  const saving = state.status === 'saving'

  return (
    <OnboardingModal
      title={t(card.titleKey)}
      focusTitle
      picture={<CharacterScene key={at} guests={card.guests} tiles={card.tiles} speech={t(card.speechKey)} />}
    >
      <p className={css.copy}>{t(card.bodyKey)}</p>
      {state.error === null ? null : <ErrorBar>{t('welcomeError')}</ErrorBar>}
      <div className={css.dots} role="img" aria-label={t('welcomeProgress', { current: at + 1, total: CARDS.length })}>
        {CARDS.map((entry, index) => <i key={entry.titleKey} data-on={index === at} />)}
      </div>
      <div className={css.actions}>
        {last ? <span /> : <Button variant="ghost" disabled={saving} onClick={() => { void acknowledge() }}>{t('welcomeSkip')}</Button>}
        <span className={css.steps}>
          {at === 0 ? null : <Button disabled={saving} onClick={() => { setAt(at - 1) }}>{t('welcomeBack')}</Button>}
          <Button variant="primary" className={css.primary} disabled={saving} onClick={() => { if (last) void acknowledge(); else setAt(at + 1) }}>
            {t(last ? 'welcomeContinue' : at === 0 ? 'welcomeStart' : 'welcomeNext')}
          </Button>
        </span>
      </div>
    </OnboardingModal>
  )
}
