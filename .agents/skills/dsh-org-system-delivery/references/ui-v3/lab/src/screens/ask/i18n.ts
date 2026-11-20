import { defineDict } from '../../i18n/index.ts'

defineDict('ask', {
  title: 'Ask', 'empty.title': 'Ask about this Space', 'empty.body': 'Answers cite the pages, tasks and signals in your Space.', try: 'Try asking',
  ex1: 'Why do enterprise admins stall in onboarding?', ex2: 'What is the plan for the Atlas 2.0 launch?', ex3: 'Who approves expenses above $200?',
  hint: 'Press Enter to ask', asking: 'Reading your Space…', you: 'You', sources: 'Sources', 'source.page': 'Page', 'source.task': 'Task', 'source.story': 'Signal',
  save: 'Save as page', saving: 'Saving…', saved: 'Saved as page', openPage: 'Open page', makeTask: 'Make task', taskMade: 'Task {key} created in Inbox', taskOpen: 'Open', copy: 'Copy', copied: 'Copied',
  'none.title': 'No answer found', 'none.body': 'Nothing in this Space matches. Try other words, or make a task so someone looks into it.',
  'error.title': 'Could not get an answer', 'error.offline': 'You are offline.', 'error.forbidden': 'Your role cannot ask questions here.', 'error.generic': 'The Host returned an error.', retry: 'Try again', clear: 'New conversation', followUp: 'Ask a follow-up', saveFailed: 'Could not save',
}, {
  title: '提问', 'empty.title': '就这个 Space 提问', 'empty.body': '回答会引用你 Space 中的页面、任务和信号。', try: '试着问问',
  ex1: '企业管理员为什么在引导流程中停滞？', ex2: 'Atlas 2.0 发布的计划是什么？', ex3: '超过 200 美元的报销谁来批准？',
  hint: '按 Enter 提问', asking: '正在阅读你的 Space…', you: '我', sources: '来源', 'source.page': '页面', 'source.task': '任务', 'source.story': '信号',
  save: '保存为页面', saving: '保存中…', saved: '已保存为页面', openPage: '打开页面', makeTask: '转为任务', taskMade: '已在收集箱创建任务 {key}', taskOpen: '打开', copy: '复制', copied: '已复制',
  'none.title': '没有找到答案', 'none.body': 'Space 中没有匹配的内容。换个说法试试，或创建一个任务让人来查。',
  'error.title': '无法获得回答', 'error.offline': '你已离线。', 'error.forbidden': '你的角色无法在此提问。', 'error.generic': 'Host 返回了错误。', retry: '重试', clear: '新对话', followUp: '继续追问', saveFailed: '无法保存',
})
