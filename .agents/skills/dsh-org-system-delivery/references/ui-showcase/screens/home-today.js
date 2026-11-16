/* Home / Today: daily command centre. Demo states: normal, first-run, all-clear, overdue pile, offline. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('hm', {
    zh: {
      title: '今天', date: '11 月 16 日 周一', hi: '早上好，知夏', hiSub: '今天有 {n} 件事需要你，{a} 项审批在等待。', allSub: '今天的事都处理完了。', demo: '演示状态', sNormal: '正常', sFirst: '首次使用', sClear: '全部完成', sOver: '逾期堆积', sOff: '离线',
      need: '需要你处理', plan: '今日计划', now: '现在', next: '下一项', agents: '智能体动态', signals: '信号', capture: '快速捕获', capPh: '想到什么，先记下来…', capHint: '回车保存到收件箱，⌘ + 回车 指派给智能体', captured: '已加入收件箱', undo: '撤销', done: '已完成 {a}/{b}',
      ap1: '请求把续约合同发送给 3 位客户', ap1w: '客户成功 · 阿澜 基于“续约率低于 90%”规则发起', ap2: '请求合并 PR #482：修复同步重试', ap2w: '代码审阅 · 夜巡 · 测试全部通过，改动 38 行', scope: '范围', cost: '成本', rev: '可撤回', no: '否', yes: '是', approve: '批准', reject: '拒绝', ask: '请求更改', details: '查看依据', approved: '已批准', rejected: '已拒绝',
      blocked: '“Atlas 定价页”被阻塞', blockedD: '等待法务确认条款，已超过 2 天。', nudge: '催办',
      overdue: '2 个任务已逾期', overdueD: '“更新帮助中心” 和 “回复渠道合作邮件”。', replan: '一键重排', offline: '你已离线', offlineD: '更改会在恢复连接后同步，智能体动态可能不是最新。',
      ag1: '小析', ag1r: '研究助理', ag1t: '正在整理 12 份竞品资料', ag2: '阿澜', ag2r: '运营助理', ag2t: '等待你批准合同发送', ag3: '夜巡', ag3r: '代码审阅', ag3t: '试用期第 9 / 14 天，评分 4.6', budget: '预算', hb: '心跳 12 秒前', hb2: '心跳 2 分钟前', paused: '已暂停',
      sg1: '竞品 Lumen 发布 v3，调整了定价', sg1s: 'RSS · 12 分钟前', sg2: '本周续约率 94%，高于目标 3 个百分点', sg2s: '仪表盘 · 今天', open: '查看',
      t1: '站会 · 产品组', t2: '专注：Atlas 发布清单', t3: '回复客户成功周报评论', t4: '客户访谈 · 星河教育', t5: '预算复核', t6: '审阅小析的竞品摘要', t7: '整理明日计划', agentMade: '智能体产出',
      f1: '欢迎来到 Cantilune', f1d: '从三件小事开始，几分钟内就能让工作流动起来。', f2: '创建第一个项目', f3: '雇用一个智能体', f4: '把任务写进今天', start: '开始', clearT: '全部完成', clearD: '收件箱已清空，计划已完成。去喝杯咖啡，或者让小析提前准备明天的资料。', prepare: '提前准备明天', empty: '今天没有安排'
    },
    en: {
      title: 'Today', date: 'Mon, Nov 16', hi: 'Good morning, Zhixia', hiSub: '{n} things need you today and {a} approvals are waiting.', allSub: 'Everything for today is handled.', demo: 'Demo state', sNormal: 'Normal', sFirst: 'First run', sClear: 'All clear', sOver: 'Overdue pile', sOff: 'Offline',
      need: 'Needs you', plan: 'Today’s plan', now: 'Now', next: 'Up next', agents: 'Agent activity', signals: 'Signals', capture: 'Quick capture', capPh: 'Jot something down…', capHint: 'Enter saves to Inbox, ⌘ Enter assigns to an agent', captured: 'Added to Inbox', undo: 'Undo', done: '{a}/{b} done',
      ap1: 'Wants to send the renewal contract to 3 customers', ap1w: 'Customer Success · Alan, triggered by the rule “renewal rate below 90%”', ap2: 'Wants to merge PR #482: fix sync retry', ap2w: 'Code review · Night Watch · all tests pass, 38 lines changed', scope: 'Scope', cost: 'Cost', rev: 'Reversible', no: 'No', yes: 'Yes', approve: 'Approve', reject: 'Reject', ask: 'Request changes', details: 'See evidence', approved: 'Approved', rejected: 'Rejected',
      blocked: '“Atlas pricing page” is blocked', blockedD: 'Waiting on legal to confirm the terms, over 2 days.', nudge: 'Nudge',
      overdue: '2 tasks are overdue', overdueD: '“Update help center” and “Reply to channel partner email”.', replan: 'Replan', offline: 'You are offline', offlineD: 'Changes sync when you reconnect; agent activity may be stale.',
      ag1: 'Xiaoxi', ag1r: 'Research', ag1t: 'Organising 12 competitor documents', ag2: 'Alan', ag2r: 'Ops', ag2t: 'Waiting for you to approve the contract send', ag3: 'Night Watch', ag3r: 'Code review', ag3t: 'Probation day 9 of 14, score 4.6', budget: 'Budget', hb: 'Heartbeat 12 s ago', hb2: 'Heartbeat 2 min ago', paused: 'Paused',
      sg1: 'Competitor Lumen shipped v3 with new pricing', sg1s: 'RSS · 12 min ago', sg2: 'Renewal rate is 94% this week, 3 points over target', sg2s: 'Dashboard · today', open: 'Open',
      t1: 'Stand-up · Product', t2: 'Focus: Atlas launch checklist', t3: 'Reply to Customer Success report comments', t4: 'Customer interview · Galaxy Edu', t5: 'Budget review', t6: 'Review Xiaoxi’s competitor summary', t7: 'Plan tomorrow', agentMade: 'Agent output',
      f1: 'Welcome to Cantilune', f1d: 'Start with three small things and get work flowing in minutes.', f2: 'Create your first project', f3: 'Hire an agent', f4: 'Put a task on today', start: 'Start', clearT: 'All clear', clearD: 'Inbox is empty and the plan is done. Grab a coffee, or let Xiaoxi prepare tomorrow’s material.', prepare: 'Prepare tomorrow', empty: 'Nothing scheduled today'
    }
  });
  var S2 = SC.strings('hm2', {
    zh: { fNeed: '待你决定', fTasks: '今日任务', fAgents: '智能体', fAgentsU: '在线', fSig: '新信号', pri: '优先级' },
    en: { fNeed: 'Need you', fTasks: 'Tasks today', fAgents: 'Agents', fAgentsU: 'active', fSig: 'New signals', pri: 'Priority' }
  });
  SC.css('home', [
    'button.row{border:0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);font:inherit}',
    '.hm{max-width:var(--dsx-page-max);margin:0 auto;padding:32px 32px 64px}',
    '.hm-head{display:flex;align-items:flex-end;gap:16px;flex-wrap:wrap;padding-bottom:20px}.hm-head h1{margin:2px 0 4px;font-size:var(--dsx-fs-display);line-height:var(--dsx-lh-display);font-weight:var(--dsx-fw-semibold)}.hm-head p{margin:0;color:var(--dsw-alias-label-secondary)}',
    '.hm-demo{display:flex;align-items:center;gap:8px;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);margin-left:auto;max-width:100%}.hm-demo>span{white-space:nowrap}.hm-demo .seg{overflow:auto;scrollbar-width:none;max-width:100%}',
    '.hm-demo .seg button{white-space:nowrap;flex:none}.hm-facts{padding:4px 0 8px}.hm-facts .fact__v small{margin-left:2px}',
    '.hm-cap{display:flex;align-items:center;gap:8px;margin-top:20px}.hm-cap .input{flex:1}.hm-cap .kbd{flex:none}.hm-hint{margin-top:6px}',
    '.hm .sec-head .grow{flex:1}.hm .sec-head .tag{align-self:center}',
    '.hm-r{flex-wrap:wrap;row-gap:8px}.hm-r .row__acts{display:flex;gap:6px;align-items:center;flex:none}.hm-r .row__facts{display:flex;gap:6px;flex-wrap:wrap;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary)}.hm-r .row__facts b{font-weight:var(--dsx-fw-medium);color:var(--dsw-alias-label-secondary);font-variant-numeric:tabular-nums}',
    '.hm-r .row__sub{white-space:normal}.hm-r.is-gone{opacity:0;transition:opacity .25s var(--dsx-ease)}',
    '.hm-t{font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);width:40px;flex:none;font-variant-numeric:tabular-nums}',
    '.hm-chk{all:unset;box-sizing:border-box;cursor:pointer;width:16px;height:16px;border-radius:50%;box-shadow:inset 0 0 0 1.25px var(--dsw-alias-border-l4);display:grid;place-items:center;flex:none;color:#fff}.hm-chk:hover{box-shadow:inset 0 0 0 1.25px var(--dsw-alias-brand-accent)}.hm-chk:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}.hm-chk[aria-pressed="true"]{background:var(--dsw-alias-brand-accent);box-shadow:none}.hm-chk .ic{width:12px;height:12px;color:#fff;opacity:0}.hm-chk[aria-pressed="true"] .ic{opacity:1}.hm-chk--hit{width:28px;height:28px;display:grid;place-items:center;flex:none;cursor:pointer;border-radius:50%}',
    '.hm-done .row__title{color:var(--dsw-alias-label-tertiary);text-decoration:line-through;font-weight:var(--dsx-fw-regular)}.hm-past .hm-t{opacity:.8}',
    '.hm-now{position:relative;height:0;border-top:1px solid var(--dsw-alias-brand-accent);margin:0 -8px}.hm-now span{position:absolute;left:8px;top:-9px;font-size:var(--dsx-fs-caption);line-height:16px;padding:0 6px;border-radius:999px;background:var(--dsw-alias-brand-accent);color:#fff;font-variant-numeric:tabular-nums}',
    '.hm-bud{width:56px;flex:none}.hm-first .row{min-height:56px}.hm-first .row__title{font-size:var(--dsx-fs-title);line-height:var(--dsx-lh-title)}',
    '.hm.is-xs{--hm-hit:44px;padding:20px 16px 40px}.hm.is-xs .hm-head h1{font-size:var(--dsx-fs-page);line-height:var(--dsx-lh-page)}.hm.is-xs .hm-demo{margin-left:0;width:100%;flex-direction:column;align-items:flex-start;gap:4px}.hm.is-xs .hm-demo .seg{width:100%}.hm.is-xs .hm-demo .seg button{padding:0 8px}.hm.is-xs .fact{padding:0 14px}.hm.is-xs .facts{row-gap:12px}.hm.is-xs .row{min-height:52px}.hm.is-xs .hm-r .row__acts{width:100%}.hm.is-xs .hm-bud{display:none}.hm.is-xs .btn--sm{height:36px}.hm.is-xs .iconbtn{width:36px;height:36px}'
  ].join(''));

  var NOW = '13:20';
  SC.register({
    id: 'home', group: 'daily', icon: 'home', title: { zh: '今天（首页）', en: 'Home / Today' }, desc: { zh: '每日指挥中心：待处理、今日计划、智能体动态、信号与快速捕获', en: 'Daily command centre: needs-you, plan, agent activity, signals and quick capture' }, keywords: 'home today dashboard',
    render: function (el) {
      var mode = 'normal', approvals = { a1: true, a2: true };
      var tasks = [
        { id: 1, t: '09:30', k: 'event', ti: 't1', d: 1 }, { id: 2, t: '10:00', k: 'focus', ti: 't2', d: 0, pri: 2, status: 'doing' }, { id: 3, t: '11:30', k: 'task', ti: 't3', d: 1, pri: 1 },
        { id: 4, t: '14:00', k: 'event', ti: 't4', d: 0 }, { id: 5, t: '15:30', k: 'task', ti: 't5', d: 0, pri: 3, status: 'review' }, { id: 6, t: '17:00', k: 'task', ti: 't6', d: 0, pri: 1, agent: 1 }, { id: 7, t: '18:00', k: 'task', ti: 't7', d: 0, pri: 0 }
      ];
      var content, blocked = true;
      function pending() { return Object.keys(approvals).filter(function (k) { return approvals[k]; }).length; }
      function openTasks() { return tasks.filter(function (x) { return !x.d && x.k !== 'event'; }).length; }
      function counts() { var dc = tasks.filter(function (x) { return x.d && x.k !== 'event'; }).length, tt = tasks.filter(function (x) { return x.k !== 'event'; }).length; return { dc: dc, tt: tt }; }
      function approvalRow(k) {
        var a = k === 'a1';
        return '<div class="row hm-r" data-ap="' + k + '">' + U.avatar(a ? SC.L('阿澜', 'Alan') : SC.L('夜巡', 'Night Watch'), { agent: true, size: 'sm' }) + '<div class="row__main"><span class="row__title" style="white-space:normal">' + esc(S(a ? 'ap1' : 'ap2')) + '</span><span class="row__sub">' + esc(S(a ? 'ap1w' : 'ap2w')) + '</span>' +
          '<span class="row__facts" style="margin-top:2px"><span>' + esc(S('scope')) + ' <b>' + (a ? SC.L('3 位客户', '3 customers') : SC.L('1 个仓库', '1 repo')) + '</b></span><span>·</span><span>' + esc(S('cost')) + ' <b>¥ 0.00</b></span><span>·</span><span>' + esc(S('rev')) + ' <b>' + esc(S(a ? 'no' : 'yes')) + '</b></span></span></div>' +
          '<div class="row__acts"><button class="btn btn--primary btn--sm" type="button" data-ap-do="approve">' + I('check', 14) + esc(S('approve')) + '</button><button class="btn btn--outline btn--sm" type="button" data-ap-do="ask">' + esc(S('ask')) + '</button><button class="btn btn--ghost btn--sm" type="button" data-ap-do="reject">' + esc(S('reject')) + '</button><button class="iconbtn" type="button" aria-label="' + esc(S('details')) + '" title="' + esc(S('details')) + '">' + I('link', 14) + '</button></div></div>';
      }
      function planHTML() {
        var h = '', shownNow = false;
        tasks.forEach(function (x) {
          if (!shownNow && x.t > NOW) { h += '<div class="hm-now" role="separator" aria-label="' + esc(S('now')) + ' ' + NOW + '"><span>' + NOW + '</span></div>'; shownNow = true; }
          var past = x.t <= NOW;
          h += '<div class="row' + (x.d ? ' hm-done' : '') + (past ? ' hm-past' : '') + '"><span class="hm-t">' + x.t + '</span>' +
            (x.k === 'event' ? '<span style="width:28px;display:grid;place-items:center;flex:none">' + I('calendar') + '</span>' : '<button class="hm-chk--hit" style="all:unset;width:var(--hm-hit,28px);height:var(--hm-hit,28px);display:grid;place-items:center;cursor:pointer;flex:none" type="button" data-chk="' + x.id + '" aria-label="' + esc(S(x.ti)) + '"><span class="hm-chk" aria-pressed="' + !!x.d + '">' + I('check') + '</span></button>') +
            '<span class="row__main"><span class="row__title" style="font-weight:' + (x.k === 'focus' ? 500 : 400) + '">' + esc(S(x.ti)) + '</span></span>' +
            '<span class="row__meta">' + (x.agent ? '<span class="tag tag--info">' + I('bot', 12) + esc(S('agentMade')) + '</span>' : '') + (x.k === 'focus' ? '<span class="tag tag--info">' + esc(SC.L('专注', 'Focus')) + '</span>' : '') + (x.pri ? '<span class="tag tag--outline num">P' + x.pri + '</span>' : '') + '</span></div>';
        });
        if (!shownNow) h += '<div class="hm-now" role="separator"><span>' + NOW + '</span></div>';
        return h;
      }
      function agentsHTML() {
        return [['ag1', 'dot--info', 64, 312, 'hb'], ['ag2', 'dot--ok', 38, 190, 'hb'], ['ag3', '', 12, 61, 'hb2']].map(function (a) {
          return '<div class="row">' + U.avatar(S(a[0]), { agent: true, size: 'sm' }) + '<span class="row__main"><span class="row__title">' + esc(S(a[0])) + ' <span class="c-3" style="font-weight:400;font-size:var(--dsx-fs-meta)">' + esc(S(a[0] + 'r')) + '</span></span><span class="row__sub">' + esc(S(a[0] + 't')) + '</span></span>' +
            '<span class="row__meta"><span class="dot ' + a[1] + '" aria-hidden="true"></span><span>' + esc(S(a[4])) + '</span><span>' + esc(S('budget')) + ' ¥' + a[3] + '</span></span>' + (a[2] ? '<div class="bar hm-bud" role="progressbar" aria-valuenow="' + a[2] + '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + a[2] + '%"></i></div>' : '<div class="hm-bud"></div>') + '</div>';
        }).join('');
      }
      function signalsHTML() {
        return [['sg1', 'rss'], ['sg2', 'trending-up']].map(function (s) { return '<button class="row" type="button">' + I(s[1]) + '<span class="row__main"><span class="row__title">' + esc(S(s[0])) + '</span><span class="row__sub">' + esc(S(s[0] + 's')) + '</span></span><span class="row__meta">' + I('chevron-right', 14) + '</span></button>'; }).join('');
      }
      function sec(title, count, body, extra) { return '<section class="sec"><div class="sec-head"><h2 class="t-title">' + esc(title) + '</h2>' + (count != null ? '<span class="tag num">' + count + '</span>' : '') + '<span class="grow"></span>' + (extra || '') + '</div><div class="rows">' + body + '</div></section>'; }
      function mainHTML() {
        var n = pending(), c = counts(), h = '';
        if (mode === 'offline') h += '<div class="notice notice--warn" role="status" style="margin-top:20px">' + I('wifi-off') + '<div><b style="font-weight:500">' + esc(S('offline')) + '</b> ' + esc(S('offlineD')) + '</div></div>';
        if (mode === 'overdue') h += '<div class="notice notice--bad" role="status" style="margin-top:20px">' + I('alert-circle') + '<div class="grow"><b style="font-weight:500">' + esc(S('overdue')) + '</b> ' + esc(S('overdueD')) + '</div><button class="btn btn--outline btn--sm" type="button" data-replan>' + I('wand', 14) + esc(S('replan')) + '</button></div>';
        if (mode === 'first') {
          return h + '<div class="hm-first"><section class="sec"><div class="rows">' + [['f2', 'folder'], ['f3', 'bot'], ['f4', 'calendar-clock']].map(function (f, i) { return '<div class="row">' + I(f[1], 20) + '<span class="row__main"><span class="row__title">' + esc(S(f[0])) + '</span></span><button class="btn ' + (i ? 'btn--outline' : 'btn--primary') + ' btn--sm" type="button" data-start="' + i + '">' + esc(S('start')) + '</button></div>'; }).join('') + '</div></section></div>';
        }
        if (mode === 'clear') {
          return h + '<div class="empty" style="padding-top:64px">' + I('coffee', 20, 'ic--lg') + '<div class="t-title">' + esc(S('clearT')) + '</div><div style="max-width:44ch">' + esc(S('clearD')) + '</div><button class="btn btn--outline" type="button" data-prepare>' + I('sparkles') + esc(S('prepare')) + '</button></div>';
        }
        h += '<div class="facts hm-facts" style="margin-top:20px">' +
          '<div class="fact"><span class="fact__v">' + (n + (blocked ? 1 : 0)) + '</span><span class="fact__k">' + esc(S2('fNeed')) + '</span></div>' +
          '<div class="fact"><span class="fact__v">' + c.dc + '<small>/' + c.tt + '</small></span><span class="fact__k">' + esc(S2('fTasks')) + '</span></div>' +
          '<div class="fact"><span class="fact__v">2<small>/3</small></span><span class="fact__k">' + esc(S2('fAgents')) + ' · ' + esc(S2('fAgentsU')) + '</span></div>' +
          '<div class="fact"><span class="fact__v">2</span><span class="fact__k">' + esc(S2('fSig')) + '</span></div></div>';
        h += '<div class="hm-cap"><div style="position:relative;flex:1">' + '<input class="input" id="hm-cap" placeholder="' + esc(S('capPh')) + '" aria-label="' + esc(S('capture')) + '"></div><span class="kbd">⌘J</span></div><div class="t-meta hm-hint">' + esc(S('capHint')) + '</div>';
        if (n || blocked || mode === 'overdue') {
          var body = Object.keys(approvals).filter(function (k) { return approvals[k]; }).map(approvalRow).join('');
          if (blocked) body += '<div class="row hm-r"><span class="dot dot--bad" style="margin:0 8px"></span><div class="row__main"><span class="row__title">' + esc(S('blocked')) + '</span><span class="row__sub">' + esc(S('blockedD')) + '</span></div><div class="row__acts"><button class="btn btn--outline btn--sm" type="button" data-nudge>' + I('bell', 14) + esc(S('nudge')) + '</button></div></div>';
          h += sec(S('need'), n + (blocked ? 1 : 0), body);
        }
        h += sec(S('plan'), null, planHTML(), '<span class="t-meta num" id="hm-count">' + esc(S('done', { a: c.dc, b: c.tt })) + '</span>');
        h += sec(S('agents'), null, agentsHTML());
        h += sec(S('signals'), null, signalsHTML());
        return h;
      }
      function view() {
        var n = pending(), sub = (mode === 'clear') ? S('allSub') : S('hiSub', { n: openTasks() + n, a: n });
        var segs = [['normal', 'sNormal'], ['first', 'sFirst'], ['clear', 'sClear'], ['overdue', 'sOver'], ['offline', 'sOff']];
        content.innerHTML = '<div class="hm"><div class="hm-head"><div><div class="t-meta">' + esc(S('date')) + '</div><h1>' + esc(mode === 'first' ? S('f1') : S('hi')) + '</h1><p>' + esc(mode === 'first' ? S('f1d') : sub) + '</p></div><div class="hm-demo"><span>' + esc(S('demo')) + '</span><div class="seg" id="hm-seg">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div></div>' +
          '<div id="hm-main">' + mainHTML() + '</div></div>';
        fit();
      }
      function fit() { var r = $('.hm', content); if (r) r.classList.toggle('is-xs', content.getBoundingClientRect().width < 640); }
      content = SC.mountShell(el, { active: 'home', title: S('title'), actions: '<button class="iconbtn" type="button" aria-label="' + esc(SC.t('shell.notif')) + '" title="' + esc(SC.t('shell.notif')) + '">' + I('bell') + '</button><button class="btn btn--primary btn--sm" type="button" data-newtask>' + I('plus', 14) + esc(SC.t('shell.new')) + '</button>' });
      view();
      var ro = new ResizeObserver(fit); ro.observe(content);

      el.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b) return;
        if (b.dataset.m) { mode = b.dataset.m; if (mode === 'normal') { approvals = { a1: true, a2: true }; blocked = true; tasks.forEach(function (t) { if (t.id > 2 && t.id !== 3) t.d = 0; }); } view(); return; }
        if (b.dataset.chk) { var tk = tasks.filter(function (x) { return x.id === +b.dataset.chk; })[0]; tk.d = tk.d ? 0 : 1; view(); var c = counts(); if (tk.d && c.dc === c.tt) SC.toast({ title: S('clearT'), desc: S('allSub'), tone: 'success' }); return; }
        if (b.dataset.apDo) {
          var row = b.closest('[data-ap]'), k = row.dataset.ap, verb = b.dataset.apDo;
          row.classList.add('is-gone'); approvals[k] = false;
          setTimeout(function () { view(); }, 260);
          SC.toast({ title: S(verb === 'approve' ? 'approved' : verb === 'reject' ? 'rejected' : 'ask'), desc: S(k === 'a1' ? 'ap1' : 'ap2'), tone: verb === 'approve' ? 'success' : 'info', action: { label: S('undo'), onClick: function () { approvals[k] = true; view(); } } });
          return;
        }
        if (b.hasAttribute('data-nudge')) { SC.toast({ title: SC.L('已提醒法务同事', 'Nudged Legal'), tone: 'accent' }); return; }
        if (b.hasAttribute('data-replan')) { mode = 'normal'; view(); SC.toast({ title: SC.L('已把 2 个任务重排到本周', 'Moved 2 tasks into this week'), tone: 'success', action: { label: S('undo'), onClick: function () { mode = 'overdue'; view(); } } }); return; }
        if (b.hasAttribute('data-prepare')) { SC.toast({ title: SC.L('小析 开始准备明天的资料', 'Xiaoxi is preparing tomorrow'), tone: 'accent' }); return; }
        if (b.dataset.start != null || b.hasAttribute('data-newtask')) { SC.toast({ title: SC.L('新建任务（演示）', 'New task (demo)'), tone: 'info' }); }
      });
      el.addEventListener('keydown', function (e) {
        if (e.target.id === 'hm-cap' && e.key === 'Enter' && e.target.value.trim()) {
          var v = e.target.value.trim(); e.target.value = ''; SC.toast({ title: S('captured'), desc: v, tone: 'success', action: { label: S('undo') } });
        }
      });
      var kd = function (e) { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'j') { e.preventDefault(); var c = $('#hm-cap', el); if (c) c.focus(); } };
      document.addEventListener('keydown', kd);
      return function () { document.removeEventListener('keydown', kd); ro.disconnect(); };
    }
  });
})();
