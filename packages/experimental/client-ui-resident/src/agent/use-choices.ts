/** Model and plugin lists for the agent editor. */

import { useCallback, useEffect, useState } from 'react'
import type { PluginCatalog } from '@moonweaveai/dsh-experimental-resident-profile-controller/types'
import type { ModelChoices, ResidentProfilePort } from '../client/port.ts'
import type { EditorChoices } from './AgentConfigEditor.tsx'
import { useRead } from './use-read.ts'

/**
 * Read the plugin catalog and the model catalog independently, so one failure leaves the other usable.
 * @param port - controller Remote; omit to read nothing, as a read-only view does.
 * @param loadModels - Host model catalog read.
 * @param accessSignal - Space access lifetime, when the owner has one.
 * @returns both lists with their retry commands.
 */
export function useChoices(
  port: ResidentProfilePort | undefined, loadModels: () => Promise<ModelChoices>, accessSignal: AbortSignal | undefined,
): { readonly models: EditorChoices<ModelChoices>; readonly catalog: EditorChoices<PluginCatalog> } {
  const enabled = port !== undefined
  const readCatalog = useCallback((signal: AbortSignal) => (port as ResidentProfilePort).pluginCatalog(signal), [port])
  const catalog = useRead(enabled ? readCatalog : undefined, accessSignal)
  const [models, setModels] = useState<{ readonly value?: ModelChoices; readonly failed?: boolean }>({})
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    if (!enabled) return
    let current = true
    setModels({})
    void loadModels().then(
      (value) => { if (current) setModels({ value }) },
      () => { if (current) setModels({ failed: true }) },
    )
    return () => { current = false }
  }, [enabled, loadModels, attempt])
  return {
    models: { ...models, retry: () => { setAttempt(value => value + 1) } },
    catalog: { value: catalog.value, failed: catalog.failure !== undefined, retry: catalog.reload },
  }
}
