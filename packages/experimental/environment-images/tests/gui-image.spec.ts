import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { PROFILE_POLICY } from '../../browser-use-env/src/policy.ts'
import { IMAGES_DIR, serviceProcessName, shippedRecipes } from './support.ts'

describe('env-gui image', () => {
  const { recipe, dockerfile } = shippedRecipes()['env-gui']

  it('carries the managed Chromium policy that browser-use-env requires, hashed into the build report', () => {
    expect(recipe.contextFiles).toContain('chromium-policy.json')
    expect(JSON.parse(readFileSync(`${IMAGES_DIR}env-gui/chromium-policy.json`, 'utf8'))).toMatchObject(PROFILE_POLICY)
  })

  it('turns off encrypted server names, which the egress proxy refuses on every HTTPS connection', () => {
    expect(JSON.parse(readFileSync(`${IMAGES_DIR}env-gui/chromium-policy.json`, 'utf8'))).toEqual({
      ...PROFILE_POLICY, EncryptedClientHelloEnabled: false,
    })
  })

  it('matches the committed env-gui build report policy digest and omits hardcoded proxy flags from browser argv', () => {
    const policyBytes = readFileSync(`${IMAGES_DIR}env-gui/chromium-policy.json`)
    const report = JSON.parse(readFileSync(`${IMAGES_DIR}reports/env-gui.json`, 'utf8')) as {
      contextFiles: Record<string, string>
    }
    expect(createHash('sha256').update(policyBytes).digest('hex')).toBe(report.contextFiles['chromium-policy.json'])
    const parsedPolicy = JSON.parse(policyBytes.toString('utf8')) as Record<string, unknown>
    expect(parsedPolicy).not.toHaveProperty('ProxyMode')
    expect(parsedPolicy).not.toHaveProperty('ProxyServer')
    expect(parsedPolicy).not.toHaveProperty('ProxyBypassList')
    const browser = recipe.lazyServices.find(service => service.name === 'browser')
    expect(browser?.argv.some(arg => arg.startsWith('--proxy-server') || arg.startsWith('--proxy-bypass-list'))).toBe(false)
  })

  it('installs the policy root-owned and read-only and never hands the policy directory to the agent user', () => {
    expect(dockerfile).toMatch(
      /^COPY --chown=root:root --chmod=0444 chromium-policy\.json \/etc\/chromium\/policies\/managed\/orsus-profile\.json$/m,
    )
    expect(dockerfile).not.toMatch(/chown[^\n]*agent[^\n]*policies/)
    const check = recipe.tools.find(tool => tool.name === 'chromium-policy')
    expect(check?.argv.join(' ')).toContain('test ! -w')
    expect(check?.argv.join(' ')).toContain('= root')
  })

  it('starts one unified lazy Chromium on DISPLAY=:99 with persistent /workspace/.chromium-profile and CDP on 9222', () => {
    const browser = recipe.lazyServices.find(service => service.name === 'browser')
    expect(browser?.argv.slice(0, 8)).toEqual([
      'env',
      'HOME=/tmp',
      'XDG_DATA_HOME=/tmp/gui-browser/xdg-data',
      'DISPLAY=:99',
      'DBUS_SESSION_BUS_ADDRESS=unix:path=/tmp/orsus-dbus.sock',
      'XDG_CONFIG_HOME=/workspace/.chromium-profile/.xdg-config',
      'XDG_CACHE_HOME=/tmp/gui-browser/xdg-cache',
      'chromium',
    ])
    expect(browser?.argv).toContain('--user-data-dir=/workspace/.chromium-profile')
    expect(browser?.argv).toContain('--remote-debugging-port=9222')
    expect(browser?.argv.some(arg => arg.includes('/tmp/gui-browser/profile'))).toBe(false)
    expect(browser?.argv.some(arg => arg.includes('/home/agent'))).toBe(false)
    expect(dockerfile).toContain('CHROMIUM_USER_DATA_DIR=/workspace/.chromium-profile')
    expect(dockerfile).toContain('novnc')
    expect(dockerfile).toContain('websockify')
  })

  it('gives the desktop and D-Bus activated helpers the same writable home and XDG directories', () => {
    for (const name of ['dbus', 'desktop']) {
      const service = recipe.lazyServices.find(service => service.name === name)
      expect(service?.argv[0]).toBe('env')
      expect(service?.argv).toEqual(expect.arrayContaining([
        'HOME=/tmp',
        'DISPLAY=:99',
        'XDG_CONFIG_HOME=/tmp/gui-desktop/xdg-config',
        'XDG_CACHE_HOME=/tmp/gui-desktop/xdg-cache',
        'XDG_DATA_HOME=/tmp/gui-desktop/xdg-data',
      ]))
    }
  })
})

