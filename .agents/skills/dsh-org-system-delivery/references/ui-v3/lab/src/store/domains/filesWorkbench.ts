/**
 * Reactive Files Workbench store (`filesWorkbench`):
 * Powers the inline Sidebar Directory Tree and the right-side Multi-Tab / Split-Window File Editor, Preview & Save surface.
 */
import { useSyncExternalStore } from 'react'
import { FILE_BODY, FS_TREE, type FsNode } from './conversation.ts'

export interface FilesWorkbenchState {
  tree: FsNode[]
  bodies: Record<string, string>
  drafts: Record<string, string>
  openTabs: string[]
  activeTab: string
  splitTab: string | null
  closedDirs: string[]
}

const STORAGE_KEY = 'cl-v5-files-workbench'

function loadInitial(): FilesWorkbenchState {
  const defaultBodies: Record<string, string> = { ...FILE_BODY }
  for (const n of FS_TREE) {
    if (n.kind === 'file' && defaultBodies[n.path] === undefined) {
      defaultBodies[n.path] = `# ${n.path}\n`
    }
  }
  const firstFile = FS_TREE.find((n) => n.kind === 'file')?.path ?? 'README.md'
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<FilesWorkbenchState>
      if (parsed.bodies && Array.isArray(parsed.tree)) {
        return {
          tree: parsed.tree,
          bodies: { ...defaultBodies, ...parsed.bodies },
          drafts: {},
          openTabs: Array.isArray(parsed.openTabs) && parsed.openTabs.length > 0 ? parsed.openTabs : [firstFile],
          activeTab: parsed.activeTab ?? firstFile,
          splitTab: parsed.splitTab ?? null,
          closedDirs: Array.isArray(parsed.closedDirs) ? parsed.closedDirs : [],
        }
      }
    }
  } catch { /* ignore storage errors */ }
  return {
    tree: [...FS_TREE],
    bodies: defaultBodies,
    drafts: {},
    openTabs: [firstFile],
    activeTab: firstFile,
    splitTab: null,
    closedDirs: [],
  }
}

let state: FilesWorkbenchState = loadInitial()
const listeners = new Set<() => void>()

function persist(): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        tree: state.tree,
        bodies: state.bodies,
        openTabs: state.openTabs,
        activeTab: state.activeTab,
        splitTab: state.splitTab,
        closedDirs: state.closedDirs,
      }),
    )
  } catch { /* ignore */ }
}

function update(patch: Partial<FilesWorkbenchState>): void {
  state = { ...state, ...patch }
  persist()
  for (const fn of listeners) fn()
}

function inferLang(path: string): FsNode['lang'] {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  if (ext === 'md' || ext === 'mdx') return 'md'
  if (ext === 'ts' || ext === 'tsx' || ext === 'js' || ext === 'jsx') return 'ts'
  if (ext === 'json') return 'json'
  if (ext === 'yml' || ext === 'yaml') return 'yaml'
  if (ext === 'csv') return 'csv'
  if (ext === 'xlsx') return 'excel'
  if (ext === 'html' || ext === 'htm') return 'html'
  if (ext === 'png' || ext === 'jpg' || ext === 'svg') return 'image'
  if (ext === 'pdf') return 'pdf'
  if (ext === 'docx') return 'office'
  return 'text'
}

export const filesWorkbench = {
  getState: (): FilesWorkbenchState => state,
  subscribe: (cb: () => void): (() => void) => {
    listeners.add(cb)
    return () => { listeners.delete(cb) }
  },
  toggleDir(dirPath: string): void {
    const closed = new Set(state.closedDirs)
    if (closed.has(dirPath)) closed.delete(dirPath)
    else closed.add(dirPath)
    update({ closedDirs: [...closed] })
  },
  openFile(path: string, inSplit = false): void {
    const tabs = state.openTabs.includes(path) ? state.openTabs : [...state.openTabs, path]
    if (inSplit) {
      update({ openTabs: tabs, splitTab: path })
    } else {
      update({ openTabs: tabs, activeTab: path })
    }
  },
  closeTab(path: string): void {
    const nextTabs = state.openTabs.filter((t) => t !== path)
    const fallback = nextTabs[nextTabs.length - 1] ?? state.tree.find((n) => n.kind === 'file')?.path ?? 'README.md'
    const finalTabs = nextTabs.length > 0 ? nextTabs : [fallback]
    const nextDrafts = { ...state.drafts }
    delete nextDrafts[path]
    update({
      openTabs: finalTabs,
      activeTab: state.activeTab === path ? finalTabs[finalTabs.length - 1]! : state.activeTab,
      splitTab: state.splitTab === path ? null : state.splitTab,
      drafts: nextDrafts,
    })
  },
  toggleSplit(secondPath?: string): void {
    if (state.splitTab !== null && secondPath === undefined) {
      update({ splitTab: null })
      return
    }
    const candidate =
      secondPath ??
      state.openTabs.find((p) => p !== state.activeTab) ??
      state.tree.find((n) => n.kind === 'file' && n.path !== state.activeTab)?.path ??
      state.activeTab
    const tabs = state.openTabs.includes(candidate) ? state.openTabs : [...state.openTabs, candidate]
    update({ openTabs: tabs, splitTab: candidate })
  },
  setDraft(path: string, content: string): void {
    const saved = state.bodies[path] ?? ''
    const nextDrafts = { ...state.drafts }
    if (content === saved) delete nextDrafts[path]
    else nextDrafts[path] = content
    state = { ...state, drafts: nextDrafts }
    for (const fn of listeners) fn()
  },
  saveFile(path: string): void {
    const draft = state.drafts[path]
    if (draft === undefined) return
    const nextDrafts = { ...state.drafts }
    delete nextDrafts[path]
    const bytes = new Blob([draft]).size
    const sizeStr = bytes >= 1024 ? `${(bytes / 1024).toFixed(1)} KB` : `${bytes} B`
    update({
      bodies: { ...state.bodies, [path]: draft },
      drafts: nextDrafts,
      tree: state.tree.map((n) => (n.path === path ? { ...n, size: sizeStr } : n)),
    })
  },
  createFile(rawPath: string, initialBody = ''): string | null {
    const clean = rawPath.trim().replace(/^\/+|\/+$/g, '')
    if (!clean) return null
    if (state.tree.some((n) => n.path === clean)) {
      filesWorkbench.openFile(clean)
      return clean
    }
    const parts = clean.split('/')
    const nextTree = [...state.tree]
    for (let i = 1; i < parts.length; i++) {
      const dir = parts.slice(0, i).join('/')
      if (!nextTree.some((n) => n.path === dir && n.kind === 'dir')) {
        nextTree.push({ path: dir, kind: 'dir' })
      }
    }
    nextTree.push({ path: clean, kind: 'file', size: `${initialBody.length} B`, lang: inferLang(clean) })
    nextTree.sort((a, b) => a.path.localeCompare(b.path))
    update({
      tree: nextTree,
      bodies: { ...state.bodies, [clean]: initialBody },
      openTabs: state.openTabs.includes(clean) ? state.openTabs : [...state.openTabs, clean],
      activeTab: clean,
    })
    return clean
  },
}

export function useFilesWorkbench(): FilesWorkbenchState {
  return useSyncExternalStore(filesWorkbench.subscribe, filesWorkbench.getState)
}
