/* oxlint-disable @stylistic/max-len, typescript/no-deprecated, typescript/no-non-null-assertion, typescript/no-redundant-type-constituents, typescript/no-unnecessary-condition, typescript/restrict-plus-operands -- ported from the design lab with its one-line handlers so the port stays diffable against the lab; execCommand and caretRangeFromPoint have no replacement for contentEditable editing */
import { I } from '../Icon.tsx'
import { cx } from '../cx.ts'
import { useLabT, type LabCopyKey } from './copy.ts'
import css from '../lab.module.css'
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ElementType, type ReactNode } from 'react'
import { Check, ChevronRight, Code2, GripVertical, Heading1, Heading2, Heading3, Info, List, ListChecks, ListCollapse, ListOrdered, Minus, Plus, Quote, Type, type LucideIcon } from 'lucide-react'
import { Menu, type MenuEntry } from './Menus.tsx'


const plain = (): 'plaintext-only' | 'true' => { try { const d = document.createElement('div'); d.contentEditable = 'plaintext-only'; return d.contentEditable === 'plaintext-only' ? 'plaintext-only' : 'true' } catch (error) { void error; return 'true' } }

/**
 * Seamless inline text: typeset content with no border or background at rest, a caret where clicked, a placeholder only while focused and empty, and no focus ring, outline or fill on the text (the caret is the focus indicator).
 * Single-line by default: Enter calls `onCommit`, Esc restores the value from focus time and calls `onCancel`. `multiline` lets Enter insert a line break. Controlled via `value`/`onChange`.
 */
export function InlineText({ value, onChange, onCommit, onCancel, placeholder, multiline, as: Tag = 'span', className, readOnly, autoFocus, selectAll, ariaLabel }: { value: string; onChange?: ((v: string) => void) | undefined; onCommit?: ((v: string) => void) | undefined; onCancel?: (() => void) | undefined; placeholder?: string | undefined; multiline?: boolean | undefined; as?: ElementType | undefined; className?: string | undefined; readOnly?: boolean | undefined; autoFocus?: boolean | undefined; selectAll?: boolean | undefined; ariaLabel?: string | undefined }) {
  const ref = useRef<HTMLElement>(null); const initial = useRef(value)
  useLayoutEffect(() => { const el = ref.current; if (el && el.textContent !== value) el.textContent = value }, [value])
  useEffect(() => { if (autoFocus && ref.current) { ref.current.focus(); const r = document.createRange(); r.selectNodeContents(ref.current); if (!selectAll) r.collapse(false); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r) } }, [autoFocus, selectAll])
  return (
    <Tag ref={ref} className={cx(css.inl, className)} contentEditable={readOnly ? false : plain()} suppressContentEditableWarning spellCheck={false} role="textbox" aria-label={ariaLabel ?? placeholder} aria-multiline={multiline || undefined} data-ph={placeholder} data-empty={value === '' || undefined}
      onFocus={() => { initial.current = value }} onBlur={() => { onCommit?.(ref.current?.textContent ?? '') }}
      onInput={(e: React.FormEvent<HTMLElement>) => onChange?.(e.currentTarget.textContent ?? '')}
      onKeyDown={(e: React.KeyboardEvent<HTMLElement>) => {
        if (e.key === 'Enter' && !multiline) { e.preventDefault(); e.currentTarget.blur() }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (ref.current) ref.current.textContent = initial.current; onChange?.(initial.current); onCancel?.(); e.currentTarget.blur() }
      }}
      onPaste={(e: React.ClipboardEvent<HTMLElement>) => { e.preventDefault(); const txt = e.clipboardData.getData('text/plain'); document.execCommand('insertText', false, multiline ? txt : txt.replace(/\n+/g, ' ')) }} />
  )
}

