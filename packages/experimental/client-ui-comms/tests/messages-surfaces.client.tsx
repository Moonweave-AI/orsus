/** Messages page and shell contributions sharing the same conversation selection. */
import { useMemo, useState } from 'react'
import { bindSnapshotSelector } from '@moonweaveai/orsus-client-test-runtime'
import type { MainPanelId } from '@moonweaveai/orsus-client-ui-layout/client'
import { MessagesPage, type MessagesPageProps } from '../src/messages/MessagesPage.tsx'
import { MessagesNewSheetOverlay, MessagesSidebarView } from '../src/messages/MessagesSidebarView.tsx'
import { createMessagesRailState } from '../src/messages/rail-state.ts'
import { writeConversationHash } from '../src/messages/route.ts'

const panelId = 'comms-messages' as MainPanelId

/**
 * Mount the global list beside an active Messages page.
 * @param props Page data and optional selection shared across remounts.
 * @returns The sidebar, new-conversation overlay and conversation page.
 */
export function MessagesSurfaces(props: MessagesPageProps) {
  const [local] = useState(createMessagesRailState)
  const railState = props.railState ?? local
  const useRailState = useMemo(() => bindSnapshotSelector(railState), [railState])
  const onOpenChannel = (id: string) => {
    railState.setSelectedChannelId(id)
    writeConversationHash(id)
  }
  // Each surface names the slots it renders itself.
  const page: Omit<MessagesPageProps, '__renders'> = props
  const shared = { ...page, railState, useRailState, onOpenChannel }
  return (
    <>
      <MessagesSidebarView {...shared} activePanelId={panelId} panelId={panelId} />
      <MessagesNewSheetOverlay {...shared} />
      <MessagesPage {...props} railState={railState} useRailState={useRailState} />
    </>
  )
}
