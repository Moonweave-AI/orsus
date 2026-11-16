/* Projects & tasks (Space overview, task list, board, timeline, graph). Demo states: normal, first run, loading, offline.
   Keyboard: / search, Up/Down move between tasks, Enter opens the peek, Space toggles done; on a board card Left/Right moves it across columns. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$, P = SC.pick;
  var S = SC.strings('pj', {
    zh: {
      title: '项目与任务', space: '月织科技', demo: '演示状态', sNormal: '正常', sFirst: '首次使用', sLoad: '加载中', sOff: '离线',
      vOver: '概览', vTasks: '任务', vBoard: '看板', vTime: '时间线', vGraph: '关系图', newTask: '新建任务', newProject: '新建项目',
      stActive: '进行中的项目', stWeek: '本周完成', stAttn: '需要关注', stWeekSub: '比上周多 5 项', stActiveSub: '另有 1 个已暂停、1 个已完成', stAttnSub: '1 项审批 · 1 项阻塞 · 2 项逾期',
      projects: '项目', sort: '按最近活动', next: '下一个里程碑', health: '健康度', hOk: '健康', hRisk: '有风险', hStuck: '受阻', hPaused: '已暂停', hDone: '已完成',
      pActive: '进行中', pPaused: '已暂停', pDone: '已完成', openProj: '查看任务', progress: '进度 {v}%', tasksLeft: '剩余 {n} 项',
      search: '搜索任务、编号或项目', fAll: '全部', fMine: '我的', fAgent: '智能体', fOver: '逾期', clear: '清除筛选', projFilter: '项目：{p}',
      gAttn: '需要关注', gRun: '进行中', gDone: '已完成', add: '添加任务，回车保存', added: '已添加任务', undo: '撤销', done: '已完成', reopen: '已重新打开',
      assign: '指派', date: '调整日期', prio: '优先级', more: '更多', open: '打开', noMatch: '没有匹配的任务', noMatchD: '换个关键词，或清除筛选。',
      due: '截止', today: '今天', tomorrow: '明天', overdue: '逾期 {d} 天', approval: '待审批', running: '智能体运行中', blocked: '被阻塞', reviewBy: '待评审',
      colTodo: '待办', colDoing: '进行中', colReview: '评审', colDone: '完成', moved: '“{t}” 已移动到 {c}', hintBoard: '拖动卡片，或聚焦后用 ← → 移动', empty: '这一列是空的',
      tlRange: '11 月 2 日 – 12 月 13 日', today2: '今天', ms: '里程碑', depends: '依赖', tlHint: '连线表示依赖：前一项完成后，后一项才能开始。',
      gHint: '选择一个节点，查看它与目标、项目和智能体的关系。', gGoals: '目标', gProjects: '项目', gAgents: '智能体', rel: '关系', staffed: '由 {a} 负责', serves: '服务于目标 “{g}”', dep: '依赖 “{p}”', neededBy: '被 “{p}” 依赖', staffs: '负责 “{p}”', none: '暂无关系',
      peek: '任务详情', fullPeek: '打开完整详情', close: '关闭', assignee: '负责人', project: '项目', status: '状态', priority: '优先级', dueD: '截止日期',
      stTodo: '待办', stDoing: '进行中', stReview: '评审', stDone: '完成', stBlocked: '阻塞',
      emptyT: '还没有项目', emptyD: '从一个项目开始：把目标拆成任务，指派给同事或智能体。', emptyBtn: '创建第一个项目', offline: '你已离线', offlineD: '显示的是 2 分钟前的数据，修改会在恢复连接后同步。', loading: '正在加载…',
      hint: '提示：按 / 搜索，↑ ↓ 切换任务，空格完成，回车打开'
    },
    en: {
      title: 'Projects & tasks', space: 'Moonloom Labs', demo: 'Demo state', sNormal: 'Normal', sFirst: 'First run', sLoad: 'Loading', sOff: 'Offline',
      vOver: 'Overview', vTasks: 'Tasks', vBoard: 'Board', vTime: 'Timeline', vGraph: 'Graph', newTask: 'New task', newProject: 'New project',
      stActive: 'Active projects', stWeek: 'Done this week', stAttn: 'Needs attention', stWeekSub: '5 more than last week', stActiveSub: '1 paused, 1 completed', stAttnSub: '1 approval · 1 blocked · 2 overdue',
      projects: 'Projects', sort: 'Recent activity', next: 'Next milestone', health: 'Health', hOk: 'Healthy', hRisk: 'At risk', hStuck: 'Blocked', hPaused: 'Paused', hDone: 'Completed',
      pActive: 'Active', pPaused: 'Paused', pDone: 'Completed', openProj: 'View tasks', progress: 'Progress {v}%', tasksLeft: '{n} left',
      search: 'Search tasks, IDs or projects', fAll: 'All', fMine: 'Mine', fAgent: 'Agents', fOver: 'Overdue', clear: 'Clear filters', projFilter: 'Project: {p}',
      gAttn: 'Needs attention', gRun: 'In progress', gDone: 'Done', add: 'Add a task, press Enter', added: 'Task added', undo: 'Undo', done: 'Completed', reopen: 'Reopened',
      assign: 'Assign', date: 'Change date', prio: 'Priority', more: 'More', open: 'Open', noMatch: 'No matching tasks', noMatchD: 'Try another keyword or clear the filters.',
      due: 'Due', today: 'Today', tomorrow: 'Tomorrow', overdue: '{d} d overdue', approval: 'Approval pending', running: 'Agent running', blocked: 'Blocked', reviewBy: 'In review',
      colTodo: 'To do', colDoing: 'In progress', colReview: 'Review', colDone: 'Done', moved: '“{t}” moved to {c}', hintBoard: 'Drag cards, or focus one and press ← →', empty: 'This column is empty',
      tlRange: 'Nov 2 – Dec 13', today2: 'Today', ms: 'Milestone', depends: 'Depends on', tlHint: 'Lines show dependencies: the next item starts only after the previous one finishes.',
      gHint: 'Select a node to see how it connects to goals, projects and agents.', gGoals: 'Goals', gProjects: 'Projects', gAgents: 'Agents', rel: 'Relations', staffed: 'Run by {a}', serves: 'Serves goal “{g}”', dep: 'Depends on “{p}”', neededBy: 'Needed by “{p}”', staffs: 'Staffs “{p}”', none: 'No relations yet',
      peek: 'Task details', fullPeek: 'Open full details', close: 'Close', assignee: 'Assignee', project: 'Project', status: 'Status', priority: 'Priority', dueD: 'Due date',
      stTodo: 'To do', stDoing: 'In progress', stReview: 'Review', stDone: 'Done', stBlocked: 'Blocked',
      emptyT: 'No projects yet', emptyD: 'Start with a project: break a goal into tasks and assign them to teammates or agents.', emptyBtn: 'Create your first project', offline: 'You are offline', offlineD: 'Showing data from 2 minutes ago; changes sync when you reconnect.', loading: 'Loading…',
      hint: 'Tip: press / to search, ↑ ↓ to move, Space to complete, Enter to open'
    }
  });

  var PROJ = [
    { id: 'cs', k: 'CS', h: 200, n: { zh: '客户成功自动化', en: 'Customer success automation' }, st: 'active', hl: 'ok', v: 64, left: 9, who: [['阿澜', 1], ['林知夏', 0], ['小析', 1]], ms: { zh: '续约流程上线', en: 'Renewal flow live' }, msd: { zh: '11 月 26 日', en: 'Nov 26' } },
    { id: 'at', k: 'AT', h: 345, n: { zh: 'Atlas 发布', en: 'Atlas launch' }, st: 'active', hl: 'stuck', v: 72, left: 7, who: [['小析', 1], ['林知夏', 0], ['夜巡', 1], ['陈屿', 0]], ms: { zh: '发布演练', en: 'Launch rehearsal' }, msd: { zh: '11 月 23 日', en: 'Nov 23' } },
    { id: 'ws', k: 'WS', h: 150, n: { zh: '官网改版', en: 'Website redesign' }, st: 'active', hl: 'risk', v: 38, left: 11, who: [['林知夏', 0], ['苏禾', 0]], ms: { zh: '新首页文案定稿', en: 'Homepage copy final' }, msd: { zh: '11 月 28 日', en: 'Nov 28' } },
    { id: 'ci', k: 'CI', h: 310, n: { zh: '竞品情报周报', en: 'Competitor weekly' }, st: 'active', hl: 'ok', v: 85, left: 3, who: [['小析', 1]], ms: { zh: '第 46 期发出', en: 'Issue 46 sent' }, msd: { zh: '11 月 20 日', en: 'Nov 20' } },
    { id: 'cr', k: 'CR', h: 240, n: { zh: '代码审阅流水线', en: 'Code review pipeline' }, st: 'paused', hl: 'paused', v: 20, left: 12, who: [['夜巡', 1], ['陈屿', 0]], ms: { zh: '试用期评估', en: 'Probation review' }, msd: { zh: '12 月 2 日', en: 'Dec 2' } },
    { id: 'hc', k: 'HC', h: 90, n: { zh: '帮助中心重写', en: 'Help center rewrite' }, st: 'done', hl: 'done', v: 100, left: 0, who: [['苏禾', 0], ['阿澜', 1]], ms: { zh: '已全部发布', en: 'All published' }, msd: { zh: '11 月 9 日', en: 'Nov 9' } }
  ];
  var PEOPLE = [['林知夏', 'Lin Zhixia', 0], ['阿澜', 'Alan', 1], ['小析', 'Xiaoxi', 1], ['夜巡', 'Night Watch', 1], ['陈屿', 'Chen Yu', 0]];
  var DUES = [['今天', 'Today'], ['明天', 'Tomorrow'], ['周五', 'Fri'], ['下周一', 'Next Mon']];
  function mkTasks() {
    return [
      { id: 'AT-41', p: 'at', t: { zh: '确认 Atlas 定价页条款', en: 'Confirm Atlas pricing page terms' }, s: 'blocked', pr: 3, w: 2, flag: 'blocked', od: 2 },
      { id: 'CS-128', p: 'cs', t: { zh: '审批：向 3 位客户发送续约合同', en: 'Approval: send renewal contract to 3 customers' }, s: 'review', pr: 3, w: 1, flag: 'approval', dd: 0 },
      { id: 'CS-131', p: 'cs', t: { zh: '更新帮助中心里的续约说明', en: 'Update renewal notes in the help center' }, s: 'todo', pr: 2, w: 0, od: 1 },
      { id: 'AT-44', p: 'at', t: { zh: '回复渠道合作邮件', en: 'Reply to channel partner email' }, s: 'todo', pr: 1, w: 0, od: 3 },
      { id: 'CS-126', p: 'cs', t: { zh: '整理 12 份竞品资料并给出结论', en: 'Organise 12 competitor documents with conclusions' }, s: 'doing', pr: 2, w: 2, dd: 1, flag: 'running' },
      { id: 'CS-129', p: 'cs', t: { zh: '续约规则：低于 90% 时触发提醒', en: 'Renewal rule: alert when below 90%' }, s: 'doing', pr: 2, w: 1, dd: 2, flag: 'running' },
      { id: 'AT-39', p: 'at', t: { zh: '起草 Atlas 发布演练脚本', en: 'Draft the Atlas launch rehearsal script' }, s: 'doing', pr: 2, w: 0, dd: 1 },
      { id: 'WS-17', p: 'ws', t: { zh: '新首页文案第二稿', en: 'Homepage copy, second draft' }, s: 'review', pr: 1, w: 0, dd: 2 },
      { id: 'WS-19', p: 'ws', t: { zh: '收集 8 个客户案例截图', en: 'Collect 8 customer case screenshots' }, s: 'todo', pr: 1, w: 4, dd: 3 },
      { id: 'CI-46', p: 'ci', t: { zh: '竞品周报第 46 期', en: 'Competitor weekly, issue 46' }, s: 'doing', pr: 1, w: 2, dd: 1, flag: 'running' },
      { id: 'CR-12', p: 'cr', t: { zh: '审阅 PR #482：修复同步重试', en: 'Review PR #482: fix sync retry' }, s: 'review', pr: 2, w: 3, dd: 1 },
      { id: 'CS-120', p: 'cs', t: { zh: '梳理续约规则清单', en: 'List the renewal rules' }, s: 'done', pr: 1, w: 1 },
      { id: 'AT-33', p: 'at', t: { zh: '发布公告初稿', en: 'First draft of the launch note' }, s: 'done', pr: 1, w: 2 },
      { id: 'WS-12', p: 'ws', t: { zh: '确定信息架构', en: 'Settle the information architecture' }, s: 'done', pr: 2, w: 0 },
      { id: 'CI-45', p: 'ci', t: { zh: '竞品周报第 45 期', en: 'Competitor weekly, issue 45' }, s: 'done', pr: 0, w: 2 }
    ];
  }
  var ST_ORDER = ['todo', 'doing', 'review', 'done'];
  function pj(id) { return PROJ.filter(function (x) { return x.id === id; })[0]; }
  function pname(i) { return SC.L(PEOPLE[i][0], PEOPLE[i][1]); }
  function hlTag(hl) {
    var m = { ok: ['hOk', 'ok'], risk: ['hRisk', 'warn'], stuck: ['hStuck', 'bad'], paused: ['hPaused', 'quiet'], done: ['hDone', 'quiet'] }[hl];
    return '<span class="tag tag--' + m[1] + '">' + esc(S(m[0])) + '</span>';
  }
  function dueLabel(t) { if (t.od) return S('overdue', { d: t.od }); if (t.dd == null) return ''; return SC.L(DUES[t.dd][0], DUES[t.dd][1]); }
  /* Status glyph: 16px, stroke 1.5, same grammar as .ic. */
  function stIc(s) {
    var c = { todo: 'var(--dsw-alias-label-tertiary)', doing: 'var(--dsw-alias-brand-accent)', review: 'var(--dsw-alias-brand-accent)', done: 'var(--dsw-alias-state-success-primary)', blocked: 'var(--dsw-alias-state-error-primary)' }[s] || 'currentColor';
    var inner = { todo: '', doing: '<path d="M8 3.25a4.75 4.75 0 0 1 0 9.5z" fill="currentColor" stroke="none"/>', review: '<path d="M8 8V3.25a4.75 4.75 0 1 1-4.75 4.75z" fill="currentColor" stroke="none"/>', done: '<path d="M5.6 8.2l1.7 1.7 3.2-3.5"/>', blocked: '<path d="M5.5 8h5"/>' }[s] || '';
    return '<svg class="pj-st" viewBox="0 0 16 16" style="color:' + c + '" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/>' + inner + '</svg>';
  }
  function pri(n) { var h = ''; for (var i = 1; i <= 3; i++) h += '<i class="' + (i <= n ? 'on' : '') + '"></i>'; return '<span class="pj-pri" aria-hidden="true">' + h + '</span>'; }

  SC.css('projects', `
.pj{container:pj/inline-size}
.pj-in{padding:24px 32px 56px;max-width:1200px;margin:0 auto;display:grid;gap:20px}
.pj-head{display:flex;align-items:flex-end;gap:12px 16px;flex-wrap:wrap}.pj-demo{display:flex;align-items:center;gap:8px;margin-left:auto}.pj-demo>span{white-space:nowrap}.pj-demo .seg{overflow:auto;scrollbar-width:none}
.pj-tabs{display:flex;align-items:flex-end;gap:12px}.pj-tabs .tabs{flex:1;overflow:auto;scrollbar-width:none}.pj-tabs .tabs>button{flex:none}
.pj-facts{padding:4px 0 8px}.pj-facts .fact__k{display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}
.pj-sech{display:flex;align-items:center;gap:12px}
.pj-prow{display:flex;align-items:center;gap:16px;border:0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);font:inherit}.pj-th{border-bottom-color:var(--dsw-alias-border-l2)!important}.pj-prow>.pj-n{flex:1 1 auto;min-width:0}.pj-prow>.pj-h{width:76px;flex:none}.pj-prow>.pj-g{width:150px;flex:none;display:flex;align-items:center;gap:10px}.pj-prow>.pj-g .bar{flex:1}.pj-prow>.pj-g .num{width:34px;text-align:right;font-size:12px;color:var(--dsw-alias-label-secondary)}.pj-prow>.pj-w{width:92px;flex:none}.pj-prow>.pj-m{width:200px;flex:none;display:flex;flex-direction:column;min-width:0}
.pj-th{min-height:28px;padding-block:0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l2);font-size:12px;color:var(--dsw-alias-label-tertiary)}
.pj-m b{font-weight:400;font-size:13px;line-height:20px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pj-m span{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.pj-prow[data-st="paused"] .pj-n .row__title,.pj-prow[data-st="done"] .pj-n .row__title{color:var(--dsw-alias-label-secondary)}
.pj-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.pj-search{position:relative;flex:1 1 220px;max-width:360px}.pj-search .ic{position:absolute;left:10px;top:10px}.pj-search .input{padding-left:32px;padding-right:34px}.pj-search .kbd{position:absolute;right:8px;top:9px}
.pj-add{display:flex;align-items:center;gap:10px;padding:0 8px;margin:0 -8px;height:44px;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l2);color:var(--dsw-alias-label-tertiary)}.pj-add input{flex:1;border:0;outline:0;background:transparent;font:inherit;font-size:14px;color:var(--dsw-alias-label-primary);min-width:0;height:100%}.pj-add:focus-within{background:var(--dsw-alias-interactive-bg-hover)}
.pj-gh{display:flex;align-items:center;gap:6px;width:100%;height:32px;padding:0;border:0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l2);background:transparent;font:inherit;font-size:12px;font-weight:500;color:var(--dsw-alias-label-secondary);cursor:pointer;text-align:left;margin-top:12px}.pj-gh:first-of-type{margin-top:0}.pj-gh .ic{transition:transform .15s var(--dsx-ease)}.pj-gh[aria-expanded="false"] .ic{transform:rotate(-90deg)}.pj-gh .num{font-weight:400;color:var(--dsw-alias-label-tertiary)}
.pj-row{position:relative;display:grid;grid-template-columns:28px 56px minmax(0,1fr) auto;align-items:center;gap:0 10px;min-height:var(--dsx-row-h);padding:0 8px;margin:0 -8px;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}.pj-row:hover,.pj-row:focus-within{background:var(--dsw-alias-interactive-bg-hover)}.pj-row.is-sel{background:var(--dsw-specific-sidebar-nav-item-active)}
.pj-row .id{font-size:12px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.pj-row .ti{all:unset;cursor:pointer;font-size:14px;line-height:22px;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:4px;padding:5px 0;font-weight:400}.pj-row .ti:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:1px}.pj-row.is-done .ti{color:var(--dsw-alias-label-tertiary);text-decoration:line-through}
.pj-row .meta{display:flex;align-items:center;gap:12px;justify-content:flex-end}.pj-row .mv{display:flex;align-items:center;gap:12px;font-size:12px;color:var(--dsw-alias-label-tertiary)}.pj-row .qa{display:none;gap:1px}.pj-row:hover .qa,.pj-row:focus-within .qa{display:flex}.pj-row:hover .mv .pj-pj,.pj-row:focus-within .mv .pj-pj{display:none}
.pj-chk{all:unset;cursor:pointer;display:grid;place-items:center;width:28px;height:28px;border-radius:var(--dsw-radius-sm)}.pj-chk:hover{background:var(--dsw-alias-interactive-bg-active)}.pj-chk:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:1px}
.pj-st{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;flex:none}
.pj-pri{display:inline-flex;align-items:flex-end;gap:2px;height:12px}.pj-pri i{width:3px;border-radius:1px;background:var(--dsw-alias-border-l3)}.pj-pri i:nth-child(1){height:5px}.pj-pri i:nth-child(2){height:8px}.pj-pri i:nth-child(3){height:12px}.pj-pri i.on{background:var(--dsw-alias-label-secondary)}
.pj-due{white-space:nowrap;min-width:46px;text-align:right;font-variant-numeric:tabular-nums}.pj-due.is-over{color:var(--dsw-alias-state-error-primary);font-weight:500}
.pj-flag{display:inline-flex;align-items:center;gap:6px;font-size:12px;white-space:nowrap}
.pj-split{display:grid;grid-template-columns:minmax(0,1fr);gap:32px;align-items:start}.pj-split.has-peek{grid-template-columns:minmax(0,1fr) 340px}.has-peek .pj-row .pj-pj,.has-peek .pj-row .pj-flag span{display:none}
.pj-sheet{position:sticky;top:12px;padding:20px;border-radius:var(--dsw-radius-xl,16px);background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-panel);display:flex;flex-direction:column;gap:16px;animation:pj-in .2s var(--dsx-ease)}@keyframes pj-in{from{opacity:0;transform:translateX(10px)}}.pj-sheet h3{margin:0;font-size:16px;line-height:24px;font-weight:600}
.pj-board{display:grid;grid-template-columns:repeat(4,minmax(216px,1fr));gap:24px;overflow-x:auto;padding-bottom:6px;scrollbar-width:thin}
.pj-col{display:flex;flex-direction:column;gap:8px;min-height:280px;border-radius:var(--dsw-radius-lg);padding:4px;margin:-4px}.pj-col.is-over{background:var(--dsw-alias-state-business-tertiary)}.pj-col>header{display:flex;align-items:center;gap:8px;height:28px;font-size:13px;font-weight:500}.pj-col>header .num{color:var(--dsw-alias-label-tertiary);font-weight:400}.pj-col .body{display:flex;flex-direction:column;gap:8px;flex:1}
.pj-kc{background:var(--dsx-tonal);border-radius:var(--dsw-radius-md);padding:12px;display:flex;flex-direction:column;gap:10px;cursor:grab;font-size:13px;line-height:20px;text-align:left}.pj-kc:hover{background:var(--dsw-alias-interactive-bg-active)}.pj-kc:active{cursor:grabbing}.pj-kc.is-drag{opacity:.4}.pj-kc:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}.pj-kc .f{display:flex;align-items:center;gap:8px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.pj-empty-col{font-size:12px;color:var(--dsw-alias-label-tertiary);padding:16px 4px}
.pj-gw{overflow-x:auto;scrollbar-width:thin}.pj-g{position:relative}.pj-gr{display:flex;height:36px;align-items:center;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}.pj-gr.is-hd{height:32px;border-top:0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.pj-gl{position:sticky;left:0;z-index:2;flex:none;width:184px;height:100%;display:flex;align-items:center;gap:8px;padding:0 12px 0 0;font-size:13px;background:var(--dsw-alias-bg-base);min-width:0}.pj-gr.is-hd .pj-gl{font-size:12px;color:var(--dsw-alias-label-tertiary)}.pj-gl span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.pj-gc{position:relative;flex:none;height:100%;background-image:linear-gradient(90deg,var(--dsw-alias-border-l1) .5px,transparent .5px);background-size:196px 100%}.pj-gc.is-hd{display:flex;background:none}.pj-gc.is-hd span{flex:none;width:196px;font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary);padding:0 8px;display:flex;align-items:center;box-shadow:inset .5px 0 0 var(--dsw-alias-border-l1)}
.pj-bar2{all:unset;box-sizing:border-box;position:absolute;top:7px;height:22px;border-radius:var(--dsw-radius-sm);background:color-mix(in srgb,var(--dsw-alias-brand-accent) 16%,transparent);overflow:hidden;font-size:12px;display:flex;align-items:center;padding:0 8px;color:var(--dsw-alias-label-primary);white-space:nowrap;cursor:pointer}.pj-bar2:hover{background:color-mix(in srgb,var(--dsw-alias-brand-accent) 26%,transparent)}.pj-bar2:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:1px}.pj-bar2 i{position:absolute;left:0;top:0;bottom:0;background:color-mix(in srgb,var(--dsw-alias-brand-accent) 34%,transparent)}.pj-bar2 span{position:relative;overflow:hidden;text-overflow:ellipsis}.pj-bar2.is-done{background:var(--dsw-alias-bg-multi-select);color:var(--dsw-alias-label-secondary)}.pj-bar2.is-done i{background:var(--dsw-alias-border-l3);opacity:.6}.pj-bar2.is-blocked{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 14%,transparent)}.pj-bar2.is-blocked i{background:color-mix(in srgb,var(--dsw-alias-state-error-primary) 30%,transparent)}
.pj-dia{position:absolute;top:10px;width:14px;height:14px;rotate:45deg;background:var(--dsw-alias-brand-accent);border-radius:3px}.pj-dial{position:absolute;top:8px;font-size:12px;line-height:20px;color:var(--dsw-alias-label-secondary);white-space:nowrap}
.pj-today{position:absolute;top:0;bottom:0;width:1.5px;background:var(--dsw-alias-brand-accent);z-index:1;pointer-events:none}.pj-today::before{content:attr(data-l);position:absolute;top:6px;left:6px;font-size:11px;font-weight:500;color:var(--dsw-alias-brand-accent);white-space:nowrap}
.pj-dep{position:absolute;top:0;pointer-events:none;overflow:visible;z-index:1}.pj-dep path{fill:none;stroke:var(--dsw-alias-label-tertiary);stroke-width:1.2}.pj-dep .ah{fill:var(--dsw-alias-label-tertiary);stroke:none}
.pj-graph{overflow-x:auto}.pj-graph svg{display:block;min-width:660px;width:100%;height:auto}
.pj-gn{cursor:pointer;outline:none}.pj-gn rect{fill:var(--dsx-tonal);stroke:none;transition:fill .15s}.pj-gn text{fill:var(--dsw-alias-label-primary);font-size:13px;font-family:var(--dsw-font-family)}.pj-gn .sub{fill:var(--dsw-alias-label-tertiary);font-size:11px;font-variant-numeric:tabular-nums}.pj-gn:hover rect{fill:var(--dsw-alias-interactive-bg-active)}.pj-gn:focus-visible rect{stroke:var(--dsw-alias-brand-accent);stroke-width:2}.pj-gn.is-sel rect{fill:var(--dsw-alias-state-business-tertiary)}.pj-gn.is-dim{opacity:.35}.pj-ge{fill:none;stroke:var(--dsw-alias-border-l4);stroke-width:1}.pj-ge.is-dep{stroke-dasharray:5 4;stroke:var(--dsw-alias-state-warn-primary)}.pj-ge.is-hot{stroke:var(--dsw-alias-brand-accent);stroke-width:1.75}.pj-ge.is-dim{opacity:.3}.pj-glab{fill:var(--dsw-alias-label-tertiary);font-size:12px;font-weight:500}
.pj-rel{margin:0;padding-left:18px;display:grid;gap:4px;font-size:13px;color:var(--dsw-alias-label-secondary)}
.pj-skel{display:grid;gap:16px}.pj-skel .r{display:flex;gap:12px;align-items:center;min-height:44px;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}
@container pj (max-width:980px){.pj-split.has-peek{grid-template-columns:minmax(0,1fr)}.pj-sheet{position:sticky;bottom:8px;top:auto;order:2}.pj-prow>.pj-w{display:none}}
@container pj (max-width:760px){.pj-in{padding:20px 20px 40px}.pj-prow>.pj-m{display:none}.pj-prow>.pj-h{display:none}}
@container pj (max-width:560px){.pj-in{padding:16px 16px 32px}.pj-demo{margin-left:0;width:100%}.pj-prow{min-height:56px;gap:12px}.pj-prow>.pj-g{width:96px}.pj-th{display:none}.pj-row{grid-template-columns:28px minmax(0,1fr) auto;min-height:48px}.pj-row .id,.pj-row .meta .pj-pj,.pj-row .meta .pj-flag span,.pj-row .meta .pj-due{display:none}.pj-row .qa{display:none!important}.pj-board{grid-template-columns:none;grid-auto-flow:column;grid-auto-columns:78%}.pj-facts .fact{padding:0 14px}.pj-chk{width:44px;height:44px;margin:-8px}}
`);

  SC.register({
    id: 'projects', group: 'work', icon: 'folder', title: { zh: '项目与任务', en: 'Projects & tasks' },
    desc: { zh: 'Space 概览、任务列表、看板、时间线与关系图：同一份数据的五种视图', en: 'Space overview, task list, board, timeline and graph: five views of the same data' }, keywords: 'projects tasks board gantt timeline list kanban 项目 任务 看板',
    render: function (el) {
      var mode = 'normal', view = 'over', tasks = mkTasks(), q = '', filt = 'all', projF = null, sel = null, collapsed = { done: true }, gsel = null, dragId = null;
      var content;
      function visible() {
        return tasks.filter(function (t) {
          if (projF && t.p !== projF) return false;
          if (filt === 'mine' && PEOPLE[t.w][0] !== '林知夏') return false;
          if (filt === 'agent' && !PEOPLE[t.w][2]) return false;
          if (filt === 'over' && !t.od) return false;
          if (q) { var hay = (t.id + ' ' + t.t.zh + ' ' + t.t.en + ' ' + pj(t.p).n.zh + ' ' + pj(t.p).n.en).toLowerCase(); if (hay.indexOf(q.toLowerCase()) < 0) return false; }
          return true;
        });
      }
      function groupOf(t) { return t.s === 'done' ? 'done' : (t.flag === 'approval' || t.flag === 'blocked' || t.od) ? 'attn' : 'run'; }
      function flagHTML(t) {
        if (t.flag === 'approval') return '<span class="pj-flag c-warn">' + I('shield-check', 14) + '<span>' + esc(S('approval')) + '</span></span>';
        if (t.flag === 'blocked') return '<span class="pj-flag c-bad">' + I('alert-circle', 14) + '<span>' + esc(S('blocked')) + '</span></span>';
        if (t.flag === 'running' && t.s !== 'done') return '<span class="pj-flag c-accent"><i class="dot dot--info"></i><span>' + esc(S('running')) + '</span></span>';
        return '';
      }
      function rowHTML(t) {
        var p = pj(t.p), w = PEOPLE[t.w], d = t.s === 'done' ? '' : dueLabel(t);
        return '<div class="pj-row' + (t.s === 'done' ? ' is-done' : '') + (sel === t.id ? ' is-sel' : '') + '" data-id="' + t.id + '">' +
          '<button class="pj-chk" type="button" data-chk="' + t.id + '" aria-pressed="' + (t.s === 'done') + '" aria-label="' + esc(P(t.t)) + '">' + stIc(t.s) + '</button>' +
          '<span class="id">' + t.id + '</span><button class="ti" type="button" data-open="' + t.id + '" aria-expanded="' + (sel === t.id) + '">' + esc(P(t.t)) + '</button>' +
          '<div class="meta"><span class="qa"><button class="iconbtn" type="button" data-qa="assign" data-id="' + t.id + '" title="' + esc(S('assign')) + '" aria-label="' + esc(S('assign')) + '">' + I('user', 14) + '</button><button class="iconbtn" type="button" data-qa="date" data-id="' + t.id + '" title="' + esc(S('date')) + '" aria-label="' + esc(S('date')) + '">' + I('calendar', 14) + '</button><button class="iconbtn" type="button" data-qa="prio" data-id="' + t.id + '" title="' + esc(S('prio')) + '" aria-label="' + esc(S('prio')) + '">' + I('flag', 14) + '</button></span><span class="mv">' + flagHTML(t) + '<span class="pj-pj">' + esc(P(p.n)) + '</span>' + pri(t.pr) + '<span class="pj-due' + (t.od ? ' is-over' : '') + '">' + esc(d) + '</span></span>' +
          U.avatar(pname(t.w), { size: 'xs', agent: !!w[2] }) + '</div></div>';
      }
      function listHTML() {
        var vis = visible(), g = { attn: [], run: [], done: [] };
        vis.forEach(function (t) { g[groupOf(t)].push(t); });
        var h = '<div><label class="pj-add">' + I('plus', 16) + '<input id="pj-add" placeholder="' + esc(S('add')) + '" aria-label="' + esc(S('newTask')) + '" autocomplete="off"></label>';
        if (!vis.length) return h + '<div class="empty">' + I('search', 20) + '<div class="t-title">' + esc(S('noMatch')) + '</div><div>' + esc(S('noMatchD')) + '</div><button class="btn btn--outline btn--sm" type="button" data-clear>' + esc(S('clear')) + '</button></div></div>';
        [['attn', 'gAttn'], ['run', 'gRun'], ['done', 'gDone']].forEach(function (k) {
          if (!g[k[0]].length) return;
          var open = !collapsed[k[0]];
          h += '<button class="pj-gh" type="button" data-gh="' + k[0] + '" aria-expanded="' + open + '">' + I('chevron-down', 14) + '<span>' + esc(S(k[1])) + '</span><span class="num">' + g[k[0]].length + '</span></button>';
          if (open) h += g[k[0]].map(rowHTML).join('');
        });
        return h + '</div><p class="t-meta" style="margin:8px 0 0">' + esc(S('hint')) + '</p>';
      }
      function peekHTML() {
        var t = tasks.filter(function (x) { return x.id === sel; })[0]; if (!t) return '';
        var p = pj(t.p), w = PEOPLE[t.w];
        return '<aside class="pj-sheet" aria-label="' + esc(S('peek')) + '"><div class="hstack"><span class="t-meta num">' + t.id + '</span><span class="grow"></span><button class="iconbtn" type="button" data-peek-x aria-label="' + esc(S('close')) + '">' + I('x', 14) + '</button></div><h3>' + esc(P(t.t)) + '</h3>' + flagHTML(t) +
          '<dl class="kv" style="margin:0"><dt>' + esc(S('status')) + '</dt><dd class="hstack gap-2">' + stIc(t.s) + esc(S({ todo: 'stTodo', doing: 'stDoing', review: 'stReview', done: 'stDone', blocked: 'stBlocked' }[t.s])) + '</dd><dt>' + esc(S('assignee')) + '</dt><dd class="hstack gap-2">' + U.avatar(pname(t.w), { size: 'xs', agent: !!w[2] }) + esc(pname(t.w)) + '</dd><dt>' + esc(S('project')) + '</dt><dd>' + esc(P(p.n)) + '</dd><dt>' + esc(S('priority')) + '</dt><dd>' + pri(t.pr) + '</dd><dt>' + esc(S('dueD')) + '</dt><dd class="num' + (t.od ? ' c-bad' : '') + '">' + esc(dueLabel(t) || SC.L('无', 'None')) + '</dd></dl>' +
          '<div><button class="btn btn--outline btn--sm" type="button" data-full>' + I('panel-right', 14) + esc(S('fullPeek')) + '</button></div></aside>';
      }
      function filterBar() {
        var h = '<div class="pj-bar"><div class="pj-search">' + I('search') + '<input class="input" id="pj-q" type="search" value="' + esc(q) + '" placeholder="' + esc(S('search')) + '" aria-label="' + esc(S('search')) + '"><span class="kbd">/</span></div>';
        [['all', 'fAll'], ['mine', 'fMine'], ['agent', 'fAgent'], ['over', 'fOver']].forEach(function (f) { h += '<button class="pill" type="button" data-f="' + f[0] + '" aria-pressed="' + (filt === f[0]) + '">' + esc(S(f[1])) + '</button>'; });
        if (projF) h += '<button class="pill" type="button" aria-pressed="true" data-clearproj>' + esc(S('projFilter', { p: P(pj(projF).n) })) + I('x', 12) + '</button>';
        return h + '</div>';
      }
      function overviewHTML() {
        var act = PROJ.filter(function (p) { return p.st === 'active'; }).length;
        var h = '<div class="facts pj-facts"><div class="fact"><span class="fact__v">' + act + '<small> / ' + PROJ.length + '</small></span><span class="fact__k">' + esc(S('stActive')) + '</span><span class="t-meta">' + esc(S('stActiveSub')) + '</span></div>' +
          '<div class="fact"><span class="fact__v">18<small> / 24</small></span><span class="fact__k">' + esc(S('stWeek')) + '</span><span class="t-meta">' + esc(S('stWeekSub')) + '</span></div>' +
          '<div class="fact"><span class="fact__v c-warn">4</span><span class="fact__k">' + esc(S('stAttn')) + '</span><span class="t-meta">' + esc(S('stAttnSub')) + '</span></div></div>';
        h += '<div><div class="sec-head pj-sech"><span class="t-title">' + esc(S('projects')) + '</span><span class="t-meta">' + esc(S('sort')) + '</span><span class="grow"></span><button class="btn btn--outline btn--sm" type="button" data-newproj>' + I('plus', 14) + esc(S('newProject')) + '</button></div>';
        h += '<div class="rows"><div class="row pj-prow pj-th"><span class="pj-n">' + esc(S('projects')) + '</span><span class="pj-h">' + esc(S('health')) + '</span><span class="pj-g">' + esc(SC.L('进度', 'Progress')) + '</span><span class="pj-w">' + esc(SC.L('成员', 'Team')) + '</span><span class="pj-m">' + esc(S('next')) + '</span></div>';
        PROJ.forEach(function (p) {
          h += '<button class="row pj-prow" type="button" data-proj="' + p.id + '" data-st="' + p.st + '" aria-label="' + esc(P(p.n) + ', ' + S('openProj')) + '"><span class="pj-n row__main"><span class="row__title">' + esc(P(p.n)) + '</span><span class="row__sub"><span class="num">' + p.k + '</span> · ' + esc(S(p.st === 'active' ? 'pActive' : p.st === 'paused' ? 'pPaused' : 'pDone')) + ' · ' + esc(p.left ? S('tasksLeft', { n: p.left }) : S('hDone')) + '</span></span>' +
            '<span class="pj-h">' + hlTag(p.hl) + '</span><span class="pj-g"><span class="bar' + (p.st === 'done' ? ' bar--ok' : '') + '" role="progressbar" aria-valuenow="' + p.v + '" aria-valuemin="0" aria-valuemax="100" aria-label="' + esc(S('progress', { v: p.v })) + '"><i style="width:' + p.v + '%"></i></span><span class="num">' + p.v + '%</span></span>' +
            '<span class="pj-w">' + U.avatars(p.who.map(function (w) { return { name: w[0], agent: !!w[1] }; }), 4) + '</span>' +
            '<span class="pj-m"><b>' + esc(P(p.ms)) + '</b><span class="num">' + esc(P(p.msd)) + '</span></span></button>';
        });
        return h + '</div></div>';
      }
      function boardHTML() {
        var cols = [['todo', 'colTodo'], ['doing', 'colDoing'], ['review', 'colReview'], ['done', 'colDone']], vis = visible();
        var h = filterBar() + '<p class="t-meta" style="margin:0">' + esc(S('hintBoard')) + '</p><div class="pj-board">';
        cols.forEach(function (c) {
          var items = vis.filter(function (t) { return (t.s === 'blocked' ? 'doing' : t.s) === c[0]; });
          h += '<section class="pj-col" data-col="' + c[0] + '" aria-label="' + esc(S(c[1])) + '"><header>' + stIc(c[0]) + esc(S(c[1])) + '<span class="num">' + items.length + '</span></header><div class="body">';
          h += items.map(function (t) { var p = pj(t.p), w = PEOPLE[t.w]; return '<div class="pj-kc" draggable="true" tabindex="0" data-card="' + t.id + '" aria-label="' + esc(P(t.t) + ', ' + S(c[1])) + '"><div>' + esc(P(t.t)) + '</div><div class="f"><span class="num">' + t.id + '</span>' + (t.od ? '<span class="pj-due is-over" style="min-width:0">' + esc(S('overdue', { d: t.od })) + '</span>' : '') + '<span class="grow"></span>' + pri(t.pr) + U.avatar(pname(t.w), { size: 'xs', agent: !!w[2] }) + '</div></div>'; }).join('') || '<div class="pj-empty-col">' + esc(S('empty')) + '</div>';
          h += '</div></section>';
        });
        return h + '</div><div class="sr-only" style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)" aria-live="polite" id="pj-live"></div>';
      }
      var TL = [
        { id: 'c1', p: 'cs', t: { zh: '梳理续约规则', en: 'List renewal rules' }, s: 3, d: 8, st: 'done' }, { id: 'c2', p: 'cs', t: { zh: '续约合同模板', en: 'Contract template' }, s: 11, d: 8, st: 'doing', v: 55, dep: 'c1' },
        { id: 'c3', p: 'cs', t: { zh: '审批流接入', en: 'Approval flow' }, s: 19, d: 7, st: 'todo', dep: 'c2' }, { id: 'c4', p: 'cs', m: 1, s: 27, t: { zh: '续约流程上线', en: 'Renewal flow live' }, dep: 'c3' },
        { id: 'a1', p: 'at', t: { zh: '法务确认条款', en: 'Legal confirms terms' }, s: 8, d: 12, st: 'blocked', v: 30 }, { id: 'a2', p: 'at', t: { zh: '定价页上线', en: 'Pricing page live' }, s: 20, d: 5, st: 'todo', dep: 'a1' },
        { id: 'a3', p: 'at', t: { zh: '发布演练', en: 'Launch rehearsal' }, s: 22, d: 3, st: 'todo', dep: 'a1' }, { id: 'a4', p: 'at', m: 1, s: 31, t: { zh: 'Atlas 发布', en: 'Atlas launch' }, dep: 'a2' },
        { id: 'w1', p: 'ws', t: { zh: '新首页文案', en: 'Homepage copy' }, s: 13, d: 14, st: 'doing', v: 40 }, { id: 'w2', p: 'ws', t: { zh: '视觉稿评审', en: 'Visual review' }, s: 28, d: 6, st: 'todo', dep: 'w1' }
      ];
      function timelineHTML() {
        var W = 28, N = 42, LW = 184, RH = 36, HH = 32, h = '', idx = {}, row = 0, total = 0;
        var days = ['11/2', '11/9', '11/16', '11/23', '11/30', '12/7'];
        h += '<div class="hstack gap-3 wrap"><b class="num" style="font-size:13px;font-weight:500">' + esc(S('tlRange')) + '</b><span class="t-meta">' + esc(S('tlHint')) + '</span></div><div class="pj-gw" tabindex="0" role="region" aria-label="' + esc(S('vTime')) + '"><div class="pj-g" style="width:' + (LW + N * W) + 'px">';
        h += '<div class="pj-gr is-hd"><div class="pj-gl">' + esc(S('project')) + '</div><div class="pj-gc is-hd" style="width:' + N * W + 'px">' + days.map(function (d) { return '<span>' + d + '</span>'; }).join('') + '</div></div>';
        TL.forEach(function (x) {
          idx[x.id] = row++;
          h += '<div class="pj-gr"><div class="pj-gl"><span title="' + esc(P(x.t)) + '">' + esc(P(x.t)) + '</span></div><div class="pj-gc" style="width:' + N * W + 'px;background-size:' + 7 * W + 'px 100%">';
          if (x.m) h += '<span class="pj-dia" style="left:' + (x.s * W - 7) + 'px" title="' + esc(S('ms')) + '"></span><span class="pj-dial" style="left:' + (x.s * W + 14) + 'px">' + esc(P(x.t)) + '</span>';
          else h += '<button class="pj-bar2 is-' + x.st + '" type="button" style="left:' + x.s * W + 'px;width:' + x.d * W + 'px" data-tl="' + x.id + '" aria-label="' + esc(P(x.t) + ', ' + S({ todo: 'stTodo', doing: 'stDoing', done: 'stDone', blocked: 'stBlocked' }[x.st])) + '">' + (x.v ? '<i style="width:' + x.v + '%"></i>' : x.st === 'done' ? '<i style="width:100%"></i>' : '') + '<span>' + esc(P(x.t)) + '</span></button>';
          h += '</div></div>';
        });
        total = row;
        var svg = '<svg class="pj-dep" style="left:' + LW + 'px" width="' + N * W + '" height="' + (HH + total * RH) + '" viewBox="0 0 ' + N * W + ' ' + (HH + total * RH) + '" aria-hidden="true">';
        TL.forEach(function (x) {
          if (!x.dep) return; var a = TL.filter(function (y) { return y.id === x.dep; })[0];
          var x1 = (a.m ? a.s : a.s + a.d) * W, y1 = HH + idx[a.id] * RH + RH / 2, x2 = x.s * W - (x.m ? 10 : 0), y2 = HH + idx[x.id] * RH + RH / 2, mx = x1 + 8;
          svg += '<path d="M' + x1 + ' ' + y1 + 'H' + mx + 'V' + y2 + 'H' + (x2 - 5) + '"/><path class="ah" d="M' + (x2 - 6) + ' ' + (y2 - 4) + 'L' + x2 + ' ' + y2 + 'L' + (x2 - 6) + ' ' + (y2 + 4) + 'Z"/>';
        });
        svg += '</svg>';
        h += svg + '<div class="pj-today" style="left:' + (LW + 14.5 * W) + 'px" data-l="' + esc(S('today2')) + '"></div></div></div>';
        return h;
      }
      var G = {
        n: [
          { id: 'g1', t: 'g', x: 620, y: 110, l: { zh: '续约率 ≥ 92%', en: 'Renewal rate ≥ 92%' } }, { id: 'g2', t: 'g', x: 620, y: 290, l: { zh: 'Atlas 按期发布', en: 'Atlas on-time launch' } },
          { id: 'cs', t: 'p', x: 350, y: 60 }, { id: 'at', t: 'p', x: 350, y: 160 }, { id: 'ws', t: 'p', x: 350, y: 260 }, { id: 'ci', t: 'p', x: 350, y: 350 },
          { id: 'ag1', t: 'a', x: 90, y: 80, l: { zh: '阿澜', en: 'Alan' } }, { id: 'ag2', t: 'a', x: 90, y: 200, l: { zh: '小析', en: 'Xiaoxi' } }, { id: 'ag3', t: 'a', x: 90, y: 320, l: { zh: '夜巡', en: 'Night Watch' } }
        ],
        e: [['ag1', 'cs'], ['ag2', 'at'], ['ag2', 'ci'], ['ag3', 'at'], ['cs', 'g1'], ['ci', 'g1'], ['at', 'g2'], ['ws', 'g2'], ['ws', 'at', 1]]
      };
      function gw(n) { return n.t === 'a' ? 120 : n.t === 'p' ? 190 : 160; }
      function gname(n) { return n.t === 'p' ? P(pj(n.id).n) : P(n.l); }
      function graphHTML() {
        var by = {}; G.n.forEach(function (n) { by[n.id] = n; });
        var rel = {}; if (gsel) { rel[gsel] = 1; G.e.forEach(function (e) { if (e[0] === gsel || e[1] === gsel) { rel[e[0]] = 1; rel[e[1]] = 1; } }); }
        var h = '<p class="t-meta" style="margin:0">' + esc(S('gHint')) + '</p><div class="pj-graph"><svg viewBox="0 0 740 400" role="group" aria-label="' + esc(S('vGraph')) + '">';
        h += '<text class="pj-glab" x="90" y="22" text-anchor="middle">' + esc(S('gAgents')) + '</text><text class="pj-glab" x="350" y="22" text-anchor="middle">' + esc(S('gProjects')) + '</text><text class="pj-glab" x="620" y="22" text-anchor="middle">' + esc(S('gGoals')) + '</text>';
        G.e.forEach(function (e) {
          var a = by[e[0]], b = by[e[1]], hot = gsel && (e[0] === gsel || e[1] === gsel), cls = 'pj-ge' + (e[2] ? ' is-dep' : '') + (hot ? ' is-hot' : gsel ? ' is-dim' : '');
          if (e[2]) { h += '<path class="' + cls + '" d="M' + (a.x + 40) + ' ' + (a.y - 22) + 'C' + (a.x + 40) + ' ' + (a.y - 50) + ' ' + (b.x + 40) + ' ' + (b.y + 50) + ' ' + (b.x + 40) + ' ' + (b.y + 22) + '"/>'; return; }
          var ax = a.x + gw(a) / 2, bx = b.x - gw(b) / 2, cx = (ax + bx) / 2;
          h += '<path class="' + cls + '" d="M' + ax + ' ' + a.y + 'C' + cx + ' ' + a.y + ' ' + cx + ' ' + b.y + ' ' + bx + ' ' + b.y + '"/>';
        });
        G.n.forEach(function (n) {
          var w = gw(n), nm = gname(n), sub = n.t === 'p' ? pj(n.id).k + ' · ' + pj(n.id).v + '%' : n.t === 'a' ? SC.L('智能体', 'Agent') : SC.L('目标', 'Goal');
          h += '<g class="pj-gn' + (gsel === n.id ? ' is-sel' : '') + (gsel && !rel[n.id] ? ' is-dim' : '') + '" tabindex="0" role="button" data-gn="' + n.id + '" aria-pressed="' + (gsel === n.id) + '" aria-label="' + esc(nm + ', ' + sub) + '"><rect x="' + (n.x - w / 2) + '" y="' + (n.y - 22) + '" width="' + w + '" height="44" rx="12"/><text x="' + (n.x - w / 2 + 14) + '" y="' + (n.y - 3) + '">' + esc(nm.length > 15 ? nm.slice(0, 14) + '…' : nm) + '</text><text class="sub" x="' + (n.x - w / 2 + 14) + '" y="' + (n.y + 13) + '">' + esc(sub) + '</text></g>';
        });
        h += '</svg></div>';
        if (gsel) {
          var n = by[gsel], items = [];
          G.e.forEach(function (e) {
            if (e[0] !== gsel && e[1] !== gsel) return; var o = by[e[0] === gsel ? e[1] : e[0]];
            if (e[2]) items.push(e[0] === gsel ? S('dep', { p: gname(o) }) : S('neededBy', { p: gname(o) }));
            else if (n.t === 'p' && o.t === 'a') items.push(S('staffed', { a: gname(o) })); else if (n.t === 'p') items.push(S('serves', { g: gname(o) }));
            else if (n.t === 'a') items.push(S('staffs', { p: gname(o) })); else items.push(S('neededBy', { p: gname(o) }));
          });
          h += '<div><div class="sec-head"><span class="t-title">' + esc(gname(n)) + '</span><span class="t-meta">' + esc(S('rel')) + '</span></div>' + (items.length ? '<ul class="pj-rel">' + items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul>' : '<span class="c-3">' + esc(S('none')) + '</span>') + '</div>';
        }
        return h;
      }
      function bodyHTML() {
        if (mode === 'first') return '<div class="empty">' + I('folder', 20) + '<div class="t-title">' + esc(S('emptyT')) + '</div><div style="max-width:420px">' + esc(S('emptyD')) + '</div><button class="btn btn--primary" type="button" data-newproj>' + I('plus', 14) + esc(S('emptyBtn')) + '</button></div>';
        if (mode === 'load') return '<div class="pj-skel" role="status" aria-label="' + esc(S('loading')) + '">' + (view === 'over' ? '<div class="facts">' + [1, 2, 3].map(function () { return '<div class="fact" style="gap:8px"><div class="skel" style="width:56px;height:24px"></div><div class="skel" style="width:96px"></div></div>'; }).join('') + '</div>' : '') + '<div class="rows">' + [88, 64, 74, 52, 80, 60].map(function (w) { return '<div class="r"><div class="skel" style="width:16px;height:16px;border-radius:50%"></div><div class="skel" style="width:' + w + '%"></div></div>'; }).join('') + '</div></div>';
        if (view === 'over') return overviewHTML();
        if (view === 'tasks') return filterBar() + '<div class="pj-split' + (sel ? ' has-peek' : '') + '"><div>' + listHTML() + '</div>' + peekHTML() + '</div>';
        if (view === 'board') return boardHTML();
        if (view === 'time') return timelineHTML();
        return graphHTML();
      }
      function render() {
        var focusId = document.activeElement && document.activeElement.id, segs = [['normal', 'sNormal'], ['first', 'sFirst'], ['load', 'sLoad'], ['off', 'sOff']];
        var vs = [['over', 'vOver', 'layers'], ['tasks', 'vTasks', 'list'], ['board', 'vBoard', 'kanban'], ['time', 'vTime', 'git-branch'], ['graph', 'vGraph', 'network']];
        var st = content.scrollTop;
        content.innerHTML = '<div class="pj"><div class="pj-in"><div class="pj-head"><div><div class="t-meta">' + esc(S('space')) + '</div><h1 class="t-page">' + esc(S('title')) + '</h1></div><div class="pj-demo"><span class="t-meta">' + esc(S('demo')) + '</span><div class="seg" id="pj-seg">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div></div>' +
          (mode === 'off' ? '<div class="notice notice--warn" role="status">' + I('wifi-off') + '<div><b>' + esc(S('offline')) + '</b> ' + esc(S('offlineD')) + '</div></div>' : '') +
          '<div class="pj-tabs"><div class="tabs" role="tablist" aria-label="' + esc(S('title')) + '">' + vs.map(function (v) { return '<button class="pj-tab" role="tab" type="button" data-v="' + v[0] + '" aria-selected="' + (view === v[0]) + '" tabindex="' + (view === v[0] ? 0 : -1) + '">' + I(v[2], 14) + esc(S(v[1])) + '</button>'; }).join('') + '</div></div>' + bodyHTML() + '</div></div>';
        content.scrollTop = st;
        if (focusId) { var f = $('#' + focusId, content); if (f) f.focus(); }
      }
      content = SC.mountShell(el, { active: 'projects', title: S('space') + ' / ' + S('title'), actions: '<button class="btn btn--primary btn--sm" type="button" data-newtask>' + I('plus', 14) + '<span>' + esc(S('newTask')) + '</span></button>' });
      render();

      function setTask(id, fn) { var t = tasks.filter(function (x) { return x.id === id; })[0]; var old = JSON.stringify(t); fn(t); return function () { Object.assign(t, JSON.parse(old)); render(); }; }
      el.addEventListener('click', function (e) {
        var b = e.target.closest('button,.pj-gn'); if (!b || !el.contains(b)) return;
        if (b.dataset.m) { mode = b.dataset.m; if (mode === 'normal') tasks = mkTasks(); render(); return; }
        if (b.dataset.v) { view = b.dataset.v; render(); var tab = $('.pj-tab[aria-selected="true"]', content); if (tab) tab.focus(); return; }
        if (b.dataset.proj) { projF = b.dataset.proj; view = 'tasks'; sel = null; render(); return; }
        if (b.hasAttribute('data-clearproj')) { projF = null; render(); return; }
        if (b.dataset.f) { filt = b.dataset.f; render(); return; }
        if (b.hasAttribute('data-clear')) { q = ''; filt = 'all'; projF = null; render(); return; }
        if (b.dataset.gh) { collapsed[b.dataset.gh] = !collapsed[b.dataset.gh]; render(); var gh = $('[data-gh="' + b.dataset.gh + '"]', content); if (gh) gh.focus(); return; }
        if (b.dataset.chk) {
          var id = b.dataset.chk, t = tasks.filter(function (x) { return x.id === id; })[0], was = t.s, snap = JSON.stringify(t);
          if (was !== 'done') b.classList.add('pop');
          setTimeout(function () { t.s = was === 'done' ? 'todo' : 'done'; if (t.s === 'done') { t.od = 0; t.flag = null; } render(); SC.toast({ title: S(t.s === 'done' ? 'done' : 'reopen'), desc: P(t.t), tone: t.s === 'done' ? 'success' : 'info', action: { label: S('undo'), onClick: function () { Object.assign(t, JSON.parse(snap)); render(); } } }); }, was === 'done' ? 0 : 240);
          return;
        }
        if (b.dataset.open) { var oid = b.dataset.open; sel = sel === oid ? null : oid; render(); var nb = $('[data-open="' + oid + '"]', content); if (nb) nb.focus(); return; }
        if (b.hasAttribute('data-peek-x')) { var s0 = sel; sel = null; render(); var nb2 = $('[data-open="' + s0 + '"]', content); if (nb2) nb2.focus(); return; }
        if (b.hasAttribute('data-full')) { SC.go('task-peek'); return; }
        if (b.dataset.qa) {
          var tid = b.dataset.id, kind = b.dataset.qa, msg;
          var undo = setTask(tid, function (t) {
            if (kind === 'assign') { t.w = (t.w + 1) % PEOPLE.length; msg = SC.L('已指派给 ', 'Assigned to ') + pname(t.w); }
            if (kind === 'prio') { t.pr = (t.pr + 1) % 4; msg = SC.L('优先级已调整', 'Priority changed'); }
            if (kind === 'date') { t.od = 0; t.dd = ((t.dd == null ? -1 : t.dd) + 1) % 4; msg = SC.L('截止日期已调整为 ', 'Due moved to ') + SC.L(DUES[t.dd][0], DUES[t.dd][1]); }
          });
          render(); var again = $('[data-qa="' + kind + '"][data-id="' + tid + '"]', content); if (again) again.focus();
          SC.toast({ title: msg, tone: 'info', action: { label: S('undo'), onClick: undo } }); return;
        }
        if (b.hasAttribute('data-newtask') || b.hasAttribute('data-newproj')) {
          if (b.hasAttribute('data-newproj')) { SC.toast({ title: S('newProject') + SC.L('（演示）', ' (demo)'), tone: 'info' }); return; }
          if (view !== 'tasks' || mode !== 'normal') { view = 'tasks'; mode = 'normal'; render(); } var ad = $('#pj-add', content); if (ad) ad.focus(); return;
        }
        if (b.dataset.gn) { var gid = b.dataset.gn; gsel = gsel === gid ? null : gid; render(); var gn = $('[data-gn="' + gid + '"]', content); if (gn) gn.focus(); return; }
        if (b.dataset.tl) { var it = TL.filter(function (x) { return x.id === b.dataset.tl; })[0]; SC.toast({ title: P(it.t), desc: it.dep ? S('depends') + ': ' + P(TL.filter(function (x) { return x.id === it.dep; })[0].t) : S('tlRange'), tone: 'info' }); }
      });
      el.addEventListener('input', function (e) { if (e.target.id === 'pj-q') { q = e.target.value; var pos = e.target.selectionStart; render(); var n = $('#pj-q', content); if (n) { n.focus(); n.setSelectionRange(pos, pos); } } });
      el.addEventListener('keydown', function (e) {
        var tg = e.target;
        if (tg.id === 'pj-add' && e.key === 'Enter' && tg.value.trim()) {
          var title = tg.value.trim(), nt = { id: 'CS-' + (140 + tasks.length), p: projF || 'cs', t: { zh: title, en: title }, s: 'todo', pr: 1, w: 0, dd: 1 }; tasks.unshift(nt); tg.value = ''; collapsed.run = false; render(); var ad = $('#pj-add', content); if (ad) ad.focus();
          SC.toast({ title: S('added'), desc: title, tone: 'success', action: { label: S('undo'), onClick: function () { tasks = tasks.filter(function (x) { return x !== nt; }); render(); } } }); return;
        }
        if (tg.id === 'pj-q' && e.key === 'Escape') { q = ''; render(); return; }
        if (tg.classList.contains('ti') && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { var all = $$('.pj-row .ti', content), i = all.indexOf(tg), n = all[i + (e.key === 'ArrowDown' ? 1 : -1)]; e.preventDefault(); if (n) n.focus(); else if (e.key === 'ArrowUp') { var ad2 = $('#pj-add', content); if (ad2) ad2.focus(); } }
        if (tg.classList.contains('ti') && e.key === ' ') { e.preventDefault(); var chk = $('.pj-chk', tg.closest('.pj-row')); if (chk) chk.click(); }
        if (tg.id === 'pj-add' && e.key === 'ArrowDown') { var f1 = $('.pj-row .ti', content); if (f1) { f1.focus(); e.preventDefault(); } }
        if (tg.classList.contains('pj-kc') && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          var t = tasks.filter(function (x) { return x.id === tg.dataset.card; })[0], i2 = ST_ORDER.indexOf(t.s === 'blocked' ? 'doing' : t.s), n2 = ST_ORDER[i2 + (e.key === 'ArrowRight' ? 1 : -1)];
          if (n2) { e.preventDefault(); t.s = n2; if (n2 === 'done') { t.od = 0; t.flag = null; } render(); var c = $('[data-card="' + t.id + '"]', content); if (c) c.focus(); var live = $('#pj-live', content); if (live) live.textContent = S('moved', { t: P(t.t), c: S({ todo: 'colTodo', doing: 'colDoing', review: 'colReview', done: 'colDone' }[n2]) }); }
        }
        if (tg.classList.contains('pj-tab') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { var tabs = $$('.pj-tab', content), j = tabs.indexOf(tg), nx = tabs[(j + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length]; nx.click(); }
        if (tg.dataset && tg.dataset.gn && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); tg.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
      });
      el.addEventListener('dragstart', function (e) { var c = e.target.closest && e.target.closest('.pj-kc'); if (!c) return; dragId = c.dataset.card; c.classList.add('is-drag'); try { e.dataTransfer.setData('text/plain', dragId); e.dataTransfer.effectAllowed = 'move'; } catch (x) { /* some browsers restrict dataTransfer */ } });
      el.addEventListener('dragend', function () { dragId = null; $$('.is-drag,.is-over', content).forEach(function (n) { n.classList.remove('is-drag', 'is-over'); }); });
      el.addEventListener('dragover', function (e) { var c = e.target.closest && e.target.closest('.pj-col'); if (c && dragId) { e.preventDefault(); $$('.pj-col.is-over', content).forEach(function (n) { if (n !== c) n.classList.remove('is-over'); }); c.classList.add('is-over'); } });
      el.addEventListener('drop', function (e) { var c = e.target.closest && e.target.closest('.pj-col'); if (!c || !dragId) return; e.preventDefault(); var t = tasks.filter(function (x) { return x.id === dragId; })[0], snap = JSON.stringify(t); t.s = c.dataset.col; if (t.s === 'done') { t.od = 0; t.flag = null; } dragId = null; render(); SC.toast({ title: S('moved', { t: P(t.t), c: S({ todo: 'colTodo', doing: 'colDoing', review: 'colReview', done: 'colDone' }[t.s]) }), tone: 'info', action: { label: S('undo'), onClick: function () { Object.assign(t, JSON.parse(snap)); render(); } } }); });
      var kd = function (e) { if (e.key === '/' && view === 'tasks' && !/INPUT|TEXTAREA/.test((e.target || {}).tagName || '')) { var s = $('#pj-q', content); if (s) { e.preventDefault(); s.focus(); } } };
      document.addEventListener('keydown', kd);
      return function () { document.removeEventListener('keydown', kd); };
    }
  });
})();
