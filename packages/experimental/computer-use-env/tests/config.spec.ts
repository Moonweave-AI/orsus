/** Settings validation, resolution, and the display stack they select. */
import { describe, expect, it } from 'vitest'
import { Config, resolveConfig } from '../src/config.ts'
import { desktopEnv, planStack } from '../src/desktop.ts'

describe('resolveConfig', () => {
  it('defaults to the interpreter that provides gi in env-gui and allows an explicit override', () => {
    expect(resolveConfig(Config({})).pythonCommand).toBe('/usr/bin/python3')
    expect(resolveConfig(Config({ pythonCommand: '/opt/python-with-gi' })).pythonCommand).toBe('/opt/python-with-gi')
  })

  it('defaults to an X display driven by xdotool', () => {
    const config = resolveConfig(Config({}))
    expect(config).toMatchObject({ display: 'x11', displayName: ':99', inputBackend: 'xdotool', width: 1280, height: 800, idleStopMs: 600_000 })
    expect(Object.isFrozen(config)).toBe(true)
  })

  it('selects ydotool for a Wayland display unless told otherwise', () => {
    expect(resolveConfig(Config({ display: 'wayland', displayName: 'wayland-1' })).inputBackend).toBe('ydotool')
    expect(resolveConfig(Config({ inputBackend: 'ydotool' })).inputBackend).toBe('ydotool')
  })

  it.each([
    [{ runtimeDir: 'relative' }, 'runtimeDir'],
    [{ runtimeDir: '/' }, 'runtimeDir'],
    [{ displayName: 'wayland-1' }, 'displayName'],
    [{ display: 'wayland' as const, displayName: ':99' }, 'displayName'],
    [{ display: 'wayland' as const, displayName: 'wayland-1', inputBackend: 'xdotool' as const }, 'xdotool'],
  ])('fails loudly for %j', (input, field) => {
    expect(() => resolveConfig(Config(input))).toThrow(field)
  })

  it('rejects out-of-range numbers and blank commands in the schema', () => {
    expect(() => Config({ vncPort: 70_000 })).toThrow()
    expect(() => Config({ idleStopMs: 0 })).toThrow()
    expect(() => Config({ xvfbCommand: ' ' })).toThrow()
  })
})

describe('planStack', () => {
  it('runs Xvfb, a session bus, the desktop session, and a loopback VNC server for x11', () => {
    const config = resolveConfig(Config({ vncPort: 5911 }))
    const plan = planStack(config)
    expect(plan.first.map(process => process.argv[0])).toEqual(['dbus-daemon', 'Xvfb'])
    expect(plan.first[1]?.argv).toContain('1280x800x24')
    expect(plan.probe[0]).toBe('xdotool')
    expect(plan.second.map(process => process.argv[0])).toEqual(['startxfce4', 'x11vnc'])
    expect(plan.second[1]?.argv).toEqual(expect.arrayContaining(['-localhost', '5911']))
    expect(desktopEnv(config)).toMatchObject({
      DISPLAY: ':99', XDG_RUNTIME_DIR: '/tmp/cantilune-desktop', HOME: '/tmp/cantilune-desktop/home', XDG_CONFIG_HOME: '/tmp/cantilune-desktop/home/.config',
      XDG_CACHE_HOME: '/tmp/cantilune-desktop/home/.cache', XDG_DATA_HOME: '/tmp/cantilune-desktop/home/.local/share',
    })
  })

  it('runs a headless compositor, the input daemon, and wayvnc for wayland', () => {
    const config = resolveConfig(Config({ display: 'wayland', displayName: 'wayland-1' }))
    const plan = planStack(config)
    expect(plan.first.map(process => process.argv[0])).toEqual(['dbus-daemon', 'sway', 'ydotoold'])
    expect(plan.probe[0]).toBe('grim')
    expect(plan.second[0]?.argv).toEqual(['wayvnc', '127.0.0.1', '5900'])
    expect(desktopEnv(config)).toMatchObject({ WAYLAND_DISPLAY: 'wayland-1', WLR_BACKENDS: 'headless' })
  })
})
