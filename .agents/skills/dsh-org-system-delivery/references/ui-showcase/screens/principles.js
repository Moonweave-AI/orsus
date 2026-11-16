/* Principles: six rules, each with a before / after mini-example built from real DSH tokens and dsx.css classes. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui;
  var S = SC.strings('pr', {
    zh: {
      title: '设计原则', lead: 'Cantilune 的界面直接使用 DSH 的主题与控件：扁平、一条发丝线、一个强调色、一套字阶、一套图标、只用令牌。下面每条规则都给出一个反例和对应的正确写法。',
      before: '不这样做', after: '这样做',
      r1: '扁平', r1d: '容器只有两层：画布与内容。列表用发丝线分隔的行，统计用并排的数字，不为每一项套一张卡片。',
      r2: '发丝线', r2d: '分隔依次用留白、0.5px 发丝线、一级底色、悬浮阴影。悬浮层只用 elevation，不再叠加边框。',
      r3: '一个强调色', r3d: '紫色只用于选中、链接、焦点、进度和一个“去做”的动作。主按钮是近黑色，状态色只表示状态。',
      r4: '一套字阶', r4d: '11 / 12 / 13 / 14 / 16 / 20 / 28，字重只有 400、500、600。中文与数字之间不手打空格，数字一律等宽。',
      r5: '一套图标', r5d: '16px、1.5px 线宽、圆角线帽。图标不放进彩色方块；智能体用圆角方形头像标识，人用圆形头像。',
      r6: '只用令牌', r6d: '颜色、圆角、阴影、字体都来自 --dsw-*。圆角只取 4 / 8 / 12 / 16 / 20 / 28。',
      aTitle: '发布清单', aMeta: '3 项待办', c1: '核对版本说明', c2: '更新文档', c3: '通知客户成功',
      mItem1: '重命名', mItem2: '移到项目…', mItem3: '删除',
      go: '开始执行', tagA: '进行中', tagB: '已完成', tagC: '待审批', tagD: '已逾期', open: '打开',
      scale: '字阶', scaleNote: '数字 18,240.50 · 98% · 2026-11-08', tokenBad: '直接写值', tokenGood: '引用令牌'
    },
    en: {
      title: 'Principles', lead: 'Cantilune uses the DSH theme and controls directly: flat, one hairline, one accent, one type scale, one icon set, tokens only. Each rule below shows what to avoid and the correct form.',
      before: 'Avoid', after: 'Do',
      r1: 'Flat', r1d: 'Two container levels: canvas and content. Lists are hairline-separated rows, stats sit side by side, and items do not each get a card.',
      r2: 'Hairline', r2d: 'Separate with whitespace, then a 0.5px hairline, then one tonal step, then elevation. Floating layers use elevation alone, never a border on top.',
      r3: 'One accent', r3d: 'Violet marks selection, links, focus, progress and the single go action. The primary button is near-black; status colors only mean status.',
      r4: 'One type scale', r4d: '11 / 12 / 13 / 14 / 16 / 20 / 28 with weights 400, 500, 600 only. No hand-typed spaces between Chinese and digits; numbers are tabular.',
      r5: 'One icon set', r5d: '16px, 1.5px stroke, round caps. Icons never sit in colored tiles; agents use the rounded-square avatar, people the circle.',
      r6: 'Tokens only', r6d: 'Colors, radii, shadows and fonts come from --dsw-*. Radii are 4 / 8 / 12 / 16 / 20 / 28 only.',
      aTitle: 'Launch checklist', aMeta: '3 open items', c1: 'Verify release notes', c2: 'Update docs', c3: 'Notify customer success',
      mItem1: 'Rename', mItem2: 'Move to project…', mItem3: 'Delete',
      go: 'Start run', tagA: 'In progress', tagB: 'Done', tagC: 'Needs approval', tagD: 'Overdue', open: 'Open',
      scale: 'Scale', scaleNote: 'Numbers 18,240.50 · 98% · 2026-11-08', tokenBad: 'Raw values', tokenGood: 'Tokens'
    }
  });

  SC.css('principles',
    '.pr{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.6fr);gap:24px 48px;padding:32px 0;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.pr:first-of-type{border-top:0}' +
    '.pr__n{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}.pr__t{font-size:16px;line-height:24px;font-weight:600;margin:2px 0 6px}.pr__d{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);max-width:44ch}' +
    '.pr__ex{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:24px}.pr__col{min-width:0;display:flex;flex-direction:column;gap:10px}' +
    '.pr__lab{display:flex;align-items:center;gap:6px;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}.pr__lab .ic{color:currentColor}.pr__lab--ok{color:var(--dsw-alias-state-success-primary)}.pr__lab--no{color:var(--dsw-alias-state-error-primary)}' +
    '.pr__demo{font-size:13px}' +
    /* deliberately wrong examples: they use only tokens, arranged the way the rules forbid */
    '.bad-card{border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-lg);box-shadow:0 2px 8px rgba(0,0,0,.12);padding:10px;display:flex;flex-direction:column;gap:6px}.bad-card .bad-in{border:1px solid var(--dsw-alias-border-l4);border-radius:var(--dsw-radius-md);padding:6px 8px;display:flex;align-items:center;gap:8px;box-shadow:0 1px 3px rgba(0,0,0,.1)}' +
    '.bad-menu{border:1px solid var(--dsw-alias-border-l4);box-shadow:0 8px 24px rgba(0,0,0,.2);border-radius:var(--dsw-radius-md);padding:4px;width:100%;max-width:200px}.bad-menu div{padding:6px 8px;border-bottom:1px solid var(--dsw-alias-border-l4)}.bad-menu div:last-child{border:0}' +
    '.menu--s{min-width:0;max-width:200px;width:100%}' +
    '.rainbow{display:flex;flex-wrap:wrap;gap:6px}.rainbow span{padding:2px 8px;border-radius:4px;font-size:11px;font-weight:700;color:#fff}' +
    '.bad-type{display:flex;flex-direction:column;gap:2px}.bad-type b{font-weight:700}' +
    '.scale{display:flex;flex-direction:column}.scale>div{display:flex;align-items:baseline;gap:12px;line-height:1.3}.scale small{width:28px;flex:none;font-size:11px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}' +
    '.bad-ic{display:flex;gap:8px;align-items:center}.bad-ic .t{display:inline-grid;place-items:center;width:28px;height:28px;border-radius:50%;color:#fff}.bad-ic .t .ic{color:#fff;width:20px;height:20px;stroke-width:2.5}' +
    '.ic-row{display:flex;gap:16px;align-items:center}' +
    '.tok{font-family:var(--ds-font-family-code);font-size:12px;line-height:18px;white-space:pre-wrap;color:var(--dsw-alias-label-secondary)}.tok b{font-weight:500;color:var(--dsw-alias-label-primary)}' +
    '@media(max-width:900px){.pr{grid-template-columns:minmax(0,1fr)}.pr__ex{grid-template-columns:minmax(0,1fr)}}');

  function lab(ok) { return '<div class="pr__lab ' + (ok ? 'pr__lab--ok' : 'pr__lab--no') + '">' + I(ok ? 'check' : 'x', 14) + '<span>' + esc(S(ok ? 'after' : 'before')) + '</span></div>'; }
  function items() { return [S('c1'), S('c2'), S('c3')]; }

  var rules = [
    function () { /* flat */
      var bad = '<div class="bad-card"><b>' + esc(S('aTitle')) + '</b>' + items().map(function (c) { return '<div class="bad-in">' + U.status('todo') + esc(c) + '</div>'; }).join('') + '</div>';
      var good = '<div class="t-title" style="font-size:14px">' + esc(S('aTitle')) + ' <span class="t-meta">' + esc(S('aMeta')) + '</span></div><div class="rows">' + items().map(function (c, i) { return '<div class="row" style="min-height:36px"><span>' + U.status(i === 0 ? 'doing' : 'todo') + '</span><span class="row__title">' + esc(c) + '</span></div>'; }).join('') + '</div>';
      return [bad, good];
    },
    function () { /* hairline */
      var m = [S('mItem1'), S('mItem2'), S('mItem3')];
      var bad = '<div class="bad-menu">' + m.map(function (x) { return '<div>' + esc(x) + '</div>'; }).join('') + '</div>';
      var good = '<div class="menu menu--s">' + m.map(function (x, i) { return '<div class="menu__item">' + I(['edit', 'folder', 'trash'][i], 16) + '<span>' + esc(x) + '</span></div>'; }).join('') + '</div>';
      return [bad, good];
    },
    function () { /* one accent */
      var bad = '<div class="rainbow"><span style="background:var(--dsw-static-blue-500)">' + esc(S('tagA')) + '</span><span style="background:var(--dsw-static-green-500)">' + esc(S('tagB')) + '</span><span style="background:var(--dsw-static-amber-500)">' + esc(S('tagC')) + '</span><span style="background:var(--dsw-static-red-500)">' + esc(S('tagD')) + '</span></div><div class="hstack gap-2"><button class="btn btn--accent" type="button">' + esc(S('go')) + '</button><button class="btn btn--accent" type="button">' + esc(S('open')) + '</button></div>';
      var good = '<div class="hstack gap-2 wrap">' + U.badge(S('tagA'), 'info') + U.badge(S('tagB'), 'ok') + U.badge(S('tagC'), 'warn') + U.badge(S('tagD'), 'bad') + '</div><div class="hstack gap-2"><button class="btn btn--accent" type="button">' + esc(S('go')) + '</button><button class="btn btn--outline" type="button">' + esc(S('open')) + '</button></div>';
      return [bad, good];
    },
    function () { /* one type scale */
      var bad = '<div class="bad-type"><span style="font-size:19px;font-weight:700">' + esc(S('aTitle')) + '</span><span style="font-size:15px;font-weight:700">' + esc(S('c1')) + '</span><span style="font-size:13.5px;font-weight:300">' + esc(S('scaleNote')) + '</span><span style="font-size:10px;letter-spacing:.1em;text-transform:uppercase">' + esc(S('aMeta')) + '</span></div>';
      var good = '<div class="scale">' + [[28, 600, 'aTitle'], [20, 600, 'aTitle'], [16, 600, 'c1'], [14, 500, 'c1'], [13, 400, 'scaleNote'], [12, 400, 'aMeta'], [11, 500, 'aMeta']].map(function (r) { return '<div><small>' + r[0] + '</small><span class="num" style="font-size:' + r[0] + 'px;font-weight:' + r[1] + ';' + (r[0] <= 12 ? 'color:var(--dsw-alias-label-tertiary)' : '') + '">' + esc(S(r[2])) + '</span></div>'; }).join('') + '</div>';
      return [bad, good];
    },
    function () { /* one icon set */
      var bad = '<div class="bad-ic"><span class="t" style="background:var(--dsw-static-blue-500)">' + I('inbox') + '</span><span class="t" style="background:var(--dsw-static-green-500)">' + I('target') + '</span><span class="t" style="background:var(--dsw-static-amber-500)">' + I('clock') + '</span><span class="t" style="background:var(--dsw-static-cantilune-500)">' + I('bot') + '</span></div>';
      var good = '<div class="ic-row">' + ['inbox', 'target', 'clock'].map(function (n) { return I(n); }).join('') + U.avatar('Xiaoxi', { agent: true, size: 'lg' }) + U.avatar(SC.t('shell.me'), { size: 'lg' }) + '</div><div class="t-meta">16px · 1.5px · ' + esc(SC.L('智能体 = 圆角方形，人 = 圆形', 'agent = rounded square, person = circle')) + '</div>';
      return [bad, good];
    },
    function () { /* tokens only */
      var bad = '<div class="tok">color: <b>#6b4ce6</b>;\nborder-radius: <b>10px</b>;\nbox-shadow: <b>0 4px 12px #0003</b>;\nfont-family: <b>Inter</b>;</div>';
      var good = '<div class="tok">color: <b>var(--dsw-alias-brand-accent)</b>;\nborder-radius: <b>var(--dsw-radius-md)</b>;\nbox-shadow: <b>var(--dsw-elevation-panel)</b>;\nfont-family: <b>var(--dsw-font-family)</b>;</div>';
      return [bad, good];
    }
  ];

  SC.register({
    id: 'principles', group: 'guide', icon: 'sparkles', title: { zh: '设计原则', en: 'Principles' }, keywords: 'rules flat hairline accent type icon token',
    render: function (el) {
      var h = '<div class="page-head"><div><h1 class="t-display">' + esc(S('title')) + '</h1><p class="sc-lead" style="margin-top:8px">' + esc(S('lead')) + '</p></div></div>';
      rules.forEach(function (fn, i) {
        var ex = fn(), k = 'r' + (i + 1);
        h += '<section class="pr"><div><div class="pr__n">0' + (i + 1) + '</div><h2 class="pr__t">' + esc(S(k)) + '</h2><p class="pr__d">' + esc(S(k + 'd')) + '</p></div><div class="pr__ex"><div class="pr__col">' + lab(false) + '<div class="pr__demo">' + ex[0] + '</div></div><div class="pr__col">' + lab(true) + '<div class="pr__demo">' + ex[1] + '</div></div></div></section>';
      });
      el.innerHTML = h;
    }
  });
})();
