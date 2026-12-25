import { useEffect } from 'react'
import type { HostObservable, InjectFace, PropsRuntime } from '@moonweaveai/orsus-client-ui-slots'
import { displayName } from './ModelSelect.tsx'
import type { ModelDirectoryState } from './directory.ts'

/** Model directory of the transcript's Session. */
export interface TranscriptModelNameInjected {
  hooks: { directory: HostObservable<ModelDirectoryState> }
  /** Read the catalog once, so a name is available before the model menu was ever opened. */
  load: () => void
}

/** The catalog name of one model route named by a transcript line, or its id while unlisted. */
export function TranscriptModelName({
  provider, model, useDirectory, load,
}: PropsRuntime<'conversation.chat.model-name'> & InjectFace<TranscriptModelNameInjected>) {
  useEffect(() => { load() }, [load])
  return useDirectory((state) => {
    const listed = state.groups.find(group => group.id === provider)
      ?.models.find(entry => entry.id === model)
    return listed === undefined ? model : displayName(listed)
  })
}
