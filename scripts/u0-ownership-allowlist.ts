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
    key: 'css-legacy-prefix:apps/desktop/renderer/welcome.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsx-cat-amber-text, --dsx-ring, --dsx-shadow-rgb) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-agent-preset/src/client/AgentPresetSection.module.css',
    deleteInTask: 'Z01',
    reason: 'cross-package legacy CSS prefix (--dsh-*, --ds-*, or --dsx-*); migrate in Z01',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-conversation/src/client/skeleton/ConversationRoot.module.css',
    deleteInTask: 'Z01',
    reason: 'retains --dsh-scrollbar-width (b5 scrollbar.css + scrollbar-styles.client.spec.ts:335) and --dsh-frame-{leading,trailing}-clearance (b3 AppFrame.module.css); retire together with b3/b5',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-dockkit/src/components/dockkit.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-content-font-size, --dsh-dockkit-dock-layer, --dsh-dockkit-float-layer) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-input-trigger/src/client/MenuView.module.css',
    deleteInTask: 'Z01',
    reason: 'coupled to scrollbar.css geometry vars (--dsh-scrollbar-thumb-border, --dsh-scrollbar-track-margin) asserted by scrollbar-styles.client.spec.ts:308-331; retire together with b5 scrollbar.css',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-layout/src/client/AppFrame.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-frame-leading-clearance, --dsh-frame-navigation-inset, --dsh-frame-top-clearance) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-sidebar-right/src/client/shell/SidebarRight.module.css',
    deleteInTask: 'Z01',
    reason: 'cross-package legacy CSS prefix (--dsh-*, --ds-*, or --dsx-*); L04 panel scope; migrate in L04/Z01',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-sidebar-right/src/client/shell/SidebarRightChrome.module.css',
    deleteInTask: 'Z01',
    reason: 'cross-package legacy CSS prefix (--dsh-*, --ds-*, or --dsx-*); L04 panel scope; migrate in L04/Z01',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-sidebar/src/client/SidebarRoot.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--ds-font-family-ui, --dsh-nav-fade, --dsh-sidebar-inline-padding) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-space/src/client/SpaceManagementFlows.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsx-cat-indigo-tint) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-space/src/client/SpacePage.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-frame-top-clearance, --dsx-preset-amber, --dsx-preset-green) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-space/src/client/SpaceSidebar.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-sidebar-inline-padding) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-space/src/client/SpaceTaskPeek.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-frame-top-clearance) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-space/src/client/SpaceTeamWorkbench.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-frame-leading-clearance, --dsh-ui-density-offset) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-theme/src/client/AppearanceRow.module.css',
    deleteInTask: 'Z01',
    reason: 'retains --dsh-ui-density-offset asserted by apps/web/tests/settings-appearance.e2e.ts:137',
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
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-trajectory/src/client/TrajectoryToolbar.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/font-axis or unmapped legacy tokens (--dsh-trajectory-toolbar-height) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-trajectory/src/client/views.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/font-axis or unmapped legacy tokens (--dsh-trajectory-toolbar-height) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-workspace/src/client/rows/Rows.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-workspace-indent) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-workspace/src/client/rows/SessionHierarchy.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-workspace-indent) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/ui-workspace/src/client/rows/WorkspaceBrowser.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-session-list-edge-inset, --dsh-session-list-scrollbar-offset, --dsh-session-list-scrollbar-width) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/client/web/src/boot-page.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--dsh-boot-arc, --dsh-boot-bg, --dsh-boot-border) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/experimental/client-ui-command-palette/src/client/CommandPalette.module.css',
    deleteInTask: 'Z01',
    reason: 'retains externally-bound/unmapped legacy tokens (--ds-font-family-ui, --dsx-cat-indigo-text, --dsx-cat-sky-text) pending Z01 retirement',
  },
  {
    rule: 'U0-G04',
    key: 'css-legacy-prefix:packages/experimental/client-ui-people/src/client/Org.module.css',
    deleteInTask: 'Z01',
    reason: 'cross-package legacy CSS prefix (--dsh-*, --ds-*, or --dsx-*); migrate in Z01',
  },
  {
    rule: 'U0-G06',
    key: 'duplicate-writer:packages/experimental/workspace-work/src/automations.ts',
    deleteInTask: 'Z01',
    reason: 'live SCHEDULE_KIND/AUTOMATION_KIND bridge with fallback local writer until ctx.automations is always mounted (W04 audit)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/browser-bundled-externals.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/check-workspace-constraints.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/dev-web.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/doc-standard.spec.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/gen-official-bundle-catalog.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/gen-session-format-catalog.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/local-bundle-registry.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/optional-bundles.spec.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/verify-client-packages.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/verify-cordis-config.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
  {
    rule: 'U0-G08',
    key: 'script-dsh-fallback:scripts/verify-package-dependencies.ts',
    deleteInTask: 'Z01',
    reason: 'legacy manifest.dsh fallback in gate/generator script (B07 cap.boot.single-launcher)',
  },
]
