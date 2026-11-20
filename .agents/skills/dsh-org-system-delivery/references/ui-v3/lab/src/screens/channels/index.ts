/** Space chat (D5). Package `experimental/client-ui-space-chat`. */
import { registerScreen, type ScreenMeta } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { SpaceChatScreen } from './SpaceChat.tsx'
import './i18n.ts'

const P = 'packages/experimental/client-ui-space-chat/src/chat'
const common: Pick<ScreenMeta, 'package' | 'i18nNs'> = { package: 'experimental/client-ui-space-chat', i18nNs: 'client-ui-space-chat (chat/locales.ts: chat.*)' }

registerScreen({
  id: 'chat.channels', route: ROUTES.chat, area: 'collab', title: 'chat.title', component: SpaceChatScreen,
  meta: { ...common, flows: ['D5'], slot: 'main#space-chat', status: 'live',
    files: { change: [`${P}/SpaceChat.tsx`, `${P}/SpaceChat.module.css`, `${P}/Thread.tsx`, `${P}/Message.tsx`, `${P}/Composer.tsx`, `${P}/locales.ts`], add: [`${P}/MentionPicker.tsx`, `${P}/BusCard.tsx`] },
    remotes: ['chatPage.listChannels', 'chatPage.getTimeline', 'chatPage.post'],
    notes: 'People in bubbles, agents as plain full-width text with the violet-ringed square avatar. @ mention picker; mentioning an agent simulates its reply. Channel list is a page of its own on phones.' },
})
registerScreen({
  id: 'chat.thread', route: ROUTES.chat + '/:id', sampleRoute: ROUTES.chat + '/ch-launch', area: 'collab', title: 'chat.title.thread', component: SpaceChatScreen,
  meta: { ...common, flows: ['D5'], slot: 'main#space-chat', status: 'live',
    files: { change: [`${P}/Thread.tsx`, `${P}/Message.tsx`, `${P}/Composer.tsx`], add: [`${P}/BusCard.tsx`] },
    remotes: ['chatPage.getTimeline', 'chatPage.post', 'chatPage.convertToTask', 'chatPage.reassign', 'chatPage.freeze', 'chatPage.escalate'],
    notes: 'Message to task lands in the Inbox project. Agent messages offer Reassign, Escalate and Freeze (freeze asks for confirmation). Bus cards show the outcome under the message. The Host has no unfreeze Remote: resume happens in Workforce.' },
})
registerScreen({
  id: 'chat.new', route: ROUTES.chat + '/new', area: 'collab', title: 'chat.title.new', component: SpaceChatScreen,
  meta: { ...common, flows: ['D5'], slot: 'main#space-chat', status: 'be-gap',
    files: { change: [`${P}/SpaceChat.tsx`], add: [`${P}/CreateChannel.tsx`] }, remotes: ['chatPage.createChannel (proposed)'],
    notes: 'Needs backend: channels are implicit today, there is no create, rename or archive Remote. Name rules (lowercase, hyphens, unique) are enforced in the form and again by the Host.' },
})

registerFlow({
  id: 'D5', area: 'D', title: { en: 'Space chat', zh: 'Space 聊天' },
  steps: [
    { route: ROUTES.chat + '/ch-launch', caption: { en: 'Pick a channel. People speak in bubbles; agents answer as plain text with a violet square avatar. Hover a message and press “Make task”.', zh: '选择一个频道。成员的发言在气泡里；智能体以纯文本回复，头像是紫色方形。悬停消息点“转为任务”。' } },
    { route: ROUTES.chat + '/ch-agents', caption: { en: 'On an agent message open Agent actions to reassign, escalate or freeze it. The result appears as a card.', zh: '在智能体消息上打开“智能体操作”，可重新分配、升级或冻结。结果会以卡片显示。' } },
    { route: ROUTES.chat + '/ch-general', caption: { en: 'Type @ in the composer to mention a person or an agent. An agent answers after a moment.', zh: '在输入框里输入 @ 提及成员或智能体，智能体稍后会回复。' } },
    { route: ROUTES.chat + '/new', caption: { en: 'New channel: lowercase name, topic and members (needs backend).', zh: '新建频道：小写名称、主题和成员（需要后端）。' } },
  ],
})
