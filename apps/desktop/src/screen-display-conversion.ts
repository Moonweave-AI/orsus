/**
 * Match the display a computer-use driver names with one of Electron's displays, whose positions are device
 * independent (DIP). The drivers name a display by their own origin: Windows divides each display's physical origin
 * by that display's scale, X11 reports physical pixels, and macOS and Wayland already report DIP. With two screens of
 * different scaling on Windows these origins differ from Electron's, so matching DIP bounds alone picks the wrong one.
 * @module screen-display-conversion
 */

interface Point {
  readonly x: number
  readonly y: number
}

/** The part of an Electron display the conversion reads. */
export interface ConvertibleDisplay {
  readonly id: number
  readonly bounds: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly scaleFactor: number
}

/** The display a driver origin names, and the factor that turns the driver's local positions into DIP. */
export interface DriverDisplayMatch<D extends ConvertibleDisplay> {
  readonly display: D
  readonly pointScale: number
}

function near(a: Point, b: Point): boolean {
  return Math.abs(a.x - b.x) <= 1 && Math.abs(a.y - b.y) <= 1
}

/**
 * Find the Electron display a driver's display origin stands for.
 * @param origin - display origin as the driver reports it.
 * @param displays - Electron's displays.
 * @param platform - operating system, which decides the driver's units.
 * @param dipToScreenPoint - Electron's `screen.dipToScreenPoint`; Windows and Linux only.
 * @returns the display and point factor, or `undefined` when no display has that origin.
 */
export function driverDisplayToDip<D extends ConvertibleDisplay>(
  origin: Point,
  displays: readonly D[],
  platform: NodeJS.Platform,
  dipToScreenPoint?: (point: Point) => Point,
): DriverDisplayMatch<D> | undefined {
  if (dipToScreenPoint !== undefined && (platform === 'win32' || platform === 'linux')) {
    for (const display of displays) {
      const { x, y } = display.bounds
      const physical = dipToScreenPoint({ x, y })
      if (platform === 'win32') {
        if (near({ x: physical.x / display.scaleFactor, y: physical.y / display.scaleFactor }, origin)) {
          return { display, pointScale: 1 }
        }
        continue
      }
      // Only an X11 session converts; under Wayland the driver already reports DIP.
      const converts = Math.abs(dipToScreenPoint({ x: x + 100, y }).x - physical.x - 100) > 1
      if (converts && near(physical, origin)) return { display, pointScale: 1 / display.scaleFactor }
    }
  }
  const display = displays.find(item => near(item.bounds, origin))
  return display === undefined ? undefined : { display, pointScale: 1 }
}
