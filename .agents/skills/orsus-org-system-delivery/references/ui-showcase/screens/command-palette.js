/* Command palette (Cmd/Ctrl+K): navigation, creation, commands and search across pages, tasks, chat and sessions, plus an AI answer with
   citations limited to what the asker may access. Demo states: suggestions, search, AI answer, no results, permission-limited.
   Keyboard: Up/Down move, Enter runs, Cmd+Enter asks AI, Tab cycles scope, Esc clears then closes. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$, P = SC.pick;
  var S = SC.strings('cp', {
    zh: {
      title: '命令面板', demo: '演示状态', sSug: '建议', sSearch: '搜索', sAi: 'AI 回答', sNone: '无结果', sLim: '权限受限',
      ph: '搜索页面、任务、对话、会话，或输入 > 执行命令', scope: '范围', sAll: '全部', sPage: '页面', sTask: '任务', sChat: '对话', sSess: '会话',
      gRecent: '最近', gNav: '前往', gCreate: '新建', gCmd: '命令', gPage: '页面', gTask: '任务', gChat: '对话', gSess: '会话', gAi: '问 AI',
      p_home: '今天', p_inbox: '收件箱', p_planner: '计划', p_chat: '对话', p_projects: '项目与任务', p_goals: '目标', p_auto: '自动化', p_sig: '信号', p_dash: '仪表盘', p_set: '设置',
      c_task: '新建任务', c_proj: '新建项目', c_auto: '新建自动化', c_goal: '新建目标', x_theme: '切换主题', x_lang: '切换语言', x_pause: '暂停所有智能体', x_keys: '查看快捷键', x_pauseD: '所有运行中的智能体会在当前步骤结束后暂停',
      t1: '审批：向 3 位客户发送续约合同', t2: '确认 Atlas 定价页条款', t3: '更新帮助中心里的续约说明', t4: '续约规则：低于 90% 时触发提醒',
      m1: '陈屿：定价页的措辞要不要等法务确认？', m1c: '#产品', m2: '阿澜：续约合同草稿已经好了，等你批准', m2c: '#综合', m3: '小析：Lumen v3 的价格变化整理好了', m3c: '#产品',
      s1: '阿澜 · 续约合同起草（运行 #2）', s2: '小析 · 竞品资料整理', s1d: '今天 09:13', s2d: '昨天 17:40',
      askAi: '问 AI：{q}', askHint: '用你有权限的内容回答，并标注出处', recent: '刚刚打开', opened: '已打开：{x}', ran: '已执行：{x}', created: '已创建：{x}', navTo: '前往 {x}',
      hNav: '移动', hRun: '执行', hAi: '问 AI', hScope: '切换范围', hClose: '关闭', hOpen: '打开命令面板', closedHint: '面板已关闭。按 ⌘K 或点击按钮重新打开。',
      noneT: '没有找到“{q}”', noneD: '换个关键词，或者问 AI。搜索只覆盖你有权限查看的内容。', limited: '已隐藏 {n} 条你无权访问的结果', limitedD: '来自私密频道和他人的私人会话。你不会看到它们的标题或存在。',
      aiTitle: 'AI 回答', aiQ: 'Atlas 定价页为什么被阻塞？', thinking: '正在检索你有权限的内容…', streaming: '正在回答…',
      aiA1: 'Atlas 定价页被阻塞，是因为法务还没有确认第 4.2 条价格条款', aiA2: '，已经超过 2 天。', aiA3: '陈屿建议等法务回复后再改定价页措辞', aiA4: '，小析已整理好 Lumen v3 的新价格作为参考', aiA5: '。下一步：催办法务，或先发布不含价格的版本。',
      cites: '引用来源', scopeNote: '回答只引用你有权限查看的内容。', excluded: '另有 {n} 条来自私密频道的内容已排除', copy: '复制答案', copied: '答案已复制', good: '有帮助', bad: '没帮助', thanks: '谢谢反馈', again: '重新回答', openSrc: '打开来源：{x}',
      cit1: '任务 AT-41', cit1s: '法务确认条款，已阻塞 2 天', cit2: '#产品 · 陈屿', cit2s: '等法务回复后再改措辞', cit3: '会话 · 小析', cit3s: 'Lumen v3 价格变化整理',
      confirmT: '暂停所有智能体？', confirmD: '3 个智能体会在当前步骤结束后暂停，进行中的审批不受影响。可以随时恢复。', cancel: '取消', pauseAll: '全部暂停', paused: '已暂停 3 个智能体', undo: '撤销', theme: '已切换主题'
    },
    en: {
      title: 'Command palette', demo: 'Demo state', sSug: 'Suggestions', sSearch: 'Search', sAi: 'AI answer', sNone: 'No results', sLim: 'Limited access',
      ph: 'Search pages, tasks, chat and sessions, or type > for commands', scope: 'Scope', sAll: 'All', sPage: 'Pages', sTask: 'Tasks', sChat: 'Chat', sSess: 'Sessions',
      gRecent: 'Recent', gNav: 'Go to', gCreate: 'Create', gCmd: 'Commands', gPage: 'Pages', gTask: 'Tasks', gChat: 'Chat', gSess: 'Sessions', gAi: 'Ask AI',
      p_home: 'Today', p_inbox: 'Inbox', p_planner: 'Planner', p_chat: 'Chat', p_projects: 'Projects & tasks', p_goals: 'Goals', p_auto: 'Automations', p_sig: 'Signals', p_dash: 'Dashboards', p_set: 'Settings',
      c_task: 'New task', c_proj: 'New project', c_auto: 'New automation', c_goal: 'New goal', x_theme: 'Switch theme', x_lang: 'Switch language', x_pause: 'Pause all agents', x_keys: 'Show shortcuts', x_pauseD: 'Every running agent pauses after its current step',
      t1: 'Approval: send renewal contract to 3 customers', t2: 'Confirm Atlas pricing page terms', t3: 'Update renewal notes in the help center', t4: 'Renewal rule: alert when below 90%',
      m1: 'Chen Yu: should pricing wait for legal to confirm?', m1c: '#product', m2: 'Alan: the renewal contract draft is ready for approval', m2c: '#general', m3: 'Xiaoxi: Lumen v3 price changes are summarised', m3c: '#product',
      s1: 'Alan · Renewal contract draft (run #2)', s2: 'Xiaoxi · Competitor research', s1d: 'Today 09:13', s2d: 'Yesterday 17:40',
      askAi: 'Ask AI: {q}', askHint: 'Answers from content you can access, with sources', recent: 'Just opened', opened: 'Opened: {x}', ran: 'Ran: {x}', created: 'Created: {x}', navTo: 'Go to {x}',
      hNav: 'Move', hRun: 'Run', hAi: 'Ask AI', hScope: 'Switch scope', hClose: 'Close', hOpen: 'Open palette', closedHint: 'The palette is closed. Press ⌘K or use the button to reopen it.',
      noneT: 'Nothing found for “{q}”', noneD: 'Try another keyword, or ask AI. Search only covers content you may view.', limited: '{n} results hidden because you cannot access them', limitedD: 'From private channels and other people’s private sessions. You will not see their titles or that they exist.',
      aiTitle: 'AI answer', aiQ: 'Why is the Atlas pricing page blocked?', thinking: 'Searching content you can access…', streaming: 'Answering…',
      aiA1: 'The Atlas pricing page is blocked because legal has not confirmed the price clause 4.2', aiA2: ', which has taken more than 2 days.', aiA3: 'Chen Yu suggested waiting for legal before rewording the page', aiA4: ', and Xiaoxi has summarised Lumen v3’s new prices for reference', aiA5: '. Next: nudge legal, or publish a version without prices first.',
      cites: 'Sources', scopeNote: 'The answer only cites content you can view.', excluded: '{n} more items from private channels were excluded', copy: 'Copy answer', copied: 'Answer copied', good: 'Helpful', bad: 'Not helpful', thanks: 'Thanks for the feedback', again: 'Answer again', openSrc: 'Open source: {x}',
      cit1: 'Task AT-41', cit1s: 'Legal confirms terms, blocked 2 days', cit2: '#product · Chen Yu', cit2s: 'Wait for legal before rewording', cit3: 'Session · Xiaoxi', cit3s: 'Lumen v3 price change summary',
      confirmT: 'Pause all agents?', confirmD: '3 agents pause after their current step. Pending approvals are unaffected. You can resume any time.', cancel: 'Cancel', pauseAll: 'Pause all', paused: '3 agents paused', undo: 'Undo', theme: 'Theme switched'
    }
  });

  var PAGES = [['p_home', 'home', 'home'], ['p_inbox', 'inbox', 'inbox'], ['p_planner', 'calendar-clock', 'planner'], ['p_chat', 'message', 'chat'], ['p_projects', 'folder', 'projects'], ['p_goals', 'target', 'goals'], ['p_auto', 'workflow', 'automations'], ['p_sig', 'radar', 'signals'], ['p_dash', 'bar-chart', 'dashboards'], ['p_set', 'settings', 'settings']];
  var CREATE = [['c_task', 'plus', 'N'], ['c_proj', 'folder', ''], ['c_auto', 'workflow', ''], ['c_goal', 'target', '']];
  var CMDS = [['x_theme', 'sun', '⌘ ⇧ L'], ['x_lang', 'languages', ''], ['x_pause', 'pause', '', 'danger'], ['x_keys', 'keyboard', '?']];
  var TASKS = [['t1', 'CS-128'], ['t2', 'AT-41'], ['t3', 'CS-131'], ['t4', 'CS-129']];
  var CHATS = [['m1', 'm1c'], ['m2', 'm2c'], ['m3', 'm3c']];
  var SESS = [['s1', 's1d'], ['s2', 's2d']];

  SC.css('command-palette', `
button.row{border:0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);font:inherit}
.cp-bg{padding:32px;max-width:var(--dsx-page-max);margin:0 auto;opacity:.6}.cp-bg h2{margin:0 0 12px;font-size:var(--dsx-fs-page);line-height:var(--dsx-lh-page)}
.cp-ov{position:absolute;inset:0;z-index:60;background:var(--dsw-alias-bg-mask-1);display:flex;justify-content:center;align-items:flex-start;padding:9vh 12px 12px}
.cp-demo{position:absolute;z-index:61;top:10px;right:12px;left:260px;display:flex;justify-content:center;pointer-events:none}.cp-demo>div{pointer-events:auto;display:flex;align-items:center;gap:8px;padding:4px 8px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-3);box-shadow:var(--dsw-elevation-panel);font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);max-width:100%}.cp-demo .seg{overflow:auto;scrollbar-width:none;min-width:0;background:transparent;padding:0}.cp-demo span.l{white-space:nowrap}.cp-demo .seg button{white-space:nowrap;flex:none}
.cp-box{background:var(--dsw-alias-bg-layer-3);display:flex;flex-direction:column;width:min(680px,100%);max-height:calc(100% - 24px);margin-top:36px;padding:0;border-radius:var(--dsw-radius-xl);overflow:hidden}
.cp-in{display:flex;align-items:center;gap:10px;height:52px;padding:0 16px;flex:none}.cp-in input{flex:1;min-width:0;border:0;outline:0;background:transparent;font:inherit;font-size:var(--dsx-fs-title);color:var(--dsw-alias-label-primary);height:100%}.cp-in input::placeholder{color:var(--dsw-alias-label-tertiary)}
.cp-sc{display:flex;gap:4px;padding:0 12px 8px;overflow-x:auto;scrollbar-width:none;flex:none}.cp-sc .pill{flex:none}
.cp-list{flex:1;min-height:0;overflow:auto;padding:4px;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);scrollbar-width:thin}
.cp-g{padding:10px 8px 4px;font-size:var(--dsx-fs-meta);line-height:var(--dsx-lh-meta);font-weight:var(--dsx-fw-medium);color:var(--dsw-alias-label-tertiary)}
.cp-i{display:flex;align-items:center;gap:10px;min-height:40px;padding:4px 8px;border-radius:var(--dsw-radius-md);cursor:pointer;font-size:var(--dsx-fs-dense)}.cp-i[aria-selected="true"]{background:var(--dsw-alias-interactive-bg-hover)}.cp-i .tx{display:block;min-width:0;flex:1}.cp-i .tx>span:first-child{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:var(--dsx-fs-body)}.cp-i .sub{display:block;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);line-height:1.35}.cp-i .go{opacity:0;color:var(--dsw-alias-label-tertiary);display:flex;gap:4px;align-items:center;font-size:var(--dsx-fs-meta)}.cp-i[aria-selected="true"] .go{opacity:1}.cp-i .kb{font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary)}
.cp-box mark{background:var(--dsw-alias-state-business-tertiary);color:inherit;border-radius:3px;padding:0 1px}
.cp-foot{display:flex;gap:16px;align-items:center;padding:8px 16px;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);flex:none}.cp-foot span{display:inline-flex;gap:4px;align-items:center}
.cp-lim{margin:6px}
.cp-ai{padding:12px 12px 8px;display:flex;flex-direction:column;gap:12px}.cp-ai .q{font-size:var(--dsx-fs-dense);color:var(--dsw-alias-label-secondary);display:flex;gap:8px;align-items:center}.cp-ai .a{font-size:var(--dsx-fs-body);line-height:1.75}.cp-cite{all:unset;cursor:pointer;display:inline-grid;place-items:center;min-width:16px;height:16px;border-radius:8px;background:var(--dsw-alias-state-business-tertiary);color:var(--dsw-alias-state-business-primary);font-size:var(--dsx-fs-caption);font-weight:var(--dsx-fw-medium);vertical-align:1px;margin:0 2px;padding:0 3px;box-sizing:border-box;font-variant-numeric:tabular-nums}.cp-cite:hover,.cp-cite.on{background:var(--dsw-alias-brand-accent);color:#fff}.cp-cite:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:1px}
.cp-sr .n{width:16px;text-align:center;color:var(--dsw-alias-label-tertiary);font-size:var(--dsx-fs-meta);font-variant-numeric:tabular-nums}.cp-sr.on{background:var(--dsw-specific-sidebar-nav-item-active)}.cp-sr:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:-2px}
.cp-caret{display:inline-block;width:6px;height:1em;background:var(--dsw-alias-brand-accent);vertical-align:-2px;margin-left:2px;animation:cp-bl 1s steps(1) infinite}@keyframes cp-bl{50%{opacity:0}}@media (prefers-reduced-motion:reduce){.cp-caret{animation:none}}
.cp-af{display:flex;gap:6px;align-items:center;flex-wrap:wrap}.cp-excl{display:flex;gap:6px;align-items:center;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary)}.cp-excl .ic{width:14px;height:14px}
.cp-closed{display:grid;place-items:center;gap:12px;padding:80px 20px;text-align:center;color:var(--dsw-alias-label-secondary)}
.cp-w.is-narrow .cp-bg{display:none}.cp-w.is-narrow .cp-box{max-height:calc(100% - 120px);margin-top:28px}.cp-w.is-narrow .cp-ov{padding-top:6vh}.cp-w.is-narrow .cp-demo{top:6px;left:12px}.cp-w.is-narrow .cp-foot span:nth-child(n+3){display:none}.cp-w.is-narrow .cp-i{min-height:48px}.cp-w.is-narrow .cp-sc .pill{height:44px}.cp-w.is-narrow .btn--sm,.cp-w.is-narrow .iconbtn{min-height:36px}
`);

  function hl(text, q) { text = String(text); if (!q) return esc(text); var i = text.toLowerCase().indexOf(q.toLowerCase()); if (i < 0) return esc(text); return esc(text.slice(0, i)) + '<mark>' + esc(text.slice(i, i + q.length)) + '</mark>' + esc(text.slice(i + q.length)); }

  SC.register({
    id: 'command-palette', group: 'system', icon: 'command', title: { zh: '命令面板 ⌘K', en: 'Command palette ⌘K' },
    desc: { zh: '导航、创建、命令与跨页面/任务/对话/会话搜索，以及仅限提问者权限的 AI 引用回答', en: 'Navigation, creation, commands and search across pages, tasks, chat and sessions, with an AI answer limited to the asker’s access' }, keywords: 'command palette cmdk search ai citations 命令面板 搜索',
    render: function (el) {
      var mode = 'sug', open = true, q = '', scope = 'all', sel = 0, items = [], aiState = 'idle', aiText = 0, aiTimer = null, citeOn = null, content, shell, ov = null, box;
      var segs = [['sug', 'sSug'], ['search', 'sSearch'], ['ai', 'sAi'], ['none', 'sNone'], ['lim', 'sLim']];
      function setMode(m) {
        mode = m; open = true; clearTimeout(aiTimer); aiState = 'idle'; aiText = 0; citeOn = null;
        q = { sug: '', search: '定价', ai: S('aiQ'), none: 'zzqx', lim: '续约' }[m]; if (SC.state.lang === 'en') q = { sug: '', search: 'pric', ai: S('aiQ'), none: 'zzqx', lim: 'renew' }[m];
        scope = 'all'; sel = 0; if (m === 'ai') startAi(); paint();
      }
      function match(s, k) { return !q || s.toLowerCase().indexOf(q.toLowerCase()) >= 0 || (k && k.toLowerCase().indexOf(q.toLowerCase()) >= 0); }
      function isAsk() { return /[?？]\s*$/.test(q.trim()) || /^(why|how|what|怎么|为什么)/i.test(q.trim()) || mode === 'ai'; }
      function build() {
        items = []; var out = '', cmdMode = q.charAt(0) === '>', qq = cmdMode ? q.slice(1).trim() : q.trim();
        function group(label, rows) { if (!rows.length) return; out += '<div class="cp-g">' + esc(label) + '</div>'; rows.forEach(function (r) { items.push(r); out += rowHTML(r, items.length - 1); }); }
        function rowHTML(r, i) { return '<div class="cp-i" role="option" id="cp-o' + i + '" data-i="' + i + '" aria-selected="' + (i === sel) + '">' + I(r.ic, 16) + '<span class="tx"><span>' + hl(r.t, qq) + '</span>' + (r.sub ? '<span class="sub">' + esc(r.sub) + '</span>' : '') + '</span>' + (r.kb ? '<span class="kb">' + esc(r.kb) + '</span>' : '') + '<span class="go">' + esc(S('hRun')) + ' ' + U.kbd('↵') + '</span></div>'; }
        var inScope = function (k) { return scope === 'all' || scope === k; };
        if (cmdMode) { group(S('gCmd'), CMDS.filter(function (c) { return !qq || S(c[0]).toLowerCase().indexOf(qq.toLowerCase()) >= 0; }).map(function (c) { return { t: S(c[0]), ic: c[1], kb: c[2], cmd: c[0], sub: c[0] === 'x_pause' ? S('x_pauseD') : '' }; })); }
        else if (!qq) {
          group(S('gRecent'), [{ t: S('t1'), ic: 'check-square', sub: 'CS-128', task: 1 }, { t: S('p_projects'), ic: 'folder', page: 'projects', sub: S('recent') }]);
          group(S('gNav'), PAGES.slice(0, 6).map(function (p) { return { t: S(p[0]), ic: p[1], page: p[2] }; }));
          group(S('gCreate'), CREATE.map(function (c) { return { t: S(c[0]), ic: c[1], kb: c[2], create: c[0] }; }));
          group(S('gCmd'), CMDS.slice(0, 3).map(function (c) { return { t: S(c[0]), ic: c[1], kb: c[2], cmd: c[0], sub: c[0] === 'x_pause' ? S('x_pauseD') : '' }; }));
        } else {
          if (isAsk() || (qq.length > 1)) group(S('gAi'), [{ t: S('askAi', { q: qq }), ic: 'sparkles', ask: 1, sub: S('askHint'), kb: '⌘ ↵', ai: 1 }]);
          if (inScope('page')) group(S('gPage'), PAGES.filter(function (p) { return match(S(p[0])); }).map(function (p) { return { t: S(p[0]), ic: p[1], page: p[2] }; }));
          if (inScope('task')) group(S('gTask'), TASKS.filter(function (t) { return match(S(t[0]), t[1]); }).map(function (t) { return { t: S(t[0]), ic: 'check-square', sub: t[1] + ' · ' + S('p_projects'), task: 1 }; }));
          if (inScope('chat')) group(S('gChat'), CHATS.filter(function (c) { return match(S(c[0])); }).map(function (c) { return { t: S(c[0]), ic: 'message', sub: S(c[1]), chat: 1 }; }));
          if (inScope('sess')) group(S('gSess'), SESS.filter(function (s) { return match(S(s[0])); }).map(function (s) { return { t: S(s[0]), ic: 'bot', sub: S(s[1]), sess: 1 }; }));
        }
        return out;
      }
      function aiHTML() {
        var parts = [['aiA1', 1], ['aiA2'], ['aiA3', 2], ['aiA4', 3], ['aiA5']], full = '', shown = 0;
        var total = parts.reduce(function (a, p) { return a + S(p[0]).length; }, 0), left = aiState === 'done' ? total : aiText, html = '';
        parts.forEach(function (p) { var s = S(p[0]); if (left <= 0) return; var take = s.slice(0, left); left -= s.length; html += esc(take); if (p[1] && take.length === s.length) html += '<button class="cp-cite' + (citeOn === p[1] ? ' on' : '') + '" type="button" data-cite="' + p[1] + '" aria-label="' + esc(S('openSrc', { x: S('cit' + p[1]) })) + '">' + p[1] + '</button>'; });
        var h = '<div class="cp-ai" aria-live="polite"><div class="q">' + I('sparkles', 14) + '<b style="font-weight:500;color:var(--dsw-alias-label-primary)">' + esc(q) + '</b></div>';
        if (aiState === 'think') h += '<div class="hstack gap-2"><span class="dot dot--info" style="animation:cp-bl 1s steps(1) infinite"></span><span class="c-2 t-dense">' + esc(S('thinking')) + '</span></div>';
        else h += '<div class="a">' + html + (aiState === 'stream' ? '<span class="cp-caret"></span>' : '') + '</div>';
        if (aiState === 'done') {
          h += '<div><div class="sec-head" style="padding-top:0"><span class="t-title">' + esc(S('cites')) + '</span></div><div class="rows">' + [1, 2, 3].map(function (n) { return '<button class="row cp-sr' + (citeOn === n ? ' on' : '') + '" type="button" data-src="' + n + '" style="min-height:44px"><span class="n">' + n + '</span>' + I(n === 1 ? 'check-square' : n === 2 ? 'message' : 'bot') + '<span class="row__main"><span class="row__title">' + esc(S('cit' + n)) + '</span><span class="row__sub">' + esc(S('cit' + n + 's')) + '</span></span></button>'; }).join('') + '</div></div>' +
            '<div class="cp-excl">' + I('lock', 14) + '<span>' + esc(S('scopeNote')) + ' ' + esc(S('excluded', { n: 2 })) + '</span></div><div class="cp-af"><button class="btn btn--outline btn--sm" type="button" data-copy>' + I('copy', 14) + esc(S('copy')) + '</button><button class="iconbtn" type="button" data-fb="up" aria-label="' + esc(S('good')) + '" title="' + esc(S('good')) + '">' + I('check', 14) + '</button><button class="iconbtn" type="button" data-fb="down" aria-label="' + esc(S('bad')) + '" title="' + esc(S('bad')) + '">' + I('x', 14) + '</button><span class="grow"></span><button class="btn btn--ghost btn--sm" type="button" data-again>' + I('refresh', 14) + esc(S('again')) + '</button></div>';
        }
        return h + '</div>';
      }
      function listHTML() {
        if (aiState !== 'idle') return aiHTML();
        var qq = q.trim(), h = build();
        if (q && q.charAt(0) !== '>' && !items.filter(function (x) { return !x.ai; }).length) { items = items.filter(function (x) { return x.ai; }); h = items.length ? '<div class="cp-g">' + esc(S('gAi')) + '</div><div class="cp-i" role="option" id="cp-o0" data-i="0" aria-selected="true">' + I('sparkles', 16) + '<span class="tx"><span>' + esc(S('askAi', { q: qq })) + '</span><span class="sub">' + esc(S('askHint')) + '</span></span>' + U.kbd('⌘ ↵') + '</div>' : ''; h += '<div class="empty" style="padding:24px 20px">' + I('search', 20, 'ic--lg') + '<div class="t-title">' + esc(S('noneT', { q: qq })) + '</div><div style="max-width:40ch">' + esc(S('noneD')) + '</div></div>'; }
        if (mode === 'lim' && q) h += '<div class="notice cp-lim">' + I('lock') + '<div><b style="font-weight:500">' + esc(S('limited', { n: 4 })) + '</b><br>' + esc(S('limitedD')) + '</div></div>';
        return h;
      }
      function startAi() { clearTimeout(aiTimer); aiState = 'think'; aiText = 0; paint(); aiTimer = setTimeout(function () { aiState = 'stream'; tick(); }, 800); }
      function tick() { if (!box || !box.isConnected) return; aiText += 3; var total = ['aiA1', 'aiA2', 'aiA3', 'aiA4', 'aiA5'].reduce(function (a, k) { return a + S(k).length; }, 0); if (aiText >= total) { aiState = 'done'; paint(); return; } var a = $('.cp-ai .a', box); if (a) { var tmp = document.createElement('div'); tmp.innerHTML = aiHTML(); a.innerHTML = $('.a', tmp).innerHTML; } aiTimer = setTimeout(tick, 28); }
      function paint() {
        if (!open) { content.innerHTML = '<div class="cp-closed">' + I('command', 20, 'ic--lg') + '<div style="max-width:42ch">' + esc(S('closedHint')) + '</div><button class="btn btn--primary" type="button" data-open>' + I('search', 14) + esc(S('hOpen')) + U.kbd('⌘ K') + '</button></div>'; ov = null; return; }
        var hadFocus = box && box.contains(document.activeElement);
        var scopes = [['all', 'sAll'], ['page', 'sPage'], ['task', 'sTask'], ['chat', 'sChat'], ['sess', 'sSess']];
        var list = listHTML();
        content.innerHTML = '<div class="cp-bg" aria-hidden="true"><h2>' + esc(S('p_home')) + '</h2><div class="rows">' + [1, 2, 3, 4, 5].map(function (i) { return '<div class="row">' + I('check-square') + '<span class="row__main"><span class="row__title" style="font-weight:400">' + esc(S('t' + Math.min(i, 4))) + '</span></span></div>'; }).join('') + '</div></div>' +
          '<div class="cp-ov" id="cp-ov"><div class="menu cp-box" role="dialog" aria-modal="true" aria-label="' + esc(S('title')) + '"><div class="cp-in">' + I(aiState !== 'idle' ? 'sparkles' : 'search', 16, 'ic--ink') + '<input id="cp-in" type="text" role="combobox" aria-expanded="true" aria-controls="cp-list" aria-activedescendant="cp-o' + sel + '" placeholder="' + esc(S('ph')) + '" value="' + esc(q) + '" autocomplete="off" spellcheck="false">' + U.kbd('esc') + '</div>' +
          '<div class="cp-sc" role="group" aria-label="' + esc(S('scope')) + '">' + scopes.map(function (s) { return '<button class="pill" type="button" data-sc="' + s[0] + '" aria-pressed="' + (scope === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div><div class="cp-list" id="cp-list" role="listbox">' + list + '</div><div class="cp-foot"><span>' + U.kbd('↑') + U.kbd('↓') + ' ' + esc(S('hNav')) + '</span><span>' + U.kbd('↵') + ' ' + esc(S('hRun')) + '</span><span>' + U.kbd('⌘ ↵') + ' ' + esc(S('hAi')) + '</span><span>' + U.kbd('tab') + ' ' + esc(S('hScope')) + '</span></div></div></div>';
        box = $('.cp-box', content);
        if (hadFocus || mode) { var inp = $('#cp-in', content); if (inp && (hadFocus || true)) { inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); } }
        mark();
      }
      function mark() { $$('.cp-i', content).forEach(function (n) { var on = +n.dataset.i === sel; n.setAttribute('aria-selected', on); if (on) { var i = $('#cp-in', content); if (i) i.setAttribute('aria-activedescendant', n.id); n.scrollIntoView({ block: 'nearest' }); } }); }
      function run(i) {
        var it = items[i]; if (!it) return;
        if (it.ask) { startAi(); return; }
        if (it.cmd === 'x_pause') {
          SC.dialog({ title: S('confirmT'), desc: S('confirmD'), alert: true, actions: [{ label: S('cancel'), value: false }, { label: S('pauseAll'), value: 'y', tone: 'danger' }] }).then(function (v) { if (v === 'y') SC.toast({ title: S('paused'), tone: 'warning', action: { label: S('undo') } }); });
          return;
        }
        if (it.cmd === 'x_theme') { SC.setTheme(document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark'); SC.toast({ title: S('theme'), tone: 'info' }); return; }
        if (it.cmd === 'x_lang') { SC.setLang(SC.state.lang === 'zh' ? 'en' : 'zh'); return; }
        if (it.cmd) { SC.toast({ title: S('ran', { x: it.t }), tone: 'info' }); return; }
        if (it.create) { SC.toast({ title: S('created', { x: it.t }), tone: 'success', action: { label: S('undo') } }); open = false; paint(); return; }
        SC.toast({ title: S('opened', { x: it.t }), tone: 'info' }); open = false; paint();
      }
      content = SC.mountShell(el, { active: 'home', title: S('title'), actions: '' });
      var ro = new ResizeObserver(function () { shell.classList.toggle('is-narrow', shell.getBoundingClientRect().width < 760); });
      shell = $('.app', el) || el; shell.style.position = 'relative'; shell.classList.add('cp-w');
      var demoBar = document.createElement('div'); demoBar.className = 'cp-demo';
      function demoHTML() { demoBar.innerHTML = '<div><span class="l">' + esc(S('demo')) + '</span><div class="seg" role="group">' + segs.map(function (s) { return '<button type="button" data-dm="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div>'; }
      demoHTML(); shell.appendChild(demoBar); setMode('sug'); ro.observe(shell);

      el.addEventListener('click', function (e) {
        var b = e.target.closest('button,.cp-i,#cp-ov'); if (!b) return;
        if (b.dataset.dm) { setMode(b.dataset.dm); demoHTML(); return; }
        if (b.hasAttribute('data-open')) { open = true; paint(); return; }
        if (b.dataset.sc) { scope = b.dataset.sc; sel = 0; paint(); return; }
        if (b.dataset.i != null && b.classList.contains('cp-i')) { run(+b.dataset.i); return; }
        if (b.dataset.cite || b.dataset.src) { citeOn = +(b.dataset.cite || b.dataset.src); paint(); SC.toast({ title: S('openSrc', { x: S('cit' + citeOn) }), desc: S('cit' + citeOn + 's'), tone: 'info' }); return; }
        if (b.hasAttribute('data-copy')) { SC.toast({ title: S('copied'), tone: 'success' }); return; }
        if (b.dataset.fb) { SC.toast({ title: S('thanks'), tone: 'success' }); return; }
        if (b.hasAttribute('data-again')) { startAi(); return; }
        if (b.id === 'cp-ov' && e.target === b) { open = false; paint(); }
      });
      el.addEventListener('mousemove', function (e) { var it = e.target.closest && e.target.closest('.cp-i'); if (it && +it.dataset.i !== sel) { sel = +it.dataset.i; mark(); } });
      el.addEventListener('input', function (e) { if (e.target.id === 'cp-in') { q = e.target.value; sel = 0; if (aiState !== 'idle') { clearTimeout(aiTimer); aiState = 'idle'; } var pos = e.target.selectionStart; var l = $('#cp-list', content); l.innerHTML = listHTML(); mark(); } });
      function key(e) {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); e.stopImmediatePropagation(); open = !open; if (open) { q = ''; mode = 'sug'; demoHTML(); } paint(); return; }
        if (!open || !box || !box.contains(document.activeElement)) return;
        if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); mark(); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
        else if (e.key === 'Enter') { e.preventDefault(); if (e.metaKey || e.ctrlKey) { if (q.trim()) startAi(); } else if (aiState === 'idle') run(sel); }
        else if (e.key === 'Tab' && document.activeElement.id === 'cp-in') { e.preventDefault(); var order = ['all', 'page', 'task', 'chat', 'sess'], i = order.indexOf(scope); scope = order[(i + (e.shiftKey ? 4 : 1)) % 5]; sel = 0; aiState = 'idle'; var inp = $('#cp-in', content); q = inp.value; paint(); }
        else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); if (aiState !== 'idle') { clearTimeout(aiTimer); aiState = 'idle'; paint(); } else if (q) { q = ''; sel = 0; paint(); } else { open = false; paint(); var ob = $('[data-open]', content); if (ob) ob.focus(); } }
      }
      window.addEventListener('keydown', key, true);
      return function () { window.removeEventListener('keydown', key, true); clearTimeout(aiTimer); ro.disconnect(); };
    }
  });
})();
