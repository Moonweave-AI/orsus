import { describe, expect, it } from 'vitest'
import { detectSystemProxyEnv } from '../src/index.ts'

describe('detectSystemProxyEnv', () => {
  it('parses enabled macOS scutil --proxy HTTP, HTTPS, and normalized ExceptionsList', () => {
    const sample = `<dictionary> {
  ExceptionsList : <array> {
    0 : 192.168.0.0/16
    1 : 10.0.0.0/8
    2 : 127.0.0.1
    3 : localhost
    4 : *.local
    5 : <local>
  }
  HTTPEnable : 1
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7890
  HTTPSProxy : 127.0.0.1
}`
    const detected = detectSystemProxyEnv('darwin', () => sample)
    expect(detected).toEqual({
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: '127.0.0.1,localhost,.local',
    })
  })

  it('returns empty when macOS proxy switches are disabled or scutil fails', () => {
    const disabled = `<dictionary> {
  HTTPEnable : 0
  HTTPPort : 7890
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 0
}`
    expect(detectSystemProxyEnv('darwin', () => disabled)).toEqual({})
    expect(detectSystemProxyEnv('darwin', () => { throw new Error('missing scutil') })).toEqual({})
  })

  it('parses enabled Windows registry ProxyServer and ProxyOverride', () => {
    const sample = `
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    localhost;*.corp.local;<local>
`
    expect(detectSystemProxyEnv('win32', () => sample)).toEqual({
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7890',
      NO_PROXY: 'localhost,.corp.local',
    })
  })

  it('parses scheme-specific Windows ProxyServer values and returns empty for unsupported platforms', () => {
    const sample = `
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=10.0.0.2:8080;https=10.0.0.2:8443
`
    expect(detectSystemProxyEnv('win32', () => sample)).toEqual({
      HTTP_PROXY: 'http://10.0.0.2:8080',
      HTTPS_PROXY: 'http://10.0.0.2:8443',
    })
    expect(detectSystemProxyEnv('freebsd', () => sample)).toEqual({})
  })

  it('parses manual Linux gsettings proxy entries and ignores non-manual mode', () => {
    const manual = `
org.gnome.system.proxy mode 'manual'
org.gnome.system.proxy ignore-hosts ['localhost', '127.0.0.0/8', '*.local']
org.gnome.system.proxy.http host '127.0.0.1'
org.gnome.system.proxy.http port 7890
org.gnome.system.proxy.https host '127.0.0.1'
org.gnome.system.proxy.https port 7891
`
    expect(detectSystemProxyEnv('linux', () => manual)).toEqual({
      HTTP_PROXY: 'http://127.0.0.1:7890',
      HTTPS_PROXY: 'http://127.0.0.1:7891',
      NO_PROXY: 'localhost,.local',
    })
    const noneMode = 'org.gnome.system.proxy mode \'none\'\norg.gnome.system.proxy.http host \'127.0.0.1\'\norg.gnome.system.proxy.http port 7890'
    expect(detectSystemProxyEnv('linux', () => noneMode)).toEqual({})
  })
})
