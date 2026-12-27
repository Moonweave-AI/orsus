// @vitest-environment happy-dom

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionId } from '@moonweaveai/orsus-session/types'
import { makeTranslate } from '@moonweaveai/orsus-client-test-runtime'
import { BranchDialog } from '../src/client/chat/BranchDialog.tsx'
import type { BranchStep, BranchWorkspaceOwnerProps } from '../src/client/contract/slots.ts'
import { branchPoints } from '../src/client/chat/branch-points.ts'
import { zh } from '../src/client/locale.ts'

afterEach(cleanup)

const CHILD = 'child' as SessionId
const t = makeTranslate(zh)
const points = [{ seq: 5, turn: 1, text: '读代码' }, { seq: 9, turn: 2, text: '' }]

function show(commands: {
  forkAt?: () => Promise<SessionId>
  openBranch?: () => Promise<void>
  workspaceRow?: (owner: BranchWorkspaceOwnerProps) => null
} = {}) {
  const forkAt = vi.fn(commands.forkAt ?? (async () => CHILD))
  const openBranch = vi.fn(commands.openBranch ?? (async () => {}))
  const onClose = vi.fn()
  const view = render(<BranchDialog points={points} from={9} defaultName="修复（分支）"
    forkAt={forkAt} openBranch={openBranch} onClose={onClose} t={t as never}
    {...commands.workspaceRow === undefined ? {} : { workspaceRow: commands.workspaceRow }} />)
  const name = view.getByRole('textbox', { name: '名称' }) as HTMLInputElement
  const create = () => view.getByRole('button', { name: /创建分支/ }) as HTMLButtonElement
  return { ...view, forkAt, openBranch, onClose, name, create }
}

