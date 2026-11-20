import { defineDict } from '../../i18n/index.ts'

defineDict('auto', {
  title: 'Automations', subtitle: '{on} of {n} are on', new: 'New', 'new.schedule': 'Scheduled automation', 'new.rule': 'Rule automation', 'new.sub': 'Say when, what to do and who does it.', search: 'Search automations',
  'type.all': 'All', 'type.schedule': 'Scheduled', 'type.rule': 'Rules', 'kind.schedule': 'Scheduled', 'kind.rule': 'Rule', 'status.all': 'Any status', 'status.on': 'On', 'status.off': 'Paused',
  'col.name': 'Automation', 'col.type': 'Type', 'col.agent': 'Agent', 'col.last': 'Last run', 'col.next': 'Next run', 'col.on': 'On', toggle: 'Turn {name} on or off', onEvent: 'On event',
  'runStatus.ok': 'Succeeded', 'runStatus.failed': 'Failed', 'runStatus.skipped': 'Dry run', 'runStatus.needs-approval': 'Needs approval',
  'empty.title': 'No automations yet', 'empty.body': 'Let an agent do recurring work on a schedule, or react when something happens.', 'empty.filtered': 'No automations match', 'empty.filteredBody': 'Clear the filters to see all of them.',
  create: 'Create automation', save: 'Save changes', saved: 'Saved {name}', created: 'Created {name}', deleted: 'Deleted {name}', enabledToast: '{name} is on', pausedToast: '{name} is paused',
  'tab.edit': 'Settings', 'tab.runs': 'Runs', 'tab.history': 'History', 'runs.count': '{n} runs', 'runs.empty': 'No runs yet', 'runs.emptyBody': 'Run it now or run a dry run to see how it behaves.', runNow: 'Run now', 'run.ok': 'Run finished', 'run.failed': 'Run failed',
  'rev.empty': 'No history yet', 'rev.current': 'Current version', 'rev.restore': 'Restore this version', 'rev.restored': 'Restored version {n}', 'rev.n': 'Version {n}',
  missing: 'This automation no longer exists', missingBody: 'It may have been deleted.', back: 'Back to automations', conflictBody: 'Someone saved this automation while you were editing. Reload to see theirs, or keep your version.',
}, {
  title: '自动化', subtitle: '{n} 个中有 {on} 个已开启', new: '新建', 'new.schedule': '定时自动化', 'new.rule': '规则自动化', 'new.sub': '说明何时、做什么、由谁来做。', search: '搜索自动化',
  'type.all': '全部', 'type.schedule': '定时', 'type.rule': '规则', 'kind.schedule': '定时', 'kind.rule': '规则', 'status.all': '任意状态', 'status.on': '已开启', 'status.off': '已暂停',
  'col.name': '自动化', 'col.type': '类型', 'col.agent': '智能体', 'col.last': '上次运行', 'col.next': '下次运行', 'col.on': '开启', toggle: '开启或关闭{name}', onEvent: '事件触发',
  'runStatus.ok': '成功', 'runStatus.failed': '失败', 'runStatus.skipped': '试运行', 'runStatus.needs-approval': '待批准',
  'empty.title': '还没有自动化', 'empty.body': '让智能体按计划处理重复工作，或在事情发生时自动响应。', 'empty.filtered': '没有符合条件的自动化', 'empty.filteredBody': '清除筛选即可查看全部。',
  create: '创建自动化', save: '保存修改', saved: '已保存{name}', created: '已创建{name}', deleted: '已删除{name}', enabledToast: '{name}已开启', pausedToast: '{name}已暂停',
  'tab.edit': '设置', 'tab.runs': '运行记录', 'tab.history': '修订历史', 'runs.count': '{n} 次运行', 'runs.empty': '还没有运行记录', 'runs.emptyBody': '立即运行或试运行，看看它的表现。', runNow: '立即运行', 'run.ok': '运行完成', 'run.failed': '运行失败',
  'rev.empty': '暂无历史', 'rev.current': '当前版本', 'rev.restore': '恢复到此版本', 'rev.restored': '已恢复到版本 {n}', 'rev.n': '版本 {n}',
  missing: '该自动化已不存在', missingBody: '它可能已被删除。', back: '返回自动化列表', conflictBody: '你编辑期间，别人保存了这个自动化。可以重新加载查看对方的版本，或保留你的版本。',
})

