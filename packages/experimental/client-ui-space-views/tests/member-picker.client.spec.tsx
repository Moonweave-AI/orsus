// @vitest-environment jsdom
/** Member picker over humans and resident agents. */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { makeTranslate } from '@moonweaveai/dsh-client-test-runtime'
import type { SpaceMemberRef, SpaceResidentId } from '@moonweaveai/dsh-space/types'
import { en, zh } from '../src/client/locales.ts'
import { MemberAvatar } from '../src/member/MemberAvatar.tsx'
import { MemberPicker, type MemberOption } from '../src/member/MemberPicker.tsx'

afterEach(cleanup)

const human: SpaceMemberRef = { kind: 'human', principal: 'p1' }
const agent: SpaceMemberRef = { kind: 'agent', resident: 'r1' as SpaceResidentId }
const options: readonly MemberOption[] = [{ ref: human, name: 'Ada' }, { ref: agent, name: 'Reviewer' }]

function picker(value: readonly SpaceMemberRef[], multiple: boolean, locale: typeof en | typeof zh = en) {
  const onChange = vi.fn()
  render(<MemberPicker t={makeTranslate(locale)} options={options} value={value} multiple={multiple} onChange={onChange} />)
  return onChange
}

describe('MemberAvatar', () => {
  it('draws kind-specific shapes and tolerates an empty name', () => {
    const { container } = render(<><MemberAvatar kind="human" name="Ada" /><MemberAvatar kind="agent" name="" /></>)
    const avatars = container.querySelectorAll('[data-kind]')
    expect([...avatars].map(node => node.getAttribute('data-kind'))).toEqual(['human', 'agent'])
    expect([...avatars].map(node => node.textContent)).toEqual(['A', ''])
  })
})

describe('MemberPicker', () => {
  it('lists humans and agents with the same options and labels their kind', () => {
    picker([agent], true)
    const rows = screen.getAllByRole('option')
    expect(rows.map(row => row.getAttribute('aria-selected'))).toEqual(['false', 'true'])
    expect(rows[0]?.textContent).toContain(en['member.kind.human'])
    expect(rows[1]?.textContent).toContain(en['member.kind.agent'])
    expect(screen.getByRole('listbox').getAttribute('aria-multiselectable')).toBe('true')
  })

  it('replaces the selection in single mode and clears a selected member', () => {
    const onChange = picker([human], false)
    fireEvent.click(screen.getByText('Reviewer'))
    expect(onChange).toHaveBeenLastCalledWith([agent])
    fireEvent.click(screen.getByText('Ada'))
    expect(onChange).toHaveBeenLastCalledWith([])
  })

  it('adds and removes members in multiple mode and accepts Enter and Space', () => {
    const onChange = picker([human], true)
    const [first, second] = screen.getAllByRole('option')
    fireEvent.keyDown(second as HTMLElement, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith([human, agent])
    fireEvent.keyDown(first as HTMLElement, { key: ' ' })
    expect(onChange).toHaveBeenLastCalledWith([])
    fireEvent.keyDown(first as HTMLElement, { key: 'a' })
    expect(onChange).toHaveBeenCalledTimes(2)
  })

  it('filters by name and says when nothing matches', () => {
    picker([], true, zh)
    const search = screen.getByLabelText(zh['member.search'])
    fireEvent.change(search, { target: { value: ' rev ' } })
    expect(screen.getAllByRole('option')).toHaveLength(1)
    expect(screen.queryByRole('status')).toBeNull()
    fireEvent.change(search, { target: { value: 'zzz' } })
    expect(screen.queryAllByRole('option')).toHaveLength(0)
    expect(screen.getByRole('status').textContent).toBe(zh['member.empty'])
  })
})
