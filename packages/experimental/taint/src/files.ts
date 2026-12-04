/**
 * Labels of files the agent wrote, kept in memory with a fixed capacity.
 * @module @moonweaveai/dsh-experimental-taint/files
 */

import type { TaintLevel } from './types.ts'

/** Trust of file content by absolute path; the oldest label is evicted at capacity. */
export class FileLabels {
  private readonly labels = new Map<string, TaintLevel>()

  /** @param capacity - most labels kept; an evicted file reads as unlabeled. */
  constructor(private readonly capacity: number) {}

  /**
   * Read the label of a file the agent wrote.
   * @param path - absolute path.
   * @returns the label, or undefined when the agent did not write the file or its label was evicted.
   */
  get(path: string): TaintLevel | undefined {
    return this.labels.get(path)
  }

  /**
   * Record the label of a file after a write.
   * @param path - absolute path.
   * @param level - trust of the content just written.
   */
  set(path: string, level: TaintLevel): void {
    this.labels.delete(path)
    this.labels.set(path, level)
    if (this.labels.size > this.capacity) {
      for (const oldest of this.labels.keys()) {
        this.labels.delete(oldest)
        break
      }
    }
  }
}