defineDict('goals', {
  title: 'Goals', subtitle: '{n} objectives this period', new: 'New objective', newSub: 'What do you want to achieve, and by when?', create: 'Create objective', edit: 'Edit objective', saved: 'Objective saved', created: 'Objective created. Add key results next.', deleted: 'Deleted {title}', back: 'Back to goals', missing: 'This objective no longer exists', missingBody: 'It may have been deleted.',
  'f.all': 'All', 'empty.title': 'No objectives yet', 'empty.body': 'Set a north star, then add objectives with measurable key results.', 'empty.filtered': 'No objectives with this confidence',
  'ns.title': 'North star', 'ns.empty': 'No north star yet. Write the one sentence everything else points to.', 'ns.set': 'Set north star', 'ns.edit': 'Edit north star', 'ns.help': 'Shown to everyone in the Space above all objectives.', 'ns.statement': 'Statement', 'ns.metricLabel': 'Metric', 'ns.metricHelp': 'How you will know it is working.', 'ns.metric': 'Measured by {m}', 'ns.saved': 'North star saved',
  'field.title': 'Objective', 'field.titlePh': 'For example, Launch Atlas 2.0 without incidents', 'field.titleError': 'Enter an objective', 'field.owner': 'Owner', 'field.end': 'Ends', 'field.confidence': 'Confidence', ends: 'In {n} days', krAfter: 'After creating the objective you can add key results.',
  'kr.title': 'Key results', 'kr.add': 'Add key result', 'kr.remove': 'Remove key result', 'kr.removed': 'Key result removed', 'kr.name': 'Key result', 'kr.namePh': 'For example, Customers upgraded in week one', 'kr.nameError': 'Enter a key result', 'kr.start': 'Start', 'kr.target': 'Target', 'kr.unit': 'Unit', 'kr.kind': 'Tracking', 'kr.manual': 'Manual check-ins', 'kr.metricKind': 'From a metric',
  'checkin.title': 'Check in', 'checkin.save': 'Save check-in', 'checkin.saved': 'Progress updated', 'checkin.value': 'Current value {unit}', 'checkin.help': 'From {from} to {to}', 'checkin.nan': 'Enter a number', 'checkin.range': 'Enter a value between {from} and {to}', 'checkin.note': 'Note', 'checkin.notePh': 'What changed since the last check-in?',
}, {
  title: '目标', subtitle: '本期共 {n} 个目标', new: '新建目标', newSub: '你想达成什么，什么时候达成？', create: '创建目标', edit: '编辑目标', saved: '目标已保存', created: '目标已创建，接着添加关键结果。', deleted: '已删除{title}', back: '返回目标列表', missing: '该目标已不存在', missingBody: '它可能已被删除。',
  'f.all': '全部', 'empty.title': '还没有目标', 'empty.body': '先设定北极星，再添加带可衡量关键结果的目标。', 'empty.filtered': '没有这个信心等级的目标',
  'ns.title': '北极星', 'ns.empty': '还没有北极星。写下所有工作都指向的那句话。', 'ns.set': '设定北极星', 'ns.edit': '编辑北极星', 'ns.help': '显示在 Space 所有目标的上方，所有人可见。', 'ns.statement': '表述', 'ns.metricLabel': '指标', 'ns.metricHelp': '如何判断它在起作用。', 'ns.metric': '衡量指标：{m}', 'ns.saved': '北极星已保存',
  'field.title': '目标', 'field.titlePh': '例如：无事故发布 Atlas 2.0', 'field.titleError': '请输入目标', 'field.owner': '负责人', 'field.end': '结束于', 'field.confidence': '信心', ends: '{n} 天后', krAfter: '创建目标后即可添加关键结果。',
  'kr.title': '关键结果', 'kr.add': '添加关键结果', 'kr.remove': '移除关键结果', 'kr.removed': '已移除关键结果', 'kr.name': '关键结果', 'kr.namePh': '例如：首周完成升级的客户', 'kr.nameError': '请输入关键结果', 'kr.start': '起始值', 'kr.target': '目标值', 'kr.unit': '单位', 'kr.kind': '跟踪方式', 'kr.manual': '手动更新', 'kr.metricKind': '来自指标',
  'checkin.title': '更新进度', 'checkin.save': '保存', 'checkin.saved': '进度已更新', 'checkin.value': '当前值 {unit}', 'checkin.help': '从 {from} 到 {to}', 'checkin.nan': '请输入数字', 'checkin.range': '请输入 {from} 到 {to} 之间的值', 'checkin.note': '备注', 'checkin.notePh': '自上次更新以来有什么变化？',
})

defineDict('goalDemo', {
  title: 'Session goal', sub: 'The goal bar above a conversation composer (the /goal command).', sample: 'Get the Atlas 2.0 release candidate green', m1: 'Let’s get the release candidate green today.', m2: 'On it. I will run the smoke suite and fix what fails.', composer: 'Message Warp…', turn: 'Simulate a turn', set: 'Goal set', done: 'Goal complete', cleared: 'Goal cleared', note: 'In the product the bar is driven by the goals Remote: the agent and you can pause, resume, complete or clear the goal.',
}, {
  title: '会话目标', sub: '对话输入框上方的目标栏（/goal 命令）。', sample: '让 Atlas 2.0 发布候选版通过全部检查', m1: '我们今天把发布候选版跑绿吧。', m2: '收到。我会运行冒烟测试并修复失败项。', composer: '给经线发消息…', turn: '模拟一轮', set: '已设定目标', done: '目标已完成', cleared: '已清除目标', note: '在产品中，目标栏由 goals Remote 驱动：你和智能体都可以暂停、继续、完成或清除目标。',
})
