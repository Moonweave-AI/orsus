/** Resident area: agent profile (E6). */
import { registerScreen, type ScreenProps } from '../../app/registry.ts'
import { ResidentProfile } from '../../domain/client-ui-resident/ResidentProfile.tsx'
import '../../domain/client-ui-resident/i18n.ts'

function ResidentRoute({ params, query }: ScreenProps) { return <ResidentProfile id={params['id'] ?? ''} tab={query.get('tab')} /> }
const P = 'packages/experimental/client-ui-resident/src/profile'
registerScreen({
  id: 'resident.profile', route: '/resident/:id', sampleRoute: '/resident/a-weft', area: 'org', title: 'resident.title', component: ResidentRoute,
  meta: {
    package: 'client-ui-resident', slot: 'resident.profile', flows: ['E6', 'E5', 'E7'], i18nNs: 'client-ui-resident (locales.ts: resident.*)', status: 'ui-gap',
    files: { change: [`${P}/ResidentProfile.tsx`, `${P}/ResidentProfile.module.css`, `${P}/Facts.tsx`, `${P}/CharterDraft.tsx`, `${P}/model.ts`], add: [`${P}/CharterTab.tsx`, `${P}/AutonomyTab.tsx`, `${P}/DutiesTab.tsx`, `${P}/ThreadsTab.tsx`] },
    remotes: ['residentProfile/getProfile', 'residentProfile/listFacts', 'residentProfile/correctFact', 'residentProfile/draftCharter', 'residentProfile/decideCharter (applyCharterProposal, no Remote)', 'residentProfile/setPaused (proposed)', 'residentProfile/setAutonomy (proposed)', 'residentProfile/setBudget (proposed)', 'residentProfile/addDuty, removeDuty (proposed)'],
    notes: 'Live: profile, facts, correct fact, draft charter. ui-gap: approving a charter proposal. be-gap: pause/resume, editing autonomy and budget, editing duties. Charter drafts do not change the approved text until approved; versions form the history.',
  },
})
