/** Ask knowledge (D7): palette Ask tab. Package `experimental/client-ui-knowledge` plus a registration hook in the palette. */
import { registerScreen } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { registerAskMode, registerCapture } from '../../app/CommandPalette.tsx'
import { actions } from '../../store/index.ts'
import { ROUTES } from '../../app/routes.ts'
import { AskMode } from './AskMode.tsx'
import { AskRoute } from './AskRoute.tsx'
import '../personal/i18n.ts'
import './i18n.ts'

registerAskMode(AskMode)
registerCapture((title) => actions.homePage.capture(title))

registerScreen({
  id: 'knowledge.ask', route: '/ask', area: 'collab', title: 'ask.title', component: AskRoute, hidden: true,
  meta: { package: 'experimental/client-ui-knowledge', slot: 'palette#ask', i18nNs: 'client-ui-knowledge (client/locales.ts: ask.*)', status: 'live', flows: ['D7', 'C3'],
    files: { change: ['packages/experimental/client-ui-knowledge/src/client/QuestionMode.tsx', 'packages/experimental/client-ui-knowledge/src/client/QuestionMode.module.css', 'packages/experimental/client-ui-knowledge/src/client/locales.ts'], add: ['packages/experimental/client-ui-knowledge/src/client/Sources.tsx'] },
    remotes: ['knowledgePage.ask', 'knowledgePage.saveAsPage', 'knowledgePage.makeTask'],
    notes: 'Overlay of the command palette (⌘K, Tab to Ask). Answers cite numbered sources; actions: Save as page, Make task (Inbox project), Copy. The conversation is kept until "New conversation". Palette side: registerAskMode and registerCapture hooks in client-ui-command-palette; ⌘K with text also offers "Capture as a task".' },
})
registerFlow({
  id: 'D7', area: 'D', title: { en: 'Ask your Space', zh: '向 Space 提问' },
  steps: [
    { route: '/ask', caption: { en: 'Press ⌘K, then Tab to Ask. Pick an example or type a question and press Enter.', zh: '按 ⌘K，再按 Tab 切到“提问”。选一个示例，或输入问题后按 Enter。' } },
    { route: '/ask', caption: { en: 'The answer is an assistant turn with a Sources row. Save it as a page or make a task from it.', zh: '回答是一条助手回合，带“来源”行。可以把它保存为页面，或转为任务。' } },
    { route: ROUTES.work + '?project=p-inbox', caption: { en: 'Tasks made from answers land in the Inbox project.', zh: '由回答创建的任务会进入“收集箱”项目。' } },
  ],
})
