/* Goals: objectives and key results with progress, confidence, owner agents and a check-in flow.
   Demo states: normal, first run, check-in due. Keyboard: objective headers are buttons (Enter/Space expands); the check-in dialog traps focus and Esc cancels. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('gl', {
    zh: {
      title: '目标', cycle: '2026 年第四季度', demo: '演示状态', sNormal: '正常', sFirst: '首次使用', sDue: '签到到期',
      fAll: '全部', fMine: '我负责的', fAgent: '智能体负责', fRisk: '需要关注', newGoal: '新建目标', checkin: '更新进度',
      overall: '本季度整体进度', onT: '正轨', riskT: '有风险', offT: '落后', conf: '信心', kr: '关键结果', krs: '{n} 个关键结果', expandAll: '展开全部', collapseAll: '收起全部',
      dueT: '本周签到将在周五 17:00 截止', dueD: '3 个目标需要更新信心。智能体负责的关键结果已由阿澜自动草拟，等你确认。', dueBtn: '开始签到', weekly: '每周五签到',
      hist: '最近签到', today: '刚刚', wk: '上周五', wk2: '两周前', byAgent: '由 {a} 草拟', delta: '较上周 {d}', linked: '关联项目',
      ciTitle: '更新进度：{o}', ciDesc: '为每个关键结果填写最新数值与信心。数据来自仪表盘，可以手动覆盖。', ciNote: '这周发生了什么？', ciNotePh: '一两句话：进展、风险、需要谁帮忙', ciDraft: '让 {a} 先草拟摘要', save: '保存签到', cancel: '取消',
      saved: '已保存签到', savedD: '“{o}” 进度更新为 {p}%', undo: '撤销', current: '当前值', target: '目标 {t}{u}',
      emptyT: '还没有目标', emptyD: '目标把项目和智能体的工作连起来。从一个目标和两三个可衡量的关键结果开始。', emptyBtn: '创建第一个目标', tpl: '或从模板开始', tpl1: '提升客户续约率', tpl2: '按期发布新产品', tpl3: '建立团队运行节奏',
      o1: '把续约率提升到 92%', o2: 'Atlas 按期发布', o3: '建立竞品情报机制', o4: '让智能体团队稳定运行',
      k11: '续约率', k12: '逾期未续约客户的跟进覆盖率', k13: '续约合同自动发送比例', k21: '法务条款确认', k22: '发布演练通过项', k23: '定价页上线检查项', k31: '每周竞品简报准时发出', k32: '竞品动态被引用到决策的次数', k41: '智能体任务成功率', k42: '预算偏差', k43: '审批平均响应时间',
      lowBetter: '越低越好', p1: '客户成功自动化', p2: 'Atlas 发布', p3: '竞品情报周报', p4: '代码审阅流水线', empty: '没有符合条件的目标'
    },
    en: {
      title: 'Goals', cycle: 'Q4 2026', demo: 'Demo state', sNormal: 'Normal', sFirst: 'First run', sDue: 'Check-in due',
      fAll: 'All', fMine: 'Mine', fAgent: 'Agent-owned', fRisk: 'Needs attention', newGoal: 'New goal', checkin: 'Update progress',
      overall: 'Overall progress this quarter', onT: 'On track', riskT: 'At risk', offT: 'Off track', conf: 'Confidence', kr: 'Key results', krs: '{n} key results', expandAll: 'Expand all', collapseAll: 'Collapse all',
      dueT: 'This week’s check-in closes Friday 17:00', dueD: '3 goals need a confidence update. Alan drafted the agent-owned key results; confirm them.', dueBtn: 'Start check-in', weekly: 'Weekly on Fridays',
      hist: 'Recent check-ins', today: 'Just now', wk: 'Last Friday', wk2: 'Two weeks ago', byAgent: 'Drafted by {a}', delta: '{d} vs last week', linked: 'Linked projects',
      ciTitle: 'Update progress: {o}', ciDesc: 'Enter the latest value and confidence for each key result. Values come from the dashboard and can be overridden.', ciNote: 'What happened this week?', ciNotePh: 'A sentence or two: progress, risks, who can help', ciDraft: 'Let {a} draft the summary first', save: 'Save check-in', cancel: 'Cancel',
      saved: 'Check-in saved', savedD: '“{o}” progress is now {p}%', undo: 'Undo', current: 'Current value', target: 'Target {t}{u}',
      emptyT: 'No goals yet', emptyD: 'Goals connect the work of projects and agents. Start with one goal and two or three measurable key results.', emptyBtn: 'Create your first goal', tpl: 'Or start from a template', tpl1: 'Raise customer renewal rate', tpl2: 'Ship a product on time', tpl3: 'Build the team’s operating rhythm',
      o1: 'Raise the renewal rate to 92%', o2: 'Ship Atlas on time', o3: 'Build a competitor intelligence habit', o4: 'Keep the agent team running steadily',
      k11: 'Renewal rate', k12: 'Follow-up coverage of overdue renewals', k13: 'Renewal contracts sent automatically', k21: 'Legal confirms terms', k22: 'Launch rehearsal checks passed', k23: 'Pricing page launch checks', k31: 'Weekly competitor brief sent on time', k32: 'Competitor updates cited in decisions', k41: 'Agent task success rate', k42: 'Budget variance', k43: 'Average approval response time',
      lowBetter: 'Lower is better', p1: 'Customer success automation', p2: 'Atlas launch', p3: 'Competitor weekly', p4: 'Code review pipeline', empty: 'No goals match'
    }
  });

  var CONF = { on: ['onT', 'success'], risk: ['riskT', 'warning'], off: ['offT', 'danger'] };
  var EN = { 林知夏: 'Lin Zhixia', 阿澜: 'Alan', 小析: 'Xiaoxi', 夜巡: 'Night Watch', 陈屿: 'Chen Yu' };
  function nm(n) { return SC.L(n, EN[n] || n); }
  function mk() {
    return [
      { id: 'o1', t: 'o1', own: ['林知夏', 0], open: true, h: 280, krs: [
        { id: 'k11', t: 'k11', b: 85, c: 90.1, g: 92, u: '%', cf: 'on', d: 2.4, own: ['阿澜', 1], pr: ['p1'], tr: [85, 86, 87, 88, 88.5, 89.2, 90.1] },
        { id: 'k12', t: 'k12', b: 40, c: 82, g: 95, u: '%', cf: 'on', d: 6, own: ['阿澜', 1], pr: ['p1'], tr: [40, 52, 60, 66, 71, 77, 82] },
        { id: 'k13', t: 'k13', b: 30, c: 52, g: 80, u: '%', cf: 'risk', d: 3, own: ['林知夏', 0], pr: ['p1'], tr: [30, 33, 38, 41, 45, 49, 52] }] },
      { id: 'o2', t: 'o2', own: ['林知夏', 0], open: true, h: 345, krs: [
        { id: 'k21', t: 'k21', b: 0, c: 0, g: 1, u: '', cf: 'off', d: 0, own: ['陈屿', 0], pr: ['p2'], tr: [0, 0, 0, 0, 0, 0, 0] },
        { id: 'k22', t: 'k22', b: 0, c: 5, g: 8, u: '', cf: 'risk', d: 2, own: ['夜巡', 1], pr: ['p2'], tr: [0, 1, 1, 2, 3, 3, 5] },
        { id: 'k23', t: 'k23', b: 0, c: 9, g: 12, u: '', cf: 'on', d: 3, own: ['小析', 1], pr: ['p2'], tr: [1, 2, 4, 5, 6, 8, 9] }] },
      { id: 'o3', t: 'o3', own: ['小析', 1], open: false, h: 310, krs: [
        { id: 'k31', t: 'k31', b: 0, c: 6, g: 6, u: '', cf: 'on', d: 1, own: ['小析', 1], pr: ['p3'], tr: [1, 2, 3, 4, 5, 5, 6] },
        { id: 'k32', t: 'k32', b: 0, c: 7, g: 10, u: '', cf: 'on', d: 2, own: ['林知夏', 0], pr: ['p3'], tr: [0, 1, 2, 4, 5, 6, 7] }] },
      { id: 'o4', t: 'o4', own: ['林知夏', 0], open: false, h: 240, krs: [
        { id: 'k41', t: 'k41', b: 78, c: 86, g: 90, u: '%', cf: 'on', d: 1.2, own: ['夜巡', 1], pr: ['p4'], tr: [78, 79, 81, 82, 84, 85, 86] },
        { id: 'k42', t: 'k42', b: 20, c: 6, g: 10, u: '%', cf: 'on', d: -2, own: ['林知夏', 0], pr: ['p4'], tr: [20, 17, 14, 11, 9, 7, 6], low: 1 },
        { id: 'k43', t: 'k43', b: 8, c: 5.2, g: 4, u: ' h', cf: 'off', d: -0.3, own: ['林知夏', 0], pr: ['p4'], tr: [8, 7.6, 7, 6.4, 5.9, 5.5, 5.2], low: 1 }] }
    ];
  }
  function kp(k) { var p = (k.c - k.b) / (k.g - k.b) * 100; return Math.max(0, Math.min(100, Math.round(p))); }
  function op(o) { return Math.round(o.krs.reduce(function (a, k) { return a + kp(k); }, 0) / o.krs.length); }
  function oc(o) { return o.krs.some(function (k) { return k.cf === 'off'; }) ? 'off' : o.krs.some(function (k) { return k.cf === 'risk'; }) ? 'risk' : 'on'; }
  function fmt(n) { return String(Math.round(n * 10) / 10); }

  SC.css('goals', `
.gl{container:gl/inline-size}
.gl-in{padding:24px 32px 56px;max-width:1200px;margin:0 auto;display:flex;flex-direction:column;gap:20px}
.gl-head{display:flex;align-items:flex-end;gap:12px 16px;flex-wrap:wrap}.gl-demo{display:flex;align-items:center;gap:8px;margin-left:auto}.gl-demo .seg{overflow:auto;scrollbar-width:none}.gl-demo>span{white-space:nowrap}
.gl-cols{display:grid;grid-template-columns:minmax(0,1fr) 280px;gap:48px;align-items:start}.gl-main{min-width:0}
.gl-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.gl-o{border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.gl-o:first-child{border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}
.gl-oh{all:unset;box-sizing:border-box;display:flex;align-items:center;gap:12px;padding:14px 8px;margin:0 -8px;width:calc(100% + 16px);cursor:pointer;min-height:56px}.gl-oh:hover{background:var(--dsw-alias-interactive-bg-hover)}.gl-oh:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:-2px}
.gl-oh .chev{transition:transform .15s var(--dsx-ease)}.gl-oh[aria-expanded="true"] .chev{transform:rotate(90deg)}
.gl-oh .nm{font-size:14px;line-height:22px;font-weight:500}.gl-oh .sub{display:flex;gap:10px;align-items:center;flex-wrap:wrap;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.gl-oh .pg{width:140px;flex:none;display:flex;align-items:center;gap:10px}.gl-oh .pg .bar{flex:1}.gl-oh .pg .num{width:36px;text-align:right;font-size:13px;font-weight:500}
.gl-st{display:inline-flex;align-items:center;gap:6px;white-space:nowrap}
.gl-krs{padding:0 0 12px 28px;animation:gl-open .2s var(--dsx-ease)}@keyframes gl-open{from{opacity:0;transform:translateY(-4px)}}
.gl-krs .rows{border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}
.gl-kr{display:grid;grid-template-columns:minmax(0,1fr) 190px 150px;gap:6px 20px;align-items:center;padding:10px 0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}.gl-kr:last-child{border-bottom:0}
.gl-kr .t{font-size:14px;line-height:22px}.gl-kr .m{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:2px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.gl-kr .v{font-size:13px;font-variant-numeric:tabular-nums;display:flex;align-items:baseline;gap:4px}.gl-kr .v b{font-weight:600;font-size:14px}.gl-kr .pg{display:flex;flex-direction:column;gap:6px}
.gl-kr .cf{display:flex;flex-direction:column;gap:2px;align-items:flex-start}.gl-kr .sp svg{width:64px;height:22px;display:block}
.gl-d{font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}.gl-d.up{color:var(--dsw-alias-state-success-primary)}.gl-d.dn{color:var(--dsw-alias-state-error-primary)}
.gl-kr .bar--warn>i{background:var(--dsw-alias-state-warn-primary)}.gl-kr .bar--bad>i{background:var(--dsw-alias-state-error-primary)}
.gl-side{position:sticky;top:12px;display:flex;flex-direction:column;gap:32px}.gl-big{display:flex;align-items:baseline;gap:8px}.gl-big b{font-size:28px;line-height:36px;font-weight:600;font-variant-numeric:tabular-nums}.gl-leg .row,.gl-hi.row{min-height:36px;font-size:13px;margin:0;width:100%;padding-inline:0}.gl-leg .row b{margin-left:auto;font-variant-numeric:tabular-nums;font-weight:500}
.gl-hi{display:grid;grid-template-columns:20px minmax(0,1fr);gap:10px;align-items:start;padding:10px 0;font-size:13px;line-height:20px}.gl-hi small{display:block;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}
.gl-cik{padding:12px 0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);display:flex;flex-direction:column;gap:10px}.gl-ci{display:flex;flex-direction:column;gap:12px;max-height:min(58vh,480px);overflow:auto}.gl-cik .r{display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap}.gl-cik .input{width:96px;text-align:right;font-variant-numeric:tabular-nums}
.gl-tpl{display:flex;flex-direction:column}.gl-tpl button{all:unset;box-sizing:border-box;cursor:pointer;min-height:44px;padding:0 8px;margin:0 -8px;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);font-size:14px;display:flex;align-items:center;gap:10px}.gl-tpl button:hover{background:var(--dsw-alias-interactive-bg-hover)}.gl-tpl button:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:-2px}
@container gl (max-width:980px){.gl-cols{grid-template-columns:minmax(0,1fr);gap:32px}.gl-side{position:static}.gl-kr{grid-template-columns:minmax(0,1fr) 170px}.gl-kr .cf{grid-column:1/-1;flex-direction:row;gap:12px;align-items:center}}
@container gl (max-width:760px){.gl-in{padding:20px}.gl-oh .pg{width:96px}}
@container gl (max-width:560px){.gl-in{padding:16px 16px 32px}.gl-demo{margin-left:0;width:100%}.gl-oh{gap:8px;min-height:64px}.gl-oh .pg{display:none}.gl-krs{padding-left:12px}.gl-kr{grid-template-columns:minmax(0,1fr)}}
`);

  SC.register({
    id: 'goals', group: 'automate', icon: 'target', title: { zh: '目标', en: 'Goals' },
    desc: { zh: '目标与关键结果：进度、信心、智能体负责人与每周签到流程', en: 'Objectives and key results: progress, confidence, agent owners and a weekly check-in flow' }, keywords: 'goals okr objectives key results check-in 目标',
    render: function (el) {
      var mode = 'normal', data = mk(), filt = 'all', hist = [['wk', '林知夏', 0, 'o1', ''], ['wk', '阿澜', 1, 'o1', 'agent'], ['wk2', '林知夏', 0, 'o2', '']];
      var content;
      var TONE = { on: ['ok', ''], risk: ['warn', 'bar--warn'], off: ['bad', 'bar--bad'] };
      function vis() { return data.filter(function (o) { if (filt === 'mine') return !o.own[1] && o.own[0] === '林知夏'; if (filt === 'agent') return o.krs.some(function (k) { return k.own[1]; }); if (filt === 'risk') return oc(o) !== 'on'; return true; }); }
      function confTxt(c) { return '<span class="gl-st"><i class="dot dot--' + (c === 'on' ? 'ok' : c === 'risk' ? 'warn' : 'bad') + '"></i>' + esc(S(CONF[c][0])) + '</span>'; }
      function bar(p, c) { return '<span class="bar ' + TONE[c][1] + '" role="progressbar" aria-valuenow="' + p + '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + p + '%"></i></span>'; }
      function krHTML(k) {
        var p = kp(k), up = k.low ? k.d < 0 : k.d > 0, dn = k.low ? k.d > 0 : k.d < 0, dl = (k.d > 0 ? '+' : '') + fmt(k.d) + (k.u === '%' ? ' pt' : '');
        return '<div class="gl-kr"><div><div class="t">' + esc(S(k.t)) + '</div><div class="m">' + U.avatar(k.own[0], { size: 'xs', agent: !!k.own[1] }) + '<span>' + esc(nm(k.own[0])) + '</span><span aria-hidden="true">·</span><span>' + esc(S('linked')) + ': ' + k.pr.map(function (x) { return esc(S(x)); }).join(', ') + '</span>' + (k.low ? '<span>· ' + esc(S('lowBetter')) + '</span>' : '') + '</div></div>' +
          '<div class="pg"><div class="v"><b>' + fmt(k.c) + '</b>' + esc(k.u) + ' <span class="c-3">/ ' + fmt(k.g) + esc(k.u) + '</span><span class="sp end" aria-hidden="true">' + U.spark(k.tr, { tone: k.cf === 'off' ? 'danger' : k.cf === 'risk' ? 'warning' : 'success' }) + '</span></div>' + bar(p, k.cf) + '</div>' +
          '<div class="cf">' + confTxt(k.cf) + (k.d ? '<span class="gl-d ' + (up ? 'up' : dn ? 'dn' : '') + '">' + esc(S('delta', { d: dl })) + '</span>' : '') + '</div></div>';
      }
      function objHTML(o) {
        var p = op(o), c = oc(o), nAg = o.krs.filter(function (k) { return k.own[1]; }).length;
        return '<section class="gl-o"><button class="gl-oh" type="button" data-o="' + o.id + '" aria-expanded="' + o.open + '">' + I('chevron-right', 16, 'chev') + '<div class="grow"><div class="nm">' + esc(S(o.t)) + '</div><div class="sub">' + U.avatar(o.own[0], { size: 'xs', agent: !!o.own[1] }) + '<span>' + esc(nm(o.own[0])) + '</span>' + confTxt(c) + '<span>' + esc(S('krs', { n: o.krs.length })) + '</span>' + (nAg ? '<span class="hstack gap-1">' + I('bot', 12) + '<span class="num">' + nAg + '</span></span>' : '') + '</div></div><span class="pg">' + bar(p, c) + '<span class="num">' + p + '%</span></span></button>' +
          (o.open ? '<div class="gl-krs"><div style="display:flex;justify-content:flex-end;padding:0 0 8px"><button class="btn btn--outline btn--sm" type="button" data-ci="' + o.id + '">' + I('edit', 13) + esc(S('checkin')) + '</button></div><div class="rows">' + o.krs.map(krHTML).join('') + '</div></div>' : '') + '</section>';
      }
      function sideHTML() {
        var n = { on: 0, risk: 0, off: 0 }; data.forEach(function (o) { o.krs.forEach(function (k) { n[k.cf]++; }); });
        var tot = Math.round(data.reduce(function (a, o) { return a + op(o); }, 0) / data.length);
        return '<div><div class="t-meta">' + esc(S('overall')) + '</div><div class="gl-big"><b>' + tot + '<small class="c-3" style="font-size:14px;font-weight:400">%</small></b><span class="t-meta">' + esc(S('cycle')) + '</span></div><div style="margin:12px 0 4px">' + bar(tot, 'on') + '</div><div class="rows gl-leg" style="margin-top:12px">' + ['on', 'risk', 'off'].map(function (c) { return '<div class="row">' + confTxt(c) + '<span class="c-3">' + esc(S('kr')) + '</span><b>' + n[c] + '</b></div>'; }).join('') + '</div></div>' +
          '<div><div class="sec-head"><span class="t-title">' + esc(S('hist')) + '</span></div><div class="rows">' + hist.map(function (h) { return '<div class="gl-hi row">' + U.avatar(h[1], { size: 'xs', agent: !!h[2] }) + '<div><b style="font-weight:500">' + esc(nm(h[1])) + '</b> · ' + esc(S(h[3])) + '<small>' + esc(S(h[0])) + (h[4] ? ' · ' + esc(S('byAgent', { a: nm('阿澜') })) : '') + '</small></div></div>'; }).join('') + '</div><div class="t-meta" style="margin-top:8px">' + esc(S('weekly')) + '</div></div>';
      }
      function emptyHTML() {
        return '<div class="stack gap-5"><div class="empty">' + I('target', 20) + '<div class="t-title">' + esc(S('emptyT')) + '</div><div style="max-width:440px">' + esc(S('emptyD')) + '</div><button class="btn btn--primary" type="button" data-new>' + I('plus', 14) + esc(S('emptyBtn')) + '</button></div><div><div class="sec-head"><span class="t-title">' + esc(S('tpl')) + '</span></div><div class="gl-tpl">' + [['tpl1', 'trending-up'], ['tpl2', 'rocket'], ['tpl3', 'timer']].map(function (t) { return '<button type="button" data-new>' + I(t[1], 16) + esc(S(t[0])) + '</button>'; }).join('') + '</div></div></div>';
      }
      function view() {
        var segs = [['normal', 'sNormal'], ['first', 'sFirst'], ['due', 'sDue']], list = vis();
        var h = '<div class="gl"><div class="gl-in"><div class="gl-head"><div><div class="t-meta">' + esc(S('cycle')) + '</div><h1 class="t-page">' + esc(S('title')) + '</h1></div><div class="gl-demo"><span class="t-meta">' + esc(S('demo')) + '</span><div class="seg">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div></div>';
        if (mode === 'first') h += emptyHTML();
        else {
          if (mode === 'due') h += '<div class="notice notice--warn" role="status">' + I('clock') + '<div class="grow"><b>' + esc(S('dueT')) + '</b><div>' + esc(S('dueD')) + '</div></div><button class="btn btn--outline btn--sm" type="button" data-ci="o1">' + esc(S('dueBtn')) + '</button></div>';
          h += '<div class="gl-bar">' + [['all', 'fAll'], ['mine', 'fMine'], ['agent', 'fAgent'], ['risk', 'fRisk']].map(function (f) { return '<button class="pill" type="button" data-f="' + f[0] + '" aria-pressed="' + (filt === f[0]) + '">' + esc(S(f[1])) + '</button>'; }).join('') + '<span class="grow"></span><button class="btn btn--ghost btn--sm" type="button" data-all>' + esc(S(data.every(function (o) { return o.open; }) ? 'collapseAll' : 'expandAll')) + '</button></div>';
          h += '<div class="gl-cols"><div class="gl-main">' + (list.length ? list.map(objHTML).join('') : '<div class="empty"><div>' + esc(S('empty')) + '</div></div>') + '</div><aside class="gl-side">' + sideHTML() + '</aside></div>';
        }
        content.innerHTML = h + '</div></div>';
      }
      content = SC.mountShell(el, { active: 'goals', title: S('title'), actions: '<button class="btn btn--primary btn--sm" type="button" data-new>' + I('plus', 14) + '<span>' + esc(S('newGoal')) + '</span></button>' });
      view();

      function openCheckin(oid) {
        var o = data.filter(function (x) { return x.id === oid; })[0], vals = {}, confs = {};
        o.krs.forEach(function (k) { vals[k.id] = k.c; confs[k.id] = k.cf; });
        var body = '<p class="c-3" style="margin:0 0 12px;font-size:13px">' + esc(S('ciDesc')) + '</p><div class="gl-ci">' + o.krs.map(function (k) {
          return '<div class="gl-cik"><div style="font-size:14px;font-weight:500">' + esc(S(k.t)) + '</div><div class="r"><label class="field" style="flex:none"><span style="font-size:12px;color:var(--dsw-alias-label-tertiary)">' + esc(S('current')) + '</span><span class="hstack gap-2"><input class="input input--sm" type="number" step="any" data-v="' + k.id + '" value="' + k.c + '"><span class="t-meta">' + esc(S('target', { t: fmt(k.g), u: k.u })) + '</span></span></label><div class="seg" role="group" aria-label="' + esc(S('conf')) + '" style="margin-left:auto">' + ['on', 'risk', 'off'].map(function (c) { return '<button type="button" data-cf="' + k.id + ':' + c + '" aria-pressed="' + (k.cf === c) + '">' + esc(S(CONF[c][0])) + '</button>'; }).join('') + '</div></div></div>';
        }).join('') + '<label class="field"><span style="font-size:13px;font-weight:500">' + esc(S('ciNote')) + '</span><textarea class="textarea" id="gl-note" placeholder="' + esc(S('ciNotePh')) + '" style="height:64px"></textarea></label><div class="hstack gap-3" style="font-size:13px"><button class="switch" type="button" role="switch" id="gl-draft" aria-checked="true" aria-label="' + esc(S('ciDraft', { a: nm('阿澜') })) + '"></button><span>' + esc(S('ciDraft', { a: nm('阿澜') })) + '</span></div></div>';
        SC.dialog({ title: S('ciTitle', { o: S(o.t) }), body: body, actions: [{ label: S('cancel'), value: false }, { label: S('save'), value: 'save', tone: 'primary' }],
          onOpen: function (d) {
            d.style.width = 'min(560px,calc(100% - 24px))';
            d.addEventListener('input', function (e) { if (e.target.dataset.v) vals[e.target.dataset.v] = parseFloat(e.target.value) || 0; });
            d.addEventListener('click', function (e) {
              var sw = e.target.closest('#gl-draft'); if (sw) { sw.setAttribute('aria-checked', sw.getAttribute('aria-checked') !== 'true'); return; }
              var b = e.target.closest('[data-cf]'); if (!b) return; var p = b.dataset.cf.split(':'); confs[p[0]] = p[1]; $$('[data-cf^="' + p[0] + ':"]', d).forEach(function (x) { x.setAttribute('aria-pressed', x === b); });
            });
          } }).then(function (v) {
          if (v !== 'save') return;
          var snap = JSON.stringify(data), snapMode = mode;
          o.krs.forEach(function (k) { if (vals[k.id] !== k.c) { k.d = Math.round((vals[k.id] - k.c) * 10) / 10; k.tr = k.tr.slice(1).concat([vals[k.id]]); } k.c = vals[k.id]; k.cf = confs[k.id]; });
          hist.unshift(['today', '林知夏', 0, o.id, '']); hist = hist.slice(0, 4); if (mode === 'due') mode = 'normal';
          view(); SC.toast({ title: S('saved'), desc: S('savedD', { o: S(o.t), p: op(o) }), tone: 'success', action: { label: S('undo'), onClick: function () { data = JSON.parse(snap); mode = snapMode; hist.shift(); view(); } } });
        });
      }
      el.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b || !el.contains(b)) return;
        if (b.dataset.m) { mode = b.dataset.m; view(); return; }
        if (b.dataset.f) { filt = b.dataset.f; view(); return; }
        if (b.dataset.o) { var o = data.filter(function (x) { return x.id === b.dataset.o; })[0]; o.open = !o.open; view(); var nb = $('[data-o="' + o.id + '"]', content); if (nb) nb.focus(); return; }
        if (b.hasAttribute('data-all')) { var open = !data.every(function (x) { return x.open; }); data.forEach(function (x) { x.open = open; }); view(); return; }
        if (b.dataset.ci) { openCheckin(b.dataset.ci); return; }
        if (b.hasAttribute('data-new')) { SC.toast({ title: S('newGoal') + SC.L('（演示）', ' (demo)'), tone: 'info' }); if (mode === 'first') { mode = 'normal'; view(); } }
      });
    }
  });
})();
