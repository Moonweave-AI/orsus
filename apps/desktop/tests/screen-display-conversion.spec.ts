import { describe, expect, it } from 'vitest'
import { driverDisplayToDip, type ConvertibleDisplay } from '../src/screen-display-conversion.ts'

/** Windows with a 1920x1080 100% primary at 0,0 and a 2560x1440 screen right of it at `scale`. */
function windows(scale: number) {
  const second = { id: 2, bounds: { x: 1920, y: 0, width: Math.round(2560 / scale), height: Math.round(1440 / scale) }, scaleFactor: scale }
  const displays: ConvertibleDisplay[] = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 }, second]
  const dipToScreen = (point: { x: number; y: number }) => point.x >= 1920
    ? { x: 1920 + (point.x - 1920) * scale, y: point.y * scale }
    : point
  return { displays, dipToScreen }
}

describe('driver display conversion', () => {
  it.each([1.25, 1.5, 1.75, 2])('finds the second Windows screen at %s scaling', (scale) => {
    const { displays, dipToScreen } = windows(scale)
    // The driver divides the physical origin by the display's own scale.
    const match = driverDisplayToDip({ x: 1920 / scale, y: 0 }, displays, 'win32', dipToScreen)
    expect(match).toMatchObject({ display: { id: 2 }, pointScale: 1 })
    expect(driverDisplayToDip({ x: 0, y: 0 }, displays, 'win32', dipToScreen)?.display.id).toBe(1)
  })

  it.each([1.25, 1.5, 1.75, 2])('finds a 100%% screen left of a %s primary', (scale) => {
    const displays = [
      { id: 1, bounds: { x: 0, y: 0, width: 1707, height: 960 }, scaleFactor: scale },
      { id: 2, bounds: { x: -1920, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
    ]
    const match = driverDisplayToDip({ x: -1920, y: 0 }, displays, 'win32', point => point.x < 0 ? point : { x: point.x * scale, y: point.y * scale })
    expect(match?.display.id).toBe(2)
  })

  it('turns X11 physical positions into DIP and leaves Wayland and macOS positions alone', () => {
    const displays = [
      { id: 1, bounds: { x: 0, y: 0, width: 960, height: 540 }, scaleFactor: 2 },
      { id: 2, bounds: { x: 960, y: 0, width: 960, height: 540 }, scaleFactor: 2 },
    ]
    const x11 = (point: { x: number; y: number }) => ({ x: point.x * 2, y: point.y * 2 })
    expect(driverDisplayToDip({ x: 1920, y: 0 }, displays, 'linux', x11)).toMatchObject({ display: { id: 2 }, pointScale: 0.5 })
    expect(driverDisplayToDip({ x: 960, y: 0 }, displays, 'linux', point => point)).toMatchObject({ display: { id: 2 }, pointScale: 1 })
    expect(driverDisplayToDip({ x: 960, y: 0 }, displays, 'darwin')).toMatchObject({ display: { id: 2 }, pointScale: 1 })
    expect(driverDisplayToDip({ x: 5000, y: 0 }, displays, 'darwin')).toBeUndefined()
  })
})
