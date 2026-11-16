/* Foundations: the DSH token system as shipped in packages/client/ui-theme, plus the six per-Space accent presets with live contrast. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, C = SC.color;
  var S = SC.strings('fd', {
    zh: {
      title: '基础', lead: '所有颜色、圆角、阴影和字体都来自 packages/client/ui-theme 的 --dsw-* 令牌，这里的数值都是在当前页面实时读取的。',
      neutral: '中性色：偏蓝灰阶', neutralD: '亮色画布是暖奶油色 (255,249,242)，深色画布是 bluish-950；文字取 bluish-1000 / 700 / 600，深色取 50 / 300 / 400。',
      cant: 'Cantilune 紫阶', cantD: '品牌色 500 / 450 只用于强调；50–200 是气泡与浅底，600–900 用于深色里的底色。',
      alias: '语义别名', aliasD: '组件只引用别名。下面每一行都是同一个别名在亮色与深色下的实际取值。', aName: '别名', aLight: '亮色', aDark: '深色', aUse: '用途',
      accents: '每个 Space 的强调色', accentsD: '六个预设只重绑强调相关的别名（accent、link、business、info 填充），所有预设的明度与彩度相近。白字填充与强调色文字的对比度按真实画布和侧栏实时计算，要求不低于 4.5:1。',
      pName: '预设', pFill: '白字 / 填充', pText: '文字 / 画布', pSide: '文字 / 侧栏', light: '亮色', dark: '深色', pass: '通过',
      type: '字阶', typeD: '一个字体族（系统字体，中文为苹方）。只有七个字号和三个字重；Cantilune Display 只用于字标和首屏标题。',
      role: '角色', size: '字号 / 行高', weight: '字重', use: '用途', specimen: '示例',
      tCaption: '标签', tMeta: '元信息', tDense: '紧凑行', tBody: '正文', tTitle: '标题', tPage: '页面标题', tDisplay: '展示',
      uCaption: 'Tag、角标', uMeta: '次要信息、时间', uDense: '表格行、表单标签', uBody: '正文、按钮、列表标题', uTitle: '分组标题、对话框', uPage: '页面标题', uDisplay: '首屏数字与标题',
      sample: '本周完成 18 项任务，预算使用 72.5%，下次评审 11 月 8 日', numbers: '等宽数字', numSample: '1,234.56  98%  2026-11-08  09:41',
      icons: '图标', iconsD: '16px 画布，1.5px 线宽，圆角线帽，默认 label-tertiary，激活时用当前文字色。图标与文字在 flex 中垂直居中，间距 6–8px，不按基线对齐。', iconSizes: '尺寸', iconAlign: '对齐', iconAll: '全部图标',
      radius: '圆角', radiusD: '只有六级，按组件角色选择，不按宽度选择。曲线统一为 superellipse(1.5)，圆形与胶囊配合 corner-shape: round。',
      elev: '层级', elevD: '平面元素不用阴影。悬浮层只用 elevation，发丝线是阴影的第一层，不再叠加边框。', ePanel: '菜单、气泡、提示', eProm: '对话框、应用窗口', eSoft: '输入框与浮动按钮',
      space: '间距与密度', spaceD: '4px 网格。行高由 --dsx-row-h 决定，三档密度同时作用于所有列表。', dens: '密度', compact: '紧凑', def: '默认', comf: '舒适',
      motion: '动效', motionD: '100–200ms，曲线 cubic-bezier(0.4, 0, 0.2, 1)。系统开启“减少动态效果”时全部取消。', hover: '悬停试试', fast: '快', base: '标准', slow: '慢',
      menu: '菜单', btnMd: '按钮 md', btnSm: '按钮 sm', input: '输入框 / 导航行', card: '设置卡片', modal: '对话框 / 面板', tagk: '键帽、行内代码', seg: '分段控件', segTabs: '分段标签'
    },
    en: {
      title: 'Foundations', lead: 'Every color, radius, shadow and font comes from the --dsw-* tokens of packages/client/ui-theme. The values on this page are read live from the running stylesheet.',
      neutral: 'Neutral: the bluish gray scale', neutralD: 'The light canvas is a warm cream (255,249,242); the dark canvas is bluish-950. Text uses bluish-1000 / 700 / 600 in light and 50 / 300 / 400 in dark.',
      cant: 'Cantilune violet scale', cantD: 'Brand 500 / 450 is the accent. 50–200 feed bubbles and soft fills; 600–900 are dark-mode fills.',
      alias: 'Semantic aliases', aliasD: 'Components reference aliases only. Each row is the same alias resolved in light and dark.', aName: 'Alias', aLight: 'Light', aDark: 'Dark', aUse: 'Used for',
      accents: 'Per-Space accent presets', accentsD: 'Six presets rebind only the accent aliases (accent, link, business, info fill) with matched lightness and chroma. Contrast of white text on the fill and of accent text on the real canvas and sidebar is computed live and must be at least 4.5:1.',
      pName: 'Preset', pFill: 'White / fill', pText: 'Text / canvas', pSide: 'Text / sidebar', light: 'Light', dark: 'Dark', pass: 'Pass',
      type: 'Type scale', typeD: 'One family (the system stack; PingFang SC for Chinese). Seven sizes and three weights. Cantilune Display is only for the wordmark and hero lines.',
      role: 'Role', size: 'Size / line', weight: 'Weight', use: 'Use', specimen: 'Specimen',
      tCaption: 'Caption', tMeta: 'Meta', tDense: 'Dense', tBody: 'Body', tTitle: 'Title', tPage: 'Page', tDisplay: 'Display',
      uCaption: 'Tag, badge', uMeta: 'Secondary info, time', uDense: 'Table rows, form labels', uBody: 'Body, buttons, list titles', uTitle: 'Group titles, dialogs', uPage: 'Page titles', uDisplay: 'Hero numbers and titles',
      sample: 'Finished 18 tasks this week, budget used 72.5%, next review Nov 8', numbers: 'Tabular numbers', numSample: '1,234.56  98%  2026-11-08  09:41',
      icons: 'Icons', iconsD: '16px canvas, 1.5px stroke, round caps, label-tertiary at rest and the current text color when active. Icon and text are centered in a flex row with a 6–8px gap, never baseline-aligned.', iconSizes: 'Sizes', iconAlign: 'Alignment', iconAll: 'All icons',
      radius: 'Radius', radiusD: 'Six steps, chosen by component role, not by width. One curve, superellipse(1.5); circles and capsules pair with corner-shape: round.',
      elev: 'Elevation', elevD: 'Flat elements have no shadow. Floating layers use elevation alone; the hairline is the first shadow layer, so no border is added on top.', ePanel: 'Menus, popovers, tips', eProm: 'Dialogs, the app window', eSoft: 'Composer, floating buttons',
      space: 'Spacing and density', spaceD: 'A 4px grid. Row height comes from --dsx-row-h; the three densities apply to every list.', dens: 'Density', compact: 'Compact', def: 'Default', comf: 'Comfortable',
      motion: 'Motion', motionD: '100–200ms on cubic-bezier(0.4, 0, 0.2, 1). All motion is removed when the system requests reduced motion.', hover: 'Hover to try', fast: 'Fast', base: 'Base', slow: 'Slow',
      menu: 'Menu', btnMd: 'Button md', btnSm: 'Button sm', input: 'Input / nav row', card: 'Settings card', modal: 'Dialog / panel', tagk: 'Keycap, inline code', seg: 'SegmentedControl', segTabs: 'SegmentedTabs'
    }
  });

  SC.css('foundations',
    '.fd-sw{display:grid;grid-template-columns:repeat(auto-fill,minmax(72px,1fr));gap:8px}.fd-sw>div{min-width:0}.fd-sw i{display:block;height:40px;border-radius:var(--dsw-radius-sm)}.fd-sw b{display:block;font-size:11px;line-height:16px;font-weight:500;margin-top:4px}.fd-sw span{display:block;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}' +
    '.fd-dot{display:inline-block;width:16px;height:16px;border-radius:50%;corner-shape:round;vertical-align:middle;margin-right:8px;box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3)}' +
    '.fd-ok{color:var(--dsw-alias-state-success-primary);font-weight:500}.fd-bad{color:var(--dsw-alias-state-error-primary);font-weight:500}' +
    '.fd-ty td:first-child{white-space:nowrap}.fd-spec{white-space:nowrap}' +
    '.fd-icons{display:grid;grid-template-columns:repeat(auto-fill,minmax(88px,1fr));gap:12px 8px}.fd-icons div{display:flex;flex-direction:column;align-items:center;gap:6px;min-width:0}.fd-icons span{font-size:11px;line-height:14px;color:var(--dsw-alias-label-tertiary);max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}' +
    '.fd-rad{display:flex;flex-wrap:wrap;gap:24px 32px}.fd-rad>div{display:flex;flex-direction:column;gap:8px;width:120px}.fd-rad i{display:block;height:56px;background:var(--dsx-tonal)}.fd-rad b{font-size:13px;font-weight:500}.fd-rad small{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}' +
    '.fd-el{display:flex;flex-wrap:wrap;gap:24px}.fd-el>div{width:200px;height:84px;border-radius:var(--dsw-radius-lg);background:var(--dsw-alias-bg-layer-3);padding:12px;display:flex;flex-direction:column;justify-content:flex-end}.fd-el b{font-size:13px;font-weight:500}.fd-el small{font-size:12px;color:var(--dsw-alias-label-tertiary)}' +
    '.fd-sp{display:flex;flex-direction:column;gap:6px}.fd-sp div{display:flex;align-items:center;gap:12px;font-size:12px;color:var(--dsw-alias-label-tertiary)}.fd-sp i{display:block;height:8px;border-radius:2px;background:var(--dsw-alias-brand-accent)}.fd-sp small{width:56px;font-variant-numeric:tabular-nums}' +
    '.fd-mo{display:flex;gap:32px;flex-wrap:wrap}.fd-mo>div{display:flex;flex-direction:column;gap:8px;width:200px}.fd-track{height:32px;border-radius:999px;corner-shape:round;background:var(--dsx-tonal);position:relative}.fd-ball{position:absolute;top:4px;left:4px;width:24px;height:24px;border-radius:50%;corner-shape:round;background:var(--dsw-alias-brand-accent);transition:transform var(--d) var(--ds-ease-in-out)}.fd-track:hover .fd-ball,.fd-track:focus-within .fd-ball{transform:translateX(calc(200px - 32px))}' +
    '@media(max-width:520px){.fd-alias thead{display:none}.fd-alias tr{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:2px 12px;padding:10px 0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}.fd-alias td{display:block;border:0;padding:0}.fd-alias td:first-child,.fd-alias td:last-child{grid-column:1/-1}.fd-alias .sc-map{word-break:break-all}.fd-alias td:last-child{color:var(--dsw-alias-label-tertiary)}}' +
    '.fd-dens .rows{width:100%}.fd-dens{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:32px}@media(max-width:800px){.fd-dens{grid-template-columns:minmax(0,1fr)}}' +
    '.fd-al{display:flex;gap:32px;flex-wrap:wrap;align-items:center}.fd-guide{position:relative;display:inline-flex;align-items:center;gap:8px;height:36px;padding:0 4px;background:linear-gradient(var(--dsw-alias-border-l2),var(--dsw-alias-border-l2)) 0 50%/100% .5px no-repeat}');

  /* resolve an alias to rgb in a given theme, no paint in between */
  function val(name, dark) {
    var b = document.body, d0 = b.hasAttribute('data-ds-dark-theme'), a0 = b.getAttribute('data-accent');
    b.removeAttribute('data-accent'); if (dark) b.setAttribute('data-ds-dark-theme', ''); else b.removeAttribute('data-ds-dark-theme');
    var rgb = C.cssVar(b, name);
    if (d0) b.setAttribute('data-ds-dark-theme', ''); else b.removeAttribute('data-ds-dark-theme'); if (a0) b.setAttribute('data-accent', a0);
    return rgb;
  }
  function hex(c) { if (typeof c === 'string') { var m = c.match(/^rgb\((\d+), (\d+), (\d+)\)$/); if (m) c = [+m[1], +m[2], +m[3]]; else return c.replace(/\s+/g, ' ').replace(/(\d+\.\d{2})\d+/g, '$1'); } return '#' + c.map(function (v) { return ('0' + v.toString(16)).slice(-2); }).join(''); }
  function scale(prefix, keys) {
    return '<div class="fd-sw">' + keys.map(function (k) { var rgb = C.rgbOf(C.cssVar(document.body, '--dsw-static-' + prefix + '-' + k)); return '<div><i style="background:var(--dsw-static-' + prefix + '-' + k + ');box-shadow:inset 0 0 0 .5px var(--dsw-alias-border-l3)"></i><b>' + k + '</b><span>' + hex(rgb) + '</span></div>'; }).join('') + '</div>';
  }
  function aliasRows() {
    var rows = [
      ['bg-base', SC.L('画布', 'Canvas')], ['bg-module-platform', SC.L('一级底色：well、tag、segmented 底', 'Tonal step: well, tag, segmented track')], ['bg-layer-3', SC.L('悬浮层底', 'Floating layer')], ['label-primary', SC.L('主文字', 'Primary text')], ['label-secondary', SC.L('次文字', 'Secondary text')], ['label-tertiary', SC.L('三级文字、图标', 'Tertiary text, icons')], ['border-l2', SC.L('发丝线（行分隔）', 'Hairline (row dividers)')], ['border-l4', SC.L('输入框描边', 'Input stroke')],
      ['brand-accent', SC.L('强调：选中、进度、开关', 'Accent: selection, progress, switch')], ['link', SC.L('链接与强调文字', 'Links and accent text')], ['button-primary-fill', SC.L('主按钮（近黑）', 'Primary button (near-black)')], ['state-success-primary', SC.L('成功', 'Success')], ['state-warn-primary', SC.L('警告', 'Warning')], ['state-error-primary', SC.L('错误', 'Error')], ['toast-bg', SC.L('Toast 底', 'Toast fill')]
    ];
    var out = rows.map(function (r) { var n = '--dsw-alias-' + r[0], l = val(n, false), d = val(n, true); return '<tr><td><span class="sc-map">' + n + '</span></td><td><span class="fd-dot" style="background:' + (typeof l==='string'?l:C.rgbStr(l)) + '"></span>' + hex(l) + '</td><td><span class="fd-dot" style="background:' + (typeof d==='string'?d:C.rgbStr(d)) + '"></span>' + hex(d) + '</td><td class="c-3">' + esc(r[1]) + '</td></tr>'; });
    var sb = '--dsw-specific-sidebar-fill', l = val(sb, false), d = val(sb, true);
    out.splice(2, 0, '<tr><td><span class="sc-map">' + sb + '</span></td><td><span class="fd-dot" style="background:' + (typeof l==='string'?l:C.rgbStr(l)) + '"></span>' + hex(l) + '</td><td><span class="fd-dot" style="background:' + (typeof d==='string'?d:C.rgbStr(d)) + '"></span>' + hex(d) + '</td><td class="c-3">' + esc(SC.L('侧栏底色', 'Sidebar fill')) + '</td></tr>');
    return out.join('');
  }
  function cell(r) { var ok = r >= 4.5; return '<span class="' + (ok ? 'fd-ok' : 'fd-bad') + '">' + r.toFixed(2) + ':1</span>'; }
  function accentRows() {
    return SC.ACCENTS.map(function (a) {
      var L = C.probe(a, false), D = C.probe(a, true);
      var cs = [C.contrast(L.white, L['brand-accent']), Math.min(C.contrast(L.link, L['bg-base']), C.contrast(L['state-business-primary'], L['bg-base'])), Math.min(C.contrast(L.link, L.sidebar), C.contrast(L['state-business-primary'], L.sidebar)), C.contrast(D.white, D['brand-accent']), Math.min(C.contrast(D.link, D['bg-base']), C.contrast(D['state-business-primary'], D['bg-base'])), Math.min(C.contrast(D.link, D.sidebar), C.contrast(D['state-business-primary'], D.sidebar))];
      return '<tr><td><span class="fd-dot" style="background:' + C.rgbStr(L['brand-accent']) + '"></span><span class="fd-dot" style="background:' + C.rgbStr(D['brand-accent']) + ';margin-right:8px"></span>' + esc(SC.t('chrome.accent.' + a)) + '</td>' + cs.map(function (c) { return '<td>' + cell(c) + '</td>'; }).join('') + '<td>' + (cs.every(function (c) { return c >= 4.5; }) ? '<span class="fd-ok">' + I('check', 14, 'ic--ink') + '</span>' : '<span class="fd-bad">!</span>') + '</td></tr>';
    }).join('');
  }
  function tbl(head, rows, cls) { return '<div class="sc-scroll-x"><table class="sc-table ' + (cls || '') + '"><thead><tr>' + head + '</tr></thead><tbody>' + rows + '</tbody></table></div>'; }
  function sec(k, body) { return '<section class="sec"><div class="sec-head"><h2 class="t-title">' + esc(S(k)) + '</h2></div><p class="sc-note" style="margin-bottom:16px">' + esc(S(k + 'D')) + '</p>' + body + '</section>'; }

  function build() {
    var h = '<div class="page-head"><div><h1 class="t-display">' + esc(S('title')) + '</h1><p class="sc-lead" style="margin-top:8px">' + esc(S('lead')) + '</p></div></div>';
    h += sec('neutral', scale('neutral-bluish', ['00', '50', '60', '75', '100', '150', '200', '300', '400', '500', '600', '700', '750', '800', '850', '900', '950', '1000']));
    h += sec('cant', scale('cantilune', ['50', '100', '200', '300', '400', '450', '500', '600', '800', '900']));
    h += sec('alias', tbl('<th>' + esc(S('aName')) + '</th><th>' + esc(S('aLight')) + '</th><th>' + esc(S('aDark')) + '</th><th>' + esc(S('aUse')) + '</th>', aliasRows(), 'fd-alias'));
    h += sec('accents', tbl('<th>' + esc(S('pName')) + '</th><th>' + esc(S('light')) + ' · ' + esc(S('pFill')) + '</th><th>' + esc(S('light')) + ' · ' + esc(S('pText')) + '</th><th>' + esc(S('light')) + ' · ' + esc(S('pSide')) + '</th><th>' + esc(S('dark')) + ' · ' + esc(S('pFill')) + '</th><th>' + esc(S('dark')) + ' · ' + esc(S('pText')) + '</th><th>' + esc(S('dark')) + ' · ' + esc(S('pSide')) + '</th><th>' + esc(S('pass')) + '</th>', accentRows()) + '<div class="hstack gap-3 wrap" style="margin-top:20px">' + SC.ACCENTS.map(function (a) { return '<span class="hstack gap-2"><button class="btn btn--accent btn--sm" type="button" data-pv="' + a + '">' + esc(SC.t('chrome.accent.' + a)) + '</button></span>'; }).join('') + '</div><p class="sc-note" style="margin-top:8px">' + esc(SC.L('点击按钮把整个展示切换到该预设。', 'Click a button to switch the whole showcase to that preset.')) + '</p>');
    var T = [[11, 16, 500, 'tCaption', 'uCaption'], [12, 18, 400, 'tMeta', 'uMeta'], [13, 20, 400, 'tDense', 'uDense'], [14, 22, 400, 'tBody', 'uBody'], [16, 24, 600, 'tTitle', 'uTitle'], [20, 28, 600, 'tPage', 'uPage'], [28, 36, 600, 'tDisplay', 'uDisplay']];
    h += sec('type', tbl('<th>' + esc(S('role')) + '</th><th>' + esc(S('size')) + '</th><th>' + esc(S('weight')) + '</th><th>' + esc(S('specimen')) + '</th><th>' + esc(S('use')) + '</th>', T.map(function (r) { return '<tr class="fd-ty"><td>' + esc(S(r[3])) + '</td><td class="num">' + r[0] + ' / ' + r[1] + '</td><td class="num">' + r[2] + '</td><td><div style="font-size:' + r[0] + 'px;line-height:' + r[1] + 'px;font-weight:' + r[2] + '">' + esc(S('sample')) + '</div></td><td class="c-3">' + esc(S(r[4])) + '</td></tr>'; }).join('')) +
      '<div class="sc-grid" style="margin-top:24px"><div><div class="sc-sub" style="margin-top:0">' + esc(S('numbers')) + '</div><div class="num" style="font-size:20px;line-height:28px;font-weight:600">' + esc(S('numSample')) + '</div></div><div><div class="sc-sub" style="margin-top:0">Display</div><div class="t-brand" style="font-size:28px;line-height:36px">Cantilune 月织</div></div><div><div class="sc-sub" style="margin-top:0">Latin / 中文 / 123</div><div style="font-size:16px;line-height:24px">Agents 在 3 分钟内完成了 12 项审批 and 4 reviews</div></div></div>');
    var names = (window.__CL_ICON_NAMES || []);
    h += sec('icons', '<div class="sc-sub" style="margin-top:0">' + esc(S('iconSizes')) + '</div><div class="hstack gap-5">' + [[14, 'ic--sm'], [16, ''], [20, 'ic--lg'], [24, 'ic--xl']].map(function (s) { return '<div class="hstack gap-2">' + I('inbox', s[0]) + '<span class="t-meta num">' + s[0] + '</span></div>'; }).join('') + '</div>' +
      '<div class="sc-sub">' + esc(S('iconAlign')) + '</div><div class="fd-al"><span class="fd-guide">' + I('inbox') + '<span>' + esc(SC.t('shell.inbox')) + '</span></span><button class="btn btn--outline" type="button">' + I('plus') + esc(SC.t('shell.new')) + '</button><span class="hstack gap-2"><span class="av av--agent av--sm">' + I('bot', 12, 'ic--ink') + '</span><span>' + esc(SC.L('智能体 · 圆角方形', 'Agent · rounded square')) + '</span></span></div>' +
      '<div class="sc-sub">' + esc(S('iconAll')) + ' <span class="num">' + names.length + '</span></div><div class="fd-icons">' + names.map(function (n) { return '<div>' + I(n, 20, 'ic--ink') + '<span>' + n + '</span></div>'; }).join('') + '</div>');
    var R = [['xs', 4, 'tagk'], ['sm', 8, 'btnSm'], ['md', 12, 'btnMd'], ['lg', 16, 'menu'], ['xl', 20, 'card'], ['panel', 28, 'modal']];
    h += sec('radius', '<div class="fd-rad">' + R.map(function (r) { return '<div><i style="border-radius:var(--dsw-radius-' + r[0] + ')"></i><b class="num">R' + r[1] + '</b><small>' + esc(S(r[2])) + (r[0] === 'md' ? ' · ' + esc(S('input')) : '') + (r[0] === 'lg' ? ' · ' + esc(S('segTabs')) : '') + (r[0] === 'sm' ? ' · ' + esc(S('seg')) : '') + '</small><span class="sc-map">--dsw-radius-' + r[0] + '</span></div>'; }).join('') + '</div>');
    h += sec('elev', '<div class="fd-el"><div style="box-shadow:var(--dsw-elevation-panel)"><b>panel</b><small>' + esc(S('ePanel')) + '</small></div><div style="box-shadow:var(--dsw-elevation-prominent)"><b>prominent</b><small>' + esc(S('eProm')) + '</small></div><div style="box-shadow:var(--dsw-elevation-soft)"><b>soft</b><small>' + esc(S('eSoft')) + '</small></div></div>');
    var rowsDemo = function (d) { return '<div><div class="sc-sub" style="margin-top:0">' + esc(S(d[1])) + ' · <span class="num">' + d[0] + 'px</span></div><div class="rows" style="--dsx-row-h:' + d[0] + 'px">' + ['inbox', 'planner', 'chat'].map(function (k) { return '<div class="row" style="min-height:calc(var(--dsx-row-h) + 8px)">' + I({ inbox: 'inbox', planner: 'calendar-clock', chat: 'message' }[k]) + '<span class="row__title">' + esc(SC.t('shell.' + k)) + '</span></div>'; }).join('') + '</div></div>'; };
    h += sec('space', '<div class="fd-sp">' + [1, 2, 3, 4, 5, 6, 7].map(function (n) { var px = [4, 8, 12, 16, 24, 32, 48][n - 1]; return '<div><small class="sc-map">--dsx-' + n + '</small><i style="width:' + px + 'px"></i><span class="num">' + px + 'px</span></div>'; }).join('') + '</div><div class="sc-sub">' + esc(S('dens')) + '</div><div class="fd-dens">' + [[32, 'compact'], [36, 'def'], [40, 'comf']].map(rowsDemo).join('') + '</div>');
    h += sec('motion', '<div class="fd-mo">' + [['fast', '.1s', 100], ['base', '.2s', 200], ['slow', '.3s', 300]].map(function (m) { return '<div><div class="hstack"><b style="font-size:13px;font-weight:500">' + esc(S(m[0])) + '</b><span class="t-meta end num">' + m[2] + 'ms</span></div><div class="fd-track" tabindex="0" style="--d:' + m[1] + '"><i class="fd-ball"></i></div></div>'; }).join('') + '</div><p class="sc-note" style="margin-top:8px">' + esc(S('hover')) + '</p>');
    return h;
  }

  SC.register({
    id: 'foundations', group: 'guide', icon: 'layers', wide: true, title: { zh: '基础', en: 'Foundations' }, keywords: 'color token type icon radius elevation spacing motion accent contrast',
    render: function (el) {
      el.innerHTML = build();
      el.addEventListener('click', function (e) { var b = e.target.closest('[data-pv]'); if (b) SC.setAccent(b.dataset.pv); });
      var off = SC.on('theme', function () { el.innerHTML = build(); });
      return off;
    }
  });
})();