describe('env-core image', () => {
  const { recipe, dockerfile } = shippedRecipes()['env-core']

  it('smoke-checks that the helper opens a pseudo-terminal', () => {
    expect(recipe.contextFiles).toContain('helper-terminal-smoke.mjs')
    expect(dockerfile).toMatch(/^COPY --chmod=0555 helper-terminal-smoke\.mjs \/opt\/orsus\/helper-terminal-smoke\.mjs$/m)
    expect(recipe.tools.find(tool => tool.name === 'helper-terminal')?.argv).toEqual(['node', '/opt/orsus/helper-terminal-smoke.mjs', '/opt/orsus/helper'])
  })

  it('copies the helper payload that carries the unpacked node-pty addon', () => {
    expect(dockerfile).toContain('COPY --from=helper-build /helper/dsh-ssh-helper/native /opt/orsus/native')
  })
})

describe('env-core scholar MCP bundle', () => {
  const { recipe, dockerfile } = shippedRecipes()['env-core']

  it('ships the bundle like the egress relay and parse-checks it in the image', () => {
    expect(recipe.contextFiles).toContain('scholar-mcp-server.mjs')
    expect(dockerfile).toMatch(/^COPY --chmod=0555 scholar-mcp-server\.mjs \/opt\/orsus\/scholar-mcp-server\.mjs$/m)
    expect(recipe.tools.find(tool => tool.name === 'scholar-mcp-server')?.argv).toEqual(['node', '--check', '/opt/orsus/scholar-mcp-server.mjs'])
  })
})

describe('env-gui policy directory', () => {
  it('creates the policy directories searchable before the read-only file is copied into them', () => {
    const { dockerfile } = shippedRecipes()['env-gui']
    expect(dockerfile.indexOf('chmod 0755 /etc/chromium /etc/chromium/policies /etc/chromium/policies/managed'))
      .toBeGreaterThan(-1)
    expect(dockerfile.indexOf('chmod 0755 /etc/chromium')).toBeLessThan(dockerfile.indexOf('COPY --chown=root:root --chmod=0444'))
  })

  it('names the process each lazy service leaves running, past a leading env and its variable arguments', () => {
    expect(shippedRecipes()['env-gui'].recipe.lazyServices.map(service => serviceProcessName(service.argv))).toEqual([
      'Xvfb',
      'dbus-daemon',
      'xfce4-session',
      'x11vnc',
      'websockify',
      'chromium',
    ])
    expect(serviceProcessName(['/usr/bin/Xvfb', ':99'])).toBe('Xvfb')
    expect(serviceProcessName(['env', 'A=1', 'B_2=x=y', '/usr/lib/chromium/chromium', 'FOO=not-a-variable-here'])).toBe('chromium')
  })
})

describe('Orsus Web in the built desktop image', () => {
  it('is added to every env-gui build, at the path the desktop-web service launches', () => {
    const script = readFileSync(`${IMAGES_DIR}build-local.sh`, 'utf8')
    expect(script).toContain('--file "$here/$name/web.Dockerfile"')
    const overlay = readFileSync(`${IMAGES_DIR}env-gui/web.Dockerfile`, 'utf8')
    expect(overlay).toMatch(/^COPY --chown=root:root --chmod=0555 orsus-web \/usr\/local\/bin\/orsus-web$/m)
    expect(overlay).toContain('gir1.2-webkit2-4.1')
    expect(overlay.trimEnd().endsWith('USER agent')).toBe(true)
    expect(readFileSync(new URL('../src/service.ts', import.meta.url), 'utf8')).toContain('/usr/local/bin/orsus-web')
  })
})
