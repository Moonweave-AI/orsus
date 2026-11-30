/* oxlint-disable @stylistic/max-len, eslint/no-unused-expressions -- ported from the design lab with its one-line handlers so the port stays diffable against the lab */
import type { LabIcon } from '../types.ts'
import { IconButton } from '../Button.tsx'
import { I } from '../Icon.tsx'
import { cx } from '../cx.ts'
import { useLabT } from './copy.ts'
import css from '../lab.module.css'
import { useState, type ReactNode } from 'react'
import { Collapse } from './Focus.tsx'
import { ChevronRight, File, FileText, Folder, FolderOpen, Plus } from 'lucide-react'

export interface TreeNode { id: string; label: string; kind: 'folder' | 'page' | 'file' | 'database'; children?: TreeNode[] | undefined; dot?: 'info' | 'warning' | undefined }
/** One tree row (28px): disclosure chevron, icon, label, hover action. Used by the Space tree, the Files tree and docs. Arrow keys: Right expands, Left collapses, Up/Down move. */
export function TreeRow({ node, depth, open, selected, onToggle, onSelect, onAdd }: { node: TreeNode; depth: number; open?: boolean | undefined; selected?: boolean | undefined; onToggle?: (() => void) | undefined; onSelect?: (() => void) | undefined; onAdd?: (() => void) | undefined }) {
  const t = useLabT()
  const folder = node.kind === 'folder' || !!node.children?.length
  const Ic: LabIcon = folder ? (open ? FolderOpen : Folder) : node.kind === 'page' ? FileText : File
  const onKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const rows = [...(e.currentTarget.closest('[role=tree]')?.querySelectorAll<HTMLElement>('[role=treeitem]') ?? [])]
    const i = rows.indexOf(e.currentTarget)
    if (e.key === 'ArrowDown') { e.preventDefault(); rows[i + 1]?.focus() } else if (e.key === 'ArrowUp') { e.preventDefault(); rows[i - 1]?.focus() }
    else if (e.key === 'ArrowRight' && folder && !open) { e.preventDefault(); onToggle?.() } else if (e.key === 'ArrowLeft' && folder && open) { e.preventDefault(); onToggle?.() }
    else if (e.key === 'Enter') { e.preventDefault(); onSelect?.() }
  }
  return (
    <div role="treeitem" aria-level={depth + 1} aria-expanded={folder ? !!open : undefined} aria-selected={selected} tabIndex={-1} className={css.treeRow} data-selected={selected} style={{ paddingLeft: 6 + depth * 14 }} onClick={() => { onSelect?.() }} onKeyDown={onKey}>
      <button type="button" className={css.treeChev} tabIndex={-1} aria-label={t('toggleTree')} style={{ visibility: folder ? 'visible' : 'hidden' }} onClick={(e) => { e.stopPropagation(); onToggle?.() }}><ChevronRight size={12} className={css.treeChevIc} data-open={!!open} /></button>
      {node.dot ? <span className={css.dot} data-v={node.dot} style={{ margin: '0 3px', animation: node.dot === 'info' ? 'pulse 1s infinite' : undefined }} /> : <I icon={Ic} size={14} />}
      <span className={cx(css.grow, css.trunc)}>{node.label}</span>
      {onAdd && <span className={css.acts}><IconButton icon={Plus} label={t('addTree')} size="xs" onClick={onAdd} /></span>}
    </div>
  )
}
/** Recursive tree with controlled selection; first level expanded by default. */
export function Tree({ nodes, selected, onSelect, defaultOpen = [], label }: { nodes: TreeNode[]; selected?: string | undefined; onSelect?: ((n: TreeNode) => void) | undefined; defaultOpen?: string[] | undefined; label: string }) {
  const [open, setOpen] = useState<Set<string>>(new Set(defaultOpen))
  const toggle = (id: string) =>{  setOpen((s) => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n }) }
  const render = (ns: TreeNode[], d: number): ReactNode => ns.map(n => (
    <div key={n.id}>
      <TreeRow node={n} depth={d} open={open.has(n.id)} selected={selected === n.id} onToggle={() =>{  toggle(n.id) }} onSelect={() => { onSelect?.(n); if (n.children?.length) toggle(n.id) }} />
      {n.children && <Collapse open={open.has(n.id)}><div role="group">{render(n.children, d + 1)}</div></Collapse>}
    </div>
  ))
  return <div role="tree" aria-label={label}>{render(nodes, 0)}</div>
}
