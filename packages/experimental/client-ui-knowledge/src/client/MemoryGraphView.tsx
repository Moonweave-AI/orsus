/**
 * Standalone interactive Force-Directed Knowledge Graph component (`MemoryGraphView`).
 * Wraps the production Canvas 2D Barnes-Hut engine and Contextual Inspector for embedded callers
 * while keeping orphan entities without relationships reachable.
 */

import { useMemo, useState } from 'react'
import type { ReactElement } from 'react'
import { brandString } from '@moonweaveai/orsus-brand'
import type {
  KnowledgeAnswer,
  MemoryExplorerCommunity,
  MemoryExplorerEdge,
  MemoryExplorerEntitySummary,
  MemoryExplorerFact,
  MemoryExplorerPprPath,
  MemoryExplorerSnapshot,
  MemoryExplorerTraceResult,
} from '../types.ts'
import type { KnowledgeTranslate } from './QuestionMode.tsx'
import {
  DEFAULT_GRAPH_APPEARANCE,
  DEFAULT_GRAPH_PHYSICS,
  deriveWorkspaceView,
  normalizeEntityKey,
  projectMemoryModel,
  type CameraSnapshot,
  type GraphScopeMode,
  type MemorySelection,
  type MemoryWorkspaceFilters,
} from './memory/state/model.ts'
import { GraphCanvas } from './memory/graph/GraphCanvas.tsx'
import { MemoryInspector } from './memory/components/MemoryInspector.tsx'
import css from './memory/components/MemoryWorkspace.module.css'

/** Props for {@link MemoryGraphView}. */
export interface MemoryGraphViewProps {
  /** Bi-temporal entity-relation edges in the active explorer snapshot. */
  readonly edges: readonly MemoryExplorerEdge[]
  /** Namespace-bound translator for the knowledge locale dictionary. */
  readonly t: KnowledgeTranslate
  /** Optional semantic communities for topic clustering. */
  readonly communities?: readonly MemoryExplorerCommunity[] | undefined
  /** Optional facts for orphan entity projection and linked evidence inspection. */
  readonly facts?: readonly MemoryExplorerFact[] | undefined
  /** Auto-synthesized narrative summaries for entities in this Space. */
  readonly entitySummaries?: readonly MemoryExplorerEntitySummary[] | undefined
  /** Optional initially selected entity name. */
  readonly initialSelectedEntity?: string | undefined
  /** Optional entity names illuminated by Ask Memory / PPR. */
  readonly highlightedEntities?: readonly string[] | undefined
  /** Optional multi-hop PPR activation paths whose traversed edges are highlighted live. */
  readonly highlightedPaths?: readonly MemoryExplorerPprPath[] | undefined
  /** Optional callback executing live RRF + MMR + PPR retrieval. */
  readonly onAskMemory?: ((query: string) => Promise<MemoryExplorerTraceResult | undefined>) | undefined
  /** Active Ask Memory result, if already computed by the parent. */
  readonly askResult?: MemoryExplorerTraceResult | undefined
  /** Optional callback to clear the active Ask Memory result and highlights. */
  readonly onClearAsk?: (() => void) | undefined
}

const DEFAULT_FILTERS: MemoryWorkspaceFilters = {
  section: 'all',
  search: '',
  kinds: [],
  layers: [],
  trust: 'all',
  status: 'all',
  includeArchived: false,
  sortBy: 'updated',
  groupBy: 'none',
}

const STANDALONE_SPACE_ID = brandString<KnowledgeAnswer['spaceId']>('standalone')

/**
 * Render the standalone Knowledge Graph canvas with Global/Local exploration and contextual inspector.
 * @param props - edges, optional facts/communities/summaries, and PPR highlight inputs.
 * @returns graph workspace element.
 */
