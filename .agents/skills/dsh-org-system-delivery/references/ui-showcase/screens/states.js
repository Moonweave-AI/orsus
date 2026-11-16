/* States: loading skeleton rows, empty, error with retry, offline, permission denied, rate limit, budget, paused and a windowed large list.
   Every specimen is live: retry runs a simulated request, reconnect flushes the queue, access request sends. Specimens are plain content on the canvas. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$;
  var S = SC.strings('sx', {
    zh: {
      title: '状态目录', lead: '每个异步界面都要有加载、空、错误三种状态，并说明数据是否安全。这里的按钮都可以点击。',
      g_load: '加载', g_empty: '空', g_err: '错误', g_off: '离线', g_perm: '没有权限', g_rate: '限流', g_budget: '预算用尽', g_pause: '智能体暂停', g_big: '大列表',
      d_load: '用骨架行保持布局不跳动，不单独使用转圈。超过 3 秒要说明原因。', d_empty: '一句话说明下一步，加一个主要动作。', d_err: '说明发生了什么、数据是否安全，并提供重试。', d_off: '改动先保存在本机，重新联网自动同步。', d_perm: '说明谁能授权，并提供申请入口。', d_rate: '给出倒计时并自动重试，也允许立即重试。', d_budget: '停止执行以免超限，进行中的工作已保存。', d_pause: '保留上下文，说明谁在何时暂停，并能一键恢复。', d_big: '只渲染可见的行，滚动时复用；顶部显示总数。',
      ldT: '正在加载任务…', ldDone: '显示加载完成', ldSlow: '比平时慢，仍在加载。你可以继续浏览其他页面。', replay: '重新演示',
      emT: '还没有任务', emD: '在这个项目里创建第一个任务，或者让小析根据目标拆解。', emA: '新建任务', emB: '让小析拆解', created: '已创建示例任务',
      erT: '无法加载任务', erD: '服务暂时没有响应。你的数据是安全的，没有任何改动丢失。', erCode: '错误码 E-5031 · 14:32:08', retry: '重试', retrying: '正在重试…', ok: '已恢复', okD: '任务已重新加载',
      ofT: '你已离线', ofD: '改动会先保存在本机，重新联网后自动同步。', ofQ: '{n} 项改动等待同步', ofBtn: '模拟恢复网络', ofBack: '已重新联网，{n} 项改动已同步',
      pmT: '你没有查看这个项目的权限', pmD: '“Atlas 发布”仅对发布小组开放。向项目负责人申请访问。', pmA: '申请访问', pmB: '返回', pmSent: '申请已发送，等待周明远审批',
      rtT: '请求过于频繁', rtD: '为保护服务稳定，请稍候。倒计时结束后会自动重试。', rtS: '{s} 秒后自动重试', rtNow: '现在重试', rtOk: '已重试成功',
      bgT: '本月预算已用尽', bgD: '小析已停止执行，避免超出 ¥2,000 的上限。进行中的任务已保存。', bgA: '追加预算', bgB: '切换轻量模型', bgDone: '已追加 ¥500，小析将继续',
      pzT: '夜巡已暂停', pzD: '由林知夏在 14:05 暂停。当前任务和上下文已保留，3 个定时运行已跳过。', pzA: '恢复运行', pzOn: '夜巡已恢复，从“扫描日志”继续',
      bigCount: '{n} 项任务', bigRendered: '当前渲染 {r} 行', bigRow: '任务 {i}', bigOwner: '负责人 小析'
    },
    en: {
      title: 'States', lead: 'Every async surface needs loading, empty and error states, and says whether data is safe. The buttons here are live.',
      g_load: 'Loading', g_empty: 'Empty', g_err: 'Error', g_off: 'Offline', g_perm: 'Permission denied', g_rate: 'Rate limited', g_budget: 'Budget exhausted', g_pause: 'Agent paused', g_big: 'Large list',
      d_load: 'Skeleton rows keep layout stable; never a lone spinner. Explain the delay after 3 seconds.', d_empty: 'One sentence about the next step and one primary action.', d_err: 'Say what happened, whether data is safe, and offer retry.', d_off: 'Edits stay on this device and sync on reconnect.', d_perm: 'Name who can grant access and give an entry to ask.', d_rate: 'Show a countdown and retry automatically; allow retrying now.', d_budget: 'Stop to stay under the limit; work in progress is saved.', d_pause: 'Keep context, say who paused it and when, and resume in one click.', d_big: 'Render only visible rows and reuse them on scroll; show the total on top.',
      ldT: 'Loading tasks…', ldDone: 'Show loaded', ldSlow: 'Slower than usual, still loading. You can keep browsing.', replay: 'Replay',
      emT: 'No tasks yet', emD: 'Create the first task in this project, or let Xiaoxi break the goal down.', emA: 'New task', emB: 'Ask Xiaoxi to break down', created: 'Sample task created',
      erT: 'Could not load tasks', erD: 'The service is not responding. Your data is safe and no changes were lost.', erCode: 'Error E-5031 · 14:32:08', retry: 'Retry', retrying: 'Retrying…', ok: 'Recovered', okD: 'Tasks reloaded',
      ofT: 'You are offline', ofD: 'Changes are saved on this device and sync when you reconnect.', ofQ: '{n} changes waiting to sync', ofBtn: 'Simulate reconnect', ofBack: 'Back online, {n} changes synced',
      pmT: 'You do not have access to this project', pmD: '“Atlas launch” is limited to the launch group. Ask the project owner for access.', pmA: 'Request access', pmB: 'Go back', pmSent: 'Request sent, awaiting Zhou Mingyuan',
      rtT: 'Too many requests', rtD: 'To keep the service stable, please wait. It retries automatically when the countdown ends.', rtS: 'Retrying in {s}s', rtNow: 'Retry now', rtOk: 'Retried and succeeded',
      bgT: 'Monthly budget used up', bgD: 'Xiaoxi stopped working to stay under the ¥2,000 limit. Work in progress is saved.', bgA: 'Add budget', bgB: 'Switch to light model', bgDone: 'Added ¥500; Xiaoxi will continue',
      pzT: 'Night Watch is paused', pzD: 'Paused by Lin Zhixia at 14:05. The current task and context are kept; 3 scheduled runs were skipped.', pzA: 'Resume', pzOn: 'Night Watch resumed from “Scan logs”',
      bigCount: '{n} tasks', bigRendered: '{r} rows rendered', bigRow: 'Task {i}', bigOwner: 'Owner Xiaoxi'
    }
  });
  SC.css('states',
    '.sx{display:grid;grid-template-columns:200px minmax(0,1fr);gap:16px 40px;padding:28px 0;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.sx:first-of-type{border-top:0}' +
    '.sx__t{font-size:14px;line-height:22px;font-weight:500}.sx__n{font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary);max-width:30ch;margin-top:4px}' +
    '.sx__d{min-width:0;max-width:520px}' +
    '.stx{display:flex;flex-direction:column;align-items:flex-start;gap:6px}.stx>.ic{margin-bottom:4px}.stx h3{margin:0;font-size:14px;line-height:22px;font-weight:500}.stx p{margin:0;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}.stx .t-meta{margin-top:2px}.stx .hstack{margin-top:10px}' +
    '.stx--ok>.ic{color:var(--dsw-alias-state-success-primary)}.stx--bad>.ic{color:var(--dsw-alias-state-error-primary)}.stx--warn>.ic{color:var(--dsw-alias-state-warn-primary)}.stx--info>.ic{color:var(--dsw-alias-brand-accent)}' +
    '.sk{display:grid;grid-template-columns:28px minmax(0,1fr) 56px;gap:12px;align-items:center;min-height:44px;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}.sk .skel:first-child{height:28px;border-radius:50%}.sk .skel{animation:sxp 1.4s var(--ds-ease-in-out) infinite}@keyframes sxp{50%{opacity:.5}}' +
    '.sk-wrap{border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.sk-note{display:flex;gap:8px;align-items:center;font-size:13px;color:var(--dsw-alias-label-secondary);padding-bottom:10px}' +
    '.sx-code{font-family:var(--ds-font-family-code);font-size:12px;color:var(--dsw-alias-label-tertiary)}' +
    '.big{height:288px;overflow:auto;position:relative;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.big__in{position:relative}.big .row{position:absolute;left:0;right:0;margin:0;width:100%;box-sizing:border-box;min-height:0}' +
    '@media(max-width:820px){.sx{grid-template-columns:minmax(0,1fr)}.sx__n{max-width:none}}@media(max-width:520px){.sx .btn,.sx .btn--sm{min-height:44px}}');

  SC.register({
    id: 'states', group: 'system', frame: false, icon: 'layers', wide: true, title: { zh: '状态目录', en: 'States' },
    desc: { zh: '加载骨架、空、错误、离线、无权限、限流、预算用尽、智能体暂停与大列表', en: 'Loading skeleton, empty, error, offline, permission denied, rate limit, budget, paused and large list' }, keywords: 'loading empty error offline permission skeleton large list',
    render: function (el) {
      var st, timers = [], tick = null;
      function reset() { st = { load: 0, empty: 0, err: 0, off: 0, perm: 0, rate: 0, budget: 0, pause: 0, cd: 8 }; }
      reset();
      function later(fn, ms) { timers.push(setTimeout(fn, ms)); }
      function btn(a, label, cls, ic, dis) { return '<button class="btn btn--sm ' + (cls || 'btn--outline') + '" type="button" data-a="' + a + '"' + (dis ? ' disabled aria-busy="true"' : '') + '>' + (ic ? I(ic, 14, ic === 'refresh' && dis ? 'spin' : '') : '') + esc(label) + '</button>'; }
      function again(k) { return btn('reset:' + k, S('replay'), 'btn--ghost', 'refresh'); }
      function stage(icon, tone, title, desc, extra, acts) { return '<div class="stx stx--' + tone + '">' + I(icon, 20) + '<h3>' + esc(title) + '</h3>' + (desc ? '<p>' + esc(desc) + '</p>' : '') + (extra || '') + (acts ? '<div class="hstack gap-2">' + acts + '</div>' : '') + '</div>'; }
      function skel(n) { var h = ''; for (var i = 0; i < n; i++) h += '<div class="sk"><i class="skel"></i><div class="stack gap-2"><i class="skel" style="width:' + (62 - i * 9) + '%"></i><i class="skel" style="width:' + (38 - i * 4) + '%;height:8px"></i></div><i class="skel"></i></div>'; return h; }
      var SP = {
        load: function () { return st.load ? '<div class="rows">' + ['客户成功周报|Customer success weekly report', '整理 Atlas 反馈|Collate Atlas feedback', '续约风险复核|Renewal risk review'].map(function (x) { var p = x.split('|'); return '<div class="row">' + U.status('todo') + '<span class="row__title">' + esc(SC.L(p[0], p[1])) + '</span></div>'; }).join('') + '</div><div class="hstack gap-2" style="margin-top:10px">' + again('load') + '</div>' :
          '<div role="status" aria-label="' + esc(S('ldT')) + '"><div class="sk-note">' + I('refresh', 14, 'spin') + esc(S('ldT')) + '</div><div class="sk-wrap">' + skel(3) + '</div><div class="t-meta" style="margin-top:8px">' + esc(S('ldSlow')) + '</div><div class="hstack gap-2">' + btn('load-done', S('ldDone'), 'btn--ghost', 'check') + '</div></div>'; },
        empty: function () { return st.empty ? stage('check-circle', 'ok', S('created'), '', '', again('empty')) : stage('inbox', 'info', S('emT'), S('emD'), '', btn('empty-new', S('emA'), 'btn--primary', 'plus') + btn('empty-ai', S('emB'), 'btn--outline', 'sparkles')); },
        err: function () { return st.err === 2 ? stage('check-circle', 'ok', S('ok'), S('okD'), '', again('err')) : '<div class="stx stx--bad">' + I('alert-circle', 20) + '<h3>' + esc(S('erT')) + '</h3><p>' + esc(S('erD')) + '</p><span class="sx-code">' + esc(S('erCode')) + '</span><div class="hstack gap-2">' + (st.err === 1 ? btn('err-retry', S('retrying'), 'btn--primary', 'refresh', true) : btn('err-retry', S('retry'), 'btn--primary', 'refresh')) + '</div></div>'; },
        off: function () { return st.off ? stage('globe', 'ok', S('ofBack', { n: 3 }), '', '', again('off')) : stage('wifi-off', 'warn', S('ofT'), S('ofD'), '<div class="hstack gap-2 t-meta" style="margin-top:6px">' + I('clock', 14) + '<span class="num">' + esc(S('ofQ', { n: 3 })) + '</span></div>', btn('off-go', S('ofBtn'), 'btn--outline', 'globe')); },
        perm: function () { return st.perm ? stage('send', 'info', S('pmSent'), '', '', again('perm')) : stage('lock', 'warn', S('pmT'), S('pmD'), '', btn('perm-req', S('pmA'), 'btn--primary') + btn('perm-back', S('pmB'), 'btn--ghost')); },
        rate: function () { return st.rate ? stage('check-circle', 'ok', S('rtOk'), '', '', again('rate')) : stage('timer', 'warn', S('rtT'), S('rtD'), '<div class="num c-warn" style="font-weight:500;margin-top:4px">' + esc(S('rtS', { s: st.cd })) + '</div>', btn('rate-now', S('rtNow'), 'btn--outline')); },
        budget: function () { return st.budget ? stage('check-circle', 'ok', S('bgDone'), '', '', again('budget')) : stage('wallet', 'warn', S('bgT'), S('bgD'), '<div style="width:260px;margin-top:6px">' + U.progress(100, 'warn') + '<div class="t-meta num" style="margin-top:4px">¥2,000 / ¥2,000</div></div>', btn('bg-add', S('bgA'), 'btn--primary') + btn('bg-light', S('bgB'), 'btn--outline')); },
        pause: function () { return st.pause ? stage('play', 'ok', S('pzOn'), '', '', again('pause')) : stage('pause', 'info', S('pzT'), S('pzD'), '', btn('pz-go', S('pzA'), 'btn--primary', 'play')); },
        big: function () { return '<div class="hstack gap-3" style="margin-bottom:8px"><span class="t-dense num">' + esc(S('bigCount', { n: '5,000' })) + '</span><span class="t-meta num end" id="big-r"></span></div><div class="big" tabindex="0" id="big"><div class="big__in" id="big-in"></div></div>'; }
      };
      var KEYS = ['load', 'empty', 'err', 'off', 'perm', 'rate', 'budget', 'pause', 'big'];
      function paint(k) { var n = $('#sx-' + k, el); if (n) { n.innerHTML = SP[k](); if (k === 'big') bigInit(); } }
      function paintAll() { KEYS.forEach(paint); }
      function startCd() {
        if (tick) clearInterval(tick);
        tick = setInterval(function () { if (st.rate) return; st.cd--; if (st.cd <= 0) { st.rate = 1; st.cd = 8; paint('rate'); } else { var n = $('#sx-rate .num', el); if (n) n.textContent = S('rtS', { s: st.cd }); } }, 1000);
      }
      var bigRows = 5000, bigH = 44;
      function bigInit() {
        var box = $('#big', el), inn = $('#big-in', el); if (!box) return;
        var rh = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--dsx-row-h')) || 36; bigH = rh + 8;
        inn.style.height = bigRows * bigH + 'px';
        function draw() {
          var top = box.scrollTop, first = Math.max(0, Math.floor(top / bigH) - 3), last = Math.min(bigRows, Math.ceil((top + box.clientHeight) / bigH) + 3), h = '';
          for (var i = first; i < last; i++) h += '<div class="row" style="top:' + i * bigH + 'px;height:' + bigH + 'px">' + U.status(['todo', 'doing', 'review', 'done'][i % 4]) + '<span class="row__main"><span class="row__title">' + esc(S('bigRow', { i: i + 1 })) + '</span></span><span class="row__meta">' + esc(S('bigOwner')) + '</span></div>';
          inn.innerHTML = h; $('#big-r', el).textContent = S('bigRendered', { r: last - first });
        }
        box.addEventListener('scroll', draw, { passive: true }); draw();
      }
      var head = '<div class="page-head"><div><h1 class="t-display">' + esc(S('title')) + '</h1><p class="sc-lead" style="margin-top:8px">' + esc(S('lead')) + '</p></div></div>';
      el.innerHTML = head + KEYS.map(function (k) { return '<section class="sx"><div><div class="sx__t">' + esc(S('g_' + k)) + '</div><p class="sx__n">' + esc(S('d_' + k)) + '</p></div><div class="sx__d" id="sx-' + k + '"></div></section>'; }).join('');
      paintAll(); startCd();
      el.addEventListener('click', function (e) {
        var b = e.target.closest('[data-a]'); if (!b) return; var a = b.dataset.a;
        if (a.indexOf('reset:') === 0) { var k = a.slice(6); st[k] = 0; if (k === 'rate') st.cd = 8; paint(k); return; }
        if (a === 'load-done') { st.load = 1; paint('load'); return; }
        if (a === 'empty-new' || a === 'empty-ai') { st.empty = 1; paint('empty'); SC.toast({ title: S('created'), tone: 'ok' }); }
        else if (a === 'err-retry') { st.err = 1; paint('err'); later(function () { st.err = 2; paint('err'); }, 1400); }
        else if (a === 'off-go') { st.off = 1; paint('off'); }
        else if (a === 'perm-req') { st.perm = 1; paint('perm'); }
        else if (a === 'perm-back') SC.go('home');
        else if (a === 'rate-now') { st.rate = 1; paint('rate'); }
        else if (a === 'bg-add' || a === 'bg-light') { st.budget = 1; paint('budget'); }
        else if (a === 'pz-go') { st.pause = 1; paint('pause'); }
      });
      return function () { timers.forEach(clearTimeout); if (tick) clearInterval(tick); };
    }
  });
})();