describe('branch dialog', () => {
  it('proposes a name and the pressed turn, focuses the name, and branches only on confirm', async () => {
    const view = show()
    expect(view.name.value).toBe('修复（分支）')
    expect(view.getByRole('button', { name: /分支起点/ }).textContent).toContain('第 2 轮（当前）')
    expect(view.getByText(/许可和待处理的审批不会带到分支/)).toBeTruthy()
    await waitFor(() => { expect(document.activeElement).toBe(view.name) })
    expect(view.forkAt).not.toHaveBeenCalled()
    fireEvent.keyDown(view.name, { key: 'Enter', metaKey: true })
    await waitFor(() => { expect(view.onClose).toHaveBeenCalledOnce() })
    expect(view.forkAt).toHaveBeenCalledWith(9)
    expect(view.openBranch).toHaveBeenCalledWith(CHILD, '修复（分支）')
  })

  it('ignores a second press and Cancel while the branch is being made', async () => {
    let finish = (_id: SessionId) => {}
    const view = show({ forkAt: () => new Promise((resolve) => { finish = resolve }) })
    fireEvent.click(view.create())
    fireEvent.click(view.create())
    fireEvent.keyDown(view.name, { key: 'Enter', ctrlKey: true })
    fireEvent.click(view.getByRole('button', { name: '关闭' }))
    expect(view.forkAt).toHaveBeenCalledOnce()
    expect(view.onClose).not.toHaveBeenCalled()
    finish(CHILD)
    await waitFor(() => { expect(view.onClose).toHaveBeenCalledOnce() })
  })

  it('keeps a failure with its reason, and does not branch twice when only the name failed', async () => {
    const openBranch = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error('名称被拒绝')).mockResolvedValue()
    const view = show({ openBranch })
    fireEvent.click(view.create())
    expect((await view.findByRole('alert')).textContent).toBe('没有创建分支：名称被拒绝')
    expect(view.onClose).not.toHaveBeenCalled()
    fireEvent.click(view.create())
    await waitFor(() => { expect(view.onClose).toHaveBeenCalledOnce() })
    expect(view.forkAt).toHaveBeenCalledOnce()
    expect(openBranch).toHaveBeenCalledTimes(2)
  })

  it('leaves error codes and session ids out of a refusal', async () => {
    const refusal = 'session fork failed: session/fork-unavailable: session "session-3f2b8c1a-1d2e-4f5a-9b0c-7e6d5a4b3c2d" cannot be branched'
    const view = show({ forkAt: async () => { throw new Error(refusal) } })
    fireEvent.click(view.create())
    expect((await view.findByRole('alert')).textContent).toBe('没有创建分支：这段对话目前无法从这里创建分支。')
  })

  it('words a refusal it has no sentence for without its code and ids', async () => {
    const refusal = 'session fork failed: gateway/internal: session "session-3f2b8c1a-1d2e-4f5a-9b0c-7e6d5a4b3c2d" cannot be branched'
    const view = show({ forkAt: async () => { throw new Error(refusal) } })
    fireEvent.click(view.create())
    expect((await view.findByRole('alert')).textContent).toBe('没有创建分支：session cannot be branched')
  })

  it('runs a contributed step between the fork and the opening, and retries it on the same branch', async () => {
    const calls: string[] = []
    const step = vi.fn<BranchStep>()
      .mockImplementationOnce(async () => { throw new Error('复制失败') })
      .mockImplementation(async () => { calls.push('step') })
    let disabled = false
    const openBranch = vi.fn<() => Promise<void>>()
      .mockImplementationOnce(async () => { calls.push('open'); throw new Error('名称被拒绝') })
      .mockImplementation(async () => { calls.push('open') })
    const view = show({
      forkAt: async () => { calls.push('fork'); return CHILD },
      openBranch,
      workspaceRow: (owner) => { disabled = owner.disabled; owner.setStep(step); return null },
    })
    fireEvent.click(view.create())
    expect((await view.findByRole('alert')).textContent).toBe('没有创建分支：复制失败')
    expect(openBranch).not.toHaveBeenCalled()
    expect(disabled).toBe(false)
    fireEvent.click(view.create())
    await waitFor(() => { expect(view.getByRole('alert').textContent).toBe('没有创建分支：名称被拒绝') })
    expect(disabled).toBe(true)
    fireEvent.click(view.create())
    await waitFor(() => { expect(view.onClose).toHaveBeenCalledOnce() })
    expect(calls).toEqual(['fork', 'step', 'open', 'open'])
    expect(step).toHaveBeenCalledTimes(2)
    expect(step).toHaveBeenLastCalledWith(CHILD, '修复（分支）')
  })

  it('refuses an empty or over-long name, and asks before discarding an edited one', () => {
    const view = show()
    fireEvent.change(view.name, { target: { value: ' ' } })
    expect(view.getByRole('alert').textContent).toBe('名称不能为空。')
    expect(view.create().disabled).toBe(true)
    fireEvent.change(view.name, { target: { value: 'n'.repeat(81) } })
    expect(view.getByRole('alert').textContent).toBe('名称最长 80 个字符。')
    fireEvent.click(view.getByRole('button', { name: '关闭' }))
    expect(view.getByText('放弃更改？')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: '放弃' }))
    expect(view.onClose).toHaveBeenCalledOnce()
    expect(view.forkAt).not.toHaveBeenCalled()
  })
})

describe('branch points', () => {
  it('lists finished turns with their opening line and keeps the pressed boundary', () => {
    const nodes = new Map<string, unknown>([['u1', { kind: 'user', data: { content: [{ type: 'text', text: '读代码\n细节' }] } }]])
    const snapshot = {
      nodes,
      locations: { getTurn: (turn: number) => turn === 1 ? ['missing', 'u1'] : [] },
      timeline: {
        turnOrder: [1, 2, 3],
        turns: new Map([
          [1, { start: { seq: 1 }, end: { seq: 5 } }],
          [2, { start: { seq: 6 }, end: { seq: 9 } }],
          [3, { start: { seq: 10 } }],
        ]),
      },
    } as never
    expect(branchPoints(snapshot, 7)).toEqual([{ seq: 5, turn: 1, text: '读代码' }, { seq: 7, turn: 2, text: '' }])
    expect(branchPoints(snapshot, 11).map(point => point.seq)).toEqual([5, 9, 11])
  })
})