export function MemoryGraphView({
  edges,
  t,
  communities,
  facts,
  entitySummaries,
  initialSelectedEntity,
  highlightedEntities,
  highlightedPaths,
}: MemoryGraphViewProps): ReactElement {
  const initialSelection: MemorySelection = initialSelectedEntity !== undefined
    ? { kind: 'node', id: `ent:${normalizeEntityKey(initialSelectedEntity)}` }
    : { kind: 'none' }

  const [scope, setScope] = useState<GraphScopeMode>('global')
  const [localFocusId, setLocalFocusId] = useState<string | null>(
    initialSelection.kind === 'node' ? initialSelection.id : null,
  )
  const [localHops, setLocalHops] = useState<1 | 2 | 3>(1)
  const [expandedNodeIds, setExpandedNodeIds] = useState<Set<string>>(() => new Set())
  const [selection, setSelection] = useState<MemorySelection>(initialSelection)
  const [inspectorOpen, setInspectorOpen] = useState(initialSelection.kind !== 'none')
  const [inspectorWidth, setInspectorWidth] = useState(320)
  const [fullscreen, setFullscreen] = useState(false)
  const [savedGlobalCam, setSavedGlobalCam] = useState<CameraSnapshot | null>(null)
  const [savedLocalCam, setSavedLocalCam] = useState<CameraSnapshot | null>(null)

  const syntheticSnapshot = useMemo((): MemoryExplorerSnapshot => ({
    spaceId: STANDALONE_SPACE_ID,
    facts: facts ?? [],
    episodes: [],
    procedures: [],
    edges,
    contradictions: [],
    consolidationRuns: [],
    ...(communities === undefined ? {} : { communities }),
    ...(entitySummaries === undefined ? {} : { entitySummaries }),
  }), [facts, edges, communities, entitySummaries])

  const model = useMemo(() => projectMemoryModel(syntheticSnapshot), [syntheticSnapshot])
  const derived = useMemo(
    () => deriveWorkspaceView(
      model,
      DEFAULT_FILTERS,
      scope,
      localFocusId,
      localHops,
      expandedNodeIds,
      highlightedEntities ?? [],
      highlightedPaths ?? [],
    ),
    [model, scope, localFocusId, localHops, expandedNodeIds, highlightedEntities, highlightedPaths],
  )

  const selectedNodeIds = useMemo(() => {
    if (selection.kind === 'node') return new Set([selection.id])
    if (selection.kind === 'multi-nodes') return new Set(selection.ids)
    return new Set<string>()
  }, [selection])

  const noopAsync = async (): Promise<void> => {}
  const noop = (): void => {}

  return (
    <div className={css.workspace} data-fullscreen={fullscreen || undefined}>
      <div className={css.main}>
        <GraphCanvas
          t={t}
          model={model}
          nodes={derived.graphNodes}
          edges={derived.graphEdges}
          scope={scope}
          localFocusId={localFocusId}
          localHops={localHops}
          fullscreen={fullscreen}
          savedCamera={scope === 'global' ? savedGlobalCam : savedLocalCam}
          selectedNodeIds={selectedNodeIds}
          selectedEdgeId={selection.kind === 'edge' ? selection.id : null}
          matchedNodeIds={derived.matchedNodeIds}
          highlightedEdgeIds={derived.highlightedEdgeIds}
          appearance={DEFAULT_GRAPH_APPEARANCE}
          physics={DEFAULT_GRAPH_PHYSICS}
          filtering={false}
          command={null}
          timeTravelOpen={false}
          timeTravelTimestamps={[]}
          timeTravelIndex={0}
          onSelectNode={(id) => { setSelection({ kind: 'node', id }); setInspectorOpen(true) }}
          onSelectMultipleNodes={(ids) => { setSelection({ kind: 'multi-nodes', ids }); setInspectorOpen(true) }}
          onSelectEdge={(id) => { setSelection({ kind: 'edge', id }); setInspectorOpen(true) }}
          onSelectCommunity={(id) => { setSelection({ kind: 'community', id }); setInspectorOpen(true) }}
          onClearSelection={() => { setSelection({ kind: 'none' }) }}
          onSetScope={(nextScope, focusId, cam) => {
            if (cam !== undefined) {
              if (scope === 'global') setSavedGlobalCam(cam)
              else setSavedLocalCam(cam)
            }
            if (nextScope === 'local') {
              const target = focusId ?? localFocusId ?? derived.graphNodes[0]?.id ?? null
              if (target !== null) {
                setScope('local')
                setLocalFocusId(target)
                setExpandedNodeIds(new Set())
              }
            } else {
              setScope('global')
            }
          }}
          onReturnGlobal={() => { setScope('global') }}
          onSetLocalHops={setLocalHops}
          onExpandNeighbors={(nodeId, neighborIds) => {
            if (scope !== 'local') {
              setScope('local')
              setLocalFocusId(nodeId)
            }
            setExpandedNodeIds((prev) => {
              const next = new Set(prev)
              for (const nid of neighborIds) next.add(nid)
              return next
            })
          }}
          onSaveCamera={(sc, snap) => {
            if (sc === 'global') setSavedGlobalCam(snap)
            else setSavedLocalCam(snap)
          }}
          onToggleFullscreen={() => { setFullscreen(f => !f) }}
          onToggleTimeTravel={noop}
          onChangeTimeTravelIndex={noop}
          onJumpLiveTime={noop}
          onClearFilters={noop}
        />
      </div>

      <MemoryInspector
        t={t}
        open={inspectorOpen}
        width={inspectorWidth}
        selection={selection}
        editingFactId={null}
        model={model}
        visibleNodeCount={derived.graphNodes.length}
        visibleEdgeCount={derived.graphEdges.length}
        factHistory={null}
        factHistoryLoading={false}
        onClose={() => { setInspectorOpen(false) }}
        onResize={setInspectorWidth}
        onSelectFact={(id) => { setSelection({ kind: 'fact', id }); setInspectorOpen(true) }}
        onSelectNode={(id) => { setSelection({ kind: 'node', id }); setInspectorOpen(true) }}
        onSelectEdge={(id) => { setSelection({ kind: 'edge', id }); setInspectorOpen(true) }}
        onSelectCommunity={(id) => { setSelection({ kind: 'community', id }); setInspectorOpen(true) }}
        onExploreNodeLocal={(id) => { setScope('local'); setLocalFocusId(id); setSelection({ kind: 'node', id }); setInspectorOpen(true) }}
        onFocusCommunity={noop}
        onStartEditFact={noop}
        onUpdateFact={noopAsync}
        onPinFact={noop}
        onPauseFact={noop}
        onVerifyFact={noop}
        onForgetFact={noop}
        onRestoreFact={noop}
        onBatchAction={noop}
        onUpdateEntityProfile={noopAsync}
        onMergeEntities={noopAsync}
        onCreateEdge={noopAsync}
        onInvalidateEdge={noop}
      />
    </div>
  )
}