/* ---------- Block editor ---------- */
export type TextType = 'p' | 'h1' | 'h2' | 'h3' | 'bullet' | 'num' | 'todo' | 'quote' | 'callout' | 'toggle' | 'code'
/** Text types are editable in the shared surface; `divider` and any other string (table, database view, intro) are rendered by the `special` prop. */
export type BlockType = TextType | 'divider' | (string & {})
const PROSE_KINDS: string[] = ['p', 'h1', 'h2', 'h3', 'bullet', 'num', 'todo', 'quote', 'callout', 'toggle', 'code']
export interface Block { id: string; type: BlockType; /** Text content; '' for special blocks. */ text: string; checked?: boolean | undefined; /** Agent id when an agent wrote the block (row gets data-agent). */ agent?: string | undefined; /** Payload for special blocks. */ data?: unknown | undefined }
export interface SlashItem { type: string; icon: LucideIcon; labelKey: LabCopyKey; md?: string | undefined }
const SLASH: SlashItem[] = [
  { type: 'p', icon: Type, labelKey: 'kText', md: '' }, { type: 'h1', icon: Heading1, labelKey: 'kHeading1', md: '#' }, { type: 'h2', icon: Heading2, labelKey: 'kHeading2', md: '##' }, { type: 'h3', icon: Heading3, labelKey: 'kHeading3', md: '###' },
  { type: 'bullet', icon: List, labelKey: 'kBulletedList', md: '-' }, { type: 'num', icon: ListOrdered, labelKey: 'kNumberedList', md: '1.' }, { type: 'todo', icon: ListChecks, labelKey: 'kToDo', md: '[]' }, { type: 'callout', icon: Info, labelKey: 'kCallout' }, { type: 'quote', icon: Quote, labelKey: 'kQuote', md: '>' }, { type: 'toggle', icon: ListCollapse, labelKey: 'kToggle' }, { type: 'code', icon: Code2, labelKey: 'kCodeBlock', md: '```' }, { type: 'divider', icon: Minus, labelKey: 'kDivider', md: '---' },
]
const MD: Record<string, BlockType> = { '#': 'h1', '##': 'h2', '###': 'h3', '-': 'bullet', '*': 'bullet', '1.': 'num', '[]': 'todo', '>': 'quote', '```': 'code' }
let seq = 0; export const newBlockId = () => `b${Date.now().toString(36)}${(seq++).toString(36)}`

const rowOf = (n: Node | null) => ((n instanceof Element ? n : n?.parentElement) ?? null)?.closest<HTMLElement>('[data-be-row]') ?? null
const textOf = (row: HTMLElement) => row.querySelector<HTMLElement>('[data-be-text]')
function pos(node: Node, off: number): { id: string; offset: number } | null {
  const row = rowOf(node); const te = row && textOf(row); if (!row || !te) return null
  const r = document.createRange(); r.selectNodeContents(te); try { r.setEnd(node, off) } catch (error) { void error; return null }
  return { id: row.dataset.id!, offset: r.toString().length }
}
function selection() { const s = getSelection(); if (!s || !s.rangeCount) return null; const r = s.getRangeAt(0); const a = pos(r.startContainer, r.startOffset), b = pos(r.endContainer, r.endOffset); return a && b ? { a, b, collapsed: s.isCollapsed } : null }
function place(id: string, offset: number, root: HTMLElement) {
  const te = root.querySelector<HTMLElement>(`[data-be-row][data-id="${id}"] [data-be-text]`); if (!te) return; te.focus()
  const w = document.createTreeWalker(te, NodeFilter.SHOW_TEXT); let left = offset; let n = w.nextNode(); const r = document.createRange()
  while (n) { const len = n.textContent?.length ?? 0; if (left <= len) { r.setStart(n, left); r.collapse(true); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r); return } left -= len; n = w.nextNode() }
  r.selectNodeContents(te); r.collapse(false); const s = getSelection(); s?.removeAllRanges(); s?.addRange(r)
}

/**
 * Document editor with no field chrome. One contenteditable surface, so selections run across blocks. Blocks: text, heading 1-3, bullet, to-do, quote, code.
 * Enter splits (lists continue; an empty list item becomes text), Backspace at the start turns a block into text or merges it into the previous one, markdown shortcuts convert at the start of a line (`#` `##` `###` `-` `*` `[]` `>` and a triple backtick), `/` opens the block menu (arrows, Enter; Esc closes only the menu).
 * Hover reveals only a gutter (no row fill) outside the column: + inserts a block below, the grip drags to reorder and opens a menu (turn into, duplicate, delete). The placeholder shows only on the focused empty line. Place it inside a `PageFrame` so the gutter has room in the page padding.
 */
