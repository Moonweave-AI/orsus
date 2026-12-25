/** Copy of the interface parts, in English and Simplified Chinese. */

/** Locale namespace of this package. */
export const NS = 'openui'

/** English dictionary. */
export const en = {
  'block.drawing': 'Drawing the answer',
  'block.broken': 'This block could not be drawn, so its text is shown.',
  'block.partial': 'Some parts of this block could not be drawn. Ask for it again to see them.',
  'block.cut': '{count} more not shown.',
  'action.refused': 'This button names an operation or input that cannot be sent. Ask for it in your own words.',
  'action.opens': 'Opens {host}',
  'action.call': 'Use connector_call to run the operation "{operation}" on the connection "{connection}".',
  'action.input': 'Input: {input}',
  'action.context': 'Context: {context}',
  'action.values': 'Values:',
  'action.yes': 'yes',
  'action.no': 'no',
  'field.choose': 'Choose',
  'chart.series': 'Chart series',
  'chart.label': 'Chart: {summary}',
  'stat.history': 'History of {label}',
  'tabs.label': 'Views',
  'table.filter': 'Filter rows',
  'table.none': 'No row matches.',
  'table.detail': 'Details of {row}',
  'checklist.count': '{done} of {all} done',
  'steps.done': 'Done',
  'steps.current': 'In progress',
  'steps.todo': 'To do',
  'code.copy': 'Copy',
  'code.copied': 'Copied',
}

/** One key of the dictionaries. */
export type OpenUiKey = keyof typeof en

/** Simplified Chinese dictionary. */
export const zh: Record<OpenUiKey, string> = {
  'block.drawing': '正在绘制回答',
  'block.broken': '无法绘制此内容块，因此显示其原文。',
  'block.partial': '此内容块中有部分元素无法绘制。请让它重新生成以查看。',
  'block.cut': '另有 {count} 项未显示。',
  'action.refused': '此按钮指定的操作或输入无法发送。请用你自己的话提出要求。',
  'action.opens': '打开 {host}',
  'action.call': '请用 connector_call 在连接“{connection}”上运行操作“{operation}”。',
  'action.input': '输入：{input}',
  'action.context': '上下文：{context}',
  'action.values': '填写的值：',
  'action.yes': '是',
  'action.no': '否',
  'field.choose': '请选择',
  'chart.series': '图表系列',
  'chart.label': '图表：{summary}',
  'stat.history': '{label}的历史',
  'tabs.label': '视图',
  'table.filter': '筛选行',
  'table.none': '没有匹配的行。',
  'table.detail': '{row} 的详情',
  'checklist.count': '已完成 {done}/{all}',
  'steps.done': '已完成',
  'steps.current': '进行中',
  'steps.todo': '待办',
  'code.copy': '复制',
  'code.copied': '已复制',
}

/** Translate one key of this package, filling `{name}` placeholders. */
export type Translate = (key: OpenUiKey, params?: Record<string, string | number>) => string
