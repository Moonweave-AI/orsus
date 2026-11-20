import { defineDict } from '../../i18n/index.ts'

defineDict('dash', {
  title: 'Dashboards', subtitle: '{n} dashboards', new: 'New dashboard', 'new.sub': 'Give it a name. You add cards next.', 'new.name': 'Name', 'new.namePh': 'For example, Launch health', 'new.nameError': 'Enter a name', 'new.create': 'Create dashboard', created: 'Created {name}',
  'empty.title': 'No dashboards yet', 'empty.body': 'Pin the numbers your team watches into one page that explains itself.', 'empty.cards': 'No cards yet', 'empty.cardsBody': 'Add a stat, a chart or a heatmap to start.',
  shared: 'Shared', private: 'Only you', updated: 'Updated {when}', cards: '{n} cards', share: 'Share', arrange: 'Arrange', add: 'Add card', delete: 'Delete dashboard', deleted: 'Deleted {name}', missing: 'This dashboard no longer exists', missingBody: 'It may have been deleted.', back: 'Back to dashboards',
  summary: 'Summary', 'summary.empty': 'No summary yet. Ask the agent to write one.', 'summary.hint': 'The agent reads the cards and rewrites this summary.', rewrite: 'Rewrite summary', 'arrange.hint': 'Use the arrows to reorder cards. Remove a card with the cross.',
  'card.added': 'Card added', 'card.removed': 'Card removed', 'card.up': 'Move {name} up', 'card.down': 'Move {name} down', 'card.remove': 'Remove {name}',
  'add.title': 'Add a card', 'add.sub': 'Choose how to show a number.', 'add.type': 'Card type', 'add.source': 'Metric', 'add.name': 'Title', 'add.nameHelp': 'Leave empty to use the metric name.', 'add.confirm': 'Add card',
  'type.stat': 'Stat', 'type.line': 'Line', 'type.bar': 'Bar', 'type.donut': 'Donut', 'type.heatmap': 'Heatmap',
  'share.title': 'Share dashboard', 'share.sub': 'Control who can see this dashboard.', 'share.switch': 'Anyone in this Space can view', 'share.switchHelp': 'People can view but not edit.', 'share.link': 'Link', 'share.on': 'Dashboard shared', 'share.off': 'Dashboard is private again',
}, {
  title: '仪表盘', subtitle: '{n} 个仪表盘', new: '新建仪表盘', 'new.sub': '先起个名字，接着添加卡片。', 'new.name': '名称', 'new.namePh': '例如：发布健康度', 'new.nameError': '请输入名称', 'new.create': '创建仪表盘', created: '已创建{name}',
  'empty.title': '还没有仪表盘', 'empty.body': '把团队关注的数字放进同一页，让它自己说明情况。', 'empty.cards': '还没有卡片', 'empty.cardsBody': '添加指标、图表或热力图开始。',
  shared: '已共享', private: '仅自己可见', updated: '{when}更新', cards: '{n} 张卡片', share: '共享', arrange: '排列', add: '添加卡片', delete: '删除仪表盘', deleted: '已删除{name}', missing: '该仪表盘已不存在', missingBody: '它可能已被删除。', back: '返回仪表盘列表',
  summary: '摘要', 'summary.empty': '还没有摘要，让智能体写一份。', 'summary.hint': '智能体会阅读所有卡片并重写这份摘要。', rewrite: '重写摘要', 'arrange.hint': '用箭头调整卡片顺序，点叉号移除卡片。',
  'card.added': '已添加卡片', 'card.removed': '已移除卡片', 'card.up': '上移{name}', 'card.down': '下移{name}', 'card.remove': '移除{name}',
  'add.title': '添加卡片', 'add.sub': '选择展示数字的方式。', 'add.type': '卡片类型', 'add.source': '指标', 'add.name': '标题', 'add.nameHelp': '留空则使用指标名称。', 'add.confirm': '添加卡片',
  'type.stat': '指标', 'type.line': '折线', 'type.bar': '柱状', 'type.donut': '环形', 'type.heatmap': '热力图',
  'share.title': '共享仪表盘', 'share.sub': '控制谁可以查看这个仪表盘。', 'share.switch': '此 Space 的所有人可查看', 'share.switchHelp': '他人只能查看，不能编辑。', 'share.link': '链接', 'share.on': '仪表盘已共享', 'share.off': '仪表盘已恢复为私有',
})

defineDict('sig', {
  title: 'Signals', subtitle: '{n} stories worth a look', radar: 'Signal radar', 'radar.center': 'You', feed: 'Stories', sources: 'Sources', 'sources.sub': 'Choose where stories come from.', 'sources.gap': 'Source settings are stored in this browser only. The Host has no method for them yet.', 'sources.add': 'Add a source', 'sources.ph': 'For example, news.example.com', 'sources.addBtn': 'Add',
  'filter.source': 'Source', 'filter.allSources': 'All sources', 'filter.rel': 'Relevance', 'filter.saved': 'Saved only', 'rel.any': 'Any relevance', 'rel.min': 'Relevance {n}+', rel: 'Relevance {n}', why: 'Relevance {n} is scored against your goals and open projects.',
  'sev.urgent': 'Urgent', 'sev.watch': 'Watch', 'sev.info': 'Info', save: 'Save', unsave: 'Unsave', makeTask: 'Make task', open: 'Open', openTask: 'Open {key}', taskMade: 'Created {key}', hasTask: 'Task created',
  'empty.title': 'No signals yet', 'empty.body': 'Connect a source and relevant stories will appear here.', 'none.title': 'Nothing matches', 'none.body': 'Loosen the filters to see more stories.', clear: 'Clear filters', missing: 'Story not found', missingBody: 'It may have been removed.',
}, {
  title: '信号', subtitle: '{n} 条值得关注的动态', radar: '信号雷达', 'radar.center': '我们', feed: '动态', sources: '来源', 'sources.sub': '选择动态来自哪里。', 'sources.gap': '来源设置目前只保存在此浏览器中，Host 还没有对应方法。', 'sources.add': '添加来源', 'sources.ph': '例如 news.example.com', 'sources.addBtn': '添加',
  'filter.source': '来源', 'filter.allSources': '全部来源', 'filter.rel': '相关度', 'filter.saved': '仅看已收藏', 'rel.any': '任意相关度', 'rel.min': '相关度 {n}+', rel: '相关度 {n}', why: '相关度 {n} 根据你的目标和进行中的项目计算。',
  'sev.urgent': '紧急', 'sev.watch': '留意', 'sev.info': '资讯', save: '收藏', unsave: '取消收藏', makeTask: '转为任务', open: '打开', openTask: '打开 {key}', taskMade: '已创建 {key}', hasTask: '已建任务',
  'empty.title': '还没有信号', 'empty.body': '连接一个来源后，相关动态会出现在这里。', 'none.title': '没有符合的动态', 'none.body': '放宽筛选条件查看更多。', clear: '清除筛选', missing: '找不到该动态', missingBody: '它可能已被移除。',
})
