/** The elements of contributed settings sections that the panel styles by what they contain. */
import type { ContentMark } from '@moonweaveai/orsus-client-ui-primitives'

/** Marks the panel keeps on its content; `SettingsRoot.module.css` selects the attributes. */
export const SETTINGS_MARKS: readonly ContentMark[] = [
  { target: '[data-slot="settings.general.item"]', parent: true, attribute: 'data-setting-item-host' },
  { target: '[data-slot="settings.general.item"] > div', has: '[role="switch"]', attribute: 'data-setting-switch' },
  { target: 'section [role="group"]', has: ':scope > button[data-selected="true"]', attribute: 'data-setting-choice' },
  { target: '[data-settings-memory-section] > :first-child > div', has: ':scope > h2', attribute: 'data-setting-title' },
  { target: 'section', has: '[data-cu-shortcut-value], [data-cu-default-source]', attribute: 'data-setting-cu-card' },
  { target: 'div', has: ':scope > div > [data-cu-default-source], :scope > div > div > [data-cu-shortcut-value]', attribute: 'data-setting-cu-row' },
  { target: 'div', has: ':scope > [data-cu-default-source], :scope > [data-cu-shortcut-value]', attribute: 'data-setting-cu-cell' },
  { target: '[data-settings-memory-section] dl > div', has: ':scope > dt + dd', attribute: 'data-setting-pair' },
  { target: 'section div > [data-setting-lead]', parent: true, has: ':scope > div > button[aria-haspopup]', attribute: 'data-setting-lead-menu' },
  { target: 'ul > li span', has: ':scope > span + span', attribute: 'data-setting-twin' },
]

/** Attributes the questions above read. */
export const SETTINGS_MARK_ATTRIBUTES = [
  'role', 'data-selected', 'aria-haspopup', 'data-cu-default-source', 'data-cu-shortcut-value', 'data-setting-lead',
] as const
