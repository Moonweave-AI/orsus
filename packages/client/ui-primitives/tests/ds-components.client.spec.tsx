// @vitest-environment jsdom
/** Unit coverage for the shared v5 DS primitives (Avatar, StatusChip, Illustration, EmptyState, Skeleton). */
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  Avatar,
  AvatarStack,
  EmptyState,
  PageFrame,
  ILLUSTRATION_VARIANTS,
  Illustration,
  STATUS_CHIP_STATUSES,
  Skeleton,
  SkeletonRows,
  StatusChip,
  hueOf,
  initialsOf,
} from '../src/index.ts'

afterEach(() => { cleanup() })

describe('v5 shared DS primitives', () => {
  it('computes deterministic initials and hues for CJK, multi-word, single-word, and empty names', () => {
    expect(initialsOf('')).toBe('?')
    expect(initialsOf('   ')).toBe('?')
    expect(initialsOf('张明远')).toBe('远')
    expect(initialsOf('Ada Lovelace')).toBe('AL')
    expect(initialsOf('Nova')).toBe('NO')
    expect(hueOf('Ada Lovelace')).toBe(hueOf('Ada Lovelace'))
  })

  it('renders human, agent, image, status, and stacked avatars', () => {
    const { container } = render(
      <div>
        <Avatar kind="human" name="Ada Lovelace" status="online" />
        <Avatar kind="agent" name="Ops Bot" size={32} status="running" />
        <Avatar kind="human" name="Lin" src="https://example.invalid/a.png" />
        <AvatarStack
          people={[
            { kind: 'human', name: 'Alice' },
            { kind: 'agent', name: 'Bot' },
            { kind: 'human', name: 'Bob' },
          ]}
          max={2}
        />
      </div>,
    )
    expect(screen.getByRole('img', { name: 'Ada Lovelace' }).dataset.kind).toBe('human')
    expect(screen.getByRole('img', { name: 'Ops Bot' }).dataset.kind).toBe('agent')
    expect(container.querySelector('img')?.getAttribute('src')).toBe('https://example.invalid/a.png')
    expect(screen.getByText('+1')).toBeTruthy()
  })

  it('keeps a named page heading and its navigation and actions above page content', () => {
    render(
      <PageFrame title="Projects" breadcrumb={<nav aria-label="Location">Space</nav>}
        subtitle="Current work" actions={<button>Create</button>} tabs={<div role="tablist" aria-label="Views" />}>
        <article>Project details</article>
      </PageFrame>,
    )
    const header = screen.getByRole('heading', { name: 'Projects', level: 1 }).closest('header')
    expect(header?.contains(screen.getByRole('navigation', { name: 'Location' }))).toBe(true)
    expect(header?.contains(screen.getByRole('tablist', { name: 'Views' }))).toBe(true)
    expect(header?.contains(screen.getByRole('button', { name: 'Create' }))).toBe(true)
    expect(header?.contains(screen.getByRole('article'))).toBe(false)
  })

  it('renders every StatusChip status with its localized label and optional count', () => {
    render(
      <div>
        {STATUS_CHIP_STATUSES.map(status => (
          <StatusChip key={status} status={status} label={`label-${status}`} count={status === 'needs-you' ? 3 : undefined} />
        ))}
      </div>,
    )
    for (const status of STATUS_CHIP_STATUSES) {
      expect(screen.getByText(`label-${status}`)).toBeTruthy()
    }
    expect(screen.getByText('3')).toBeTruthy()
  })

  it('renders every Illustration variant and EmptyState modes', () => {
    const { container } = render(
      <div>
        {ILLUSTRATION_VARIANTS.map(variant => (
          <Illustration key={variant} variant={variant} {...(variant === 'inbox-zero' ? { label: 'All clear' } : {})} />
        ))}
        <EmptyState illustration="tasks" title="No tasks" body="Create one to start" primary={<button type="button">New</button>} compact />
        <EmptyState icon={<span data-testid="tile-icon">*</span>} title="Empty" />
      </div>,
    )
    expect(screen.getByRole('img', { name: 'All clear' })).toBeTruthy()
    expect(screen.getByText('No tasks')).toBeTruthy()
    expect(screen.getByTestId('tile-icon')).toBeTruthy()
    expect(container.querySelectorAll('svg[data-variant]').length).toBe(ILLUSTRATION_VARIANTS.length + 1)
  })

  it('renders Skeleton and SkeletonRows with accessible busy status', () => {
    render(
      <div>
        <Skeleton width={40} height={40} circle />
        <SkeletonRows rows={3} avatar label="Loading items" />
      </div>,
    )
    const status = screen.getByRole('status', { name: 'Loading items' })
    expect(status.getAttribute('aria-busy')).toBe('true')
  })
})
