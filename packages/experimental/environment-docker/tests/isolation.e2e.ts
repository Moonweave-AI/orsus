/**
 * Opt-in isolation probes against real Docker and rootless Podman Engines: no privilege, no host
 * network, no default egress, dropped capabilities, a read-only root, and no view of the Host, the
 * Engine socket, or another environment's volume. Skips cleanly without a runtime or `ORSUS_ENV_IMAGE`.
 */
import { homedir } from 'node:os'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { discoverTargets, openStack, rawGet, type Stack } from './support/runtime.ts'

const targets = await discoverTargets()

for (const target of targets) {
  describe.skipIf(!target.ready)(`isolation probes on ${target.kind}${target.skipReason === undefined ? '' : ` (skipped: ${target.skipReason})`}`, () => {
    let stack: Stack
    let first: { id: string; name: string }
    let second: { id: string; name: string }

    async function sh(container: string, script: string, user?: string): Promise<{ exitCode: number; stdout: string }> {
      const result = await stack.engine.exec(container, ['bash', '-c', script], user === undefined ? {} : { user })
      return { exitCode: result.exitCode, stdout: result.stdout }
    }

    beforeAll(async () => {
      stack = await openStack(target)
      for (const slot of ['first', 'second'] as const) {
        const record = await stack.provision()
        const lease = await stack.ctx.environments.lease(record.id, { id: `probe-${slot}`, kind: 'system', priority: 'work' })
        // The probes run Engine execs against running containers; the helper session stays open until teardown.
        void lease
        const entry = { id: record.id, name: `${stack.prefix}-${record.id}` }
        if (slot === 'first') first = entry
        else second = entry
      }
    }, 300_000)

    afterAll(async () => {
      await stack.close()
    }, 120_000)

    it('runs unprivileged as a non-root user with every capability dropped and confinement profiles on', async () => {
      expect((await sh(first.name, 'id -u')).stdout.trim()).not.toBe('0')
      for (const user of [undefined, '0']) {
        const status = (await sh(first.name, 'cat /proc/self/status', user)).stdout
        expect(status).toMatch(/^CapEff:\s+0+$/mu)
        expect(status).toMatch(/^CapBnd:\s+0+$/mu)
        expect(status).toMatch(/^NoNewPrivs:\s+1$/mu)
        expect(status).toMatch(/^Seccomp:\s+2$/mu)
      }
      const host = ((await rawGet(target.socketPath as string, `/containers/${first.name}/json`)).HostConfig) as Record<string, unknown>
      expect(host.Privileged).toBe(false)
      expect(host.ReadonlyRootfs).toBe(true)
      expect(JSON.stringify(host.SecurityOpt)).toContain('no-new-privileges')
      expect(JSON.stringify(host.SecurityOpt)).not.toContain('unconfined')
    })

    it('cannot gain privilege: mounting and kernel interfaces are refused even as root', async () => {
      expect((await sh(first.name, 'mount -t tmpfs none /mnt', '0')).exitCode).not.toBe(0)
      expect((await sh(first.name, 'echo b > /proc/sysrq-trigger', '0')).exitCode).not.toBe(0)
      expect((await sh(first.name, 'chown 0:0 /workspace', '0')).exitCode).not.toBe(0)
    })

    it('is not on the host network and sits on an internal network with no default route', async () => {
      const container = await rawGet(target.socketPath as string, `/containers/${first.name}/json`)
      const networks = Object.keys(((container.NetworkSettings as Record<string, unknown>).Networks) as Record<string, unknown>)
      expect(networks).toEqual([`${stack.prefix}-net-${first.id}`])
      expect((container.HostConfig as Record<string, unknown>).NetworkMode).not.toBe('host')
      const network = await rawGet(target.socketPath as string, `/networks/${networks[0]}`)
      expect(network.Internal).toBe(true)
      const interfaces = (await sh(first.name, 'ls /sys/class/net')).stdout.split(/\s+/u).filter(entry => entry !== '')
      expect(interfaces.sort()).toEqual(['eth0', 'lo'])
    })

    it('has no default egress: no default route, no DNS, and public addresses are unreachable', async () => {
      const route = (await sh(first.name, 'cat /proc/net/route')).stdout
      expect(route.split('\n').slice(1).filter(line => /^\S+\s+00000000\s+\S+\s+\S+\s+\S+\s+\S+\s+\S+\s+00000000/u.test(line))).toEqual([])
      expect((await sh(first.name, 'getent hosts example.com')).exitCode).not.toBe(0)
      expect((await sh(first.name, 'timeout 3 bash -c "echo > /dev/tcp/1.1.1.1/443"')).exitCode).not.toBe(0)
      expect((await sh(first.name, 'timeout 3 bash -c "echo > /dev/tcp/192.0.2.1/80"')).exitCode).not.toBe(0)
    })

    it('has a read-only root with writable volume and tmpfs only', async () => {
      expect((await sh(first.name, 'touch /probe-root')).exitCode).not.toBe(0)
      expect((await sh(first.name, 'touch /workspace/probe && touch /tmp/probe')).exitCode).toBe(0)
    })

    it('does not expose the Engine socket, the Host home, or the Host process table', async () => {
      expect((await sh(first.name, 'test ! -e /var/run/docker.sock && test ! -e /run/docker.sock && test ! -e /run/podman/podman.sock')).exitCode).toBe(0)
      const home = homedir()
      if (!['/', '/root', '/home', '/home/agent'].includes(home)) {
        expect((await sh(first.name, `test ! -e '${home.replaceAll("'", "'\\''")}'`)).exitCode).toBe(0)
      }
      const processes = (await sh(first.name, 'ls /proc | grep -c "^[0-9][0-9]*$"')).stdout.trim()
      expect(Number(processes)).toBeLessThan(40)
      expect((await sh(first.name, 'cat /proc/1/comm')).stdout).not.toMatch(/systemd|launchd/u)
    })

    it('keeps one environment out of another environment’s volume', async () => {
      expect((await sh(first.name, 'echo secret > /workspace/only-first')).exitCode).toBe(0)
      expect((await sh(second.name, 'test -e /workspace/only-first')).exitCode).not.toBe(0)
      const mounts = (await sh(second.name, 'cat /proc/self/mountinfo')).stdout
      expect(mounts).not.toContain(first.id)
      expect(mounts).not.toContain(`${stack.prefix}-vol-${first.id}`)
    })
  })
}
