/**
 * Shrinking typed baseline allowlist for {@link scripts/verify-u0-ownership.ts}.
 * Every entry records the exact downstream PLAN.csv / B07 task ID that removes
 * it. Stale entries fail the gate; new unexempted duplicates fail immediately.
 *
 * @module scripts/u0-ownership-allowlist
 */

import type { U0AllowlistEntry } from './verify-u0-ownership.ts'

/** Legacy U0 findings awaiting removal in their owning Wave 2 / Wave 3 task. */
export const U0_LEGACY_ALLOWLIST: readonly U0AllowlistEntry[] = [
  {
    rule: 'U0-G03',
    key: 'dup-primitive:packages/client/ui-primitives/src/kit/Button.tsx',
    deleteInTask: 'Z01',
    reason: 'duplicate Button alongside src/Button.tsx; collapse after kit callers migrate',
  },
  {
    rule: 'U0-G03',
    key: 'dup-primitive:packages/client/ui-primitives/src/kit/EmptyState.tsx',
    deleteInTask: 'Z01',
    reason: 'duplicate EmptyState alongside src/ds/EmptyState.tsx; collapse after kit callers migrate',
  },
  {
    rule: 'U0-G03',
    key: 'dup-primitive:packages/client/ui-primitives/src/kit/PageHeader.tsx',
    deleteInTask: 'Z01',
    reason: 'duplicate PageHeader alongside src/ds/PageHeader.tsx; collapse after kit callers migrate',
  },
  {
    rule: 'U0-G03',
    key: 'dup-primitive:packages/client/ui-primitives/src/kit/Skeleton.tsx',
    deleteInTask: 'Z01',
    reason: 'duplicate Skeleton alongside src/ds/Skeleton.tsx; collapse after kit callers migrate',
  },
  {
    rule: 'U0-G03',
    key: 'dup-primitive:packages/client/ui-primitives/src/kit/Tabs.tsx',
    deleteInTask: 'Z01',
    reason: 'duplicate Tabs alongside src/ds/Tabs.tsx; collapse after kit callers migrate',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css',
    deleteInTask: 'Z01',
    reason: 'coupled to scrollbar.css geometry var (--dsh-scrollbar-width) asserted by scrollbar-styles.client.spec.ts:335; retire together with b5 scrollbar.css',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-input-trigger/src/client/MenuView.module.css',
    deleteInTask: 'Z01',
    reason: 'coupled to scrollbar.css geometry vars (--dsh-scrollbar-thumb-border, --dsh-scrollbar-track-margin) asserted by scrollbar-styles.client.spec.ts:308-331; retire together with b5 scrollbar.css',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-theme/src/styles/base.css',
    deleteInTask: 'Z01',
    reason: 'compatibility alias stylesheet kept until Wave-4 slices retire remaining cross-package legacy CSS prefixes',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-theme/src/styles/design-platform.css',
    deleteInTask: 'Z01',
    reason: 'compatibility alias stylesheet kept until Wave-4 slices retire remaining cross-package legacy CSS prefixes',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-theme/src/styles/gradient-shadow-text.css',
    deleteInTask: 'Z01',
    reason: 'compatibility alias stylesheet kept until Wave-4 slices retire remaining cross-package legacy CSS prefixes',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-theme/src/styles/scrollbar.css',
    deleteInTask: 'Z01',
    reason: 'compatibility alias stylesheet kept until Wave-4 slices retire remaining cross-package legacy CSS prefixes',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-theme/src/styles/tokens.css',
    deleteInTask: 'Z01',
    reason: 'compatibility alias stylesheet kept until Wave-4 slices retire remaining cross-package legacy CSS prefixes',
  },
  {
    rule: 'U0-G06',
    key: 'duplicate-writer:packages/experimental/workspace-work/src/automations.ts',
    deleteInTask: 'Z01',
    reason: 'live SCHEDULE_KIND/AUTOMATION_KIND bridge with fallback local writer until ctx.automations is always mounted (W04 audit)',
  },
]
