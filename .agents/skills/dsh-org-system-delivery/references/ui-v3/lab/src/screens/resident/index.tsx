/** Resident area: agent profile (E6). */
import { registerScreen, type ScreenProps } from '../../app/registry.ts'
import { ResidentProfile } from '../../domain/client-ui-resident/ResidentProfile.tsx'
import '../../domain/client-ui-resident/i18n.ts'

function ResidentRoute({ params, query }: ScreenProps) { return <ResidentProfile id={params['id'] ?? ''} tab={query.get('tab')} /> }
const P = 'packages/experimental/client-ui-resident/src/profile'
registerScreen({
  id: 'resident.profile', route: '/resident/:id', sampleRoute: '/resident/a-weft', area: 'org', title: 'resident.title', component: ResidentRoute, hidden: true,
  meta: {
    package: 'client-ui-resident', slot: 'resident.profile', flows: ['E6', 'E5', 'E7'], i18nNs: 'client-ui-resident (locales.ts: resident.*)', status: 'live',
    files: { change: [`${P}/ResidentProfile.tsx`, `${P}/ResidentProfile.module.css`, `${P}/Facts.tsx`, `${P}/CharterDraft.tsx`, `${P}/model.ts`], add: [`${P}/CharterTab.tsx`, `${P}/AutonomyTab.tsx`, `${P}/DutiesTab.tsx`, `${P}/ThreadsTab.tsx`] },
    remotes: ['residentProfile/getProfile', 'residentProfile/listFacts', 'residentProfile/correctFact', 'residentProfile/draftCharter', 'residentProfile/applyCharterProposal'],
    notes: 'Live: profile, facts, correct fact, draft charter, applyCharterProposal, plus preset/domains/scopes display.',
  },
})
