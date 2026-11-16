/* Shell and navigation: the flat 7:13 sidebar, collapsed rail, mobile tab bar and drawer. Frames are live. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$;
  var S = SC.strings('sh', {
    zh: {
      title: '外壳与导航', lead: '侧栏分成上下两区：上方 7 份是分组导航，下方 13 份是工作空间树（Space → 项目 / 频道 / 智能体）。分隔条可拖动，双击还原。侧栏使用 sidebar 底色，与画布之间没有边线。',
      expanded: '展开（桌面）', rail: '收起为图标栏', mobile: '移动端：底部标签栏与抽屉', hint: '三个窗口都是可操作的：收起、拖动分隔条、折叠分组。',
      specs: '规格', anat: '结构', behave: '行为',
      a1: '品牌与收起按钮', a2: '命令入口，一行文字加 ⌘K，不再套搜索框', a3: '分组导航（7 份）：个人、组织、工作、自动化与目标、洞察', a4: '分隔条：拖动、方向键、双击还原 7:13', a5: '工作空间树（13 份）：Space 展开后是项目、频道、智能体', a6: '账户行',
      b1: '容器宽度小于 760px：侧栏变抽屉，底部出现五项标签栏（今天、收件箱、计划、对话、更多），点击高度不小于 44px。',
      b2: '收起后是 52px 图标栏，名称在悬停与焦点时以原生提示出现。',
      b3: '应用栏 48px，没有边线，只有标题和操作；内容滚动时不叠加阴影。',
      b4: '收件箱未读数用强调色数字，不用红点；红色只给逾期与错误。',
      col: '部件', val: '取值', sample: '示例内容', done: '完成', open: '待办', body: '内容区域在这里。',
      i1: '核对版本说明', i2: '更新文档', i3: '通知客户成功'
    },
    en: {
      title: 'Shell & navigation', lead: 'The sidebar has two zones: the top 7 parts hold grouped navigation, the bottom 13 parts hold the workspace tree (Space → projects / channels / agents). Drag the divider; double-click resets. The sidebar uses the sidebar fill with no edge line against the canvas.',
      expanded: 'Expanded (desktop)', rail: 'Collapsed rail', mobile: 'Mobile: tab bar and drawer', hint: 'All three windows are live: collapse, drag the divider, toggle groups.',
      specs: 'Specs', anat: 'Anatomy', behave: 'Behavior',
      a1: 'Brand and collapse button', a2: 'Command entry: one text row with ⌘K, no search box inside the sidebar', a3: 'Grouped navigation (7 parts): Personal, Organization, Work, Automation & goals, Insight', a4: 'Divider: drag, arrow keys, double-click to reset to 7:13', a5: 'Workspace tree (13 parts): a Space expands into projects, channels, agents', a6: 'Account row',
      b1: 'Container narrower than 760px: the sidebar becomes a drawer and a five-item tab bar appears (Today, Inbox, Planner, Chat, More) with hit targets of at least 44px.',
      b2: 'Collapsed, a 52px icon rail remains; names appear as native tooltips on hover and focus.',
      b3: 'The app bar is 48px with no edge line: title and actions only. Scrolling adds no shadow.',
      b4: 'Inbox unread is an accent-colored number, not a red dot; red is only for overdue and errors.',
      col: 'Part', val: 'Value', sample: 'Sample content', done: 'Done', open: 'Open', body: 'Content goes here.',
      i1: 'Verify release notes', i2: 'Update docs', i3: 'Notify customer success'
    }
  });
  SC.css('shell-page',
    '.sh-win{container:app/inline-size;position:relative;height:560px;border-radius:var(--dsw-radius-xl);box-shadow:var(--dsw-elevation-prominent);overflow:hidden;background:var(--dsw-alias-bg-base)}' +
    '.sh-win--m{width:390px;max-width:100%;height:680px;border-radius:var(--dsw-radius-panel);margin:0}' +
    '.sh-pair{display:grid;grid-template-columns:390px minmax(0,1fr);gap:48px;align-items:start}@media(max-width:900px){.sh-pair{grid-template-columns:minmax(0,1fr)}}' +
    '.sh-an{counter-reset:a;list-style:none;padding:0;margin:0;display:flex;flex-direction:column;gap:8px}.sh-an li{counter-increment:a;display:flex;gap:10px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}.sh-an li::before{content:counter(a);flex:none;width:20px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}' +
    '.sh-ul{margin:0;padding-left:18px;display:flex;flex-direction:column;gap:8px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}');

  function fill() {
    return '<div class="page" style="padding:8px 20px 32px;max-width:none"><div class="facts"><div class="fact"><div class="fact__v num">18<small> / 24</small></div><div class="fact__k">' + esc(SC.L('本周完成', 'Done this week')) + '</div></div><div class="fact"><div class="fact__v num">7</div><div class="fact__k">' + esc(SC.L('待处理', 'Needs attention')) + '</div></div></div>' +
      '<div class="sec"><div class="sec-head"><span class="t-title">' + esc(S('sample')) + '</span></div><div class="rows">' + [['doing', S('i1'), '10:30'], ['todo', S('i2'), '14:00'], ['review', S('i3'), 'Fri']].map(function (r) { return '<div class="row">' + U.status(r[0]) + '<span class="row__main"><span class="row__title">' + esc(r[1]) + '</span></span><span class="row__meta">' + r[2] + '</span></div>'; }).join('') + '</div></div></div>';
  }
  function frame(host, cls, o) {
    host.innerHTML = '<div class="sh-win ' + cls + '"></div>';
    var c = SC.mountShell(host.firstChild, o); c.innerHTML = fill();
  }
  function table(rows) { return '<div class="sc-scroll-x"><table class="sc-table"><thead><tr><th>' + esc(S('col')) + '</th><th>' + esc(S('val')) + '</th></tr></thead><tbody>' + rows.map(function (r) { return '<tr><td>' + r[0] + '</td><td class="sc-code">' + r[1] + '</td></tr>'; }).join('') + '</tbody></table></div>'; }

  SC.register({
    id: 'shell', group: 'guide', icon: 'sidebar', wide: true, title: { zh: '外壳与导航', en: 'Shell & navigation' }, keywords: 'sidebar rail tab bar drawer navigation',
    render: function (el) {
      el.innerHTML = '<div class="page-head"><div><h1 class="t-display">' + esc(S('title')) + '</h1><p class="sc-lead" style="margin-top:8px">' + esc(S('lead')) + '</p></div></div>' +
        '<section class="sec"><div class="sec-head"><h2 class="t-title">' + esc(S('expanded')) + '</h2><span class="t-meta">' + esc(S('hint')) + '</span></div><div id="sh-a"></div></section>' +
        '<section class="sec"><div class="sec-head"><h2 class="t-title">' + esc(S('rail')) + '</h2></div><div id="sh-r"></div></section>' +
        '<section class="sec"><div class="sec-head"><h2 class="t-title">' + esc(S('mobile')) + '</h2></div><div class="sh-pair"><div id="sh-m"></div><div class="stack gap-5"><div><div class="sc-sub" style="margin-top:0">' + esc(S('anat')) + '</div><ol class="sh-an">' + ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'].map(function (k) { return '<li>' + esc(S(k)) + '</li>'; }).join('') + '</ol></div><div><div class="sc-sub" style="margin-top:0">' + esc(S('behave')) + '</div><ul class="sh-ul">' + ['b1', 'b2', 'b3', 'b4'].map(function (k) { return '<li>' + esc(S(k)) + '</li>'; }).join('') + '</ul></div></div></div></section>' +
        '<section class="sec"><div class="sec-head"><h2 class="t-title">' + esc(S('specs')) + '</h2></div>' + table([
          ['Sidebar', 'grid-template-columns: 248px · --dsw-specific-sidebar-fill'], ['Rail', '52px'], ['Split (nav : workspaces)', '7fr : 13fr via --_r1 / --_r2 (ratio 0.35)'], ['App bar', '48px, no border'], ['Nav row', '32px · R12 (--dsw-radius-md) · hover --dsw-specific-sidebar-nav-item-hover'], ['Active row', '--dsw-specific-sidebar-nav-item-active'], ['Tab bar hit target', 'min-height 44px'], ['Narrow breakpoint', '@container app (max-width: 760px)']]) + '</section>';
      frame($('#sh-a', el), '', { demo: true, collapsed: false, active: 'home', title: SC.t('shell.home'), actions: '<button class="iconbtn" type="button" aria-label="' + esc(SC.t('shell.notif')) + '">' + I('bell') + '</button><button class="btn btn--primary btn--sm" type="button">' + I('plus', 14) + esc(SC.t('shell.new')) + '</button>' });
      frame($('#sh-r', el), '', { demo: true, collapsed: true, active: 'planner', title: SC.t('shell.planner') });
      frame($('#sh-m', el), 'sh-win--m', { demo: true, active: 'inbox', title: SC.t('shell.inbox'), actions: '<button class="iconbtn" type="button" aria-label="Search">' + I('search') + '</button>' });
    }
  });
})();
