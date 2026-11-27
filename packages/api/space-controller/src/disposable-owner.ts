/** One-time teardown shared by the project plugins' retained-store owners. */

/** Starts teardown once and lets owners refuse new work while it runs. */
export abstract class DisposableOwner {
  protected closing = false
  private shutdown: Promise<void> | undefined

  /**
   * Run teardown once; later calls observe the same completion.
   * @returns Once the subclass has drained its bookkeeping and released storage.
   */
  dispose(): Promise<void> {
    this.shutdown ??= this.close()
    return this.shutdown
  }

  /**
   * Release owned work. Implementations set `closing` before their first await.
   * @returns Once owned storage is released.
   */
  protected abstract close(): Promise<void>
}
