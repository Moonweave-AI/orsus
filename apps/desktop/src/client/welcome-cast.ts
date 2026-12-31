/** Who looks over the card of the welcome window, and how, for each step. */
import type { AnimeActivity } from '@moonweaveai/orsus-client-ui-primitives/src/avatar/anime-avatar.tsx'
import type { SceneGuest } from '@moonweaveai/orsus-client-ui-primitives/src/CharacterScene.tsx'
import type { DesktopLocale } from '../locale.ts'

type Speech = Extract<keyof DesktopLocale['messages'], `welcomeSay${string}`>

/** Situation that decides the words and the faces. */
export type WelcomeMoment =
  | 'hello' | 'bye' | 'offline' | 'back' | 'new' | 'oops' | 'rest' | 'opening' | 'waiting' | 'almost' | 'late' | 'failed'
  | 'forgot' | 'key' | 'keyWorks' | 'keyFailed' | 'name'

const SPEECH: Readonly<Record<WelcomeMoment, Speech>> = {
  hello: 'welcomeSayHello', bye: 'welcomeSayBye', offline: 'welcomeSayOffline', back: 'welcomeSayBack', new: 'welcomeSayNew',
  oops: 'welcomeSayOops', rest: 'welcomeSayRest', opening: 'welcomeSayOpening', waiting: 'welcomeSayWaiting', almost: 'welcomeSayAlmost',
  late: 'welcomeSayLate', failed: 'welcomeSayFailed', forgot: 'welcomeSayForgot', key: 'welcomeSayKey', keyWorks: 'welcomeSayKeyWorks',
  keyFailed: 'welcomeSayKeyFailed', name: 'welcomeSayName',
}

const CROWD: readonly SceneGuest[] = [
  { id: 'av20', size: 74, x: -104, y: 44, tilt: -5 }, { id: 'av09', size: 74, x: -34, y: 58, tilt: 3 },
  { id: 'av30', size: 74, x: 38, y: 58, tilt: -3 }, { id: 'av25', size: 74, x: 106, y: 44, tilt: 5 },
  { id: 'av05', size: 98, x: -156, y: -12, tilt: -7 }, { id: 'av19', size: 100, x: -78, y: -10, tilt: -3 },
  { id: 'av38', size: 100, x: 80, y: -10, tilt: 3 }, { id: 'av22', size: 98, x: 158, y: -12, tilt: 7 },
  { id: 'av36', size: 114, x: 0, y: -10 },
]

const pair = (left: string, right: string, activity?: AnimeActivity): readonly SceneGuest[] => [
  { id: left, size: 112, x: -62, y: -11, tilt: -3, activity }, { id: right, size: 112, x: 62, y: -11, tilt: 3, activity },
]

const one = (id: string, activity?: AnimeActivity): readonly SceneGuest[] => [{ id, size: 124, x: 0, y: -12, activity }]

const GUESTS: Readonly<Record<WelcomeMoment, readonly SceneGuest[]>> = {
  hello: CROWD, bye: CROWD, offline: CROWD.map(guest => ({ ...guest, activity: 'paused' })),
  back: pair('av36', 'av22'), new: pair('av38', 'av19'),
  oops: pair('av36', 'av22', 'blocked'), rest: pair('av36', 'av22', 'paused'),
  opening: one('av36', 'listening'), waiting: pair('av36', 'av22', 'reading'), almost: one('av36', 'done'),
  late: one('av36', 'paused'), failed: one('av36', 'blocked'),
  forgot: one('av05'), key: one('av19'), keyWorks: one('av19', 'done'), keyFailed: one('av19', 'thinking'), name: pair('av38', 'av19'),
}

/**
 * Choose the characters and their words.
 * @param moment - what is happening on the page.
 * @param chosen - character that a new person picked as their picture.
 * @returns the guests of the scene and the text key of the speech bubble.
 */
export function welcomeCast(moment: WelcomeMoment, chosen: string | null = null): { guests: readonly SceneGuest[]; speech: Speech } {
  return { guests: moment === 'name' && chosen !== null ? one(chosen, 'done') : GUESTS[moment], speech: SPEECH[moment] }
}
