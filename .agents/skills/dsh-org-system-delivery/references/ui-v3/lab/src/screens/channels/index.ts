/** Space chat (D5). Package `experimental/client-ui-space-chat`. */
import { registerScreen, type ScreenMeta } from '../../app/registry.ts'
import { registerFlow } from '../../app/flows.ts'
import { ROUTES } from '../../app/routes.ts'
import { SpaceChatScreen } from './SpaceChat.tsx'
import './i18n.ts'
import { ensureChannelSeed } from '../../store/domains/channelRuns.ts'

ensureChannelSeed()

const P = 'packages/experimental/client-ui-space-chat/src/chat'
const common: Pick<ScreenMeta, 'package' | 'i18nNs'> = { package: 'experimental/client-ui-space-chat', i18nNs: 'client-ui-space-chat (chat/locales.ts: chat.*)' }

registerScreen({
  id: 'chat.channels', route: ROUTES.chat, area: 'collab', title: 'chat.title', component: SpaceChatScreen,
  meta: { ...common, flows: ['D5'], slot: 'main#space-chat', status: 'live',
    files: { change: [`${P}/SpaceChat.tsx`, `${P}/SpaceChat.module.css`, `${P}/locales.ts`], add: [`${P}/ChannelRuns.ts`] },
    remotes: ['chatPage.listChannels', 'chatPage.getTimeline', 'chatPage.post'],
    notes: 'A channel is a conversation: people are user messages, agent replies are full assistant turns with Open run (child transcript with lineage). Composer is the conversation InputBar with an @ target picker; agent approvals take over the composer. ui-chat, ui-conversation, ui-approval, ui-subagent. Channel list is a page of its own on phones.' },
})
registerScreen({
  id: 'chat.thread', route: ROUTES.chat + '/:id', sampleRoute: ROUTES.chat + '/ch-launch', area: 'collab', title: 'chat.title.thread', component: SpaceChatScreen,
  meta: { ...common, flows: ['D5'], slot: 'main#space-chat', status: 'live',
    files: { change: [`${P}/SpaceChat.tsx`], add: [`ui-subagent/ChildTranscript.tsx`] },
    remotes: ['chatPage.getTimeline', 'chatPage.post', 'chatPage.convertToTask', 'chatPage.reassign', 'chatPage.freeze', 'chatPage.escalate'],
    notes: 'Message to task lands in the Inbox project. Agent messages offer Reassign, Escalate and Freeze (freeze asks for confirmation). The outcome shows as a quiet notice under the turn. The Host has no unfreeze Remote: resume happens in Workforce.' },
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
    { route: ROUTES.chat + '/ch-launch', caption: { en: 'Pick a channel. People are user messages; agents answer with full assistant turns. Hover a message and press “Make task”.', zh: '选择一个频道。成员的发言是用户消息；智能体以完整的助手回合回复。悬停消息点“转为任务”。' } },
    { route: ROUTES.chat + '/ch-agents', caption: { en: 'On an agent message open Agent actions to reassign, escalate or freeze it. The result appears as a notice line.', zh: '在智能体回合上打开“智能体操作”，可重新分配、升级或冻结。结果以提示行显示。' } },
    { route: ROUTES.chat + '/ch-general', caption: { en: 'Type @ or use the To menu to address an agent. It runs, may ask approval in the composer, then replies. Open run shows its transcript.', zh: '输入 @ 或用“发送给”菜单指定智能体。它会运行，必要时在输入框请求批准，然后回复；“打开运行”可查看其记录。' } },
    { route: ROUTES.chat + '/new', caption: { en: 'New channel: lowercase name, topic and members (needs backend).', zh: '新建频道：小写名称、主题和成员（需要后端）。' } },
  ],
})
