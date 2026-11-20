/** v4 additions to the `space` namespace: dashboard home, pages gallery, editor chrome, database view options. */
import { defineDict } from '../../i18n/index.ts'

defineDict('space', {
  'home.quick': 'Start something', 'home.quick.page': 'Blank page', 'home.quick.pageHint': 'Write freely', 'home.quick.meeting': 'Meeting notes', 'home.quick.meetingHint': 'Agenda, notes, actions', 'home.quick.plan': 'Plan', 'home.quick.planHint': 'Goals and next steps', 'home.quick.db': 'Database', 'home.quick.dbHint': 'Tables, boards, calendars',
  'home.kpi.pages': 'Pages', 'home.kpi.dbs': 'Databases', 'home.kpi.rows': '{n} rows in total', 'home.kpi.members': 'Members', 'home.kpi.edits': 'Edits this week', 'home.kpi.updated': 'last edit {when}', 'home.kpi.shared': '{n} shared outside the Space',
  'home.updated': 'Updated {when}', 'home.activity': 'Recent activity', 'home.activitySub': 'Edits to pages and databases', 'home.pagesSub': 'Most recently edited', 'home.dbsSub': 'Structured data your team and agents share', 'home.open': 'Open', 'home.rowsViews': '{rows} rows · {views} views',
  'pages.gallery': 'Gallery', 'pages.list': 'List', 'pages.layout': 'Layout', 'pages.count': '{n} pages', 'pages.sub': 'Sub-page of {name}',
  'page.words': '{n} words', 'page.share.chip': 'Shared', 'page.editedBy': 'Edited {when}', 'page.cover': 'Document', 'page.toc': 'On this page',
  'db.viewOptions': 'View options', 'db.viewOptionsBody': 'Sort, filter and group this view.', 'db.rowCount': '{n} rows', 'db.done': 'Done', 'folders.more': 'Folder actions',
}, {
  'home.quick': '快速开始', 'home.quick.page': '空白页面', 'home.quick.pageHint': '自由书写', 'home.quick.meeting': '会议纪要', 'home.quick.meetingHint': '议程、记录、待办', 'home.quick.plan': '计划', 'home.quick.planHint': '目标与下一步', 'home.quick.db': '数据库', 'home.quick.dbHint': '表格、看板、日历',
  'home.kpi.pages': '页面', 'home.kpi.dbs': '数据库', 'home.kpi.rows': '共 {n} 行数据', 'home.kpi.members': '成员', 'home.kpi.edits': '本周编辑', 'home.kpi.updated': '最近编辑于{when}', 'home.kpi.shared': '{n} 个已对外分享',
  'home.updated': '{when}更新', 'home.activity': '最近动态', 'home.activitySub': '页面与数据库的编辑', 'home.pagesSub': '最近编辑', 'home.dbsSub': '团队和智能体共享的结构化数据', 'home.open': '打开', 'home.rowsViews': '{rows} 行 · {views} 个视图',
  'pages.gallery': '画廊', 'pages.list': '列表', 'pages.layout': '布局', 'pages.count': '{n} 个页面', 'pages.sub': '{name}的子页面',
  'page.words': '{n} 字', 'page.share.chip': '已分享', 'page.editedBy': '{when}编辑', 'page.cover': '文档', 'page.toc': '本页目录',
  'db.viewOptions': '视图选项', 'db.viewOptionsBody': '为此视图设置排序、筛选和分组。', 'db.rowCount': '{n} 行', 'db.done': '完成', 'folders.more': '文件夹操作',
})
