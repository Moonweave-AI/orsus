/* Onboarding: 4 steps (Space, invite, first agent, done) with validation, skip and a live preview. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('ob', {
    zh: {
      stepOf: '第 {n} 步，共 {m} 步', skip: '跳过设置', back: '上一步', next: '继续', finish: '进入“今天”', later: '稍后再说', saved: '已保存草稿',
      st1: '创建 Space', st2: '邀请成员', st3: '雇用第一个智能体', st4: '准备就绪',
      h1: '先给你的工作空间起个名字', d1: 'Space 是团队、项目、对话与智能体共同生活的地方。之后随时可以修改。', name: 'Space 名称', namePh: '例如：月织科技', nameErr: '请输入 2 到 24 个字符的名称', nameHint: '会显示在侧栏与邀请邮件中',
      kind: '用途', k1: '团队', k1d: '一起推进项目的小组', k2: '公司', k2d: '多个团队与部门', k3: '个人', k3d: '自己的计划与助理', hue: '主题色', hueHint: '每个 Space 有自己的强调色，便于一眼分辨。',
      h2: '邀请一起工作的人', d2: '被邀请的成员会收到邮件。你也可以先自己试用，稍后再邀请。', email: '邮箱', emailPh: 'name@company.com', add: '添加', emailErr: '这看起来不是有效的邮箱', role: '角色', r1: '成员', r2: '管理员', invited: '待邀请', none: '还没有添加成员',
      h3: '雇用你的第一个智能体', d3: '智能体是有名字、有预算、有边界的同事。先从一个开始，观察它的表现。', tpl1: '研究助理', tpl1d: '检索、整理资料，输出带来源的摘要', tpl2: '运营助理', tpl2d: '跟进任务、起草周报、提醒到期事项', tpl3: '代码审阅', tpl3d: '审阅变更、指出风险、给出修改建议',
      aname: '智能体名称', autonomy: '自主程度', a1: '建议', a1d: '只给出建议，所有动作由你执行。', a2: '先询问', a2d: '执行前先征求你的批准，附带上下文。', a3: '自动', a3d: '在预算与规则内自动执行，事后汇报。', budget: '月度预算', probation: '试用期 14 天', probationD: '试用期内每周出一份评分卡，到期由你决定是否转正。',
      h4: '一切就绪', d4: '这是你刚刚搭建的工作空间。接下来可以做这几件事：', c1: '创建第一个项目', c2: '把任务分配给 {agent}', c3: '设置每日摘要时间', members: '{n} 位待邀请成员', summary: '摘要', skipped: '已跳过邀请', previewT: '预览', previewD: '侧栏中的样子'
    },
    en: {
      stepOf: 'Step {n} of {m}', skip: 'Skip setup', back: 'Back', next: 'Continue', finish: 'Go to Today', later: 'Later', saved: 'Draft saved',
      st1: 'Create a Space', st2: 'Invite people', st3: 'Hire your first agent', st4: 'Ready',
      h1: 'Name your workspace', d1: 'A Space is where a team, its projects, chats and agents live together. You can change this any time.', name: 'Space name', namePh: 'e.g. Moonloom Labs', nameErr: 'Enter a name of 2 to 24 characters', nameHint: 'Shown in the sidebar and in invitations',
      kind: 'Purpose', k1: 'Team', k1d: 'A group shipping projects together', k2: 'Company', k2d: 'Several teams and departments', k3: 'Personal', k3d: 'Your own plans and assistants', hue: 'Accent colour', hueHint: 'Every Space has its own accent so you can tell them apart at a glance.',
      h2: 'Invite the people you work with', d2: 'Invitees get an email. You can also try things alone and invite later.', email: 'Email', emailPh: 'name@company.com', add: 'Add', emailErr: 'That does not look like a valid email', role: 'Role', r1: 'Member', r2: 'Admin', invited: 'To invite', none: 'No one added yet',
      h3: 'Hire your first agent', d3: 'Agents are teammates with a name, a budget and boundaries. Start with one and watch how it does.', tpl1: 'Research assistant', tpl1d: 'Searches and organises sources, writes cited summaries', tpl2: 'Ops assistant', tpl2d: 'Follows up tasks, drafts weekly reports, reminds on due dates', tpl3: 'Code reviewer', tpl3d: 'Reviews changes, flags risks, suggests fixes',
      aname: 'Agent name', autonomy: 'Autonomy', a1: 'Suggest', a1d: 'Only suggests; you perform every action.', a2: 'Ask first', a2d: 'Asks for your approval with context before acting.', a3: 'Auto', a3d: 'Acts within budget and rules and reports afterwards.', budget: 'Monthly budget', probation: '14-day probation', probationD: 'During probation you get a weekly scorecard and decide whether to confirm.',
      h4: 'You are all set', d4: 'Here is the workspace you just built. A few things to do next:', c1: 'Create your first project', c2: 'Assign a task to {agent}', c3: 'Set your daily digest time', members: '{n} people to invite', summary: 'Summary', skipped: 'Invitations skipped', previewT: 'Preview', previewD: 'How it looks in the sidebar'
    }
  });
  var S2 = SC.strings('ob2', {
    zh: { hKind: '这个 Space 用来做什么？', hHue: '选一个主题色', hAuto: '它可以多自主地行动？', hBud: '每月给它多少预算？', hProb: '要先试用吗？', owner: '你将以本地所有者的身份创建这个 Space，无需登录，数据保存在这台设备上。', ownerDone: '本地所有者 · 无需登录', hueNames: '紫,靛蓝,青,绿,琥珀,玫红', budD: '到达上限后智能体会暂停并通知你。', nextT: '接下来可以做', agentLbl: '智能体', budgetLbl: '预算', probLbl: '试用期', off: '不试用', mo: '月' },
    en: { hKind: 'What is this Space for?', hHue: 'Pick an accent colour', hAuto: 'How independently may it act?', hBud: 'How much may it spend each month?', hProb: 'Start with a probation?', owner: 'You create this Space as its local owner. No sign-in is needed and data stays on this device.', ownerDone: 'Local owner · no sign-in', hueNames: 'Violet,Indigo,Teal,Green,Amber,Rose', budD: 'At the cap the agent pauses and notifies you.', nextT: 'Next, you can', agentLbl: 'Agent', budgetLbl: 'Budget', probLbl: 'Probation', off: 'No probation', mo: 'mo' }
  });
  var ACC = [['violet', 'var(--dsw-static-cantilune-500)'], ['indigo', 'oklch(0.52 0.19 265)'], ['teal', 'oklch(0.55 0.11 195)'], ['green', 'oklch(0.56 0.14 150)'], ['amber', 'oklch(0.58 0.13 65)'], ['rose', 'oklch(0.58 0.19 5)']];
  var STEPS = ['name', 'kind', 'accent', 'invite', 'agent', 'auto', 'budget', 'prob', 'done'];
  SC.css('onboarding', [
    '.ob{min-height:100%;height:100%;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);position:relative}',
    '.ob-prog{height:2px;background:var(--dsw-alias-border-l1);flex:none}.ob-prog>i{display:block;height:100%;background:var(--dsw-alias-brand-accent);transition:width .25s var(--dsx-ease)}',
    '.ob-top{display:flex;align-items:center;gap:12px;padding:14px 28px;flex:none}.ob-top .t-brand{font-size:var(--dsx-fs-title)}.ob-top .meta{white-space:nowrap;display:flex;align-items:center;gap:6px;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary)}.ob-top .meta .ic{width:14px;height:14px}',
    '.ob-body{flex:1;min-height:0;overflow:auto;display:flex;justify-content:center;padding:24px 20px 32px}.ob-in{width:100%;max-width:480px;margin:auto 0;display:flex;flex-direction:column;gap:24px;animation:ob-in .2s var(--dsx-ease)}@keyframes ob-in{from{opacity:0;transform:translateY(6px)}}',
    '.ob-in h1{font-size:var(--dsx-fs-display);line-height:var(--dsx-lh-display);font-weight:var(--dsx-fw-semibold);margin:0}.ob-in .lead{margin:8px 0 0;color:var(--dsw-alias-label-secondary)}',
    '.ob-foot{display:flex;align-items:center;gap:8px;padding:12px 28px 20px;flex:none;max-width:536px;width:100%;margin:0 auto;box-sizing:border-box}.ob-foot .end{margin-left:auto}',
    '.ob-opt{border:0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);font:inherit;position:relative;cursor:pointer;width:calc(100% + 16px)}.ob-opt .tick{width:16px;height:16px;flex:none;color:var(--dsw-alias-brand-accent);opacity:0}.ob-opt[aria-checked="true"]{background:var(--dsw-specific-sidebar-nav-item-active)}.ob-opt[aria-checked="true"] .tick{opacity:1}.ob-opt:focus-visible,.ob-sw:focus-visible,.ob-pill:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:-2px}',
    '.ob-sws{display:flex;gap:16px;flex-wrap:wrap}.ob-sw{all:unset;cursor:pointer;display:flex;flex-direction:column;align-items:center;gap:6px;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-secondary)}.ob-sw i{width:32px;height:32px;border-radius:50%;background:var(--_c);display:grid;place-items:center;color:#fff}.ob-sw i .ic{color:#fff;opacity:0}.ob-sw[aria-checked="true"] i .ic{opacity:1}.ob-sw[aria-checked="true"]{color:var(--dsw-alias-label-primary);font-weight:var(--dsx-fw-medium)}.ob-sw:focus-visible i{outline:2px solid var(--dsw-alias-label-primary);outline-offset:2px}',
    '.ob-range{width:100%;accent-color:var(--dsw-alias-brand-accent)}.ob-big{font-size:var(--dsx-fs-display);line-height:var(--dsx-lh-display);font-weight:var(--dsx-fw-semibold);font-variant-numeric:tabular-nums}.ob-big small{font-size:var(--dsx-fs-body);font-weight:400;color:var(--dsw-alias-label-tertiary)}',
    '.ob-err{display:flex;gap:6px;align-items:center;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-state-error-primary)}.ob-err .ic{color:currentColor;width:14px;height:14px}',
    '.ob-done h1{display:flex;align-items:center;gap:10px}.ob-chk{display:flex;align-items:center;gap:10px;cursor:pointer}.ob-chk input{position:absolute;opacity:0;width:0;height:0}.ob-chk input:checked+.check{background:var(--dsw-alias-brand-accent);box-shadow:none;color:#fff}.ob-chk .check .ic{width:12px;height:12px;color:currentColor}.ob-chk input:not(:checked)+.check .ic{display:none}.ob-chk input:focus-visible+.check{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}',
    '.ob.is-xs .sv{display:none!important}.ob.is-xs .ob-top,.ob.is-xs .ob-foot{padding-left:16px;padding-right:16px}.ob.is-xs .ob-in h1{font-size:var(--dsx-fs-page);line-height:var(--dsx-lh-page)}.ob.is-xs .btn,.ob.is-xs .input,.ob.is-xs .select{height:44px}.ob.is-xs .ob-opt{min-height:52px}',
    '@media (prefers-reduced-motion:reduce){.ob-in{animation:none}}'
  ].join(''));

  SC.register({
    id: 'onboarding', group: 'entry', icon: 'rocket', title: { zh: '新手引导', en: 'Onboarding' }, desc: { zh: '一步一个决定：创建 Space、用途、主题色、邀请、第一个智能体、自主度、预算、试用期、完成；含校验与跳过', en: 'One decision per step: Space, purpose, accent, invite, first agent, autonomy, budget, probation, done; with validation and skip' }, keywords: 'onboarding wizard setup space agent',
    render: function (el) {
      var step = 1, skippedInvite = false, tried = false, prevAccent = document.body.getAttribute('data-accent');
      var d = { name: '月织科技', kind: 'k1', accent: 'violet', invites: [{ e: 'zhou.yuan@moonloom.example', r: 'r1' }], tpl: 1, aname: '小析', autonomy: 2, budget: 500, probation: true, emailErr: false };
      var TPL = [['tpl1', '小析'], ['tpl2', '阿澜'], ['tpl3', '夜巡']], N = STEPS.length;
      function nameOk() { var n = d.name.trim(); return n.length >= 2 && n.length <= 24; }
      function applyAccent() { if (d.accent === 'violet') document.body.removeAttribute('data-accent'); else document.body.setAttribute('data-accent', d.accent); }
      function head(t, lead) { return '<div><h1>' + esc(t) + '</h1>' + (lead ? '<p class="lead">' + esc(lead) + '</p>' : '') + '</div>'; }
      function radio(attr, val, on, ic, title, sub) { return '<button class="row ob-opt" type="button" role="radio" aria-checked="' + on + '" data-' + attr + '="' + val + '">' + ic + '<span class="row__main"><span class="row__title">' + esc(title) + '</span>' + (sub ? '<span class="row__sub" style="white-space:normal">' + esc(sub) + '</span>' : '') + '</span>' + I('check', 16, 'tick') + '</button>'; }
      function stepBody() {
        var key = STEPS[step - 1], h = '';
        if (key === 'name') {
          h += head(S('h1'), S('d1')) + '<div class="field"><label for="ob-name">' + esc(S('name')) + '</label><input id="ob-name" class="input"' + (tried && !nameOk() ? ' style="box-shadow:inset 0 0 0 1.5px var(--dsw-alias-state-error-primary)" aria-invalid="true" aria-describedby="ob-name-m"' : '') + ' value="' + esc(d.name) + '" placeholder="' + esc(S('namePh')) + '" maxlength="30" autocomplete="off">' + (tried && !nameOk() ? '<div class="ob-err" id="ob-name-m" role="alert">' + I('alert-circle') + esc(S('nameErr')) + '</div>' : '<span class="hint">' + esc(S('nameHint')) + '</span>') + '</div><p class="t-meta">' + I('lock', 14) + ' ' + esc(S2('owner')) + '</p>';
        } else if (key === 'kind') {
          h += head(S2('hKind')) + '<div class="rows" role="radiogroup" aria-label="' + esc(S('kind')) + '">' + [['k1', 'users'], ['k2', 'building'], ['k3', 'user']].map(function (k) { return radio('kind', k[0], d.kind === k[0], I(k[1]), S(k[0]), S(k[0] + 'd')); }).join('') + '</div>';
        } else if (key === 'accent') {
          var nm = S2('hueNames').split(',');
          h += head(S2('hHue'), S('hueHint')) + '<div class="ob-sws" role="radiogroup" aria-label="' + esc(S('hue')) + '">' + ACC.map(function (a, i) { return '<button class="ob-sw" type="button" role="radio" style="--_c:' + a[1] + '" aria-checked="' + (d.accent === a[0]) + '" data-accent-pick="' + a[0] + '"><i>' + I('check') + '</i>' + esc(nm[i]) + '</button>'; }).join('') + '</div>';
        } else if (key === 'invite') {
          h += head(S('h2'), S('d2')) + '<div class="field"><label for="ob-email">' + esc(S('email')) + '</label><div class="hstack gap-2"><input id="ob-email" class="input" placeholder="' + esc(S('emailPh')) + '" type="email"' + (d.emailErr ? ' style="box-shadow:inset 0 0 0 1.5px var(--dsw-alias-state-error-primary)" aria-invalid="true"' : '') + '><select class="select" id="ob-role" style="width:112px;flex:none" aria-label="' + esc(S('role')) + '"><option value="r1">' + esc(S('r1')) + '</option><option value="r2">' + esc(S('r2')) + '</option></select><button class="btn btn--outline" type="button" data-add>' + I('plus') + esc(S('add')) + '</button></div>' + (d.emailErr ? '<div class="ob-err" role="alert">' + I('alert-circle') + esc(S('emailErr')) + '</div>' : '') + '</div>' +
            '<div><div class="sec-head" style="padding-top:0"><span class="t-title">' + esc(S('invited')) + '</span><span class="t-meta num">' + d.invites.length + '</span></div>' +
            (d.invites.length ? '<div class="rows">' + d.invites.map(function (x, i) { return '<div class="row">' + U.avatar(x.e, { size: 'sm' }) + '<span class="row__main"><span class="row__title">' + esc(x.e) + '</span></span><span class="tag' + (x.r === 'r2' ? ' tag--info' : '') + '">' + esc(S(x.r)) + '</span><button class="iconbtn" type="button" data-rm="' + i + '" aria-label="Remove ' + esc(x.e) + '">' + I('x', 14) + '</button></div>'; }).join('') + '</div>' : '<div class="rows"><div class="row t-meta">' + esc(S('none')) + '</div></div>') + '</div>';
        } else if (key === 'agent') {
          h += head(S('h3'), S('d3')) + '<div class="rows" role="radiogroup">' + TPL.map(function (t, i) { return radio('tpl', i + 1, d.tpl === i + 1, U.avatar(t[1], { size: 'sm', agent: true }), S(t[0]), S(t[0] + 'd')); }).join('') + '</div><div class="field"><label for="ob-an">' + esc(S('aname')) + '</label><input id="ob-an" class="input" value="' + esc(d.aname) + '" maxlength="20"></div>';
        } else if (key === 'auto') {
          h += head(S2('hAuto')) + '<div class="rows" role="radiogroup" aria-label="' + esc(S('autonomy')) + '">' + [1, 2, 3].map(function (n) { return radio('auto', n, d.autonomy === n, '<span class="tag tag--outline num">L' + n + '</span>', S('a' + n), S('a' + n + 'd')); }).join('') + '</div>';
        } else if (key === 'budget') {
          h += head(S2('hBud'), S2('budD')) + '<div class="stack gap-3"><div class="ob-big" id="ob-bud-v">¥ ' + d.budget + ' <small>/ ' + esc(S2('mo')) + '</small></div><input id="ob-bud" class="ob-range" type="range" min="100" max="2000" step="50" value="' + d.budget + '" aria-label="' + esc(S('budget')) + '"></div>';
        } else if (key === 'prob') {
          h += head(S2('hProb')) + '<div class="rows"><label class="row" style="cursor:pointer"><span class="row__main"><span class="row__title">' + esc(S('probation')) + '</span><span class="row__sub" style="white-space:normal">' + esc(S('probationD')) + '</span></span><button class="switch" type="button" role="switch" id="ob-prob" aria-checked="' + d.probation + '" aria-label="' + esc(S('probation')) + '"></button></label></div>';
        } else {
          var inv = skippedInvite || !d.invites.length ? S('skipped') : S('members', { n: d.invites.length });
          h += '<div class="ob-done">' + head(S('h4'), S('d4')) + '</div><dl class="kv"><dt>' + esc(S('summary')) + '</dt><dd><b style="font-weight:500">' + esc(d.name || '—') + '</b> <span class="c-3">· ' + esc(S(d.kind)) + ' · ' + esc(inv) + '</span></dd><dt>' + esc(S2('agentLbl')) + '</dt><dd>' + esc(d.aname) + ' <span class="tag tag--info">' + esc(S('a' + d.autonomy)) + '</span></dd><dt>' + esc(S2('budgetLbl')) + '</dt><dd class="num">¥ ' + d.budget + ' / ' + esc(S2('mo')) + '</dd><dt>' + esc(S2('probLbl')) + '</dt><dd>' + esc(d.probation ? S('probation') : S2('off')) + '</dd><dt></dt><dd class="t-meta">' + I('lock', 14) + ' ' + esc(S2('ownerDone')) + '</dd></dl>' +
            '<div><div class="sec-head" style="padding-top:0"><span class="t-title">' + esc(S2('nextT')) + '</span></div><div class="rows">' + [['c1', 'folder'], ['c2', 'bot'], ['c3', 'clock']].map(function (c) { return '<label class="row ob-chk">' + '<input type="checkbox"><span class="check">' + I('check') + '</span>' + I(c[1]) + '<span class="row__main"><span class="row__title" style="font-weight:400">' + esc(S(c[0], { agent: d.aname })) + '</span></span></label>'; }).join('') + '</div></div>';
        }
        return h;
      }
      function view() {
        var last = step === N;
        el.innerHTML = '<div class="ob"><div class="ob-prog" role="progressbar" aria-valuemin="1" aria-valuemax="' + N + '" aria-valuenow="' + step + '"><i style="width:' + Math.round(step / N * 100) + '%"></i></div>' +
          '<header class="ob-top"><svg viewBox="0 0 24 24" style="width:20px;height:20px" aria-hidden="true"><use href="#i-logo"/></svg><span class="t-brand">Cantilune</span><span class="meta end">' + '<span class="sv" style="display:inline-flex;gap:6px;align-items:center">' + I('check') + esc(S('saved')) + ' · </span><span class="num">' + esc(S('stepOf', { n: step, m: N })) + '</span></span>' + (last ? '' : '<button class="btn btn--ghost btn--sm" type="button" data-skip>' + esc(S('skip')) + '</button>') + '</header>' +
          '<main class="ob-body"><div class="ob-in" id="ob-in" aria-live="polite">' + stepBody() + '</div></main>' +
          '<footer class="ob-foot">' + (step > 1 && !last ? '<button class="btn btn--ghost" type="button" data-back>' + I('arrow-left') + esc(S('back')) + '</button>' : '') + (STEPS[step - 1] === 'invite' ? '<button class="btn btn--ghost" type="button" data-later>' + esc(S('later')) + '</button>' : '') +
          '<button class="btn btn--primary end" type="button" data-next>' + esc(last ? S('finish') : S('next')) + (last ? I('arrow-right') : U.kbd('↵')) + '</button></footer></div>';
        var r = $('.ob', el); if (r) r.classList.toggle('is-xs', el.getBoundingClientRect().width < 560);
      }
      function go(n) { step = n; tried = false; view(); var f = $('#ob-name,#ob-email,#ob-an', el); if (f && n !== 1) f.focus(); }
      function addInvite() {
        var inp = $('#ob-email', el), v = inp.value.trim();
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v)) { d.emailErr = true; view(); $('#ob-email', el).value = v; $('#ob-email', el).focus(); return; }
        d.emailErr = false; d.invites.push({ e: v, r: $('#ob-role', el).value }); view(); $('#ob-email', el).focus();
      }
      el.addEventListener('click', function (e) {
        var t = e.target.closest('button'); if (!t) return;
        if (t.hasAttribute('data-next')) { if (STEPS[step - 1] === 'name' && !nameOk()) { tried = true; view(); $('#ob-name', el).focus(); return; } if (step === N) { SC.go('home'); return; } if (STEPS[step - 1] === 'invite' && $('#ob-email', el) && $('#ob-email', el).value.trim()) { addInvite(); if (d.emailErr) return; } if (STEPS[step - 1] === 'invite') skippedInvite = !d.invites.length; go(step + 1); }
        else if (t.hasAttribute('data-back')) go(step - 1);
        else if (t.hasAttribute('data-skip')) { if (STEPS[step - 1] === 'name') d.name = d.name || 'Space'; if (STEPS[step - 1] === 'invite') skippedInvite = true; go(N); }
        else if (t.hasAttribute('data-later')) { skippedInvite = true; go(step + 1); }
        else if (t.dataset.kind) { d.kind = t.dataset.kind; view(); }
        else if (t.dataset.accentPick) { d.accent = t.dataset.accentPick; applyAccent(); view(); }
        else if (t.hasAttribute('data-add')) addInvite();
        else if (t.dataset.rm != null) { d.invites.splice(+t.dataset.rm, 1); view(); }
        else if (t.dataset.tpl) { d.tpl = +t.dataset.tpl; d.aname = TPL[d.tpl - 1][1]; view(); }
        else if (t.dataset.auto) { d.autonomy = +t.dataset.auto; view(); }
        else if (t.id === 'ob-prob') { d.probation = !d.probation; t.setAttribute('aria-checked', d.probation); }
      });
      el.addEventListener('input', function (e) {
        if (e.target.id === 'ob-name') { d.name = e.target.value; if (tried && nameOk()) { tried = false; e.target.style.boxShadow = ''; e.target.removeAttribute('aria-invalid'); var m = $('#ob-name-m', el); if (m) m.outerHTML = '<span class="hint">' + esc(S('nameHint')) + '</span>'; } }
        else if (e.target.id === 'ob-an') d.aname = e.target.value;
        else if (e.target.id === 'ob-bud') { d.budget = +e.target.value; $('#ob-bud-v', el).innerHTML = '¥ ' + d.budget + ' <small>/ ' + esc(S2('mo')) + '</small>'; }
      });
      el.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox' && e.target.type !== 'range') { e.preventDefault(); if (e.target.id === 'ob-email' && e.target.value.trim()) addInvite(); else $('[data-next]', el).click(); }
      });
      view(); var n0 = $('#ob-name', el); if (n0) n0.focus({ preventScroll: true });
      var ro = new ResizeObserver(function () { var r = $('.ob', el); if (r) r.classList.toggle('is-xs', el.getBoundingClientRect().width < 560); }); ro.observe(el);
      return function () { ro.disconnect(); if (prevAccent) document.body.setAttribute('data-accent', prevAccent); else document.body.removeAttribute('data-accent'); };
    }
  });
})();