export function BlockEditor({ value, onChange, readOnly, placeholder, special, extraItems, initialSlashOpen, marks, onMarkClick, onRange }: { /** Inline comment marks drawn with the CSS Custom Highlight API `dx-comment` (no DOM changes); detached marks are skipped. */ marks?: EditorMark[] | undefined; onMarkClick?: ((id: string) => void) | undefined; /** Reports the current non-collapsed text selection inside one block (or null), so a comment can anchor to it. */ onRange?: ((r: { block: string; from: number; to: number; quote: string } | null) => void) | undefined; /** Opens the slash menu once on mount (deep link for screenshots and flows): appends an empty paragraph containing "/" and focuses it, exactly the state typing "/" produces. */ initialSlashOpen?: boolean | undefined; value: Block[]; onChange: (b: Block[]) => void; readOnly?: boolean | undefined; placeholder?: string | undefined; /** Renders non-text blocks (table, database view, intro). Output is non-editable. */ special?: ((b: Block) => ReactNode) | undefined; /** Extra slash-menu entries that create special blocks. */ extraItems?: SlashItem[] | undefined }) {
  const t = useLabT()
  const root = useRef<HTMLDivElement>(null)
  const req = useRef<{ id: string; offset: number; slash?: boolean | undefined } | null>(null)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [slash, setSlash] = useState<{ id: string; x: number; y: number; q: string; i: number } | null>(null)
  const [drag, setDrag] = useState<string | null>(null); const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null)
  const v = useRef(value); v.current = value
  const markRef = useRef(marks); markRef.current = marks; const rangeCb = useRef(onRange); rangeCb.current = onRange
  useLayoutEffect(() => {
    const css = CSS as typeof CSS & { highlights?: Map<string, unknown> | undefined }
    const Hl = (window as Window & { Highlight?: new (...r: Range[]) => unknown }).Highlight
    if (!css.highlights || !Hl || !root.current) return
    const ranges = (marks ?? []).filter(m => !m.detached).map(m => rangeIn(root.current!, m.block, m.from, m.to)).filter((r): r is Range => !!r)
    css.highlights.set('dx-comment', new Hl(...ranges))
    return () => { css.highlights?.delete('dx-comment') }
  })
  useEffect(() => {
    const on = () => { const s = selection(); const el = root.current; if (!rangeCb.current) return; if (!s || s.collapsed || !el?.contains(getSelection()!.anchorNode)) {  rangeCb.current(null); return } const te = el.querySelector<HTMLElement>(`[data-be-row][data-id="${s.a.id}"] [data-be-text]`); const txt = te?.textContent ?? ''; const to = s.b.id === s.a.id ? s.b.offset : txt.length; if (to <= s.a.offset) {  rangeCb.current(null); return } rangeCb.current({ block: s.a.id, from: s.a.offset, to, quote: txt.slice(s.a.offset, to) }) }
    document.addEventListener('selectionchange', on); return () =>{  document.removeEventListener('selectionchange', on) }
  }, [])
  const commit = useCallback((next: Block[], focus?: { id: string; offset: number; slash?: boolean | undefined }  ) => { req.current = focus ?? null; onChange(next) }, [onChange])
  const ALL = extraItems ? [...SLASH, ...extraItems] : SLASH
  const updateText = (id: string, text: string) => v.current.map(b => (b.id === id ? { ...b, text } : b))
  const phOf = (b: Block) => (b.type === 'callout' ? t('writeANote') : b.type === 'toggle' ? t('toggleTitle') : b.type === 'bullet' || b.type === 'num' ? t('listItem') : b.type === 'todo' ? t('toDo') : b.type === 'h1' ? t('heading') : b.type === 'h2' ? t('heading2') : b.type === 'h3' ? t('heading3') : b.type === 'code' ? t('code') : b.type === 'quote' ? t('quote') : (placeholder ?? t('typeForBlocks')))

  const syncSlash = useCallback(() => {
    const s = selection(); if (!s || !s.collapsed) {  setSlash(null); return }
    const b = v.current.find(x => x.id === s.a.id); const m = b && /^\/(\S{0,12})$/.exec(b.text)
    if (!b || !m || s.a.offset !== b.text.length || b.type === 'code') {  setSlash(null); return }
    const r = getSelection()!.getRangeAt(0).getBoundingClientRect()
    const rowR = root.current?.querySelector(`[data-be-row][data-id="${b.id}"]`)?.getBoundingClientRect()
    setSlash(cur => ({ id: b.id, x: (r.width || r.height ? r.left : rowR?.left ?? 0), y: (r.bottom || rowR?.bottom || 0) + 4, q: m[1]!, i: cur?.id === b.id ? cur.i : 0 }))
  }, [])
  const items = slash ? ALL.filter(s => `${t(s.labelKey)}${s.type}`.toLowerCase().includes(slash.q.toLowerCase())) : []
  const choose = (type: BlockType) => { if (!slash) return; const id = slash.id; setSlash(null); if (!PROSE_KINDS.includes(type)) { const nb: Block = { id: newBlockId(), type: 'p', text: '' }; const k = v.current.findIndex(b => b.id === id);  commit([...v.current.slice(0, k), { id, type, text: '' }, nb, ...v.current.slice(k + 1)], { id: nb.id, offset: 0 }); return } commit(v.current.map(b => (b.id === id ? { ...b, type, text: '', checked: type === 'todo' ? false : undefined } : b)), { id, offset: 0 }) }

  const slashBoot = useRef(!!initialSlashOpen)
  useEffect(() => {
    if (!slashBoot.current || readOnly) return; slashBoot.current = false
    const nb: Block = { id: newBlockId(), type: 'p', text: '/' }; commit([...value, nb], { id: nb.id, offset: 1, slash: true })
  }, [])
  useLayoutEffect(() => { const r = req.current; if (r && root.current) { req.current = null; place(r.id, r.offset, root.current); if (r.slash) syncSlash() } })
  useEffect(() => {
    const el = root.current; if (!el || readOnly) return
    const replace = (text: string) => {
      const s = selection()
      if (!s) return
      const list = v.current
      const i = list.findIndex(b => b.id === s.a.id), j = list.findIndex(b => b.id === s.b.id)
      if (i < 0 || j < 0) return
      const from = list[i]!, to = list[j]!
      const pre = from.text.slice(0, s.a.offset), post = to.text.slice(s.b.offset)
      const lines = text.split('\n')
      if (lines.length === 1) { const nb = { ...from, text: pre + text + post }; commit([...list.slice(0, i), nb, ...list.slice(j + 1)], { id: nb.id, offset: (pre + text).length }); return }
      const first = { ...from, text: pre + lines[0] }
      const mids = lines.slice(1, -1).map(l => ({ id: newBlockId(), type: 'p' as BlockType, text: l }))
      const last = { id: newBlockId(), type: from.type === 'todo' || from.type === 'bullet' ? from.type : 'p' as BlockType, text: lines[lines.length - 1]! + post }
      commit([...list.slice(0, i), first, ...mids, last, ...list.slice(j + 1)], { id: last.id, offset: lines[lines.length - 1]!.length })
    }
    const split = () => {
      const s = selection(); if (!s) return; if (!s.collapsed) {  replace('\n'); return }
      const list = v.current
      const i = list.findIndex(b => b.id === s.a.id)
      const b = list[i]!
      const before = b.text.slice(0, s.a.offset), after = b.text.slice(s.a.offset)
      if (!b.text && (b.type === 'bullet' || b.type === 'todo' || b.type === 'quote')) {  commit(list.map(x => (x.id === b.id ? { ...x, type: 'p', checked: undefined } : x)), { id: b.id, offset: 0 }); return }
      if (b.type === 'code' && before === '```') return
      const nt: BlockType = b.type === 'bullet' || b.type === 'todo' ? b.type : 'p'
      const nb: Block = { id: newBlockId(), type: nt, text: after, checked: nt === 'todo' ? false : undefined }
      commit([...list.slice(0, i), { ...b, text: before }, nb, ...list.slice(i + 1)], { id: nb.id, offset: 0 })
    }
    const onBefore = (e: InputEvent) => {
      const s = selection()
      if (!s) return
      const list = v.current
      const i = list.findIndex(b => b.id === s.a.id)
      if (i < 0) return
      const b = list[i]!
      switch (e.inputType) {
        case 'insertParagraph': case 'insertLineBreak': if (b.type === 'code' && s.collapsed) return
          e.preventDefault()
          { if (b.text === '---' && b.type === 'p') {  commit([...list.slice(0, i), { id: b.id, type: 'divider', text: '' }, { id: newBlockId(), type: 'p', text: '' }, ...list.slice(i + 1)], undefined); return } const m = /^```$/.test(b.text.slice(0, s.a.offset)); if (m && s.collapsed) {  commit(list.map(x => (x.id === b.id ? { ...x, type: 'code', text: b.text.slice(s.a.offset) } : x)), { id: b.id, offset: 0 }); return } } {  split(); return }
        case 'insertFromPaste': case 'insertFromDrop': case 'insertReplacementText': e.preventDefault()
          {  replace(e.dataTransfer?.getData('text/plain') ?? e.data ?? ''); return }
        case 'deleteByCut': e.preventDefault(); {  replace(''); return }
        case 'insertText':
          if (!s.collapsed) { e.preventDefault();  replace(e.data ?? ''); return }
          if (e.data === ' ' && b.type !== 'code') { const pre = b.text.slice(0, s.a.offset); const t2 = MD[pre]; if (t2) { e.preventDefault();  commit(list.map(x => (x.id === b.id ? { ...x, type: t2, text: b.text.slice(s.a.offset), checked: t2 === 'todo' ? false : undefined } : x)), { id: b.id, offset: 0 }); return } }
          return
        case 'deleteContentBackward': case 'deleteWordBackward': case 'deleteContentForward': case 'deleteWordForward': {
          if (!s.collapsed) { e.preventDefault();  replace(''); return }
          const back = e.inputType.includes('Backward')
          if (back && s.a.offset === 0) { e.preventDefault(); if (b.type !== 'p') {  commit(list.map(x => (x.id === b.id ? { ...x, type: 'p', checked: undefined } : x)), { id: b.id, offset: 0 }); return } if (i === 0) return; const p = list[i - 1]!; if (!PROSE_KINDS.includes(p.type)) {  commit([...list.slice(0, i - 1), ...list.slice(i)], { id: b.id, offset: 0 }); return }  commit([...list.slice(0, i - 1), { ...p, text: p.text + b.text }, ...list.slice(i + 1)], { id: p.id, offset: p.text.length }); return }
          if (!back && s.a.offset === b.text.length && i < list.length - 1) { e.preventDefault(); const n = list[i + 1]!;  commit([...list.slice(0, i), { ...b, text: b.text + n.text }, ...list.slice(i + 2)], { id: b.id, offset: b.text.length }); return }
        }
      }
    }
    const onInput = () => { const s = selection(); if (!s) return; const row = root.current?.querySelector<HTMLElement>(`[data-be-row][data-id="${s.a.id}"]`); if (!row) return; const text = textOf(row)?.textContent ?? ''; const cur = v.current.find(b => b.id === s.a.id); if (cur && cur.text !== text) { v.current = updateText(cur.id, text); onChange(v.current) } syncSlash() }
    const onSel = () => { const s = selection(); setFocusId(s && el.contains(getSelection()!.anchorNode) ? s.a.id : null) }
    el.addEventListener('beforeinput', onBefore); el.addEventListener('input', onInput); document.addEventListener('selectionchange', onSel)
    return () => { el.removeEventListener('beforeinput', onBefore); el.removeEventListener('input', onInput); document.removeEventListener('selectionchange', onSel) }
  }, [readOnly, commit, onChange, syncSlash])

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (slash && items.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setSlash({ ...slash, i: (slash.i + 1) % items.length }) } else if (e.key === 'ArrowUp') { e.preventDefault(); setSlash({ ...slash, i: (slash.i - 1 + items.length) % items.length }) }
      else if (e.key === 'Enter' || e.key === 'Tab') { e.preventDefault(); choose(items[slash.i]!.type) } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setSlash(null) }
    }
  }
  const turn = (b: Block, type: BlockType) =>{  commit(v.current.map(x => (x.id === b.id ? { ...x, type, checked: type === 'todo' ? false : undefined } : x))) }
  const menuFor = (b: Block, i: number): MenuEntry[] => [
    { type: 'submenu', id: 'turn', label: t('turnInto'), icon: Type, items: SLASH.map(s => ({ id: s.type, label: t(s.labelKey), icon: s.icon, checked: b.type === s.type, onSelect: () =>{  turn(b, s.type) } })) },
    { id: 'dup', label: t('duplicate'), onSelect: () =>{  commit([...v.current.slice(0, i + 1), { ...b, id: newBlockId() }, ...v.current.slice(i + 1)]) } },
    { type: 'sep' }, { id: 'del', label: t('delete'), danger: true, onSelect: () =>{  commit(v.current.length > 1 ? v.current.filter(x => x.id !== b.id) : [{ id: b.id, type: 'p', text: '' }]) } },
  ]
  const move = (id: string, over: string, after: boolean) => { if (id === over) return; const list = v.current; const m = list.find(b => b.id === id)!; const rest = list.filter(b => b.id !== id); const k = rest.findIndex(b => b.id === over) + (after ? 1 : 0); commit([...rest.slice(0, k), m, ...rest.slice(k)]) }

  let run = 0; const numbers = value.map(b => (b.type === 'num' ? ++run : (run = 0)))
  return (
    <div className={css.be} ref={root} role="textbox" aria-multiline aria-label={t('document')} contentEditable={readOnly ? false : plain()} suppressContentEditableWarning spellCheck={false} onKeyDownCapture={onKeyDown}
      onClick={(e) => { if (!onMarkClick || !markRef.current?.length) return; const r = document.caretRangeFromPoint?.(e.clientX, e.clientY); const at = r && pos(r.startContainer, r.startOffset); const hit = at && markRef.current.find(m => !m.detached && m.block === at.id && at.offset >= m.from && at.offset <= m.to); if (hit) onMarkClick(hit.id) }}
      onDragOver={(e) => { if (!drag) return; e.preventDefault(); const row = rowOf(e.target as Node); if (row) { const r = row.getBoundingClientRect(); setDrop({ id: row.dataset.id!, after: e.clientY > r.top + r.height / 2 }) } }}
      onDrop={(e) => { e.preventDefault(); if (drag && drop) move(drag, drop.id, drop.after); setDrag(null); setDrop(null) }}>
      {value.map((b, i) => (
        <div key={b.id} data-be-row="" className={css.beRow} data-agent={!!b.agent || undefined} data-id={b.id} data-type={b.type} data-focus={focusId === b.id || undefined} data-empty={b.text === '' || undefined} data-drop={drop?.id === b.id && drag ? (drop.after ? 'after' : 'before') : undefined}>
          {!readOnly && <div className={css.beGutter} contentEditable={false}>
            <button type="button" className={css.beG} tabIndex={-1} aria-label={t('insertBelow')} onMouseDown={(e) =>{  e.preventDefault() }} onClick={() => { const nb: Block = { id: newBlockId(), type: 'p', text: '/' }; commit([...v.current.slice(0, i + 1), nb, ...v.current.slice(i + 1)], { id: nb.id, offset: 1, slash: true }) }}><Plus size={14} /></button>
            <Menu label={t('blockMenu')} trigger={p => <button type="button" {...p} className={cx(css.beG, css.beGrip)} tabIndex={-1} draggable aria-label={t('dragOrOpenBlockMenu')} onDragStart={(e) => { setDrag(b.id); e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', b.id) }} onDragEnd={() => { setDrag(null); setDrop(null) }}><GripVertical size={14} /></button>} items={menuFor(b, i)} />
          </div>}
          {PROSE_KINDS.includes(b.type) ? <>
            {b.type === 'bullet' && <span className={css.beMark} contentEditable={false}>•</span>}
            {b.type === 'num' && <span className={cx(css.beMark, css.tnum)} contentEditable={false}>{numbers[i]}.</span>}
            {b.type === 'toggle' && <span className={css.beMark} contentEditable={false}><ChevronRight size={14} strokeWidth={1.75} /></span>}
            {b.type === 'callout' && <span className={cx(css.beMark, css.beCalloutIc)} contentEditable={false}><Info size={16} /></span>}
            {b.type === 'todo' && <button type="button" className={cx(css.beMark, css.beCheck)} contentEditable={false} tabIndex={-1} role="checkbox" aria-checked={!!b.checked} onMouseDown={(e) =>{  e.preventDefault() }} onClick={() =>{  commit(v.current.map(x => (x.id === b.id ? { ...x, checked: !x.checked } : x))) }}><span className={css.check} data-on={!!b.checked}>{b.checked && <Check size={12} strokeWidth={2.5} />}</span></button>}
            <BlockText id={b.id} text={b.text} ph={phOf(b)} done={b.type === 'todo' && b.checked} />
          </> : <div className={css.beSpecial} contentEditable={false}>{b.type === 'divider' ? <hr className={css.beHr} /> : special?.(b)}</div>}
        </div>
      ))}
      {slash && items.length > 0 && (
        <div className={cx(css.pop, css.beSlash)} role="listbox" contentEditable={false} style={{ position: 'fixed', left: Math.min(slash.x, innerWidth - 240), top: slash.y + 300 > innerHeight ? Math.max(8, slash.y - 330) : slash.y, maxHeight: 300, overflowY: 'auto', zIndex: 90, width: 224 }}>
          <div className={css.menuLabel}>{t('basicBlocks')}</div>
          {items.map((s, k) => <button key={s.type} type="button" role="option" aria-selected={k === slash.i} className={css.menuItem} data-active={k === slash.i} onMouseDown={(e) => { e.preventDefault(); choose(s.type) }} onMouseEnter={() =>{  setSlash({ ...slash, i: k }) }}><I icon={s.icon} size={14} /><span className={css.grow}>{t(s.labelKey)}</span><span className={cx(css.sc, css.c3)}>{s.md}</span></button>)}
        </div>
      )}
    </div>
  )
}

/** Range over `[from, to)` of a block's text, or null when the block or offsets are gone. */
function rangeIn(root: HTMLElement, id: string, from: number, to: number): Range | null {
  const te = root.querySelector<HTMLElement>(`[data-be-row][data-id="${id}"] [data-be-text]`); if (!te) return null
  const w = document.createTreeWalker(te, NodeFilter.SHOW_TEXT); let acc = 0; let sn: Node | null = null; let so = 0
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    const len = n.textContent?.length ?? 0
    if (!sn && from <= acc + len) { sn = n; so = from - acc }
    if (sn && to <= acc + len) { const r = document.createRange(); r.setStart(sn, so); r.setEnd(n, to - acc); return r }
    acc += len
  }
  return null
}
/** An inline comment mark: block id, offsets, and whether the anchor is detached. */
export interface EditorMark { id: string; block: string; from: number; to: number; detached?: boolean | undefined }

/** Block text node: DOM text is written only when it differs from state, so typing never resets the caret. */
function BlockText({ id, text, ph, done }: { id: string; text: string; ph: string; done?: boolean | undefined }) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { const el = ref.current; if (el && el.textContent !== text) el.textContent = text }, [text])
  return <div ref={ref} data-be-text="" className={css.beText} data-ph={ph} data-done={done || undefined} data-bid={id} />
}
export type { ReactNode as EditorNode }
