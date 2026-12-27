/** @returns Absolute Docker socket path for this user’s private machine. */
export function engineSocketPath(): string
/**
 * Prepare a first-boot configuration without invoking a VM.
 * @param root - Absolute path to the staged engine.
 * @param cpus - Number of virtual CPUs.
 * @param memoryGiB - Guest memory in GiB.
 * @param guest - Guest CPU and the SHA-256 of its disk.
 * @returns Lima configuration for a private VM.
 */
export function machineConfiguration(root: string, cpus: number, memoryGiB: number, guest: { arch: string; digest: string }): string
/**
 * Acquire the private VM and wait for its socket.
 * @param signal - Cancels startup.
 * @returns User-private Docker socket.
 */
export function ensureManagedEngine(signal?: AbortSignal): Promise<string>
/** Release the current process's claim without removing persistent data. */
export function stopManagedEngine(): Promise<void>
