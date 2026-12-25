/** Fold, placement, fit, pan and zoom state of the cluster map, shared by the page and the chat's team panel. */

import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { TranslateNS } from '@moonweaveai/orsus-client-ui-slots'
import type { NS } from './locales.ts'
import type { ClusterDerivedView } from './cluster-model.ts'
import { layoutMap } from './cluster-map-layout.ts'
import { computeMapFitTransform, type ClusterMapViewProps } from './ClusterMapView.tsx'

/** Map props the hook supplies to `ClusterMapView`. */
export type ClusterMapStateProps = Pick<ClusterMapViewProps,
  'nodes' | 'edges' | 'onToggleFold' | 'onMeasure' | 'zoom' | 'pan' | 'onPanChange' | 'onZoomStep' | 'onFit' | 'canvasRef'>

/**
 * Keep the view state of one cluster map.
 * @param derived - projected cluster view with the chosen mission's cards.
 * @param shown - whether the map is on screen.
 * @param t - translator bound to `agent-team`.
 * @returns the state props of `ClusterMapView`.
 */
export function useClusterMap(derived: ClusterDerivedView, shown: boolean, t: TranslateNS<typeof NS>): ClusterMapStateProps {
  const [zoom, setZoom] = useState(1)
  const [pan, setPan] = useState<{ readonly x: number; readonly y: number }>({ x: 0, y: 0 })
  const canvasRef = useRef<HTMLDivElement>(null)
  const [heights, setHeights] = useState<Readonly<Record<string, number>>>({})
  // Open folds belong to one mission, so another mission starts folded.
  const [openFolds, setOpenFolds] = useState<ReadonlySet<string>>(() => new Set())
  const foldScope = `${derived.selectedMission?.id ?? ''} `
  const open = useMemo(
    () => new Set([...openFolds].flatMap(key => key.startsWith(foldScope) ? [key.slice(foldScope.length)] : [])),
    [openFolds, foldScope],
  )
  const map = useMemo(() => layoutMap(derived.mapNodes, derived.mapEdges, heights, open, t),
    [derived.mapNodes, derived.mapEdges, heights, open, t])
  const nodes = map.nodes
  const measured = nodes.every(node => node.id in heights)
  const fit = useCallback((): void => {
    const canvas = canvasRef.current
    if (canvas === null) return
    const next = computeMapFitTransform(nodes, canvas.clientWidth, canvas.clientHeight)
    setZoom(next.zoom)
    setPan(next.pan)
  }, [nodes])
  // The map shows its mission whole, also when steps or requests arrive later, until the person moves or zooms it.
  const shownMission = shown && measured && nodes.length > 1 ? derived.selectedMission?.id : undefined
  const fittedMission = useRef<string>()
  const movedByPerson = useRef(false)
  useLayoutEffect(() => {
    if (fittedMission.current !== shownMission) movedByPerson.current = false
    fittedMission.current = shownMission
    if (shownMission !== undefined && !movedByPerson.current) fit()
  }, [shownMission, fit])

  return {
    nodes,
    edges: map.edges,
    zoom,
    pan,
    canvasRef,
    onMeasure: setHeights,
    onFit: () => { movedByPerson.current = false; fit() },
    onPanChange: (next) => { movedByPerson.current = true; setPan(next) },
    onToggleFold: (key) => {
      movedByPerson.current = true
      setOpenFolds((current) => {
        const next = new Set(current)
        if (!next.delete(foldScope + key)) next.add(foldScope + key)
        return next
      })
    },
    /** Zoom around the middle of the canvas. */
    onZoomStep: (step) => {
      const canvas = canvasRef.current
      const next = Number(Math.min(1.75, Math.max(0.5, zoom + step)).toFixed(2))
      movedByPerson.current = true
      setZoom(next)
      if (canvas === null) return
      const kept = (at: number, size: number): number => Math.round(size / 2 - (size / 2 - at) * next / zoom)
      setPan({ x: kept(pan.x, canvas.clientWidth), y: kept(pan.y, canvas.clientHeight) })
    },
  }
}
