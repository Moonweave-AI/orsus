import { defineDict } from '../../i18n/index.ts'

defineDict('goalBar', {
  label: 'Session goal', set: 'Set a goal for this session', placeholder: 'Set a goal for this session, for example “Get the release candidate green”', setBtn: 'Set goal', 'status.active': 'Working', 'status.paused': 'Paused', 'status.complete': 'Complete',
  turns: '{n} of {total} turns', pause: 'Pause', resume: 'Resume', complete: 'Complete', clear: 'Clear goal', more: 'More goal actions',
}, {
  label: '会话目标', set: '为本次会话设定目标', placeholder: '为本次会话设定目标，例如“让发布候选版通过全部检查”', setBtn: '设定目标', 'status.active': '进行中', 'status.paused': '已暂停', 'status.complete': '已完成',
  turns: '已用 {n}/{total} 轮', pause: '暂停', resume: '继续', complete: '标记完成', clear: '清除目标', more: '更多目标操作',
})
