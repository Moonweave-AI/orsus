/**
 * SpaceDocumentBlocks: the block editor. Paragraph, two heading levels, to-do, bullet and numbered lists, quote, callout, code and table blocks.
 * Keyboard: Enter splits, Backspace at the start converts then merges, `/` in an empty block opens the type menu, markdown prefixes (`# `, `- `, `1. `, `[] `, `> `) convert.
 * Block text is plain strings once edited (seed pages carry bilingual `Loc` text, shown in the current language until first edit).
 */
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { Button, IconArrowDown, IconArrowUp, IconGrip, IconList, IconPlus, IconTrash, Menu, cx, type IconProps } from '../../ds/index.ts'
import { useLoc, useT } from '../../i18n/index.ts'
import type { Block } from '../../store/index.ts'
import { IconCallout, IconCheckSquare, IconCode, IconHeading, IconListOrdered, IconMinusLine, IconQuote, IconTable, IconText } from './icons.tsx'
import css from './blocks.module.css'

export type BlockType = Block['type']
const TYPES: { type: BlockType; icon: (p: IconProps) => ReactNode }[] = [
  { type: 'p', icon: IconText }, { type: 'h', icon: IconHeading }, { type: 'h2', icon: IconHeading }, { type: 'todo', icon: IconCheckSquare }, { type: 'ul', icon: IconList },
  { type: 'ol', icon: IconListOrdered }, { type: 'quote', icon: IconQuote }, { type: 'callout', icon: IconCallout }, { type: 'code', icon: IconCode }, { type: 'table', icon: IconTable }, { type: 'divider', icon: IconMinusLine },
]
const CONTINUES: BlockType[] = ['ul', 'ol', 'todo']
const TEXTLIKE = (b: Block): boolean => b.type !== 'table' && b.type !== 'divider'
const PREFIXES: [RegExp, BlockType][] = [[/^## /, 'h2'], [/^# /, 'h'], [/^[-*] /, 'ul'], [/^1\. /, 'ol'], [/^\[\] /, 'todo'], [/^> /, 'quote'], [/^```$/, 'code']]
export const newBlockId = (): string => `b-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
export const makeBlock = (type: BlockType = 'p', text = ''): Block => ({ id: newBlockId(), type, text, ...(type === 'table' ? { rows: [['', ''], ['', '']] } : {}) })

function Auto({ value, onChange, onKeyDown, readOnly, placeholder, className, inputRef, label }: { value: string; onChange: (v: string) => void; onKeyDown?: (e: KeyboardEvent<HTMLTextAreaElement>) => void; readOnly: boolean; placeholder?: string; className?: string; inputRef: (el: HTMLTextAreaElement | null) => void; label: string }) {
  const ref = useRef<HTMLTextAreaElement | null>(null)
  useLayoutEffect(() => { const el = ref.current; if (el) { el.style.height = '0px'; el.style.height = `${el.scrollHeight}px` } }, [value])
  return <textarea ref={(el) => { ref.current = el; inputRef(el) }} rows={1} value={value} readOnly={readOnly} placeholder={placeholder} aria-label={label} className={cx(css.text, className)} onChange={(e) => { onChange(e.target.value) }} {...(onKeyDown ? { onKeyDown } : {})} />
}

/**
 * Controlled block list.
 * @param props.blocks - current blocks.
 * @param props.onChange - receives the next block array on every edit (the caller debounces saving).
 * @param props.readOnly - renders the same layout without editing controls.
 * @param props.focusId - block to focus after mount (new page: first block).
 */
export function SpaceDocumentBlocks({ blocks, onChange, readOnly = false, focusFirst = false }: { blocks: Block[]; onChange: (b: Block[]) => void; readOnly?: boolean; focusFirst?: boolean }) {
  const t = useT()
  const loc = useLoc()
  const refs = useRef(new Map<string, HTMLTextAreaElement>())
  const [focus, setFocus] = useState<{ id: string; at: number } | null>(null)
  const [menuFor, setMenuFor] = useState<string | null>(null)
  useEffect(() => {
    if (!focus) return
    const el = refs.current.get(focus.id)
    if (el) { el.focus(); const at = focus.at < 0 ? el.value.length : focus.at; el.setSelectionRange(at, at) }
    setFocus(null)
  }, [focus, blocks])
  useEffect(() => { if (focusFirst && blocks[0]) setFocus({ id: blocks[0].id, at: -1 }) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const text = (b: Block): string => loc(b.text)
  const patch = (id: string, p: Partial<Block>): void => { onChange(blocks.map((b) => (b.id === id ? { ...b, ...p } : b))) }
  const retype = (b: Block, type: BlockType): void => {
    const next: Block = { id: b.id, type, text: TEXTLIKE(b) ? text(b) : '', ...(type === 'table' ? { rows: b.rows ?? [['', ''], ['', '']] } : {}), ...(type === 'todo' ? { done: false } : {}) }
    onChange(blocks.map((x) => (x.id === b.id ? next : x)))
    if (type !== 'table' && type !== 'divider') setFocus({ id: b.id, at: -1 })
  }
  const move = (i: number, d: -1 | 1): void => { const j = i + d; if (j < 0 || j >= blocks.length) return; const next = [...blocks]; const a = next[i] as Block; next[i] = next[j] as Block; next[j] = a; onChange(next) }
  const remove = (i: number): void => { const next = blocks.filter((_, k) => k !== i); onChange(next); const prev = blocks[i - 1] ?? blocks[i + 1]; if (prev) setFocus({ id: prev.id, at: -1 }) }

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>, i: number): void => {
    const b = blocks[i] as Block
    const el = e.currentTarget
    const value = el.value
    const caret = el.selectionStart
    if (e.key === '/' && value === '' && b.type !== 'code') { e.preventDefault(); setMenuFor(b.id); return }
    if (e.key === 'Enter' && !e.shiftKey && b.type !== 'code' && !e.nativeEvent.isComposing) {
      e.preventDefault()
      if (CONTINUES.includes(b.type) && value === '') { retype(b, 'p'); return }
      const before = value.slice(0, caret); const after = value.slice(el.selectionEnd)
      const nb = makeBlock(CONTINUES.includes(b.type) ? b.type : 'p', after)
      const next = [...blocks]; next[i] = { ...b, text: before }; next.splice(i + 1, 0, nb)
      onChange(next); setFocus({ id: nb.id, at: 0 })
      return
    }
    if (e.key === 'Backspace' && caret === 0 && el.selectionEnd === 0) {
      if (b.type !== 'p') { e.preventDefault(); retype(b, 'p'); return }
      const prev = blocks[i - 1]
      if (prev && TEXTLIKE(prev)) {
        e.preventDefault()
        const joined = text(prev)
        const next = blocks.filter((_, k) => k !== i).map((x) => (x.id === prev.id ? { ...x, text: joined + value } : x))
        onChange(next); setFocus({ id: prev.id, at: joined.length })
      }
      return
    }
    if (e.key === 'ArrowUp' && caret === 0 && i > 0) { e.preventDefault(); const p = blocks[i - 1] as Block; setFocus({ id: p.id, at: -1 }) }
    if (e.key === 'ArrowDown' && caret === value.length && i < blocks.length - 1) { e.preventDefault(); const n = blocks[i + 1] as Block; setFocus({ id: n.id, at: 0 }) }
  }
  const onText = (b: Block, v: string): void => {
    if (b.type === 'p') {
      const hit = PREFIXES.find(([re]) => re.test(v))
      if (hit) { const type = hit[1]; onChange(blocks.map((x) => (x.id === b.id ? { id: b.id, type, text: v.replace(hit[0], ''), ...(type === 'todo' ? { done: false } : {}) } : x))); return }
    }
    patch(b.id, { text: v })
  }

  const label = (type: BlockType): string => t(`space.block.${type}`)
  const rowOf = (b: Block, i: number): ReactNode => {
    const reg = (el: HTMLTextAreaElement | null): void => { if (el) refs.current.set(b.id, el); else refs.current.delete(b.id) }
    const common = { value: text(b), onChange: (v: string) => { onText(b, v) }, onKeyDown: (e: KeyboardEvent<HTMLTextAreaElement>) => { onKey(e, i) }, readOnly, inputRef: reg, label: label(b.type) }
    switch (b.type) {
      case 'h': return <Auto {...common} className={cx(css.h1)} placeholder={t('space.block.ph_h')} />
      case 'h2': return <Auto {...common} className={cx(css.h2)} placeholder={t('space.block.ph_h2')} />
      case 'todo': return <div className={css.todo} data-done={b.done ? '' : undefined}><input type="checkbox" className={css.check} checked={b.done === true} disabled={readOnly} aria-label={t('space.block.todoCheck')} onChange={(e) => { patch(b.id, { done: e.target.checked }) }} /><Auto {...common} placeholder={t('space.block.ph_todo')} /></div>
      case 'ul': return <div className={css.li}><span className={css.marker} aria-hidden="true">•</span><Auto {...common} placeholder={t('space.block.ph_ul')} /></div>
      case 'ol': { let n = 1; for (let k = i - 1; k >= 0 && blocks[k]?.type === 'ol'; k--) n++; return <div className={css.li}><span className={cx(css.marker, css.num)} aria-hidden="true">{n}.</span><Auto {...common} placeholder={t('space.block.ph_ul')} /></div> }
      case 'quote': return <div className={css.quote}><Auto {...common} placeholder={t('space.block.ph_quote')} /></div>
      case 'callout': return <div className={css.callout}><span className={css.calloutIcon}><IconCallout size={16} /></span><Auto {...common} placeholder={t('space.block.ph_callout')} /></div>
      case 'code': return <div className={css.code}><Auto {...common} className={cx(css.mono)} placeholder={t('space.block.ph_code')} /></div>
      case 'divider': return <hr className={css.divider} />
      case 'table': return <TableBlock block={b} readOnly={readOnly} onChange={(rows) => { patch(b.id, { rows }) }} />
      case 'p': return <Auto {...common} placeholder={i === 0 && blocks.length === 1 ? t('space.block.ph_first') : t('space.block.ph_p')} />
    }
  }
  const menuItems = (i: number) => [
    { type: 'label' as const, id: 'l', text: t('space.block.turnInto') },
    ...TYPES.map((x) => ({ id: `t:${x.type}`, label: label(x.type), icon: <x.icon size={14} /> })),
    { type: 'separator' as const, id: 's' },
    { id: 'up', label: t('space.block.moveUp'), icon: <IconArrowUp size={14} />, disabled: i === 0 },
    { id: 'down', label: t('space.block.moveDown'), icon: <IconArrowDown size={14} />, disabled: i === blocks.length - 1 },
    { id: 'del', label: t('space.block.delete'), icon: <IconTrash size={14} />, danger: true },
  ]
  return (
    <div className={css.doc} data-readonly={readOnly ? '' : undefined}>
      {blocks.length === 0 && !readOnly && <button type="button" className={css.emptyAdd} onClick={() => { const nb = makeBlock(); onChange([nb]); setFocus({ id: nb.id, at: 0 }) }}>{t('space.block.ph_first')}</button>}
      {blocks.map((b, i) => (
        <div key={b.id} className={css.row} data-type={b.type}>
          {!readOnly && (
            <Menu open={menuFor === b.id} onClose={() => { setMenuFor(null) }} portal align="start" items={menuItems(i)}
              onSelect={(id) => { setMenuFor(null); if (id.startsWith('t:')) retype(b, id.slice(2) as BlockType); else if (id === 'up') move(i, -1); else if (id === 'down') move(i, 1); else if (id === 'del') remove(i) }}
              anchor={<button type="button" className={css.handle} aria-label={t('space.block.options')} aria-haspopup="menu" aria-expanded={menuFor === b.id} onClick={() => { setMenuFor(menuFor === b.id ? null : b.id) }}><IconGrip size={14} /></button>} />
          )}
          <div className={css.content}>{rowOf(b, i)}</div>
        </div>
      ))}
      {!readOnly && blocks.length > 0 && <div className={css.addRow}><Button variant="ghost" size="sm" icon={<IconPlus size={14} />} onClick={() => { const nb = makeBlock(); onChange([...blocks, nb]); setFocus({ id: nb.id, at: 0 }) }}>{t('space.block.add')}</Button></div>}
    </div>
  )
}

function TableBlock({ block, readOnly, onChange }: { block: Block; readOnly: boolean; onChange: (rows: string[][]) => void }) {
  const t = useT()
  const rows = block.rows ?? [['', ''], ['', '']]
  const set = (r: number, c: number, v: string): void => { onChange(rows.map((row, i) => (i === r ? row.map((cell, j) => (j === c ? v : cell)) : row))) }
  const cols = rows[0]?.length ?? 2
  return (
    <div className={css.tableWrap}>
      <table className={css.table}>
        <tbody>
          {rows.map((row, r) => (
            <tr key={r}>{row.map((cell, c) => { const Cell = r === 0 ? 'th' : 'td'; return <Cell key={c}><input value={cell} readOnly={readOnly} aria-label={t('space.block.cell', { r: r + 1, c: c + 1 })} onChange={(e) => { set(r, c, e.target.value) }} /></Cell> })}</tr>
          ))}
        </tbody>
      </table>
      {!readOnly && (
        <div className={css.tableBar}>
          <Button variant="ghost" size="sm" onClick={() => { onChange([...rows, Array.from({ length: cols }, () => '')]) }}>{t('space.block.addRow')}</Button>
          <Button variant="ghost" size="sm" onClick={() => { onChange(rows.map((row) => [...row, ''])) }}>{t('space.block.addCol')}</Button>
          {rows.length > 1 && <Button variant="ghost" size="sm" onClick={() => { onChange(rows.slice(0, -1)) }}>{t('space.block.removeRow')}</Button>}
          {cols > 1 && <Button variant="ghost" size="sm" onClick={() => { onChange(rows.map((row) => row.slice(0, -1))) }}>{t('space.block.removeCol')}</Button>}
        </div>
      )}
    </div>
  )
}
