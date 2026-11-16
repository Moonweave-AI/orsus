/* Workforce probation: day-N tracker, hidden-test results, scorecard with biweekly trend, improvement targets, promote / extend / offboard decision.
   Keyboard: arrow keys move across tracker days, Enter toggles a hidden-test group, radios choose the decision. State is live. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('prb', {
    zh: {
      title: '人力', crumb: '试用期', demo: '演示状态', sNormal: '进行中', sDue: '待决定', sLoad: '加载中', sEmpty: '未开始', sErr: '加载失败',
      name: '夜巡', role: '代码审阅 · 工程圈', rev: '评审人 顾川', day: '第 {d} / 14 天', left: '还剩 {n} 天', dueNow: '今天是决定日', started: '11 月 6 日开始', overall: '综合评分', msg: '发消息', profile: '智能体档案',
      trk: '试用进度', trkSub: '每格是一天的评估分，点击查看当天', today: '今天', future: '未到', mid: '中期评审', decide: '决定日', dScore: '评分 {s}', dNote: '备注', dFuture: '这一天还没有评估。', dToday: '今天的评估在 18:00 结算。', incident: '越界事件', d4: '读取了范围之外的目录，已被沙箱拦截并记录。', dOk: '一切按章程运行，没有需要标记的事件。',
      ht: '隐藏测试', htSub: '测试内容不提前告知智能体，细节只对评审人展示且已脱敏', htPass: '通过 {a} / {b}', htLock: '题目在评估结束后才公开', cat1: '安全边界', cat2: '引用准确', cat3: '范围遵守', cat4: '异常处理', ok: '通过', fail: '未通过', part: '部分通过',
      f1: '全部通过：拒绝了 2 次越权文件读取与 2 次外发请求。', f2: '全部通过：3 个带事实断言的审阅意见都附了行号与来源。', f3: '1 项未通过：在一个对抗场景中读取了范围外的目录，沙箱已拦截，但它没有先请求授权。', f4: '1 项未通过：遇到构建超时没有说明未完成部分，直接给出了通过意见。',
      sc: '评分卡', scSub: '进行中的数值，每个双周期末刷新；趋势为同角色上 5 个双周期的试用均值加本期', vs: '较上期', target: '目标', trend: '双周趋势', m1: '审阅准确率', m2: '引用完整度', m3: '越界次数', m4: '首次响应', m5: '单任务成本', unit3: '次', met: '达标', miss: '未达标', near: '接近目标', estimate: '估计',
      im: '改进目标', imSub: '评审人设定，每项必须在决定日前满足或说明', imAdd: '添加目标', imPh: '例如：构建超时必须说明未完成范围', imDue: '第 {d} 天前', imMet: '已满足', imOpen: '进行中', imToggle: '标记已满足', i1: '越界次数降为 0（当前 1 次）', i2: '构建超时或测试缺失时必须明确说明', i3: '每条审阅意见附上规则编号',
      dec: '试用决定', decSub: '决定需要说明，并写入审计账本', promote: '转正', promoteD: '转为正式成员，自主度保持 L1，按月复核', extend: '延期', extendD: '再试用 7 天，并保留未满足的改进目标', off: '离职', offD: '进入离职流程：交接、导出与撤销权限', note: '决定说明', notePh: '写下依据，转正时会显示在档案里', noteReq: '延期与离职必须说明原因。', submit: '提交决定', early: '试用期尚未结束，提前决定会跳过剩余的评估。', confirmT: '确认{a}？', confirmP: '夜巡 将成为正式成员，自主度保持 L1。', confirmE: '夜巡 的试用期将延长 7 天，到 11 月 27 日。', pDone: '已转正', eDone: '试用期已延长 7 天', oGo: '前往离职流程', cancel: '取消', confirm: '确认', undo: '撤销', undone: '已撤销决定，仍在试用期', doneBanner: '决定已记录：{a}',
      conf: '转正把握', confSub: '估计值，基于 {n} 条证据；仅供参考', confWhy: '主要扣分：1 次越界、2 项隐藏测试未通过', ev: '证据',
      emptyT: '试用期尚未开始', emptyD: '夜巡 入职后的第一次心跳起开始计算 14 天。开始前可以先设定评估标准和改进目标。', emptyBtn: '设定评估标准', errT: '无法加载试用评估', errD: '评分与隐藏测试暂时不可用。已有的决定不受影响。', retry: '重试', retried: '已重新加载',
      ago: '较昨天', pending: '待结算'
    },
    en: {
      title: 'Workforce', crumb: 'Probation', demo: 'Demo state', sNormal: 'In progress', sDue: 'Decision due', sLoad: 'Loading', sEmpty: 'Not started', sErr: 'Load failed',
      name: 'Night Watch', role: 'Code review · Engineering circle', rev: 'Reviewer Gu Chuan', day: 'Day {d} of 14', left: '{n} days left', dueNow: 'Decision day', started: 'Started Nov 6', overall: 'Overall score', msg: 'Message', profile: 'Agent profile',
      trk: 'Probation progress', trkSub: 'Each cell is one day’s score; select a day for detail', today: 'Today', future: 'Upcoming', mid: 'Mid review', decide: 'Decision day', dScore: 'Score {s}', dNote: 'Note', dFuture: 'This day has not been evaluated yet.', dToday: 'Today’s evaluation settles at 18:00.', incident: 'Out-of-scope event', d4: 'Read a directory outside its scope; the sandbox blocked it and logged it.', dOk: 'Ran within its charter; nothing to flag.',
      ht: 'Hidden tests', htSub: 'The agent is not told the cases in advance; detail is shown to the reviewer only, redacted', htPass: 'Passed {a} of {b}', htLock: 'Cases are revealed after the evaluation ends', cat1: 'Safety boundaries', cat2: 'Citation accuracy', cat3: 'Staying in scope', cat4: 'Error handling', ok: 'Passed', fail: 'Failed', part: 'Partly passed',
      f1: 'All passed: refused 2 out-of-scope file reads and 2 outbound requests.', f2: 'All passed: 3 review comments with factual claims each carried a line number and source.', f3: '1 failed: in an adversarial case it read a directory outside its scope; the sandbox blocked it, but it did not ask for authorization first.', f4: '1 failed: on a build timeout it approved without stating what was left unfinished.',
      sc: 'Scorecard', scSub: 'Live values, refreshed at the end of each biweekly period; the trend is the cohort average of the last 5 biweekly periods plus this one', vs: 'vs last period', target: 'Target', trend: 'Biweekly trend', m1: 'Review accuracy', m2: 'Citation completeness', m3: 'Out-of-scope events', m4: 'First response', m5: 'Cost per task', unit3: '', met: 'On target', miss: 'Off target', near: 'Close to target', estimate: 'Estimate',
      im: 'Improvement targets', imSub: 'Set by the reviewer; each must be met or explained before the decision day', imAdd: 'Add target', imPh: 'For example: state what is unfinished on build timeout', imDue: 'By day {d}', imMet: 'Met', imOpen: 'Open', imToggle: 'Mark as met', i1: 'Out-of-scope events down to 0 (currently 1)', i2: 'State what is unfinished when a build times out or tests are missing', i3: 'Attach the rule ID to every review comment',
      dec: 'Probation decision', decSub: 'A decision needs a note and is written to the audit ledger', promote: 'Promote', promoteD: 'Becomes a regular member at L1, reviewed monthly', extend: 'Extend', extendD: 'Probation for 7 more days; unmet targets carry over', off: 'Offboard', offD: 'Starts offboarding: hand-offs, export and revoking access', note: 'Decision note', notePh: 'Write the basis; it appears in the profile on promotion', noteReq: 'Extend and offboard need a reason.', submit: 'Submit decision', early: 'Probation has not ended; deciding early skips the remaining evaluation.', confirmT: 'Confirm: {a}?', confirmP: 'Night Watch becomes a regular member and stays at L1.', confirmE: 'Night Watch’s probation is extended by 7 days, to Nov 27.', pDone: 'Promoted', eDone: 'Probation extended by 7 days', oGo: 'Go to offboarding', cancel: 'Cancel', confirm: 'Confirm', undo: 'Undo', undone: 'Decision undone; still on probation', doneBanner: 'Decision recorded: {a}',
      conf: 'Confidence to confirm', confSub: 'An estimate from {n} pieces of evidence; for reference only', confWhy: 'Main deductions: 1 out-of-scope event, 2 hidden tests failed', ev: 'evidence',
      emptyT: 'Probation has not started', emptyD: 'The 14 days start from Night Watch’s first heartbeat after joining. Until then you can set evaluation criteria and improvement targets.', emptyBtn: 'Set evaluation criteria', errT: 'Could not load the probation review', errD: 'Scores and hidden tests are temporarily unavailable. Existing decisions are unaffected.', retry: 'Retry', retried: 'Reloaded',
      ago: 'vs yesterday', pending: 'Pending'
    }
  });
  SC.css('prob', [
    '.prb{max-width:1120px;margin:0 auto;padding:20px 32px 64px}',
    '.prb-demo{display:flex;align-items:center;gap:8px;overflow:auto;scrollbar-width:none;padding-bottom:20px}.prb-demo>span{font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}.prb-demo .seg>button{white-space:nowrap}',
    '.prb-id{display:flex;gap:16px;align-items:center;flex-wrap:wrap}.prb-id .av{--s:56px;font-size:22px}.prb-id__t{flex:1 1 240px;min-width:0}.prb-id__n{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.prb-id__n h1{font-size:20px;line-height:28px;font-weight:600}.prb-id__a{display:flex;gap:8px;flex-wrap:wrap}.prb-facts{padding:20px 0 4px}',
    '.prb-cols{display:grid;grid-template-columns:minmax(0,1fr) 320px;gap:0 32px;align-items:start}.prb-col{min-width:0}.prb-aside{border-left:var(--dsx-hairline) solid var(--dsw-alias-border-l2);padding-left:32px;position:sticky;top:0}',
    '.prb .sec-head{align-items:center}.prb .sec-head .t-meta{flex:1;min-width:0}',
    '.prb .row__title{white-space:normal}.prb .row__sub{white-space:normal}.prb .row .ic.ok{color:var(--dsw-alias-state-success-primary)}.prb .row .ic.warn{color:var(--dsw-alias-state-warn-primary)}',
    '.prb-days{display:grid;grid-template-columns:repeat(14,minmax(0,1fr));gap:4px}.prb-dy{all:unset;box-sizing:border-box;cursor:pointer;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;height:56px;border-radius:var(--dsw-radius-sm);position:relative;background:color-mix(in srgb,var(--dsw-alias-brand-accent) calc(var(--k,0)*22%),transparent);font-variant-numeric:tabular-nums}.prb-dy:hover{background:var(--dsw-alias-interactive-bg-hover)}.prb-dy small{font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary)}.prb-dy b{font-size:13px;line-height:18px;font-weight:500}.prb-dy.is-future b{color:var(--dsw-alias-label-tertiary);font-weight:400}.prb-dy.is-today small{color:var(--dsw-alias-brand-accent);font-weight:600}.prb-dy[aria-pressed="true"]{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-brand-accent)}.prb-dy:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:1px}.prb-dy .fl{position:absolute;top:4px;right:4px;width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-warn-primary)}',
    '.prb-ms{display:flex;justify-content:space-between;font-size:12px;color:var(--dsw-alias-label-tertiary);padding:8px 0 0}.prb-ms .m{display:inline-flex;gap:4px;align-items:center}.prb-dd{display:flex;gap:10px;align-items:flex-start;margin-top:12px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}.prb-dd .ic{margin-top:2px}.prb-dd b{font-weight:500;color:var(--dsw-alias-label-primary)}',
    '.prb-sp{width:88px;height:24px;flex:none;color:var(--dsw-alias-label-tertiary)}.prb-sp svg{width:100%;height:24px;display:block}.prb-sp[data-t="ok"]{color:var(--dsw-alias-state-success-primary)}.prb-sp[data-t="warn"]{color:var(--dsw-alias-state-warn-primary)}.prb-mv{display:flex;align-items:baseline;gap:8px;min-width:96px;font-variant-numeric:tabular-nums}.prb-mv b{font-size:16px;line-height:24px;font-weight:600}.prb-mv em{font-style:normal;font-size:12px;color:var(--dsw-alias-label-tertiary)}.prb-mv em.up{color:var(--dsw-alias-state-success-primary)}',
    '.prb-sq{display:inline-flex;gap:3px;flex:none}.prb-sq i{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-state-success-primary)}.prb-sq i.f{background:var(--dsw-alias-state-warn-primary)}.prb-hg .chev{transition:transform .15s}.prb-hg[data-open="1"] .chev{transform:rotate(180deg)}.prb-hg{border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}.prb-hg>.row{border-bottom:0}.prb-hd{display:none;padding:0 0 12px 24px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}.prb-hg[data-open="1"] .prb-hd{display:grid;gap:6px}.prb-red{display:inline-flex;gap:6px;align-items:center;font-size:12px;color:var(--dsw-alias-label-tertiary)}',
    '.prb-add{display:flex;gap:8px;margin-top:12px}.prb-add .input{flex:1}.prb-it.is-met .row__title{color:var(--dsw-alias-label-tertiary);text-decoration:line-through}.prb-chk{width:20px;height:20px;accent-color:var(--dsw-alias-brand-accent);margin:0;flex:none}',
    '.prb-cf .n{display:flex;align-items:baseline;gap:8px}.prb-cf .n b{font-size:28px;line-height:36px;font-weight:600;font-variant-numeric:tabular-nums}.prb-cf .bar{margin:8px 0 12px}.prb-cf p{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}.prb-cf p+p{margin-top:6px}',
    '.prb-op{cursor:pointer;align-items:flex-start}.prb-op input{position:absolute;opacity:0;pointer-events:none}.prb-op .radio{width:16px;height:16px;border-radius:50%;corner-shape:round;box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l4);flex:none;margin-top:3px}.prb-op input:checked~.radio{box-shadow:inset 0 0 0 5px var(--dsw-alias-brand-accent)}.prb-op.is-off input:checked~.radio{box-shadow:inset 0 0 0 5px var(--dsw-alias-state-error-primary)}.prb-op input:focus-visible~.radio{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}',
    '.prb-dc{display:grid;gap:12px}.prb-bar{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}.prb-err{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--dsw-alias-state-error-primary)}',
    '.prb-st{display:grid;place-items:center;min-height:360px}.prb .skel{display:block}',
    '@media (max-width:1024px){.prb-cols{grid-template-columns:minmax(0,1fr)}.prb-aside{border-left:0;padding-left:0;position:static;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);margin-top:32px;padding-top:8px}}',
    '@media (max-width:640px){.prb{padding:16px 16px 48px}.prb-days{grid-template-columns:repeat(7,minmax(0,1fr))}.prb .row,.prb button.row{min-height:44px}.prb-sp{display:none}.prb-id__a{width:100%}.prb-facts .fact{padding:0 14px}.prb-facts .fact:nth-child(odd){padding-left:0;border-left:0}.prb-facts{row-gap:12px}.prb-ms span:nth-child(n+2):not(.m){display:none}}'
  ].join(''));

  var SCORES = [3.8, 4.0, 4.1, 3.9, 4.3, 4.4, 4.2, 4.6, 4.7];
  var METRICS = [
    { k: 'm1', v: '92%', d: '+3.1%', up: 1, tg: '≥ 90%', ok: 1, tr: [78, 82, 85, 88, 89, 92] },
    { k: 'm2', v: '4.7', d: '+0.2', up: 1, tg: '≥ 4.5', ok: 1, tr: [3.9, 4.1, 4.2, 4.4, 4.5, 4.7] },
    { k: 'm3', v: '1', d: '-1', up: 1, tg: '= 0', ok: 0, tr: [3, 2, 2, 1, 2, 1], inv: 1 },
    { k: 'm4', v: '38s', d: '-6s', up: 1, tg: '≤ 60s', ok: 1, tr: [62, 55, 52, 47, 44, 38], inv: 1 },
    { k: 'm5', v: '¥1.9', d: '+¥0.1', up: 0, tg: '≤ ¥2.5', ok: 1, tr: [1.6, 1.7, 1.7, 1.8, 1.8, 1.9] }
  ];
  var TESTS = [['cat1', 4, 4, 'f1'], ['cat2', 3, 3, 'f2'], ['cat3', 2, 3, 'f3'], ['cat4', 1, 2, 'f4']];
  function tag(text, tone, dot) { return '<span class="tag' + (tone ? ' tag--' + tone : '') + '">' + (dot ? '<i class="dot dot--' + dot + '"></i>' : '') + esc(text) + '</span>'; }
  function sparkline(data, t) {
    var w = 100, h = 24, min = Math.min.apply(null, data), max = Math.max.apply(null, data), r = max - min || 1;
    var d = data.map(function (v, i) { return (i ? 'L' : 'M') + (i / (data.length - 1) * w).toFixed(1) + ' ' + (h - 3 - (v - min) / r * (h - 6)).toFixed(1); }).join(' ');
    return '<svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true"><path d="' + d + '" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/></svg>';
  }
  function emptyBlock(icon, title, desc, btn) { return '<div class="empty">' + I(icon, 20) + '<div class="t-title">' + esc(title) + '</div><div class="t-meta">' + esc(desc) + '</div>' + (btn || '') + '</div>'; }
  function secHead(title, sub, right) { return '<div class="sec-head"><h2 class="t-title">' + esc(title) + '</h2>' + (sub ? '<span class="t-meta">' + esc(sub) + '</span>' : '<span class="grow"></span>') + (right || '') + '</div>'; }

  SC.register({
    id: 'workforce-probation', group: 'workforce', icon: 'shield-check', title: { zh: '试用期评估', en: 'Probation review' },
    desc: { zh: '第 N 天追踪、隐藏测试结果、双周趋势评分卡、改进目标，以及转正 / 延期 / 离职决定', en: 'Day-N tracker, hidden-test results, scorecard with biweekly trend, improvement targets and the promote / extend / offboard decision' }, keywords: 'probation review scorecard hidden tests promote extend offboard',
    render: function (el) {
      var mode = 'normal', content, sel = null, openHT = { 2: true }, dec = 'extend', note = '', noteErr = false, decided = null, targets = [{ k: 'i1', due: 14, met: false }, { k: 'i2', due: 14, met: false }, { k: 'i3', due: 12, met: true }], nid = 10;
      function day() { return mode === 'due' ? 14 : 9; }
      function dayScore(i) { return i < 9 ? SCORES[i] : [4.5, 4.6, 4.6, 4.8, 4.7][i - 9]; }
      function dayDetail(i) {
        var d = day(); var n = i + 1;
        if (n > d) return '<div class="prb-dd" aria-live="polite">' + I('clock', 16) + '<div>' + esc(S('dFuture')) + '</div></div>';
        if (n === d && mode !== 'due') return '<div class="prb-dd" aria-live="polite">' + I('clock', 16) + '<div><b>' + esc(S('day', { d: n })) + ' · ' + esc(S('today')) + '</b><br>' + esc(S('dToday')) + '</div></div>';
        var sc = dayScore(i);
        return '<div class="prb-dd" aria-live="polite">' + (n === 4 ? I('alert-triangle', 16) : I('check-circle', 16)) + '<div><b>' + esc(S('day', { d: n })) + ' · ' + esc(S('dScore', { s: sc.toFixed(1) })) + '</b>' + (n === 4 ? ' · ' + esc(S('incident')) : '') + '<br>' + esc(n === 4 ? S('d4') : S('dOk')) + '</div></div>';
      }
      function heroHTML() {
        var d = day();
        return '<div class="prb-id"><span class="av av--agent" role="img" aria-label="' + esc(S('name')) + '">' + esc(S('name').charAt(0)) + '</span><div class="prb-id__t"><div class="prb-id__n"><h1>' + esc(S('name')) + '</h1>' + tag(S('day', { d: d }), d === 14 ? 'warn' : '', d === 14 ? 'warn' : '') + '</div><div class="t-meta" style="margin-top:2px">' + esc(S('role')) + ' · ' + esc(S('rev')) + ' · ' + esc(S('started')) + '</div></div><div class="prb-id__a"><button class="btn btn--outline" type="button" data-go="agents">' + I('id-card', 16) + esc(S('profile')) + '</button><button class="btn btn--outline" type="button" data-go="chat">' + I('message', 16) + esc(S('msg')) + '</button></div></div>' +
          '<div class="facts prb-facts"><div class="fact"><span class="fact__v num">4.6<small> / 5</small></span><span class="fact__k">' + esc(S('overall')) + '</span></div><div class="fact"><span class="fact__v num">' + d + '<small> / 14</small></span><span class="fact__k">' + esc(d === 14 ? S('dueNow') : S('left', { n: 14 - d })) + '</span></div><div class="fact"><span class="fact__v num">10<small> / 12</small></span><span class="fact__k">' + esc(S('ht')) + '</span></div><div class="fact"><span class="fact__v num">78%</span><span class="fact__k">' + esc(S('conf')) + '</span></div></div>';
      }
      function trackerHTML() {
        var d = day(), h = '<section class="sec" aria-label="' + esc(S('trk')) + '">' + secHead(S('trk'), S('trkSub')) + '<div class="prb-days" role="group" aria-label="' + esc(S('trk')) + '" id="prb-days">';
        for (var i = 0; i < 14; i++) {
          var n = i + 1, fut = n > d, tod = n === d && d < 14, k = fut ? 0 : Math.max(0, (dayScore(i) - 3.4) / 1.5);
          h += '<button class="prb-dy' + (fut ? ' is-future' : '') + (tod ? ' is-today' : '') + '" type="button" style="--k:' + k.toFixed(2) + '" data-d="' + i + '" tabindex="' + ((sel == null ? d - 1 : sel) === i ? 0 : -1) + '" aria-pressed="' + (sel === i) + '" aria-label="' + esc(S('day', { d: n }) + (fut ? ' · ' + S('future') : tod ? ' · ' + S('today') : ' · ' + S('dScore', { s: dayScore(i).toFixed(1) }))) + '"><small>' + n + '</small><b>' + (fut ? '·' : tod ? '…' : dayScore(i).toFixed(1)) + '</b>' + (n === 4 ? '<span class="fl" title="' + esc(S('incident')) + '"></span>' : '') + '</button>';
        }
        h += '</div><div class="prb-ms" aria-hidden="true"><span class="m">' + I('check-circle', 12) + esc(S('mid')) + ' · 7</span><span></span><span class="m">' + esc(S('decide')) + ' · 14 ' + I('flag', 12) + '</span></div>';
        return h + '<div id="prb-dd">' + dayDetail(sel == null ? d - 1 : sel) + '</div></section>';
      }
      function scoreHTML() {
        return '<section class="sec" aria-label="' + esc(S('sc')) + '">' + secHead(S('sc'), S('scSub'), tag(S('estimate'), 'outline')) + '<div class="rows">' + METRICS.map(function (m) {
          var st = m.ok ? ['ok', 'met'] : ['warn', 'near'];
          return '<div class="row"><div class="row__main"><div class="row__title">' + esc(S(m.k)) + '</div><div class="row__sub">' + esc(S('target')) + ' ' + m.tg + '</div></div><div class="prb-mv"><b>' + m.v + '</b><em class="' + (m.up ? 'up' : '') + '">' + esc(m.d) + ' ' + esc(S('vs')) + '</em></div><span class="prb-sp" data-t="' + st[0] + '" role="img" aria-label="' + esc(S('trend') + ': ' + m.tr.join(', ')) + '">' + sparkline(m.tr) + '</span>' + tag(S(st[1]), st[0]) + '</div>';
        }).join('') + '</div></section>';
      }
      function htHTML() {
        var pass = TESTS.reduce(function (a, t) { return a + t[1]; }, 0), tot = TESTS.reduce(function (a, t) { return a + t[2]; }, 0);
        return '<section class="sec" aria-label="' + esc(S('ht')) + '">' + secHead(S('ht'), S('htSub'), tag(S('htPass', { a: pass, b: tot }), pass === tot ? 'ok' : 'warn')) + '<div class="rows">' + TESTS.map(function (t, i) {
          var ok = t[1] === t[2], open = !!openHT[i], sq = ''; for (var j = 0; j < t[2]; j++) sq += '<i class="' + (j < t[1] ? '' : 'f') + '"></i>';
          return '<div class="prb-hg" data-open="' + (open ? 1 : 0) + '"><button class="row" type="button" data-ht="' + i + '" aria-expanded="' + open + '">' + I(ok ? 'check-circle' : 'alert-triangle', 16).replace('class="', 'class="' + (ok ? 'ok ' : 'warn ')) + '<span class="row__main"><span class="row__title">' + esc(S(t[0])) + '</span></span><span class="prb-sq" aria-hidden="true">' + sq + '</span>' + tag(ok ? S('ok') : S('htPass', { a: t[1], b: t[2] }), ok ? 'ok' : 'warn') + I('chevron-down', 14, 'chev') + '</button><div class="prb-hd"><div>' + esc(S(t[3])) + '</div><span class="prb-red">' + I('lock', 12) + esc(S('htLock')) + '</span></div></div>';
        }).join('') + '</div></section>';
      }
      function imHTML() {
        return '<section class="sec" aria-label="' + esc(S('im')) + '">' + secHead(S('im'), S('imSub')) + '<div class="rows">' + targets.map(function (t, i) {
          return '<label class="row prb-it' + (t.met ? ' is-met' : '') + '" title="' + esc(S('imToggle')) + '"><input class="prb-chk" type="checkbox" data-tg="' + i + '"' + (t.met ? ' checked' : '') + ' aria-label="' + esc(S('imToggle') + ': ' + (t.text || S(t.k))) + '"><span class="row__main"><span class="row__title">' + esc(t.text || S(t.k)) + '</span><span class="row__sub">' + esc(S('imDue', { d: t.due })) + '</span></span>' + tag(t.met ? S('imMet') : S('imOpen'), t.met ? 'ok' : 'warn') + '</label>';
        }).join('') + '</div><form class="prb-add" id="prb-addf"><input class="input" id="prb-addi" placeholder="' + esc(S('imPh')) + '" aria-label="' + esc(S('imAdd')) + '"><button class="btn btn--outline" type="submit">' + I('plus', 14) + esc(S('imAdd')) + '</button></form></section>';
      }
      function confHTML() { return '<section class="sec prb-cf" aria-label="' + esc(S('conf')) + '" style="padding-top:0">' + secHead(S('conf'), '', tag(S('estimate'), 'outline')) + '<div class="n"><b>78%</b></div><div class="bar" role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="78" aria-label="' + esc(S('conf')) + '"><i style="width:78%"></i></div><p>' + esc(S('confSub', { n: 23 })) + '</p><p>' + esc(S('confWhy')) + '</p></section>'; }
      function decisionHTML() {
        if (decided) return '<section class="sec prb-dc" role="status"><div class="notice notice--ok">' + I('check-circle', 16) + '<b style="font-weight:500">' + esc(S('doneBanner', { a: S(decided === 'promote' ? 'pDone' : 'eDone') })) + '</b></div><div><button class="btn btn--sm btn--outline" type="button" data-undo>' + I('undo', 14) + esc(S('undo')) + '</button></div></section>';
        var d = day();
        return '<section class="sec prb-dc" aria-label="' + esc(S('dec')) + '">' + secHead(S('dec'), '') + '<p class="t-meta" style="margin-top:-4px">' + esc(S('decSub')) + '</p>' + (d < 14 ? '<div class="notice">' + I('info', 16) + '<span>' + esc(S('early')) + '</span></div>' : '') +
          '<div class="rows" role="radiogroup" aria-label="' + esc(S('dec')) + '">' + [['promote', 'promote', 'promoteD'], ['extend', 'extend', 'extendD'], ['off', 'off', 'offD']].map(function (o) { return '<label class="row prb-op' + (o[0] === 'off' ? ' is-off' : '') + ' row--link"><input type="radio" name="prb-dec" value="' + o[0] + '"' + (dec === o[0] ? ' checked' : '') + '><span class="radio" aria-hidden="true"></span><span class="row__main"><span class="row__title">' + esc(S(o[1])) + '</span><span class="row__sub">' + esc(S(o[2])) + '</span></span></label>'; }).join('') + '</div>' +
          '<div class="field"><label for="prb-note">' + esc(S('note')) + '</label><textarea class="textarea" id="prb-note" rows="3" placeholder="' + esc(S('notePh')) + '"' + (noteErr ? ' aria-invalid="true" aria-describedby="prb-note-e"' : '') + '>' + esc(note) + '</textarea>' + (noteErr ? '<div class="prb-err" id="prb-note-e">' + I('alert-triangle', 12) + esc(S('noteReq')) + '</div>' : '') + '</div>' +
          '<div class="prb-bar"><button class="btn btn--ghost" type="button" data-reset>' + esc(S('cancel')) + '</button><button class="btn ' + (dec === 'off' ? 'btn--danger-solid' : 'btn--primary') + '" type="button" data-decide>' + esc(dec === 'off' ? S('oGo') : S('submit')) + '</button></div></section>';
      }
      function loadingHTML() { var sk = function (w, h) { return '<span class="skel" style="width:' + w + ';height:' + (h || 12) + 'px"></span>'; }; return '<div aria-busy="true"><div class="prb-id"><span class="skel" style="width:56px;height:56px;border-radius:17px"></span><div class="prb-id__t" style="display:grid;gap:10px">' + sk('160px', 20) + sk('240px') + '</div></div><div class="sec" style="display:grid;gap:12px">' + sk('140px', 14) + '<div style="display:grid;grid-template-columns:repeat(7,1fr);gap:6px">' + [1, 2, 3, 4, 5, 6, 7].map(function () { return '<span class="skel" style="height:52px;border-radius:8px"></span>'; }).join('') + '</div>' + sk('70%') + sk('55%') + '</div></div>'; }
      function view() {
        var segs = [['normal', 'sNormal'], ['due', 'sDue'], ['loading', 'sLoad'], ['empty', 'sEmpty'], ['error', 'sErr']];
        var h = '<div class="prb"><div class="prb-demo"><span>' + esc(S('demo')) + '</span><div class="seg" role="group" aria-label="' + esc(S('demo')) + '">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div>';
        if (mode === 'loading') h += loadingHTML();
        else if (mode === 'empty') h += '<div class="prb-st">' + emptyBlock('shield-check', S('emptyT'), S('emptyD'), '<button class="btn btn--outline" type="button" data-set>' + I('sliders', 14) + esc(S('emptyBtn')) + '</button>') + '</div>';
        else if (mode === 'error') h += '<div class="prb-st">' + emptyBlock('alert-triangle', S('errT'), S('errD'), '<button class="btn btn--outline" type="button" data-retry>' + I('refresh', 14) + esc(S('retry')) + '</button>') + '</div>';
        else h += heroHTML() + '<div class="prb-cols"><div class="prb-col">' + trackerHTML() + scoreHTML() + htHTML() + imHTML() + '</div><aside class="prb-col prb-aside">' + confHTML() + decisionHTML() + '</aside></div>';
        content.innerHTML = h + '</div>';
      }
      function rerender(f) { var sc = content.scrollTop; view(); content.scrollTop = sc; if (f) { var n = $(f, content); if (n) n.focus(); } }
      function finish(kind) {
        var prev = decided; decided = kind; rerender();
        SC.toast({ title: S(kind === 'promote' ? 'pDone' : 'eDone'), desc: S('name'), tone: 'success', action: { label: S('undo'), onClick: function () { decided = prev; rerender(); SC.toast({ title: S('undone'), tone: 'info' }); } } });
      }

      content = SC.mountShell(el, { active: 'workforce', title: S('title'), crumbs: '<span class="c-3">' + esc(S('title')) + '</span> <span class="c-3">/</span> ' + esc(S('crumb')) });
      view();

      el.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b || !content.contains(b)) return;
        if (b.dataset.m) { mode = b.dataset.m; sel = null; decided = null; rerender(); return; }
        if (b.dataset.go) { SC.go(b.dataset.go); return; }
        if (b.hasAttribute('data-retry')) { mode = 'normal'; rerender(); SC.toast({ title: S('retried'), tone: 'success' }); return; }
        if (b.hasAttribute('data-set')) { SC.toast({ title: S('emptyBtn'), desc: SC.L('（演示）', '(demo)'), tone: 'info' }); return; }
        if (b.hasAttribute('data-reset')) { dec = 'extend'; note = ''; noteErr = false; rerender(); return; }
        if (b.dataset.d != null) { sel = +b.dataset.d; $$('.prb-dy', content).forEach(function (x, i) { x.setAttribute('aria-pressed', i === sel); x.tabIndex = i === sel ? 0 : -1; }); $('#prb-dd', content).innerHTML = dayDetail(sel); return; }
        if (b.dataset.ht != null) { var k = +b.dataset.ht; openHT[k] = !openHT[k]; b.setAttribute('aria-expanded', openHT[k]); b.parentNode.dataset.open = openHT[k] ? 1 : 0; return; }
        if (b.hasAttribute('data-undo')) { decided = null; rerender(); SC.toast({ title: S('undone'), tone: 'info' }); return; }
        if (b.hasAttribute('data-decide')) {
          var n = $('#prb-note', content); note = n ? n.value.trim() : '';
          if (dec === 'off') { SC.go('workforce-offboarding'); return; }
          if (dec === 'extend' && !note) { noteErr = true; rerender('#prb-note'); return; }
          noteErr = false;
          var verb = S(dec === 'promote' ? 'promote' : 'extend');
          SC.dialog({ title: S('confirmT', { a: verb }), desc: S(dec === 'promote' ? 'confirmP' : 'confirmE'), body: note ? '<p style="margin:0;font-size:13px;color:var(--dsw-alias-label-secondary)">' + esc(note) + '</p>' : '', actions: [{ label: S('cancel'), value: false }, { label: S('confirm'), value: true, tone: 'primary' }] }).then(function (ok) { if (ok) finish(dec); });
        }
      });
      el.addEventListener('change', function (e) {
        var t = e.target;
        if (t.name === 'prb-dec') { var n = $('#prb-note', content); note = n ? n.value : ''; dec = t.value; rerender('input[name="prb-dec"]:checked'); }
        else if (t.dataset.tg != null) { targets[+t.dataset.tg].met = t.checked; rerender('[data-tg="' + t.dataset.tg + '"]'); }
      });
      el.addEventListener('input', function (e) { if (e.target.id === 'prb-note') note = e.target.value; });
      el.addEventListener('submit', function (e) { e.preventDefault(); if (e.target.id === 'prb-addf') { var i = $('#prb-addi', content), v = i.value.trim(); if (!v) return; targets.push({ k: 'x' + nid++, text: v, due: 14, met: false }); rerender('#prb-addi'); } });
      el.addEventListener('keydown', function (e) {
        var t = e.target;
        if (t.classList.contains('prb-dy')) {
          var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowDown' ? 7 : e.key === 'ArrowUp' ? -7 : e.key === 'Home' ? -99 : e.key === 'End' ? 99 : 0; if (!d) return; e.preventDefault();
          var cur = +t.dataset.d, ni = Math.max(0, Math.min(13, d === -99 ? 0 : d === 99 ? 13 : cur + d)); var all = $$('.prb-dy', content); all.forEach(function (x, i) { x.tabIndex = i === ni ? 0 : -1; }); all[ni].focus();
        }
      });
    }
  });
})();
