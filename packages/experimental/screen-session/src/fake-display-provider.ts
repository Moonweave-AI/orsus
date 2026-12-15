/**
 * Deterministic in-memory {@link ScreenDisplayProvider} for keyless unit tests,
 * recorded-session snapshots, and downstream computer-use harnesses.
 * @module @moonweaveai/orsus-experimental-screen-session/fake-display-provider
 */

import { systemClock, type Clock } from '@moonweaveai/orsus-util-time'
import { ScreenSessionError } from './errors.ts'
import {
  DisplayId,
  type DisplayFrame,
  type DisplayInfo,
  type DisplayInputAction,
  type DisplayInputReceipt,
  type ScreenDisplayProvider,
  type ScreenMark,
} from './types.ts'

/** Canonical 1x1 transparent PNG fixture encoded as base64. */
export const FAKE_DISPLAY_FRAME_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

/** Default single primary display exposed by {@link FakeDisplayProvider} when none are supplied. */
export const DEFAULT_FAKE_DISPLAY: DisplayInfo = Object.freeze({
  id: DisplayId('display-1'),
  name: 'Fixture Primary Display',
  bounds: Object.freeze({ x: 0, y: 0, width: 1440, height: 900 }),
  scaleFactor: 2,
  primary: true,
})

/** One recorded input dispatch captured by {@link FakeDisplayProvider}. */
export interface RecordedDisplayInput {
  /** Target display id. */
  readonly displayId: DisplayId
  /** Exact input action dispatched. */
  readonly action: DisplayInputAction
  /** Epoch milliseconds at dispatch. */
  readonly at: number
}

/** One recorded overlay annotation call captured by {@link FakeDisplayProvider}. */
export interface RecordedDisplayAnnotation {
  /** Target display id. */
  readonly displayId: DisplayId
  /** Marks passed to `annotate()`. */
  readonly marks: readonly ScreenMark[]
  /** Epoch milliseconds at annotation. */
  readonly at: number
}

/** Configuration accepted by {@link FakeDisplayProvider}. */
export interface FakeDisplayProviderOptions {
  /** Provider diagnostic name; defaults to `'fake-display'`. */
  readonly name?: string
  /** Attached displays exposed by `listDisplays()`; defaults to `[DEFAULT_FAKE_DISPLAY]`. */
  readonly displays?: readonly DisplayInfo[]
  /** Display id currently under the pointer; defaults to the first primary or first attached display. */
  readonly pointerDisplayId?: DisplayId
  /** Deterministic base64 PNG frame returned by `capture()`; defaults to {@link FAKE_DISPLAY_FRAME_PNG_BASE64}. */
  readonly frameBase64?: string
  /** Clock used to stamp captures and recorded inputs; defaults to `systemClock`. */
  readonly clock?: Clock
  /** Whether `dispatchInput()` reports `verified: true`; defaults to `false` to mirror live CUA dispatch. */
  readonly verifiedByDefault?: boolean
}

/**
 * Deterministic in-memory {@link ScreenDisplayProvider} returning fixture frames and
 * recording every capture, input dispatch, and annotation call in order.
 */
export class FakeDisplayProvider implements ScreenDisplayProvider {
  /** Provider name for diagnostics. */
  readonly name: string
  /** Captured display ids in chronological order. */
  readonly captures: DisplayId[] = []
  /** Recorded display input actions in chronological order. */
  readonly inputs: RecordedDisplayInput[] = []
  /** Recorded overlay annotations in chronological order. */
  readonly annotations: RecordedDisplayAnnotation[] = []

  private readonly displayList: DisplayInfo[]
  private pointerDisplay: DisplayId | undefined
  private readonly frameBase64: string
  private readonly clock: Clock
  private readonly verifiedByDefault: boolean

  /**
   * @param options - optional display list, pointer display, frame fixture, and clock.
   */
  constructor(options: FakeDisplayProviderOptions = {}) {
    this.name = options.name ?? 'fake-display'
    this.displayList = options.displays === undefined
      ? [{ ...DEFAULT_FAKE_DISPLAY, bounds: { ...DEFAULT_FAKE_DISPLAY.bounds } }]
      : options.displays.map(display => ({ ...display, bounds: { ...display.bounds } }))
    this.pointerDisplay = options.pointerDisplayId
      ?? this.displayList.find(display => display.primary)?.id
      ?? this.displayList[0]?.id
    this.frameBase64 = options.frameBase64 ?? FAKE_DISPLAY_FRAME_PNG_BASE64
    this.clock = options.clock ?? systemClock
    this.verifiedByDefault = options.verifiedByDefault ?? false
  }

  /**
   * Move the simulated pointer onto another attached display (or `undefined` for no display).
   * @param displayId - target display id or `undefined`.
   */
  setPointerDisplay(displayId: DisplayId | undefined): void {
    this.pointerDisplay = displayId
  }

  listDisplays(): readonly DisplayInfo[] {
    return this.displayList.map(display => ({ ...display, bounds: { ...display.bounds } }))
  }

  displayUnderPointer(): DisplayInfo | undefined {
    if (this.pointerDisplay === undefined) return undefined
    const found = this.displayList.find(display => display.id === this.pointerDisplay)
    return found === undefined ? undefined : { ...found, bounds: { ...found.bounds } }
  }

  capture(displayId: DisplayId): Promise<DisplayFrame> {
    const display = this.findDisplay(displayId)
    if (display === undefined) return Promise.reject(this.missingDisplayError(displayId))
    this.captures.push(displayId)
    return Promise.resolve({
      displayId: display.id,
      mimeType: 'image/png',
      dataBase64: this.frameBase64,
      width: Math.round(display.bounds.width * display.scaleFactor),
      height: Math.round(display.bounds.height * display.scaleFactor),
      scaleFactor: display.scaleFactor,
      capturedAt: this.clock.now().getTime(),
    })
  }

  dispatchInput(displayId: DisplayId, action: DisplayInputAction): Promise<DisplayInputReceipt> {
    if (this.findDisplay(displayId) === undefined) return Promise.reject(this.missingDisplayError(displayId))
    this.inputs.push({
      displayId,
      action: { ...action },
      at: this.clock.now().getTime(),
    })
    return Promise.resolve({
      dispatched: true,
      verified: this.verifiedByDefault,
      tier: action.tier ?? 1,
    })
  }

  annotate(displayId: DisplayId, marks: readonly ScreenMark[]): Promise<readonly ScreenMark[]> {
    if (this.findDisplay(displayId) === undefined) return Promise.reject(this.missingDisplayError(displayId))
    const copied = marks.map(mark => ({ ...mark }))
    this.annotations.push({
      displayId,
      marks: copied,
      at: this.clock.now().getTime(),
    })
    return Promise.resolve(copied)
  }

  private findDisplay(displayId: DisplayId): DisplayInfo | undefined {
    return this.displayList.find(item => item.id === displayId)
  }

  private missingDisplayError(displayId: DisplayId): ScreenSessionError {
    return new ScreenSessionError(
      `Display "${displayId}" does not exist on fake provider "${this.name}".`,
      'SCREEN_DISPLAY_NOT_FOUND',
      { displayId },
    )
  }
}
