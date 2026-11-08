/** Stream the native version-one export format without retaining the full file. */
export interface ImportActions<Job extends string> {
  begin: (records: number) => Promise<Job>
  append: (job: Job, lines: string) => Promise<void>
  finish: (job: Job) => Promise<void>
  cancel: (job: Job) => Promise<void>
}

/**
 * Import one explicitly chosen archive. Failed or interrupted staging never commits a partial file.
 * @param account - expected account from the settings owner.
 * @param file - user-selected UTF-8 JSONL stream.
 * @param actions - epoch-bound native staging operations.
 * @param signal - plugin lifetime cancellation.
 */
export async function importArchive<Job extends string>(account: string, file: Pick<File, 'stream'>, actions: ImportActions<Job>, signal: AbortSignal): Promise<void> {
  const reader = file.stream().getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const encoder = new TextEncoder()
  let pending = '', batch = '', batchBytes = 0
  let job: Job | undefined
  const line = async (value: string) => {
    signal.throwIfAborted()
    if (job === undefined) {
      const header: unknown = JSON.parse(value)
      if (typeof header !== 'object' || header === null || !('archive_version' in header) || header.archive_version !== 1 || !('account' in header) || header.account !== account || !('records' in header) || typeof header.records !== 'number' || !Number.isSafeInteger(header.records) || header.records < 0) throw new Error('invalid_archive_header')
      job = await actions.begin(header.records)
      return
    }
    const bytes = encoder.encode(value + '\n').length
    if (bytes > 262144) throw new Error('archive_row_exceeds_frame')
    if (batchBytes + bytes > 262144) { await actions.append(job, batch); batch = ''; batchBytes = 0 }
    batch += value + '\n'; batchBytes += bytes
  }
  const cancel = () => { void reader.cancel().catch((_error: unknown) => { /* A closed file stream needs no further cleanup. */ }) }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    while (true) {
      signal.throwIfAborted()
      const chunk = await reader.read()
      pending += chunk.done ? decoder.decode() : decoder.decode(chunk.value, { stream: true })
      let newline: number
      while ((newline = pending.indexOf('\n')) >= 0) {
        const current = pending.slice(0, newline); pending = pending.slice(newline + 1)
        await line(current)
      }
      if (encoder.encode(pending).length > 262144) throw new Error('archive_row_exceeds_frame')
      if (chunk.done) break
    }
    if (pending.length > 0) await line(pending)
    if (job === undefined) throw new Error('missing_archive_header')
    if (batch.length > 0) await actions.append(job, batch)
    signal.throwIfAborted()
    await actions.finish(job)
    job = undefined
  } finally {
    signal.removeEventListener('abort', cancel)
    try { await reader.cancel() }
    finally { reader.releaseLock(); if (job !== undefined) await actions.cancel(job) }
  }
}
