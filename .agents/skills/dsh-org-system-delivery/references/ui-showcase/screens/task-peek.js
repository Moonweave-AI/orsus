/* Task detail peek: summary, acceptance criteria with evidence, runs, activity, comments and guarded status transitions.
   Demo states: awaiting approval, running, failed, done. Keyboard: Esc closes menus, Cmd/Ctrl+Enter posts a comment, arrow keys move across tabs. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$, P = SC.pick;
  var S = SC.strings('tp', {
    zh: {
      title: '任务详情', demo: '演示状态', sReview: '待审批', sRun: '运行中', sFail: '运行失败', sDone: '已完成',
      crumb: '客户成功自动化', taskTitle: '审批：向 3 位客户发送续约合同', rename: '点击修改标题', close: '关闭',
      status: '状态', assignee: '负责人', due: '截止', prio: '优先级', labels: '标签', today: '今天 18:00', hi: '高',
      stTodo: '待办', stDoing: '进行中', stReview: '评审', stDone: '完成', stBlocked: '阻塞', moveTo: '移动到…', needCriteria: '还有 {n} 条验收标准未满足', needEvidence: '需要先附上证据', runningNow: '智能体仍在运行，请先暂停', ok: '可以移动',
      tOver: '概览', tRuns: '运行', tAct: '活动', tCom: '评论',
      summary: '摘要', gen: '由 阿澜 生成', sumText: '阿澜 根据“续约率低于 90%”规则，筛出 3 位本月到期、使用率下降的客户，起草了续约合同并附上折扣建议。合同已通过合规检查，等待你批准后发送。', regen: '重新生成',
      ac: '验收标准', acEv: '证据', ac1: '合同使用最新模板 v3.2', ac2: '3 位客户的名称与金额与 CRM 一致', ac3: '合规检查已通过', ac4: '发送前由负责人批准', e1: '模板 diff', e2: 'CRM 对账表', e3: '合规报告', e4: '等待批准', evAdd: '添加证据', evOpen: '已打开：{x}',
      scope: '影响范围', scopeV: '3 位客户 · 不可撤回', cost: '预计成本', approveSend: '批准并发送', requestChg: '请求更改', retry: '重试', pause: '暂停', resume: '恢复',
      runs: '运行记录', run: '运行 #{n}', rOk: '成功', rRun: '运行中', rFail: '失败', rQueued: '排队中', steps: '{n} 步', dur: '耗时 {d}', tokens: '{t} 令牌', fx: '成本 ¥{c}', failWhy: '邮件服务返回 429（请求过多）。已自动退避 2 次，仍未成功。', log: '步骤日志', collapse: '收起', expand: '展开',
      l1: '读取 CRM 中本月到期的客户', l2: '筛选使用率下降超过 15% 的客户', l3: '套用合同模板 v3.2', l4: '运行合规检查', l5: '生成发送草稿', l6: '请求发送（等待批准）', l7: '调用邮件服务发送预览',
      act: '活动', a1: '阿澜 创建了任务，来源：规则 “续约率低于 90%”', a2: '阿澜 开始运行 #1', a3: '运行 #1 失败：邮件服务返回 429', a4: '林知夏 评论了任务', a5: '阿澜 完成运行 #2，并请求批准', a6: '合规检查通过', a7: '林知夏 批准并发送', a8: '运行 #3 开始', t1: '昨天 16:20', t2: '昨天 16:22', t3: '昨天 16:31', t4: '昨天 17:05', t5: '今天 09:12', t6: '今天 09:13', t7: '刚刚',
      com: '评论', comPh: '写评论，@ 提及同事或智能体…', post: '发送', comHint: '⌘ + 回车 发送', posted: '评论已发送', c1: '把 KOL 客户的折扣降到 8% 吧，他们去年已经给过一次。', c2: '已调整：KOL 折扣 8%，其余 12%。更新后的对账表见证据。', c3: '收到，我看一下再批准。', empty: '还没有评论',
      approvedT: '已批准并发送', approvedD: '3 封续约邮件已进入发送队列。', undo: '撤销', needMore: '需要先满足验收标准', changed: '已请求更改，阿澜 会重新起草。', retried: '已重新运行 #3', paused: '已暂停运行', resumed: '已恢复运行', moved: '状态已改为 {s}', blockedBanner: '运行失败，任务被阻塞', blockedD: '429 限流。可以重试，或者让 阿澜 降低发送速率。', doneBanner: '任务已完成', doneD: '3 封续约邮件已发出，客户成功自动化进度 +4%。',
      bgTitle: '任务', open: '打开完整详情', jump: '在 Space 中查看', keyHint: '快捷键：J / K 切换任务 · Esc 关闭'
    },
    en: {
      title: 'Task detail', demo: 'Demo state', sReview: 'Awaiting approval', sRun: 'Running', sFail: 'Run failed', sDone: 'Done',
      crumb: 'Customer success automation', taskTitle: 'Approval: send renewal contract to 3 customers', rename: 'Click to rename', close: 'Close',
      status: 'Status', assignee: 'Assignee', due: 'Due', prio: 'Priority', labels: 'Labels', today: 'Today 18:00', hi: 'High',
      stTodo: 'To do', stDoing: 'In progress', stReview: 'Review', stDone: 'Done', stBlocked: 'Blocked', moveTo: 'Move to…', needCriteria: '{n} acceptance criteria are not met', needEvidence: 'Attach evidence first', runningNow: 'The agent is still running; pause it first', ok: 'Available',
      tOver: 'Overview', tRuns: 'Runs', tAct: 'Activity', tCom: 'Comments',
      summary: 'Summary', gen: 'Written by Alan', sumText: 'Following the rule “renewal rate below 90%”, Alan picked 3 customers whose plans expire this month and whose usage is falling, drafted renewal contracts and added discount suggestions. Compliance passed; the contract waits for your approval before sending.', regen: 'Regenerate',
      ac: 'Acceptance criteria', acEv: 'Evidence', ac1: 'Contract uses the latest template v3.2', ac2: 'Names and amounts for 3 customers match the CRM', ac3: 'Compliance check passed', ac4: 'Owner approves before sending', e1: 'Template diff', e2: 'CRM reconciliation', e3: 'Compliance report', e4: 'Waiting for approval', evAdd: 'Add evidence', evOpen: 'Opened: {x}',
      scope: 'Scope', scopeV: '3 customers · irreversible', cost: 'Estimated cost', approveSend: 'Approve and send', requestChg: 'Request changes', retry: 'Retry', pause: 'Pause', resume: 'Resume',
      runs: 'Run history', run: 'Run #{n}', rOk: 'Succeeded', rRun: 'Running', rFail: 'Failed', rQueued: 'Queued', steps: '{n} steps', dur: '{d}', tokens: '{t} tokens', fx: 'Cost ¥{c}', failWhy: 'The mail service returned 429 (too many requests). Backed off twice automatically and still failed.', log: 'Step log', collapse: 'Collapse', expand: 'Expand',
      l1: 'Read this month’s expiring customers from the CRM', l2: 'Filter customers with usage down over 15%', l3: 'Apply contract template v3.2', l4: 'Run the compliance check', l5: 'Generate the send draft', l6: 'Request to send (waiting for approval)', l7: 'Call the mail service for a preview',
      act: 'Activity', a1: 'Alan created the task from the rule “renewal rate below 90%”', a2: 'Alan started run #1', a3: 'Run #1 failed: mail service returned 429', a4: 'Lin Zhixia commented', a5: 'Alan finished run #2 and asked for approval', a6: 'Compliance check passed', a7: 'Lin Zhixia approved and sent', a8: 'Run #3 started', t1: 'Yesterday 16:20', t2: 'Yesterday 16:22', t3: 'Yesterday 16:31', t4: 'Yesterday 17:05', t5: 'Today 09:12', t6: 'Today 09:13', t7: 'Just now',
      com: 'Comments', comPh: 'Write a comment, @ to mention a teammate or agent…', post: 'Send', comHint: '⌘ + Enter to send', posted: 'Comment sent', c1: 'Let’s cut the KOL discount to 8%; they already got one last year.', c2: 'Adjusted: KOL 8%, everyone else 12%. The updated reconciliation is in the evidence.', c3: 'Got it, I will look and then approve.', empty: 'No comments yet',
      approvedT: 'Approved and sent', approvedD: '3 renewal emails are in the send queue.', undo: 'Undo', needMore: 'Meet the acceptance criteria first', changed: 'Changes requested; Alan will redraft.', retried: 'Run #3 started again', paused: 'Run paused', resumed: 'Run resumed', moved: 'Status changed to {s}', blockedBanner: 'The run failed and the task is blocked', blockedD: '429 rate limit. Retry, or ask Alan to slow the send rate.', doneBanner: 'Task completed', doneD: '3 renewal emails sent; Customer success automation +4%.',
      bgTitle: 'Tasks', open: 'Open full details', jump: 'Show in Space', keyHint: 'Shortcuts: J / K switch tasks · Esc closes'
    }
  });

  function stIc(s) {
    var c = { todo: 'var(--dsw-alias-label-tertiary)', doing: 'var(--dsw-alias-brand-accent)', review: 'var(--dsw-alias-brand-accent)', done: 'var(--dsw-alias-state-success-primary)', blocked: 'var(--dsw-alias-state-error-primary)' }[s] || 'currentColor';
    var inner = { todo: '', doing: '<path d="M8 3.25a4.75 4.75 0 0 1 0 9.5z" fill="currentColor" stroke="none"/>', review: '<path d="M8 8V3.25a4.75 4.75 0 1 1-4.75 4.75z" fill="currentColor" stroke="none"/>', done: '<path d="M5.6 8.2l1.7 1.7 3.2-3.5"/>', blocked: '<path d="M5.5 8h5"/>' }[s] || '';
    return '<svg class="tp-sti" viewBox="0 0 16 16" style="color:' + c + '" aria-hidden="true"><circle cx="8" cy="8" r="6.25"/>' + inner + '</svg>';
  }
  function pri(n) { var h = ''; for (var i = 1; i <= 3; i++) h += '<i class="' + (i <= n ? 'on' : '') + '"></i>'; return '<span class="tp-pri" aria-hidden="true">' + h + '</span>'; }

  SC.css('task-peek', `
.tp{container:tp/inline-size;height:100%}
.tp-stage{position:relative;height:100%;min-height:680px;overflow:hidden}
.tp-bg{padding:24px 32px;display:flex;flex-direction:column;opacity:.55}.tp-bg h2{margin:0 0 12px}.tp-bg .row.is-sel{background:var(--dsw-specific-sidebar-nav-item-active)}
.tp-scrim{position:absolute;inset:0;background:var(--dsw-alias-bg-base);opacity:.45}
.tp-panel{position:absolute;top:8px;right:8px;bottom:8px;width:min(480px,calc(100% - 16px));background:var(--dsw-alias-bg-layer-1);border-radius:var(--dsw-radius-xl,16px);box-shadow:var(--dsw-elevation-panel);display:flex;flex-direction:column;overflow:hidden;animation:tp-in .24s var(--dsx-ease)}@keyframes tp-in{from{transform:translateX(24px);opacity:0}}
.tp-demo{display:flex;align-items:center;gap:8px;padding:10px 16px 0}.tp-demo .seg{overflow:auto;scrollbar-width:none;min-width:0}
.tp-scroll{flex:1;min-height:0;overflow:auto;scrollbar-width:thin}
.tp-head{padding:12px 20px 12px;display:flex;flex-direction:column;gap:12px}.tp-top{display:flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-tertiary)}
.tp-title{all:unset;display:block;font-size:20px;font-weight:600;line-height:28px;cursor:text;border-radius:var(--dsw-radius-sm);padding:2px 6px;margin:0 -6px;width:calc(100% + 12px);box-sizing:border-box}.tp-title:hover{background:var(--dsw-alias-interactive-bg-hover)}.tp-title:focus-visible{outline:2px solid var(--dsw-alias-brand-accent)}
.tp-props{margin:0;grid-template-columns:72px minmax(0,1fr);align-items:center}.tp-props dd{display:flex;align-items:center;gap:8px;min-width:0}
.tp-st{position:relative}.tp-menu{position:absolute;top:calc(100% + 4px);left:0;z-index:20;width:min(300px,86vw);animation:tp-pop .14s var(--dsx-ease)}@keyframes tp-pop{from{opacity:0;transform:translateY(-4px) scale(.98)}}.tp-menu .menu__item{height:auto;min-height:32px;padding:6px 8px;align-items:flex-start}.tp-menu .menu__item small{display:block;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}.tp-menu .menu__item[aria-disabled="true"]{opacity:.55;cursor:not-allowed}.tp-menu .menu__item[aria-disabled="true"]:hover{background:transparent}
.tp-sti{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round;flex:none;margin-top:0}
.tp-pri{display:inline-flex;align-items:flex-end;gap:2px;height:12px}.tp-pri i{width:3px;border-radius:1px;background:var(--dsw-alias-border-l3)}.tp-pri i:nth-child(1){height:5px}.tp-pri i:nth-child(2){height:8px}.tp-pri i:nth-child(3){height:12px}.tp-pri i.on{background:var(--dsw-alias-label-secondary)}
.tp-tabs{padding:0 20px;position:sticky;top:0;background:var(--dsw-alias-bg-layer-1);z-index:2}.tp-tabs .tabs>button .num{font-size:12px;color:var(--dsw-alias-label-tertiary);font-weight:400}
.tp-body{padding:20px;display:flex;flex-direction:column;gap:28px}
.tp-sec>.sec-head{padding-bottom:6px}.tp-sum{font-size:14px;line-height:22px;color:var(--dsw-alias-label-primary);margin:0;max-width:68ch}
.tp-ac{margin:0;padding:0;list-style:none}.tp-ac .row{align-items:flex-start;padding-block:8px;font-size:14px;line-height:22px}.tp-ac .row>span:nth-child(2){flex:1;min-width:0}
.tp-cb{appearance:none;-webkit-appearance:none;margin:3px 0 0;width:16px;height:16px;border-radius:4px;box-shadow:inset 0 0 0 var(--dsx-hairline) var(--dsw-alias-border-l4);background:transparent;display:inline-grid;place-items:center;cursor:pointer;flex:none}.tp-cb:checked{background:var(--dsw-alias-brand-accent);box-shadow:none}.tp-cb:checked::after{content:'';width:8px;height:4px;border-left:1.5px solid #fff;border-bottom:1.5px solid #fff;transform:translateY(-1px) rotate(-45deg)}.tp-cb:disabled{cursor:default;opacity:.6}.tp-cb:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}
.tp-wait{color:var(--dsw-alias-state-warn-label)}
.tp-run{border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}.tp-run>button{all:unset;box-sizing:border-box;display:grid;grid-template-columns:16px minmax(0,1fr);gap:10px;align-items:start;padding:10px 0;width:100%;cursor:pointer}.tp-run>button:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:-2px}.tp-run .nm{font-size:14px;line-height:22px;font-weight:500;display:flex;align-items:center;gap:8px}.tp-run .mt{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);display:flex;gap:12px;flex-wrap:wrap;font-variant-numeric:tabular-nums}.tp-run .chev{margin-top:3px;transition:transform .15s var(--dsx-ease)}.tp-run [aria-expanded="true"] .chev{transform:rotate(90deg)}
.tp-log{padding:0 0 12px 26px;display:grid;gap:2px;font-size:13px}.tp-log div{display:grid;grid-template-columns:16px minmax(0,1fr) auto;gap:8px;align-items:center;min-height:28px}.tp-log time{color:var(--dsw-alias-label-tertiary);font-size:12px;font-variant-numeric:tabular-nums}.tp-why{margin:0 0 12px 26px}
.tp-actl{margin:0;padding:0;list-style:none}.tp-actl li{display:grid;grid-template-columns:8px minmax(0,1fr) auto;gap:12px;align-items:baseline;padding:8px 0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);font-size:14px;line-height:22px}.tp-actl .dot{translate:0 -1px}.tp-actl time{font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}
.tp-com{display:grid;grid-template-columns:28px minmax(0,1fr);gap:12px}.tp-com .b{font-size:14px;line-height:22px}.tp-com .h{display:flex;gap:8px;align-items:baseline;font-size:12px;color:var(--dsw-alias-label-tertiary);margin-bottom:2px}.tp-com .h b{color:var(--dsw-alias-label-primary);font-weight:500;font-size:13px}.tp-m{color:var(--dsw-alias-link)}
.tp-compose{background:var(--dsw-alias-bg-layer-1);border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);padding:12px 20px;display:grid;gap:8px}.tp-compose textarea{min-height:64px}.tp-compose .f{display:flex;align-items:center;gap:8px}
.tp-foot{padding:12px 20px;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.tp-ban{margin:0 20px}
@container tp (max-width:760px){.tp-bg{display:none}.tp-panel{inset:0;width:100%;border-radius:0}}
@container tp (max-width:560px){.tp-head,.tp-body,.tp-foot,.tp-compose{padding-inline:16px}.tp-tabs{padding:0 16px}.tp-ban{margin:0 16px}.tp-props{grid-template-columns:64px minmax(0,1fr)}.tp-ac .row{min-height:44px}}
`);

  var ST = { todo: 'stTodo', doing: 'stDoing', review: 'stReview', done: 'stDone', blocked: 'stBlocked' };
  SC.register({
    id: 'task-peek', group: 'work', icon: 'panel-right', title: { zh: '任务详情侧栏', en: 'Task detail peek' },
    desc: { zh: '摘要、验收标准与证据、运行、活动与评论，以及带守卫的状态流转', en: 'Summary, acceptance criteria with evidence, runs, activity, comments and guarded status transitions' }, keywords: 'task detail peek panel drawer runs acceptance 任务 详情',
    render: function (el) {
      var mode = 'review', tab = 'over', menu = false, editing = false, title = null, expanded = { 2: true }, comments = [['林知夏', 0, 'c1', 't4'], ['阿澜', 1, 'c2', 't5'], ['林知夏', 0, 'c3', 't6']], ev = { 1: 1, 2: 1, 3: 1 }, userChecks = {}, extra = [];
      var content;
      function st() { return { review: 'review', run: 'doing', fail: 'blocked', done: 'done' }[mode]; }
      function checked(i) { if (userChecks[i] != null && mode !== 'done') return userChecks[i]; return mode === 'done' ? true : i < 3 ? (mode === 'review' || mode === 'run' ? true : i < 2) : false; }
      function unmet() { var n = 0; for (var i = 0; i < 4; i++) if (!checked(i)) n++; return n; }
      function runs() {
        if (mode === 'run') return [{ n: 2, s: 'run', steps: 5, d: '1:12', t: '3.2k', c: '0.18', v: 62 }, { n: 1, s: 'fail', steps: 7, d: '0:48', t: '5.1k', c: '0.29', why: 1 }];
        if (mode === 'fail') return [{ n: 2, s: 'fail', steps: 7, d: '0:52', t: '5.4k', c: '0.31', why: 1 }, { n: 1, s: 'ok', steps: 6, d: '1:40', t: '6.2k', c: '0.36' }];
        return [{ n: 2, s: 'ok', steps: 6, d: '1:40', t: '6.2k', c: '0.36' }, { n: 1, s: 'fail', steps: 7, d: '0:48', t: '5.1k', c: '0.29', why: 1 }];
      }
      function rTone(s) { return { ok: ['rOk', 'ok'], run: ['rRun', 'info'], fail: ['rFail', 'bad'] }[s]; }
      function menuHTML() {
        var h = '<div class="menu tp-menu" role="menu" aria-label="' + esc(S('moveTo')) + '">';
        [['todo', ''], ['doing', ''], ['review', ''], ['done', ''], ['blocked', '']].forEach(function (k) {
          var key = k[0], cur = st() === key, why = '';
          if (key === 'done' && unmet()) why = S('needCriteria', { n: unmet() });
          else if (key === 'done' && mode === 'run') why = S('runningNow');
          else if (key === 'todo' && mode === 'run') why = S('runningNow');
          h += '<button class="menu__item" role="menuitem" type="button" data-mv="' + key + '"' + (why ? ' aria-disabled="true"' : '') + '>' + stIc(key) + '<span class="grow"><span>' + esc(S(ST[key])) + '</span>' + (why ? '<small>' + esc(why) + '</small>' : '') + '</span>' + (cur ? I('check', 14) : '') + '</button>';
        });
        return h + '</div>';
      }
      function overHTML() {
        var h = '<section class="tp-sec"><div class="sec-head"><span class="t-title">' + esc(S('summary')) + '</span><span class="tag tag--info">' + I('sparkles', 12) + esc(S('gen')) + '</span><span class="grow"></span><button class="btn btn--ghost btn--sm" type="button" data-regen>' + I('refresh', 13) + esc(S('regen')) + '</button></div><p class="tp-sum">' + esc(S('sumText')) + '</p></section>';
        h += '<section class="tp-sec"><div class="sec-head"><span class="t-title">' + esc(S('ac')) + '</span><span class="t-meta num">' + (4 - unmet()) + ' / 4</span></div><ul class="tp-ac rows">';
        for (var i = 0; i < 4; i++) {
          var on = checked(i), wait = i === 3 && !on;
          h += '<li class="row"><input class="tp-cb" type="checkbox" data-ac="' + i + '"' + (on ? ' checked' : '') + (i === 3 || mode === 'done' ? ' disabled' : '') + ' aria-label="' + esc(S('ac' + (i + 1))) + '"><span>' + esc(S('ac' + (i + 1))) + '</span><button class="btn btn--ghost btn--sm' + (wait ? ' tp-wait' : '') + '" type="button" data-ev="' + i + '">' + I(wait ? 'clock' : i === 0 ? 'git-branch' : i === 1 ? 'database' : 'shield-check', 12) + esc(S('e' + (i + 1))) + '</button></li>';
        }
        h += '</ul></section><section class="tp-sec"><div class="facts"><div class="fact"><span class="fact__k">' + esc(S('scope')) + '</span><span class="t-dense" style="font-weight:500">' + esc(S('scopeV')) + '</span></div><div class="fact"><span class="fact__k">' + esc(S('cost')) + '</span><span class="t-dense num" style="font-weight:500">¥ 0.00</span></div></div></section>';
        return h;
      }
      function runsHTML() {
        var h = '<section class="tp-sec"><div class="sec-head"><span class="t-title">' + esc(S('runs')) + '</span></div><div class="rows">';
        runs().forEach(function (r) {
          var tn = rTone(r.s), open = !!expanded[r.n], logs = [['l1', 'ok', '0:02'], ['l2', 'ok', '0:09'], ['l3', 'ok', '0:21'], ['l4', 'ok', '0:34'], ['l5', 'ok', '0:41'], [r.s === 'ok' ? 'l6' : 'l7', r.s === 'fail' ? 'fail' : r.s === 'run' ? 'run' : 'ok', '0:48']];
          h += '<div class="tp-run"><button type="button" data-run="' + r.n + '" aria-expanded="' + open + '">' + I('chevron-right', 14, 'chev') + '<div><div class="nm">' + esc(S('run', { n: r.n })) + ' <span class="tag tag--' + tn[1] + '">' + esc(S(tn[0])) + '</span></div><div class="mt"><span>' + esc(S('steps', { n: r.steps })) + '</span><span>' + esc(S('dur', { d: r.d })) + '</span><span>' + esc(S('tokens', { t: r.t })) + '</span><span>' + esc(S('fx', { c: r.c })) + '</span></div>' + (r.v ? '<div class="bar" style="margin-top:8px;max-width:240px" role="progressbar" aria-valuenow="' + r.v + '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + r.v + '%"></i></div>' : '') + '</div></button>';
          if (r.why) h += '<div class="notice notice--bad tp-why" role="alert">' + I('alert-circle', 14) + '<div>' + esc(S('failWhy')) + '</div></div>';
          if (open) h += '<div class="tp-log" aria-label="' + esc(S('log')) + '">' + logs.map(function (l) { return '<div>' + (l[1] === 'ok' ? stIc('done') : l[1] === 'fail' ? stIc('blocked') : '<i class="dot dot--info" style="margin:0 4px"></i>') + '<span>' + esc(S(l[0])) + '</span><time>' + l[2] + '</time></div>'; }).join('') + '</div>';
          h += '</div>';
        });
        return h + '</div></section>';
      }
      function actHTML() {
        var items = [['a1', 't1', 'info'], ['a2', 't2', ''], ['a3', 't3', 'bad'], ['a4', 't4', ''], ['a5', 't5', 'ok'], ['a6', 't6', 'ok']];
        if (mode === 'run') items.push(['a8', 't7', 'info']); if (mode === 'done') items.push(['a7', 't7', 'ok']);
        extra.forEach(function (x) { items.push([x[0], x[1], x[3]]); });
        return '<section class="tp-sec"><div class="sec-head"><span class="t-title">' + esc(S('act')) + '</span></div><ul class="tp-actl rows">' + items.slice().reverse().map(function (a) { return '<li><i class="dot' + (a[2] ? ' dot--' + a[2] : '') + '"></i><span>' + esc(S(a[0])) + '</span><time>' + esc(S(a[1])) + '</time></li>'; }).join('') + '</ul></section>';
      }
      function mention(t) { return esc(t).replace(/@([一-龥A-Za-z]+)/g, '<span class="tp-m">@$1</span>'); }
      function comHTML() {
        var h = '<section class="tp-sec"><div class="sec-head"><span class="t-title">' + esc(S('com')) + '</span></div><div class="stack gap-4">';
        if (!comments.length) h += '<div class="c-3" style="font-size:13px">' + esc(S('empty')) + '</div>';
        comments.forEach(function (c) { h += '<div class="tp-com">' + U.avatar(c[0], { size: 'sm', agent: !!c[1] }) + '<div><div class="h"><b>' + esc(c[0]) + '</b><span>' + esc(S(c[3] || 't7')) + '</span></div><div class="b">' + mention(c[2] && /^c\d$/.test(c[2]) ? S(c[2]) : c[2]) + '</div></div></div>'; });
        return h + '</div></section>';
      }
      function bannerHTML() {
        if (mode === 'fail') return '<div class="notice notice--bad tp-ban" role="alert">' + I('alert-circle') + '<div><b>' + esc(S('blockedBanner')) + '</b><div>' + esc(S('blockedD')) + '</div></div></div>';
        if (mode === 'done') return '<div class="notice notice--ok tp-ban" role="status">' + I('check-circle') + '<div><b>' + esc(S('doneBanner')) + '</b><div>' + esc(S('doneD')) + '</div></div></div>';
        return '';
      }
      function footHTML() {
        if (mode === 'review') return '<button class="btn btn--accent" type="button" data-approve>' + I('check', 14) + esc(S('approveSend')) + '</button><button class="btn btn--outline" type="button" data-change>' + esc(S('requestChg')) + '</button>';
        if (mode === 'run') return '<button class="btn btn--outline" type="button" data-pause aria-pressed="false">' + I('pause', 14) + '<span>' + esc(S('pause')) + '</span></button>';
        if (mode === 'fail') return '<button class="btn btn--primary" type="button" data-retry>' + I('refresh', 14) + esc(S('retry')) + '</button>';
        return '<button class="btn btn--outline" type="button" data-reopen>' + I('undo', 14) + esc(S('undo')) + '</button>';
      }
      function view() {
        var scroll = $('.tp-scroll', content), top = scroll ? scroll.scrollTop : 0, aeId = document.activeElement && document.activeElement.id;
        var segs = [['review', 'sReview'], ['run', 'sRun'], ['fail', 'sFail'], ['done', 'sDone']], tabs = [['over', 'tOver'], ['runs', 'tRuns', 2], ['act', 'tAct', 7], ['com', 'tCom', comments.length]];
        var ttl = title || S('taskTitle');
        var bgEn = ['Confirm Atlas pricing page terms', 'Approval: send renewal contract to 3 customers', 'Update renewal notes in the help center', 'Reply to channel partner email', 'Organise 12 competitor documents', 'Renewal rule: alert when below 90%'];
        var h = '<div class="tp"><div class="tp-stage"><div class="tp-bg" aria-hidden="true"><h2 class="t-page">' + esc(S('bgTitle')) + '</h2><div class="rows">' + ['确认 Atlas 定价页条款', '审批：向 3 位客户发送续约合同', '更新帮助中心里的续约说明', '回复渠道合作邮件', '整理 12 份竞品资料并给出结论', '续约规则：低于 90% 时触发提醒'].map(function (t, i) { return '<div class="row' + (i === 1 ? ' is-sel' : '') + '">' + stIc(i === 1 ? st() : i === 0 ? 'blocked' : 'todo') + '<span class="row__title" style="font-weight:400">' + esc(SC.L(t, bgEn[i])) + '</span></div>'; }).join('') + '</div></div><div class="tp-scrim"></div>';
        h += '<aside class="tp-panel" aria-label="' + esc(S('title')) + '"><div class="tp-demo"><span class="t-meta" style="white-space:nowrap">' + esc(S('demo')) + '</span><div class="seg" id="tp-seg">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div>';
        h += '<div class="tp-scroll"><div class="tp-head"><div class="tp-top"><span class="num">CS-128</span><span>·</span><span class="grow" style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(S('crumb')) + '</span><button class="iconbtn" type="button" data-act="open" title="' + esc(S('open')) + '" aria-label="' + esc(S('open')) + '">' + I('external-link', 14) + '</button><button class="iconbtn" type="button" data-act="close" aria-label="' + esc(S('close')) + '">' + I('x', 14) + '</button></div>';
        h += editing ? '<input class="input" id="tp-title-in" style="font-size:16px;font-weight:600;height:40px" value="' + esc(ttl) + '" aria-label="' + esc(S('rename')) + '">' : '<button class="tp-title" type="button" data-edit title="' + esc(S('rename')) + '">' + esc(ttl) + '</button>';
        h += '<dl class="kv tp-props"><dt>' + esc(S('status')) + '</dt><dd><div class="tp-st"><button class="btn btn--outline btn--sm" id="tp-st" type="button" aria-haspopup="menu" aria-expanded="' + menu + '" data-st>' + stIc(st()) + esc(S(ST[st()])) + I('chevron-down', 12) + '</button>' + (menu ? menuHTML() : '') + '</div></dd><dt>' + esc(S('assignee')) + '</dt><dd>' + U.avatar(SC.L('阿澜', 'Alan'), { size: 'sm', agent: true, presence: mode === 'run' ? 'running' : 'online' }) + esc(SC.L('阿澜', 'Alan')) + '<span class="tag tag--info">' + esc(SC.L('智能体', 'Agent')) + '</span></dd><dt>' + esc(S('due')) + '</dt><dd>' + I('calendar', 14) + '<span class="num">' + esc(S('today')) + '</span></dd><dt>' + esc(S('prio')) + '</dt><dd>' + pri(3) + esc(S('hi')) + '</dd></dl></div>';
        h += bannerHTML() + '<div class="tp-tabs"><div class="tabs" role="tablist">' + tabs.map(function (x) { return '<button class="tp-tab" role="tab" type="button" data-tab="' + x[0] + '" aria-selected="' + (tab === x[0]) + '" tabindex="' + (tab === x[0] ? 0 : -1) + '">' + esc(S(x[1])) + (x[2] != null ? '<span class="num">' + x[2] + '</span>' : '') + '</button>'; }).join('') + '</div></div>';
        h += '<div class="tp-body" role="tabpanel">' + (tab === 'over' ? overHTML() : tab === 'runs' ? runsHTML() : tab === 'act' ? actHTML() : comHTML()) + '</div></div>';
        h += tab === 'com' ? '<div class="tp-compose"><textarea class="textarea" id="tp-ta" placeholder="' + esc(S('comPh')) + '" aria-label="' + esc(S('com')) + '"></textarea><div class="f"><span class="t-meta">' + esc(S('comHint')) + '</span><span class="grow"></span><button class="btn btn--primary btn--sm" type="button" data-post>' + I('send', 13) + esc(S('post')) + '</button></div></div>' : '<div class="tp-foot">' + footHTML() + '</div>';
        h += '</aside></div></div>';
        content.innerHTML = h;
        var ns = $('.tp-scroll', content); if (ns) ns.scrollTop = top;
        if (editing) { var inp = $('#tp-title-in', content); inp.focus(); inp.select(); } else if (aeId) { var f = $('#' + aeId, content); if (f) f.focus(); }
      }
      content = SC.mountShell(el, { active: 'projects', title: S('crumb') + ' / CS-128', actions: '' });
      view();

      function setMode(m, toastObj) { var prev = mode; mode = m; menu = false; view(); if (toastObj) { toastObj.action = { label: S('undo'), onClick: function () { mode = prev; view(); } }; SC.toast(toastObj); } }
      function commitTitle() { var i = $('#tp-title-in', content); if (i) { title = i.value.trim() || null; editing = false; view(); var b = $('[data-edit]', content); if (b) b.focus(); } }
      el.addEventListener('click', function (e) {
        var b = e.target.closest('button,input[data-ac]'); if (!b || !el.contains(b)) { if (menu && !e.target.closest('.tp-st')) { menu = false; view(); } return; }
        if (b.dataset.m) { mode = b.dataset.m; userChecks = {}; menu = false; view(); return; }
        if (b.dataset.tab) { tab = b.dataset.tab; menu = false; view(); var t = $('.tp-tab[aria-selected="true"]', content); if (t) t.focus(); return; }
        if (b.hasAttribute('data-st')) { menu = !menu; view(); if (menu) { var f = $('.tp-menu [role=menuitem]', content); if (f) f.focus(); } else $('#tp-st', content).focus(); return; }
        if (b.dataset.mv) {
          if (b.getAttribute('aria-disabled') === 'true') { SC.toast({ title: S('needMore'), desc: $('small', b) ? $('small', b).textContent : '', tone: 'warning' }); return; }
          var k = b.dataset.mv, m = { todo: 'review', doing: 'run', review: 'review', done: 'done', blocked: 'fail' }[k]; menu = false; var prev = mode; mode = m; view(); $('#tp-st', content).focus();
          SC.toast({ title: S('moved', { s: S(ST[k]) }), tone: 'info', action: { label: S('undo'), onClick: function () { mode = prev; view(); } } }); return;
        }
        if (b.hasAttribute('data-edit')) { editing = true; view(); return; }
        if (b.dataset.act === 'close') { SC.go('projects'); return; }
        if (b.dataset.act === 'open') { SC.toast({ title: S('open'), tone: 'info' }); return; }
        if (b.dataset.run) { var n = +b.dataset.run; expanded[n] = !expanded[n]; view(); var rb = $('[data-run="' + n + '"]', content); if (rb) rb.focus(); return; }
        if (b.dataset.ev != null) { var i = +b.dataset.ev; SC.toast({ title: S('evOpen', { x: S('e' + (i + 1)) }), tone: 'info' }); return; }
        if (b.hasAttribute('data-regen')) { var sm = $('.tp-sum', content); sm.style.opacity = .4; setTimeout(function () { view(); SC.toast({ title: S('regen'), desc: S('gen'), tone: 'success' }); }, 500); return; }
        if (b.hasAttribute('data-approve')) { setMode('done', { title: S('approvedT'), desc: S('approvedD'), tone: 'success' }); extra = []; return; }
        if (b.hasAttribute('data-change')) { SC.toast({ title: S('changed'), tone: 'info' }); extra.push(['a4', 't7', 'message', '']); return; }
        if (b.hasAttribute('data-retry')) { setMode('run', { title: S('retried'), tone: 'accent' }); return; }
        if (b.hasAttribute('data-reopen')) { mode = 'review'; view(); return; }
        if (b.hasAttribute('data-pause')) { var on = b.getAttribute('aria-pressed') !== 'true'; b.setAttribute('aria-pressed', on); $('span', b).textContent = S(on ? 'resume' : 'pause'); SC.toast({ title: S(on ? 'paused' : 'resumed'), tone: 'info' }); return; }
        if (b.hasAttribute('data-post')) { var ta = $('#tp-ta', content); if (ta.value.trim()) { comments.push([SC.L('林知夏', 'Lin Zhixia'), 0, ta.value.trim(), 't7']); view(); var sc = $('.tp-scroll', content); sc.scrollTop = sc.scrollHeight; $('#tp-ta', content).focus(); SC.toast({ title: S('posted'), tone: 'success' }); } else ta.focus(); return; }
      });
      el.addEventListener('keydown', function (e) {
        var tg = e.target;
        if (tg.id === 'tp-title-in') { if (e.key === 'Enter') commitTitle(); if (e.key === 'Escape') { editing = false; view(); } return; }
        if (e.key === 'Escape' && menu) { menu = false; e.stopPropagation(); view(); $('#tp-st', content).focus(); return; }
        if (menu && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); var it = $$('.tp-menu [role=menuitem]', content), i = it.indexOf(document.activeElement); it[(i + (e.key === 'ArrowDown' ? 1 : it.length - 1)) % it.length].focus(); }
        if (tg.id === 'tp-ta' && e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); $('[data-post]', content).click(); }
        if (tg.classList.contains('tp-tab') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { var tabs = $$('.tp-tab', content), j = tabs.indexOf(tg); tabs[(j + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].click(); }
      });
      el.addEventListener('focusout', function (e) { if (e.target.id === 'tp-title-in') setTimeout(function () { if (editing && !(document.activeElement && document.activeElement.id === 'tp-title-in')) commitTitle(); }, 0); });
      el.addEventListener('change', function (e) {
        var c = e.target; if (c.dataset && c.dataset.ac != null) { userChecks[+c.dataset.ac] = c.checked; view(); var nb = $('[data-ac="' + c.dataset.ac + '"]', content); if (nb) nb.focus(); }
      });
    }
  });
})();
