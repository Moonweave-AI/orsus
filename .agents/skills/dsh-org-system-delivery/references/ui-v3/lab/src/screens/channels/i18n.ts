import { defineDict } from '../../i18n/index.ts'

defineDict('chat', {
  title: 'Chat', 'title.thread': 'Channel', 'title.new': 'New channel', channels: 'Channels', newChannel: 'New channel', members: '{n} members', noTopic: 'No topic yet', today: 'Today', yesterday: 'Yesterday', newMessages: 'New', agent: 'Agent', you: 'You', back: 'Channels', unread: '{n} unread',
  placeholder: 'Message #{name}', send: 'Send', attach: 'Attach a file', hint: 'Enter to send · Shift+Enter for a new line · @ to mention', 'mention.title': 'Mention', 'mention.empty': 'Nobody matches', 'mention.agent': 'Agent', typing: '{who} is typing…',
  makeTask: 'Make task', taskMade: 'Task {key} created in Inbox', taskChip: 'Task {key}', openTask: 'Open', agentActions: 'Agent actions', reassign: 'Reassign…', freeze: 'Freeze agent', escalate: 'Escalate…',
  'card.reassign': 'Reassigned to {who}', 'card.freeze': 'Agent frozen', 'card.escalate': 'Escalated to {who}', 'card.reason': 'Reason: {r}', 'card.openInbox': 'Open Inbox',
  'reassign.title': 'Reassign this work', 'reassign.body': 'Pick who takes over. They get an Inbox item.', 'reassign.to': 'New owner', 'reassign.confirm': 'Reassign',
  'escalate.title': 'Escalate to a person', 'escalate.body': 'They are asked to decide.', 'escalate.to': 'Escalate to', 'escalate.confirm': 'Escalate',
  'freeze.title': 'Freeze {who}?', 'freeze.body': '{who} stops every run until someone resumes it in Workforce. Work in progress is kept.', 'freeze.confirm': 'Freeze', pickPerson: 'Choose a person',
  'create.title': 'New channel', 'create.subtitle': 'A channel keeps one topic in one place.', 'create.name': 'Name', 'create.nameHelp': 'Lowercase letters, numbers and hyphens', 'create.nameEmpty': 'Enter a channel name', 'create.nameFormat': 'Use lowercase letters, numbers and hyphens only', 'create.nameTaken': 'A channel with this name already exists', 'create.topic': 'Topic', 'create.topicHelp': 'What belongs here?', 'create.members': 'Members', 'create.submit': 'Create channel', created: 'Created #{name}',
  'empty.title': 'No channels yet', 'empty.body': 'Create a channel to talk with people and agents about one topic.', 'empty.thread': 'No messages yet', 'empty.threadBody': 'Say hello, or mention an agent with @ to hand it work.', 'pick.title': 'Pick a channel', 'pick.body': 'Choose a channel to read and post.',
  'offline.composer': 'You are offline. Messages cannot be sent.', 'error.send': 'Message not sent', 'error.generic': 'The Host returned an error.', 'error.offline': 'You are offline.', 'error.forbidden': 'Your role cannot post here.', 'error.conflict': 'The channel changed. Try again.', 'error.missing': 'This Host does not support this action yet.', retry: 'Try again',
  'perm.who': 'a Space owner', notFound: 'Channel not found', notFoundBody: 'It may have been removed.', loadFailed: 'Could not load Chat',
}, {
  title: '聊天', 'title.thread': '频道', 'title.new': '新建频道', channels: '频道', newChannel: '新建频道', members: '{n} 位成员', noTopic: '还没有主题', today: '今天', yesterday: '昨天', newMessages: '新消息', agent: '智能体', you: '我', back: '频道', unread: '{n} 条未读',
  placeholder: '发消息到 #{name}', send: '发送', attach: '添加附件', hint: 'Enter 发送 · Shift+Enter 换行 · @ 提及', 'mention.title': '提及', 'mention.empty': '没有匹配的人', 'mention.agent': '智能体', typing: '{who}正在输入…',
  makeTask: '转为任务', taskMade: '已在收集箱创建任务 {key}', taskChip: '任务 {key}', openTask: '打开', agentActions: '智能体操作', reassign: '重新分配…', freeze: '冻结智能体', escalate: '升级…',
  'card.reassign': '已重新分配给 {who}', 'card.freeze': '智能体已冻结', 'card.escalate': '已升级给 {who}', 'card.reason': '原因：{r}', 'card.openInbox': '打开收件箱',
  'reassign.title': '重新分配这项工作', 'reassign.body': '选择谁来接手。对方会收到一条收件箱事项。', 'reassign.to': '新负责人', 'reassign.confirm': '重新分配',
  'escalate.title': '升级给某位成员', 'escalate.body': '对方会被请求作出决定。', 'escalate.to': '升级给', 'escalate.confirm': '升级',
  'freeze.title': '冻结{who}？', 'freeze.body': '{who}会停止所有运行，直到有人在编制中恢复它。进行中的工作会保留。', 'freeze.confirm': '冻结', pickPerson: '选择一位成员',
  'create.title': '新建频道', 'create.subtitle': '一个频道，把一个话题放在一处。', 'create.name': '名称', 'create.nameHelp': '小写字母、数字和连字符', 'create.nameEmpty': '请输入频道名称', 'create.nameFormat': '只能使用小写字母、数字和连字符', 'create.nameTaken': '已有同名频道', 'create.topic': '主题', 'create.topicHelp': '这里讨论什么？', 'create.members': '成员', 'create.submit': '创建频道', created: '已创建 #{name}',
  'empty.title': '还没有频道', 'empty.body': '创建一个频道，围绕一个话题与成员和智能体交流。', 'empty.thread': '还没有消息', 'empty.threadBody': '打个招呼，或用 @ 提及智能体来交给它工作。', 'pick.title': '选择一个频道', 'pick.body': '选择频道后即可阅读和发言。',
  'offline.composer': '你已离线，无法发送消息。', 'error.send': '消息未发送', 'error.generic': 'Host 返回了错误。', 'error.offline': '你已离线。', 'error.forbidden': '你的角色无法在此发言。', 'error.conflict': '频道已变化，请重试。', 'error.missing': '当前 Host 暂不支持此操作。', retry: '重试',
  'perm.who': 'Space 所有者', notFound: '找不到该频道', notFoundBody: '它可能已被移除。', loadFailed: '无法加载聊天',
})

defineDict('chat', {
  composer: 'Message #{name}', placeholderTo: 'Message {name}', to: 'Send to', toName: 'To {name}', toEveryone: 'To the channel',
}, {
  composer: '发消息到 #{name}', placeholderTo: '发消息给 {name}', to: '发送给', toName: '发给 {name}', toEveryone: '发给整个频道',
})
