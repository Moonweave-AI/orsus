/** Temporary password attempt limits for the Host's local account directory. */

/** Client-safe retry delay for a password attempt that the Host refused to run. */
export class LocalPasswordLimit extends Error {
  /** @param retryAfterSeconds - seconds until the Host will admit another attempt. */
  constructor(readonly retryAfterSeconds: number) {
    super('account: password attempts limited')
  }
}

interface PasswordAttempt {
  failures: number
  expiresAt: number
  running: boolean
}

/** Bound the number of tracked addresses and concurrent password checks on one Host. */
export class PasswordThrottle {
  private readonly addresses = new Map<string, PasswordAttempt>()

  /**
   * @param maximumFailures - failed checks allowed per address in one window.
   * @param windowMs - lifetime of one admission window.
   * @param capacity - largest number of addresses tracked at once.
   */
  constructor(private readonly maximumFailures: number, private readonly windowMs: number, private readonly capacity: number) {}

  /**
   * Run one password operation. Unknown accounts use the same admission policy.
   * @param address - normalized email address.
   * @param check - local password proof.
   * @param rejected - distinguish an incorrect proof from storage or input errors.
   * @returns the accepted credential result.
   */
  async run<T>(address: string, check: () => Promise<T>, rejected: (error: unknown) => boolean): Promise<T> {
    const now = Date.now()
    let attempt = this.addresses.get(address)
    if (attempt?.running) throw new LocalPasswordLimit(1)
    if (attempt !== undefined && attempt.expiresAt <= now) {
      this.addresses.delete(address)
      attempt = undefined
    }
    if (attempt === undefined) {
      if (this.addresses.size >= this.capacity) {
        let earliest = now + this.windowMs
        for (const [key, existing] of this.addresses) {
          if (existing.expiresAt <= now && !existing.running) this.addresses.delete(key)
          else earliest = Math.min(earliest, existing.expiresAt)
        }
        if (this.addresses.size >= this.capacity) throw this.limit(earliest)
      }
      attempt = { failures: 0, expiresAt: now + this.windowMs, running: false }
      this.addresses.set(address, attempt)
    }
    if (attempt.failures >= this.maximumFailures) throw this.limit(attempt.expiresAt)
    attempt.running = true
    try {
      const accepted = await check()
      this.addresses.delete(address)
      return accepted
    } catch (error) {
      if (!rejected(error)) {
        if (attempt.failures === 0) this.addresses.delete(address)
        throw error
      }
      attempt.failures++
      if (attempt.failures >= this.maximumFailures) throw this.limit(attempt.expiresAt)
      throw error
    } finally {
      attempt.running = false
    }
  }

  private limit(expiresAt: number): LocalPasswordLimit {
    return new LocalPasswordLimit(Math.max(1, Math.ceil((expiresAt - Date.now()) / 1000)))
  }
}
