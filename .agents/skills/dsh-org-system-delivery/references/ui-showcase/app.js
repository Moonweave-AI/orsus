/* Cantilune showcase runtime (v2): router, theme/accent/lang/density/device state, screen registry, i18n, helpers and the flat product shell.
   No build step, works from file://. Screens are classic scripts that call Showcase.register(...).
   Markup helpers emit the dsx.css classes (.tag .av .bar .kbd .toast .modal .menu); there are no cl-* classes in v2.

   TO ADD A SCREEN: create screens/<name>.js, then append its path to SCREEN_FILES below. Order = order in the left index inside its group. */
(function () {
  'use strict';

  var SCREEN_FILES = [
    'screens/principles.js',
    'screens/foundations.js',
    'screens/components.js',
    'screens/shell.js',
    'screens/login-and-return.js',
    'screens/onboarding.js',
    'screens/home-today.js',
    'screens/inbox-triage.js',
    'screens/planner.js',
    'screens/chat.js',
    'screens/agent-profile.js',
    'screens/org-chart.js',
    'screens/workforce-requisitions.js',
    'screens/workforce-probation.js',
    'screens/workforce-offboarding.js',
    'screens/projects.js',
    'screens/task-peek.js',
    'screens/goals.js',
    'screens/automations.js',
    'screens/signals.js',
    'screens/dashboards.js',
    'screens/command-palette.js',
    'screens/settings.js',
    'screens/states.js'
  ];

  /* Groups of the screen index (left of the showcase). Unknown group ids are appended automatically. */
  var GROUPS = [
    { id: 'guide', zh: '设计系统', en: 'Design system' },
    { id: 'entry', zh: '进入产品', en: 'Getting in' },
    { id: 'daily', zh: '每日工作', en: 'Daily work' },
    { id: 'collab', zh: '协作与对话', en: 'Collaboration' },
    { id: 'work', zh: '项目与任务', en: 'Projects & tasks' },
    { id: 'org', zh: '组织与智能体', en: 'Organization & agents' },
    { id: 'workforce', zh: '人力流程', en: 'Workforce' },
    { id: 'automate', zh: '自动化与目标', en: 'Automation & goals' },
    { id: 'insight', zh: '洞察', en: 'Insight' },
    { id: 'system', zh: '系统', en: 'System' }
  ];
  var ACCENTS = ['violet', 'indigo', 'teal', 'green', 'amber', 'rose'];

  var DEFAULT_SCREEN = 'principles', BUILD = Date.now(); /* cache-buster so edits show on reload */
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  /* ------------------------------------------------------------ storage + state */
  function sget(k, d) { try { var v = localStorage.getItem('cl-showcase-' + k); return v == null ? d : v; } catch (e) { return d; /* storage blocked */ } }
  function sset(k, v) { try { localStorage.setItem('cl-showcase-' + k, v); } catch (e) { /* storage blocked: setting lasts for this page view only */ } }
  var state = { lang: sget('lang', 'zh') === 'en' ? 'en' : 'zh', theme: sget('theme', 'system'), accent: sget('accent', 'violet'), density: sget('density', 'default'), device: sget('device', 'desktop'), collapsed: false, ratio: 0.35, dark: false };
  if (['light', 'dark', 'system'].indexOf(state.theme) < 0) state.theme = 'system';
  if (ACCENTS.indexOf(state.accent) < 0) state.accent = 'violet';
  var darkMq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  function resolveDark() { return state.theme === 'dark' || (state.theme === 'system' && !!(darkMq && darkMq.matches)); }

  /* ------------------------------------------------------------ events */
  var listeners = {}, mountCleanups = [];
  function on(name, fn) {
    (listeners[name] = listeners[name] || []).push(fn);
    var off = function () { listeners[name] = (listeners[name] || []).filter(function (f) { return f !== fn; }); };
    mountCleanups.push(off);
    return off;
  }
  function emit(name, data) { (listeners[name] || []).slice().forEach(function (f) { f(data); }); }

  /* ------------------------------------------------------------ i18n */
  var dict = { zh: {}, en: {} };
  function addStrings(obj, prefix) {
    ['zh', 'en'].forEach(function (l) {
      var src = obj[l] || {};
      Object.keys(src).forEach(function (k) { dict[l][(prefix ? prefix + '.' : '') + k] = src[k]; });
    });
  }
  function t(key, vars) {
    var s = dict[state.lang][key];
    if (s == null) s = dict[state.lang === 'zh' ? 'en' : 'zh'][key];
    if (s == null) return key;
    if (vars) s = s.replace(/\{(\w+)\}/g, function (m, k) { return vars[k] == null ? m : vars[k]; });
    return s;
  }
  /* strings('home', {zh:{title:'今天'}, en:{title:'Today'}}) returns s('title', vars) bound to the prefix. */
  function strings(prefix, obj) { addStrings(obj, prefix); return function (k, v) { return t(prefix + '.' + k, v); }; }
  function L(zh, en) { return state.lang === 'zh' ? zh : en; }
  function pick(o) { return o == null ? '' : typeof o === 'string' ? o : (o[state.lang] || o.zh || o.en || ''); }

  addStrings({
    zh: {
      'chrome.sub': '设计展示', 'chrome.search': '跳转到界面…', 'chrome.compact': '紧凑', 'chrome.default': '默认', 'chrome.comfortable': '舒适',
      'chrome.notYet': '这个界面不在本次展示范围内', 'chrome.notYetDesc': '后续构建会补齐。', 'chrome.palette.screens': '界面', 'chrome.palette.actions': '操作',
      'chrome.palette.empty': '没有匹配项', 'chrome.palette.hint': '输入以搜索', 'chrome.palette.nav': '导航', 'chrome.palette.open': '打开', 'chrome.palette.close': '关闭',
      'chrome.act.theme': '切换主题', 'chrome.act.lang': '切换语言', 'chrome.act.density': '切换密度', 'chrome.act.device': '切换设备', 'chrome.act.accent': '切换强调色', 'chrome.mobileNote': '移动端 390 宽', 'chrome.desktopNote': '桌面端',
      'chrome.footer': '所有数据均为演示用的虚构内容。', 'chrome.kbd': '快捷键 ⌘K 打开面板',
      'chrome.accent.violet': '紫', 'chrome.accent.indigo': '靛蓝', 'chrome.accent.teal': '青', 'chrome.accent.green': '绿', 'chrome.accent.amber': '琥珀', 'chrome.accent.rose': '玫红',
      'shell.home': '今天', 'shell.inbox': '收件箱', 'shell.planner': '计划', 'shell.chat': '对话', 'shell.org': '组织架构', 'shell.agents': '智能体', 'shell.workforce': '人力', 'shell.goals': '目标',
      'shell.automations': '自动化', 'shell.signals': '信号', 'shell.dashboards': '仪表盘', 'shell.settings': '设置', 'shell.projects': '项目与任务',
      'shell.workforce-requisitions': '招聘需求', 'shell.workforce-probation': '试用期', 'shell.workforce-offboarding': '离职交接',
      'shell.g.personal': '个人', 'shell.g.org': '组织', 'shell.g.work': '工作', 'shell.g.automate': '自动化与目标', 'shell.g.insight': '洞察',
      'shell.workspaces': '工作空间', 'shell.newSpace': '新建空间', 'shell.search': '搜索或输入命令',
      'shell.collapse': '收起侧栏', 'shell.expand': '展开侧栏', 'shell.more': '更多', 'shell.me': '林知夏', 'shell.role': '运营负责人', 'shell.projectsLabel': '项目', 'shell.channelsLabel': '频道', 'shell.agentsLabel': '智能体',
      'shell.space1': '月织科技', 'shell.space2': '个人空间', 'shell.space3': '开源社区', 'shell.p1': 'Atlas 发布', 'shell.p2': '官网改版', 'shell.p3': '客户成功',
      'shell.c1': '综合', 'shell.c2': '产品', 'shell.c3': '值班', 'shell.a1': '研究助理 · 小析', 'shell.a2': '运营助理 · 阿澜', 'shell.splitHint': '导航 : 工作空间 = 7 : 13，可拖动，双击还原',
      'shell.new': '新建', 'shell.notif': '通知', 'shell.account': '账户'
    },
    en: {
      'chrome.sub': 'Design showcase', 'chrome.search': 'Jump to screen…', 'chrome.compact': 'Compact', 'chrome.default': 'Default', 'chrome.comfortable': 'Comfortable',
      'chrome.notYet': 'This screen is outside this showcase pass', 'chrome.notYetDesc': 'A later build adds it.', 'chrome.palette.screens': 'Screens', 'chrome.palette.actions': 'Actions',
      'chrome.palette.empty': 'No matches', 'chrome.palette.hint': 'Type to search', 'chrome.palette.nav': 'Navigate', 'chrome.palette.open': 'Open', 'chrome.palette.close': 'Close',
      'chrome.act.theme': 'Cycle theme', 'chrome.act.lang': 'Switch language', 'chrome.act.density': 'Cycle density', 'chrome.act.device': 'Toggle device', 'chrome.act.accent': 'Cycle accent', 'chrome.mobileNote': 'Mobile, 390 wide', 'chrome.desktopNote': 'Desktop',
      'chrome.footer': 'All data is fictional and for demonstration.', 'chrome.kbd': 'Press ⌘K for the palette',
      'chrome.accent.violet': 'Violet', 'chrome.accent.indigo': 'Indigo', 'chrome.accent.teal': 'Teal', 'chrome.accent.green': 'Green', 'chrome.accent.amber': 'Amber', 'chrome.accent.rose': 'Rose',
      'shell.home': 'Today', 'shell.inbox': 'Inbox', 'shell.planner': 'Planner', 'shell.chat': 'Chat', 'shell.org': 'Org chart', 'shell.agents': 'Agents', 'shell.workforce': 'Workforce', 'shell.goals': 'Goals',
      'shell.automations': 'Automations', 'shell.signals': 'Signals', 'shell.dashboards': 'Dashboards', 'shell.settings': 'Settings', 'shell.projects': 'Projects & tasks',
      'shell.workforce-requisitions': 'Requisitions', 'shell.workforce-probation': 'Probation', 'shell.workforce-offboarding': 'Offboarding',
      'shell.g.personal': 'Personal', 'shell.g.org': 'Organization', 'shell.g.work': 'Work', 'shell.g.automate': 'Automation & goals', 'shell.g.insight': 'Insight',
      'shell.workspaces': 'Workspaces', 'shell.newSpace': 'New Space', 'shell.search': 'Search or run a command',
      'shell.collapse': 'Collapse sidebar', 'shell.expand': 'Expand sidebar', 'shell.more': 'More', 'shell.me': 'Lin Zhixia', 'shell.role': 'Head of Operations', 'shell.projectsLabel': 'Projects', 'shell.channelsLabel': 'Channels', 'shell.agentsLabel': 'Agents',
      'shell.space1': 'Moonloom Labs', 'shell.space2': 'Personal', 'shell.space3': 'Open Source Guild', 'shell.p1': 'Atlas launch', 'shell.p2': 'Website redesign', 'shell.p3': 'Customer success',
      'shell.c1': 'general', 'shell.c2': 'product', 'shell.c3': 'on-call', 'shell.a1': 'Research · Xiaoxi', 'shell.a2': 'Ops · Alan', 'shell.splitHint': 'Navigation : workspaces = 7 : 13, drag to resize, double-click to reset',
      'shell.new': 'New', 'shell.notif': 'Notifications', 'shell.account': 'Account'
    }
  });

  /* ------------------------------------------------------------ markup helpers (emit dsx.css classes) */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  /* icon(name, size?, extraClass?): 14 -> .ic--sm, 20 -> .ic--lg, 24 -> .ic--xl, other sizes inline. Default 16. */
  function icon(name, size, cls) {
    var c = 'ic', st = '';
    if (size === 14 || size === 13 || size === 12 || size === 15) c += ' ic--sm'; else if (size === 18 || size === 20) c += ' ic--lg'; else if (size === 24) c += ' ic--xl';
    else if (size && size !== 16) st = ' style="width:' + size + 'px;height:' + size + 'px"';
    return '<svg class="' + c + (cls ? ' ' + cls : '') + '" aria-hidden="true" focusable="false"' + st + '><use href="#i-' + name + '"/></svg>';
  }
  function hash(str) { var h = 0; for (var i = 0; i < str.length; i++) h = (h * 31 + str.charCodeAt(i)) >>> 0; return h; }
  function initials(name) {
    name = String(name || '?').trim();
    if (/[㐀-鿿]/.test(name)) return name.charAt(0);
    var p = name.split(/\s+/); return (p[0].charAt(0) + (p[1] ? p[1].charAt(0) : '')).toUpperCase();
  }
  var PRES = { online: 'ok', running: 'info', busy: 'warn', paused: 'warn', idle: '', offline: '' };
  var AVSIZE = { xs: 'av--sm', sm: '', md: '', lg: 'av--lg', xl: 'av--xl', '2xl': 'av--xl av--2xl' };
  /* avatar(name, {agent, presence:'online|running|busy|paused|idle|offline', size:'xs|sm|lg|xl|2xl', space, label, icon}).
     People are circles, agents rounded squares, Spaces rounded squares on a tonal fill. Hue options are ignored: no rainbow palette. */
  function avatar(name, o) {
    o = o || {};
    var cls = 'av ' + (AVSIZE[o.size] || '') + (o.agent ? ' av--agent' : '') + (o.space ? ' av--space' : '');
    var inner = o.icon ? icon(o.icon, 14) : esc(initials(name));
    var lbl = esc(o.label || name) + (o.agent ? (state.lang === 'zh' ? '（智能体）' : ' (agent)') : '');
    var av = '<span class="' + cls.replace(/\s+/g, ' ').trim() + '" role="img" aria-label="' + lbl + '">' + inner + '</span>';
    if (!o.presence) return av;
    return '<span class="av-wrap">' + av + '<i class="dot ' + (PRES[o.presence] ? 'dot--' + PRES[o.presence] : '') + ' av-wrap__p" data-presence="' + esc(o.presence) + '"></i></span>';
  }
  function avatars(list, max) {
    max = max || 4; var h = '<span class="avs">';
    list.slice(0, max).forEach(function (p) { h += avatar(p.name, { size: 'xs', agent: p.agent }); });
    if (list.length > max) h += '<span class="av av--sm">+' + (list.length - max) + '</span>';
    return h + '</span>';
  }
  var TONE = { success: 'ok', ok: 'ok', info: 'info', accent: 'info', warning: 'warn', warn: 'warn', danger: 'bad', error: 'bad', bad: 'bad', outline: 'outline', quiet: 'quiet' };
  function toneOf(t) { return TONE[t] || ''; }
  /* badge(text, tone, {dot, icon}) -> .tag. Tones: ok/success, info/accent, warn/warning, bad/danger, outline, quiet, neutral. */
  function badge(text, tone, o) {
    o = o || {}; var tn = toneOf(tone);
    return '<span class="tag' + (tn ? ' tag--' + tn : '') + '">' + (o.dot ? '<i class="dot' + (tn && tn !== 'outline' && tn !== 'quiet' ? ' dot--' + tn : '') + '"></i>' : '') + (o.icon ? icon(o.icon, 12) : '') + esc(text) + '</span>';
  }
  function kbd(keys) { return String(keys).split(' ').map(function (k) { return '<kbd class="kbd">' + esc(k) + '</kbd>'; }).join(''); }
  function progress(v, tone) { var tn = toneOf(tone); return '<div class="bar' + (tn === 'ok' ? ' bar--ok' : tn === 'warn' ? ' bar--warn' : tn === 'bad' ? ' bar--bad' : '') + '" role="progressbar" aria-valuenow="' + v + '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + Math.max(0, Math.min(100, v)) + '%"></i></div>'; }
  /* ring(v, tone, size, label): flat SVG ring, 3px stroke, number inside. */
  function ring(v, tone, size, label) {
    size = size || 40; var tn = toneOf(tone), r = (size - 3) / 2, c = 2 * Math.PI * r, d = c * Math.max(0, Math.min(100, v)) / 100;
    return '<span class="ring' + (tn ? ' ring--' + tn : '') + '" style="--_s:' + size + 'px" role="img" aria-label="' + v + '%"><svg viewBox="0 0 ' + size + ' ' + size + '" aria-hidden="true"><circle class="ring__t" cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '"/><circle class="ring__v" cx="' + size / 2 + '" cy="' + size / 2 + '" r="' + r + '" stroke-dasharray="' + d.toFixed(1) + ' ' + c.toFixed(1) + '" transform="rotate(-90 ' + size / 2 + ' ' + size / 2 + ')"/></svg><span class="num">' + (label == null ? v : label) + '</span></span>';
  }
  function spark(data, o) {
    o = o || {}; var w = 100, h = 28, min = Math.min.apply(null, data), max = Math.max.apply(null, data), r = max - min || 1, tn = toneOf(o.tone);
    var pts = data.map(function (d, i) { return [i / (data.length - 1) * w, h - 3 - (d - min) / r * (h - 6)]; });
    var d = pts.map(function (p, i) { return (i ? 'L' : 'M') + p[0].toFixed(1) + ' ' + p[1].toFixed(1); }).join(' ');
    return '<svg class="spark' + (tn ? ' spark--' + tn : '') + '" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true"><path class="area" d="' + d + ' L' + w + ' ' + h + ' L0 ' + h + 'Z"/><path class="line" d="' + d + '"/></svg>';
  }
  function hb(pattern) { return '<span class="hb" role="img" aria-label="heartbeat">' + pattern.split('').map(function (c) { return '<i data-s="' + ({ o: 'ok', m: 'miss', s: 'slow', i: 'idle', w: 'work' }[c] || 'ok') + '"></i>'; }).join('') + '</span>'; }
  var ST = { todo: ['circle', 'st--todo'], backlog: ['circle-dashed', 'st--todo'], doing: ['circle-half', 'st--doing'], progress: ['circle-half', 'st--doing'], review: ['circle-half', 'st--review'], done: ['check-circle', 'st--done'], blocked: ['x-circle', 'st--blocked'], canceled: ['x-circle', 'st--todo'] };
  /* status(s): flat 14px state glyph; colour only for doing (accent), review (warn), done (ok), blocked (bad). */
  function status(s) { var d = ST[s] || ST.todo; return '<span class="st ' + d[1] + '" data-status="' + esc(s) + '">' + icon(d[0], 14) + '</span>'; }
  /* pri(p): three-bar priority glyph; p = 1..3 filled bars (4 = urgent, all bars plus accent-free emphasis). */
  function pri(p) { var n = Math.max(0, Math.min(3, +p || 0)); return '<span class="pri" data-p="' + esc(p) + '" aria-hidden="true">' + [1, 2, 3].map(function (i) { return '<i' + (i <= n ? ' class="on"' : '') + '></i>'; }).join('') + '</span>'; }

  /* CSS injected once per screen: Showcase.css('home', '...css...') */
  var cssDone = {};
  function css(id, text) { if (cssDone[id]) return; cssDone[id] = 1; var s = document.createElement('style'); s.setAttribute('data-screen-css', id); s.textContent = text; document.head.appendChild(s); }

  /* colour utilities (live contrast numbers) */
  var cv = document.createElement('canvas'); cv.width = cv.height = 1; var cx = cv.getContext('2d', { willReadFrequently: true });
  function rgbOf(c) { cx.clearRect(0, 0, 1, 1); cx.fillStyle = '#000'; cx.fillStyle = c; cx.fillRect(0, 0, 1, 1); var d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]]; }
  function lum(rgb) { var a = rgb.map(function (v) { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * a[0] + 0.7152 * a[1] + 0.0722 * a[2]; }
  function contrast(a, b) { var l1 = lum(a), l2 = lum(b), hi = Math.max(l1, l2), lo = Math.min(l1, l2); return (hi + 0.05) / (lo + 0.05); }
  function cssVar(el, name) { var p = document.createElement('i'); p.style.cssText = 'position:absolute;visibility:hidden;color:var(' + name + ')'; el.appendChild(p); var v = getComputedStyle(p).color; p.remove(); return v; }
  /* probe(preset, dark): resolved colours of one accent preset in one theme, read by toggling the body attributes synchronously (no paint happens in between). */
  function probe(preset, dark) {
    var b = document.body, a0 = b.getAttribute('data-accent'), d0 = b.hasAttribute('data-ds-dark-theme');
    if (preset === 'violet') b.removeAttribute('data-accent'); else b.setAttribute('data-accent', preset);
    if (dark) b.setAttribute('data-ds-dark-theme', ''); else b.removeAttribute('data-ds-dark-theme');
    var o = {}; ['brand-accent', 'link', 'state-business-primary', 'button-info-fill', 'bg-base', 'label-primary'].forEach(function (k) { o[k] = rgbOf(cssVar(b, '--dsw-alias-' + k)); });
    o.sidebar = rgbOf(cssVar(b, '--dsw-specific-sidebar-fill')); o.white = [255, 255, 255];
    if (a0 == null) b.removeAttribute('data-accent'); else b.setAttribute('data-accent', a0);
    if (d0) b.setAttribute('data-ds-dark-theme', ''); else b.removeAttribute('data-ds-dark-theme');
    return o;
  }
  function rgbStr(c) { return 'rgb(' + c.join(',') + ')'; }

  /* ------------------------------------------------------------ overlays: toast, dialog, palette */
  function overlayRoot() {
    var dev = $('.sc-device');
    if (dev && dev.offsetParent !== null && document.body.getAttribute('data-nodev') !== '1') return dev;
    return $('#sc-fixed-root');
  }
  function toast(o) {
    var root = overlayRoot(), host = $(':scope > .toast-host', root);
    if (!host) { host = document.createElement('div'); host.className = 'toast-host'; host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Notifications'); host.setAttribute('aria-live', 'polite'); root.appendChild(host); }
    var el = document.createElement('div'); el.className = 'toast';
    var tn = toneOf(o.tone);
    el.innerHTML = '<i class="dot' + (tn && tn !== 'outline' ? ' dot--' + tn : '') + '"></i><div class="toast__body"><div class="toast__title">' + esc(o.title) + '</div>' + (o.desc ? '<div class="toast__desc">' + esc(o.desc) + '</div>' : '') + '</div>' +
      (o.action ? '<button class="btn btn--sm toast__act" type="button">' + esc(o.action.label) + '</button>' : '') +
      '<button class="iconbtn toast__x" type="button" aria-label="Dismiss">' + icon('x', 14) + '</button>';
    host.appendChild(el);
    var closed = false, tm;
    function close() { if (closed) return; closed = true; clearTimeout(tm); el.classList.add('is-leaving'); setTimeout(function () { el.remove(); }, 160); }
    if (o.action) $('.toast__act', el).addEventListener('click', function () { if (o.action.onClick) o.action.onClick(); close(); });
    $('.toast__x', el).addEventListener('click', close);
    tm = setTimeout(close, o.duration || 5000);
    while (host.children.length > 3) host.firstChild.remove();
    return { close: close };
  }
  var BTN = { primary: 'btn--primary', danger: 'btn--danger-solid', accent: 'btn--accent', secondary: 'btn--outline', ghost: 'btn--ghost' };
  /* dialog({title, desc, body:html, actions:[{label, value, tone:'primary|danger|accent|secondary'}]}) -> Promise(value|undefined) */
  function dialog(o) {
    return new Promise(function (resolve) {
      var root = overlayRoot(), prev = document.activeElement;
      var scrim = document.createElement('div'); scrim.className = 'scrim';
      var d = document.createElement('div'); d.className = 'modal'; d.setAttribute('role', o.alert ? 'alertdialog' : 'dialog'); d.setAttribute('aria-modal', 'true'); d.setAttribute('aria-labelledby', 'sc-dlg-t');
      d.innerHTML = '<div class="modal__head"><h2 class="modal__title" id="sc-dlg-t">' + esc(o.title) + '</h2>' + (o.desc ? '<p class="modal__desc">' + esc(o.desc) + '</p>' : '') + '</div>' + (o.body ? '<div class="modal__body">' + o.body + '</div>' : '') +
        '<div class="modal__foot">' + (o.actions || [{ label: 'OK', value: true, tone: 'primary' }]).map(function (a, i) { return '<button class="btn ' + (BTN[a.tone] || 'btn--ghost') + '" type="button" data-i="' + i + '">' + esc(a.label) + '</button>'; }).join('') + '</div>';
      root.appendChild(scrim); root.appendChild(d);
      function close(v) { document.removeEventListener('keydown', key, true); scrim.remove(); d.remove(); if (prev && prev.focus) prev.focus(); resolve(v); }
      function key(e) {
        if (e.key === 'Escape') { e.stopPropagation(); close(undefined); }
        if (e.key === 'Tab') { var f = $$('button,input,select,textarea,[href]', d).filter(function (x) { return !x.disabled; }); if (!f.length) return; var i = f.indexOf(document.activeElement); if (e.shiftKey && i <= 0) { f[f.length - 1].focus(); e.preventDefault(); } else if (!e.shiftKey && i === f.length - 1) { f[0].focus(); e.preventDefault(); } }
      }
      document.addEventListener('keydown', key, true);
      scrim.addEventListener('click', function () { close(undefined); });
      $$('.modal__foot button', d).forEach(function (b) { b.addEventListener('click', function () { close((o.actions || [{ value: true }])[+b.dataset.i].value); }); });
      var first = $('.modal__body input,.modal__body select,.modal__body textarea', d) || $$('.modal__foot button', d).pop(); if (first) first.focus();
      if (o.onOpen) o.onOpen(d);
    });
  }

  var paletteOpen = false;
  function openPalette() {
    if (paletteOpen) return; paletteOpen = true;
    var root = overlayRoot(), prev = document.activeElement;
    var scrim = document.createElement('div'); scrim.className = 'scrim'; scrim.style.zIndex = 69;
    var box = document.createElement('div'); box.className = 'menu sc-palette'; box.setAttribute('data-menu-material', ''); box.setAttribute('role', 'dialog'); box.setAttribute('aria-label', t('chrome.search'));
    box.innerHTML = '<div class="sc-palette__in">' + icon('search') + '<input type="text" role="combobox" aria-expanded="true" aria-controls="sc-pal-list" placeholder="' + esc(t('chrome.search')) + '" autocomplete="off" spellcheck="false">' + kbd('esc') + '</div><div class="sc-palette__list" id="sc-pal-list" role="listbox"></div><div class="sc-palette__foot"><span>' + kbd('↑') + kbd('↓') + ' ' + esc(t('chrome.palette.nav')) + '</span><span>' + kbd('↵') + ' ' + esc(t('chrome.palette.open')) + '</span></div>';
    root.appendChild(scrim); root.appendChild(box);
    var input = $('input', box), list = $('.sc-palette__list', box), sel = 0, items = [];
    var actions = [
      { id: 'a-theme', title: t('chrome.act.theme'), icon: 'sun', run: function () { setTheme(state.theme === 'light' ? 'dark' : state.theme === 'dark' ? 'system' : 'light'); } },
      { id: 'a-accent', title: t('chrome.act.accent'), icon: 'sparkles', run: function () { setAccent(ACCENTS[(ACCENTS.indexOf(state.accent) + 1) % ACCENTS.length]); } },
      { id: 'a-lang', title: t('chrome.act.lang'), icon: 'languages', run: function () { setLang(state.lang === 'zh' ? 'en' : 'zh'); } },
      { id: 'a-density', title: t('chrome.act.density'), icon: 'sliders', run: function () { setDensity({ compact: 'default', 'default': 'comfortable', comfortable: 'compact' }[state.density]); } },
      { id: 'a-device', title: t('chrome.act.device'), icon: 'smartphone', run: function () { setDevice(state.device === 'desktop' ? 'mobile' : 'desktop'); } }
    ];
    function build() {
      var q = input.value.trim().toLowerCase(); items = [];
      var h = '';
      var screens = order.map(function (id) { return registry[id]; }).filter(function (d) { return !q || (pick(d.title) + ' ' + (d.title.en || '') + ' ' + (d.title.zh || '') + ' ' + (d.keywords || '')).toLowerCase().indexOf(q) >= 0; });
      var acts = actions.filter(function (a) { return !q || a.title.toLowerCase().indexOf(q) >= 0; });
      function row(it, i, kb) { return '<div class="menu__item" role="option" id="pal-' + i + '" data-i="' + i + '" aria-selected="' + (i === sel) + '">' + icon(it.icon || 'layers', 16) + '<span>' + esc(it.title) + '</span>' + (kb ? '<span class="t-meta" style="margin-left:auto">' + esc(kb) + '</span>' : '') + '</div>'; }
      if (screens.length) { h += '<div class="menu__group">' + esc(t('chrome.palette.screens')) + '</div>'; screens.forEach(function (d) { items.push({ go: d.id }); h += row({ title: pick(d.title), icon: d.icon }, items.length - 1, pick(groupTitle(d.group))); }); }
      if (acts.length) { h += '<div class="menu__group">' + esc(t('chrome.palette.actions')) + '</div>'; acts.forEach(function (a) { items.push(a); h += row(a, items.length - 1); }); }
      if (!items.length) h = '<div class="empty" style="padding:28px"><div>' + esc(t('chrome.palette.empty')) + '</div></div>';
      list.innerHTML = h; if (sel >= items.length) sel = Math.max(0, items.length - 1);
      mark();
    }
    function mark() { $$('.menu__item', list).forEach(function (el) { var on = +el.dataset.i === sel; el.setAttribute('aria-selected', on); if (on) { input.setAttribute('aria-activedescendant', el.id); el.scrollIntoView({ block: 'nearest' }); } }); }
    function close() { if (!paletteOpen) return; paletteOpen = false; box.remove(); scrim.remove(); document.removeEventListener('keydown', key, true); if (prev && prev.focus) prev.focus(); }
    function run(i) { var it = items[i]; if (!it) return; close(); if (it.go) location.hash = '#/' + it.go; else it.run(); }
    function key(e) {
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); sel = Math.min(items.length - 1, sel + 1); mark(); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); sel = Math.max(0, sel - 1); mark(); }
      else if (e.key === 'Enter') { e.preventDefault(); run(sel); }
      else if (e.key === 'Tab') e.preventDefault();
    }
    document.addEventListener('keydown', key, true);
    input.addEventListener('input', function () { sel = 0; build(); });
    list.addEventListener('click', function (e) { var it = e.target.closest('.menu__item'); if (it) run(+it.dataset.i); });
    list.addEventListener('mousemove', function (e) { var it = e.target.closest('.menu__item'); if (it && +it.dataset.i !== sel) { sel = +it.dataset.i; mark(); } });
    scrim.addEventListener('click', close);
    build(); input.focus();
  }

  /* ------------------------------------------------------------ registry + router */
  var registry = {}, order = [];
  function register(def) {
    if (!def || !def.id) throw new Error('Showcase.register needs {id, title, render}');
    def.group = def.group || 'guide';
    if (def.frame == null) def.frame = def.group !== 'guide';
    if (!registry[def.id]) order.push(def.id);
    registry[def.id] = def;
  }
  function groupTitle(id) { var g = GROUPS.filter(function (x) { return x.id === id; })[0]; return g || { zh: id, en: id }; }
  var main, navEl, current = null;

  function renderNav() {
    var h = '';
    var ids = GROUPS.map(function (g) { return g.id; });
    order.forEach(function (id) { if (ids.indexOf(registry[id].group) < 0) { ids.push(registry[id].group); GROUPS.push({ id: registry[id].group, zh: registry[id].group, en: registry[id].group }); } });
    ids.forEach(function (gid) {
      var items = order.filter(function (id) { return registry[id].group === gid; });
      if (!items.length) return;
      h += '<div class="sc-nav__group" role="group" aria-label="' + esc(pick(groupTitle(gid))) + '"><div class="sc-nav__label">' + esc(pick(groupTitle(gid))) + '</div>';
      items.forEach(function (id) { h += '<a class="sc-nav__item" href="#/' + id + '"' + (id === current ? ' aria-current="page"' : '') + '>' + esc(pick(registry[id].title)) + '</a>'; });
      h += '</div>';
    });
    h += '<p class="sc-nav__foot">' + esc(t('chrome.footer')) + '<br>' + esc(t('chrome.kbd')) + '</p>';
    navEl.innerHTML = h;
  }

  function cleanupMount() { mountCleanups.splice(0).forEach(function (f) { try { f(); } catch (e) { console.error('cleanup failed', e); } }); }
  function mount(id) {
    if (!registry[id]) id = DEFAULT_SCREEN;
    current = id; var def = registry[id]; cleanupMount();
    var scrollTop = main.scrollTop;
    main.innerHTML = ''; main.className = 'sc-main'; delete main.dataset.device;
    $$(':scope > .toast-host, :scope > .scrim, :scope > .modal, :scope > .menu', $('#sc-fixed-root')).forEach(function (n) { n.remove(); });
    document.body.toggleAttribute('data-stage', !!def.frame);
    var host;
    if (def.frame) {
      main.classList.add('sc-main--stage'); main.dataset.device = state.device;
      var bar = document.createElement('div'); bar.className = 'sc-stage-bar';
      bar.innerHTML = '<div class="sc-stage-bar__t"><h2>' + esc(pick(def.title)) + '</h2><p>' + esc(pick(def.desc || '')) + '</p></div><span class="t-meta end">' + esc(state.device === 'mobile' ? t('chrome.mobileNote') : t('chrome.desktopNote')) + '</span>';
      var dev = document.createElement('div'); dev.className = 'sc-device'; host = document.createElement('div'); host.className = 'sc-screen'; dev.appendChild(host);
      main.appendChild(bar); main.appendChild(dev);
    } else {
      host = document.createElement('div'); host.className = 'page' + (def.wide ? ' page--wide' : ''); main.appendChild(host);
    }
    try {
      var ret = def.render(host, { t: t, lang: state.lang, state: state });
      if (typeof ret === 'function') mountCleanups.push(ret);
    } catch (err) {
      console.error('Screen render failed:', id, err);
      host.innerHTML = '<div class="notice notice--bad" style="margin:24px">' + icon('alert-triangle') + '<div><b>Render error</b><div>' + esc(err && err.message) + '</div></div></div>';
    }
    main.scrollTop = 0; if (scrollTop && mount._keep) main.scrollTop = scrollTop;
    $$('.sc-nav__item', navEl).forEach(function (a) { if (a.getAttribute('href') === '#/' + id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
    document.title = pick(def.title) + ' · Cantilune';
    document.body.removeAttribute('data-navopen');
    emit('route', id);
  }
  function route() { document.body.toggleAttribute('data-bare', /[?&]bare\b/.test(location.hash)); var id = (location.hash.match(/^#\/([\w-]+)/) || [])[1] || DEFAULT_SCREEN; mount._keep = false; mount(id); }
  function go(id) { if (registry[id]) location.hash = '#/' + id; else toast({ title: t('chrome.notYet'), desc: t('chrome.notYetDesc'), tone: 'info' }); }

  /* ------------------------------------------------------------ settings: theme, accent, density, lang, device */
  function syncSeg(id, val) { $$('#' + id + ' button').forEach(function (b) { var on = b.dataset.v === val; b.setAttribute('aria-pressed', on); }); }
  function applyTheme() {
    var dark = resolveDark(); state.dark = dark;
    document.body.toggleAttribute('data-ds-dark-theme', dark);
    document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    paintSwatches();
  }
  function setTheme(v) { state.theme = v; sset('theme', v); applyTheme(); syncSeg('sc-theme', v); emit('theme', v); }
  function setAccent(v) {
    if (ACCENTS.indexOf(v) < 0) v = 'violet';
    state.accent = v; sset('accent', v);
    if (v === 'violet') document.body.removeAttribute('data-accent'); else document.body.setAttribute('data-accent', v);
    syncSeg('sc-accent', v); emit('accent', v);
  }
  function setDensity(v) { state.density = v; sset('density', v); document.documentElement.setAttribute('data-density', v); syncSeg('sc-density', v); emit('density', v); }
  function setLang(v) {
    state.lang = v; sset('lang', v); document.documentElement.lang = v === 'zh' ? 'zh-CN' : 'en'; syncSeg('sc-lang', v);
    $$('[data-i18n]').forEach(function (el) { el.textContent = t(el.dataset.i18n); });
    paintSwatches(true);
    renderNav(); mount._keep = true; mount(current); emit('lang', v);
  }
  function setDevice(v) { state.device = v; sset('device', v); syncSeg('sc-device-seg', v); if (registry[current] && registry[current].frame) { mount._keep = true; mount(current); } emit('device', v); }
  /* Swatches show each preset's fill colour in the current theme. */
  function paintSwatches(labels) {
    $$('#sc-accent button').forEach(function (b) {
      var p = probe(b.dataset.v, state.dark); b.style.background = rgbStr(p['brand-accent']);
      if (labels !== false) { var n = t('chrome.accent.' + b.dataset.v); b.setAttribute('aria-label', n); b.title = n; }
    });
  }

  function bindChrome() {
    $$('#sc-theme button').forEach(function (b) { b.addEventListener('click', function () { setTheme(b.dataset.v); }); });
    $$('#sc-accent button').forEach(function (b) { b.addEventListener('click', function () { setAccent(b.dataset.v); }); });
    $$('#sc-density button').forEach(function (b) { b.addEventListener('click', function () { setDensity(b.dataset.v); }); });
    $$('#sc-lang button').forEach(function (b) { b.addEventListener('click', function () { setLang(b.dataset.v); }); });
    $$('#sc-device-seg button').forEach(function (b) { b.addEventListener('click', function () { setDevice(b.dataset.v); }); });
    $('#sc-cmdk').addEventListener('click', openPalette);
    $('#sc-menu').addEventListener('click', function () { document.body.setAttribute('data-navopen', document.body.getAttribute('data-navopen') === 'true' ? 'false' : 'true'); });
    $('#sc-scrim').addEventListener('click', function () { document.body.removeAttribute('data-navopen'); });
    document.addEventListener('keydown', function (e) { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); openPalette(); } });
    window.addEventListener('hashchange', route);
    if (darkMq) darkMq.addEventListener('change', function () { if (state.theme === 'system') { applyTheme(); emit('theme', 'system'); } });
  }

  /* ------------------------------------------------------------ product shell (flat: sidebar fill + canvas, no frames inside) */
  var NAV = [
    { g: 'shell.g.personal', items: [['home', 'home'], ['inbox', 'inbox', 7, 'hot'], ['planner', 'calendar-clock'], ['chat', 'message']] },
    { g: 'shell.g.org', items: [['org', 'network'], ['agents', 'bot', 3], ['workforce', 'briefcase', null, null, ['workforce', 'workforce-probation', 'workforce-offboarding']]] },
    { g: 'shell.g.work', items: [['projects', 'folder']] },
    { g: 'shell.g.automate', items: [['goals', 'target'], ['automations', 'workflow']] },
    { g: 'shell.g.insight', items: [['signals', 'radar'], ['dashboards', 'bar-chart']] }
  ];
  /* Screens that highlight a different nav entry than their own id. */
  function navKey(active) { return active === 'task-peek' ? 'projects' : active; }
  function groupHas(grp, key) { return grp.items.some(function (it) { return it[0] === key || (it[4] && it[4].indexOf(key) >= 0); }); }
  function navLabel(id) { return t('shell.' + (id === 'workforce' ? 'workforce-requisitions' : id)); }

  function shellHTML(o) {
    var coll = !!(o.collapsed != null ? o.collapsed : state.collapsed), key = navKey(o.active), h = '';
    h += '<div class="app" data-collapsed="' + coll + '"><aside class="app__side" aria-label="' + esc(t('shell.workspaces')) + '">';
    h += '<div class="app__brand"><svg viewBox="0 0 24 24" aria-hidden="true" class="app__logo"><use href="#i-logo"/></svg><span class="t-brand app__word">Cantilune</span><button class="iconbtn app__collapse" type="button" data-act="collapse" title="' + esc(coll ? t('shell.expand') : t('shell.collapse')) + '" aria-label="' + esc(t('shell.collapse')) + '">' + icon('sidebar') + '</button></div>';
    h += '<button class="nav__item app__find" type="button" data-act="palette" title="' + esc(t('shell.search')) + '">' + icon('search') + '<span class="app__txt">' + esc(t('shell.search')) + '</span><span class="kbd nav__count">⌘K</span></button>';
    h += '<div class="app__split" style="--_r1:' + state.ratio + 'fr;--_r2:' + (1 - state.ratio) + 'fr">';
    h += '<nav class="app__pane app__pane--nav nav" aria-label="Primary">';
    NAV.forEach(function (grp, gi) {
      var open = gi === 0 || groupHas(grp, key);
      h += '<div class="app__grp" data-open="' + open + '"><button class="nav__label app__glabel" type="button" aria-expanded="' + open + '"><span class="app__txt">' + esc(t(grp.g)) + '</span>' + icon('chevron-down', 12, 'app__chev') + '</button><div class="app__items">';
      grp.items.forEach(function (it) {
        var sub = it[4], isActive = it[0] === key && !sub, parentOn = sub && sub.indexOf(key) >= 0;
        h += '<a class="nav__item" href="#/' + it[0] + '" data-go="' + it[0] + '"' + (isActive ? ' aria-current="page"' : '') + ' title="' + esc(navLabel(it[0])) + '">' + icon(it[1]) + '<span class="app__txt">' + esc(sub ? t('shell.workforce') : navLabel(it[0])) + '</span>' + (it[2] ? '<span class="nav__count' + (it[3] === 'hot' ? ' nav__count--hot' : '') + ' app__txt">' + it[2] + '</span>' : '') + '</a>';
        if (sub) {
          h += '<div class="app__subs" data-open="' + !!parentOn + '">';
          sub.forEach(function (sid) { h += '<a class="nav__item app__sub" href="#/' + sid + '" data-go="' + sid + '"' + (sid === key ? ' aria-current="page"' : '') + '><span class="app__txt">' + esc(t('shell.' + (sid === 'workforce' ? 'workforce-requisitions' : sid))) + '</span></a>'; });
          h += '</div>';
        }
      });
      h += '</div></div>';
    });
    var setOn = key === 'settings';
    h += '<a class="nav__item app__settings" href="#/settings" data-go="settings"' + (setOn ? ' aria-current="page"' : '') + ' title="' + esc(t('shell.settings')) + '">' + icon('settings') + '<span class="app__txt">' + esc(t('shell.settings')) + '</span></a>';
    h += '</nav><div class="app__splitter" role="separator" aria-orientation="horizontal" tabindex="0" aria-label="' + esc(t('shell.splitHint')) + '" aria-valuemin="20" aria-valuemax="60" aria-valuenow="' + Math.round(state.ratio * 100) + '" title="' + esc(t('shell.splitHint')) + '"></div>';
    h += '<div class="app__pane app__pane--ws"><div class="nav__label app__wlabel"><span class="app__txt">' + esc(t('shell.workspaces')) + '</span><button class="iconbtn iconbtn--xs" type="button" data-act="newspace" title="' + esc(t('shell.newSpace')) + '" aria-label="' + esc(t('shell.newSpace')) + '">' + icon('plus', 14) + '</button></div>';
    [['space1', 5, true], ['space2', 0, false], ['space3', 2, false]].forEach(function (s) {
      h += '<div class="app__space"><button class="nav__item app__spacebtn" type="button" aria-expanded="' + s[2] + '" title="' + esc(t('shell.' + s[0])) + '">' + icon('chevron-right', 12, 'app__chev') + avatar(t('shell.' + s[0]), { size: 'xs', space: true }) + '<span class="app__txt">' + esc(t('shell.' + s[0])) + '</span>' + (s[1] ? '<span class="nav__count app__txt">' + s[1] + '</span>' : '') + '</button>';
      if (s[2]) {
        h += '<div class="app__tree">';
        ['p1', 'p2', 'p3'].forEach(function (p) { h += '<a class="nav__item app__sub" href="#/projects" data-go="projects">' + icon('folder', 14) + '<span class="app__txt">' + esc(t('shell.' + p)) + '</span></a>'; });
        ['c1', 'c2', 'c3'].forEach(function (c) { h += '<a class="nav__item app__sub" href="#/chat" data-go="chat">' + icon('hash', 14) + '<span class="app__txt">' + esc(t('shell.' + c)) + '</span>' + (c === 'c2' ? '<span class="nav__count nav__count--hot app__txt">2</span>' : '') + '</a>'; });
        [['a1', 'Xiaoxi', 'running'], ['a2', 'Alan', 'online']].forEach(function (a) { h += '<a class="nav__item app__sub" href="#/agents" data-go="agents">' + avatar(a[1], { size: 'xs', agent: true, presence: a[2] }) + '<span class="app__txt">' + esc(t('shell.' + a[0])) + '</span></a>'; });
        h += '</div>';
      }
      h += '</div>';
    });
    h += '</div></div>';
    h += '<button class="app__me" type="button" data-go="settings" aria-label="' + esc(t('shell.account')) + '">' + avatar(t('shell.me'), { presence: 'online' }) + '<span class="app__who app__txt"><span>' + esc(t('shell.me')) + '</span><small>' + esc(t('shell.role')) + '</small></span></button></aside>';
    h += '<div class="app__scrim" data-act="drawer"></div><div class="app__main"><header class="app__bar"><button class="iconbtn app__menu" type="button" data-act="drawer" aria-label="' + esc(t('shell.more')) + '">' + icon('menu', 20) + '</button><div class="app__title">' + (o.crumbs || esc(o.title || '')) + '</div><div class="app__actions">' + (o.actions || '') + '</div></header><div class="app__scroll" id="app-content"></div>';
    h += '<nav class="app__tabs" aria-label="Tabs">';
    [['home', 'home'], ['inbox', 'inbox', 7], ['planner', 'calendar-clock'], ['chat', 'message']].forEach(function (it) { h += '<button type="button" data-go="' + it[0] + '"' + (it[0] === key ? ' aria-current="page"' : '') + '>' + icon(it[1], 20) + '<span>' + esc(t('shell.' + it[0])) + '</span>' + (it[2] ? '<i class="app__tabs-n">' + it[2] + '</i>' : '') + '</button>'; });
    h += '<button type="button" data-act="drawer">' + icon('menu', 20) + '<span>' + esc(t('shell.more')) + '</span></button></nav></div></div>';
    return h;
  }
  /* mountShell(el, {active:'home', title, crumbs:html, actions:html, demo:bool, collapsed:bool}) -> the .app__scroll element to fill.
     demo:true keeps nav clicks inside the frame (used on the Shell page). */
  function mountShell(el, o) {
    o = o || {};
    el.innerHTML = shellHTML(o);
    var shell = $('.app', el), content = $('.app__scroll', el);
    shell.addEventListener('click', function (e) {
      var a = e.target.closest('[data-act],[data-go],.app__glabel,.app__spacebtn'); if (!a) return;
      if (a.classList.contains('app__glabel')) { var ex = a.getAttribute('aria-expanded') !== 'true'; a.setAttribute('aria-expanded', ex); a.parentNode.dataset.open = ex; return; }
      if (a.classList.contains('app__spacebtn')) { var ex2 = a.getAttribute('aria-expanded') !== 'true'; a.setAttribute('aria-expanded', ex2); var tr = $('.app__tree', a.parentNode); if (tr) tr.hidden = !ex2; return; }
      var act = a.dataset.act, to = a.dataset.go;
      if (act === 'collapse') {
        var nc = shell.dataset.collapsed !== 'true'; if (o.collapsed != null) o.collapsed = nc; else state.collapsed = nc;
        shell.dataset.collapsed = nc; a.title = t(nc ? 'shell.expand' : 'shell.collapse'); return;
      }
      if (act === 'palette') { openPalette(); return; }
      if (act === 'drawer') { shell.dataset.drawer = shell.dataset.drawer === 'open' ? '' : 'open'; return; }
      if (act === 'newspace') { toast({ title: t('shell.newSpace'), tone: 'accent' }); return; }
      if (to) {
        e.preventDefault(); shell.dataset.drawer = '';
        if (o.demo) { $$('.nav__item,.app__tabs button', shell).forEach(function (n) { n.removeAttribute('aria-current'); if (n.dataset.go === to) n.setAttribute('aria-current', 'page'); }); return; }
        go(to);
      }
    });
    var navPane = $('.app__pane--nav', shell), cur = navPane && $('[aria-current="page"]', navPane);
    if (cur) { var p = cur.getBoundingClientRect(), q = navPane.getBoundingClientRect(); if (p.bottom > q.bottom - 8) navPane.scrollTop += p.bottom - q.bottom + 8; else if (p.top < q.top + 8) navPane.scrollTop -= q.top + 8 - p.top; }
    var sp = $('.app__splitter', shell), split = $('.app__split', shell);
    function setRatio(r) { r = Math.max(0.2, Math.min(0.6, r)); state.ratio = r; split.style.setProperty('--_r1', r + 'fr'); split.style.setProperty('--_r2', (1 - r) + 'fr'); sp.setAttribute('aria-valuenow', Math.round(r * 100)); }
    sp.addEventListener('pointerdown', function (e) {
      sp.setPointerCapture(e.pointerId); sp.classList.add('is-drag'); var box = split.getBoundingClientRect();
      var mv = function (ev) { setRatio((ev.clientY - box.top) / (box.height - 9)); }, up = function () { sp.classList.remove('is-drag'); sp.removeEventListener('pointermove', mv); sp.removeEventListener('pointerup', up); };
      sp.addEventListener('pointermove', mv); sp.addEventListener('pointerup', up);
    });
    sp.addEventListener('dblclick', function () { setRatio(0.35); });
    sp.addEventListener('keydown', function (e) { if (e.key === 'ArrowUp') { setRatio(state.ratio - 0.03); e.preventDefault(); } else if (e.key === 'ArrowDown') { setRatio(state.ratio + 0.03); e.preventDefault(); } else if (e.key === 'Home') setRatio(0.35); });
    return content;
  }

  /* ------------------------------------------------------------ boot */
  function loadScripts(list, done) {
    var i = 0;
    (function next() {
      if (i >= list.length) return done();
      var s = document.createElement('script'); s.src = list[i++] + '?v=' + BUILD;
      s.onload = next; s.onerror = function () { console.error('Failed to load', s.src); next(); };
      document.body.appendChild(s);
    })();
  }

  window.Showcase = {
    SCREEN_FILES: SCREEN_FILES, GROUPS: GROUPS, ACCENTS: ACCENTS, state: state,
    register: register, go: go, on: on, emit: emit,
    t: t, L: L, pick: pick, addStrings: addStrings, strings: strings,
    icon: icon, esc: esc, css: css, mountShell: mountShell,
    toast: toast, dialog: dialog, openPalette: openPalette, overlayRoot: overlayRoot,
    setTheme: setTheme, setAccent: setAccent, setLang: setLang, setDensity: setDensity, setDevice: setDevice,
    avatar: avatar, avatars: avatars, badge: badge, kbd: kbd, progress: progress, ring: ring, spark: spark, hb: hb, status: status, pri: pri,
    ui: { avatar: avatar, avatars: avatars, badge: badge, kbd: kbd, progress: progress, ring: ring, spark: spark, hb: hb, status: status, pri: pri },
    color: { rgbOf: rgbOf, contrast: contrast, cssVar: cssVar, probe: probe, rgbStr: rgbStr },
    $: $, $$: $$
  };

  function boot() {
    main = $('#sc-main'); navEl = $('#sc-nav');
    state.dark = document.body.hasAttribute('data-ds-dark-theme') || resolveDark();
    applyTheme(); setAccentQuiet();
    bindChrome();
    syncSeg('sc-theme', state.theme); syncSeg('sc-density', state.density); syncSeg('sc-lang', state.lang); syncSeg('sc-device-seg', state.device); syncSeg('sc-accent', state.accent);
    $$('[data-i18n]').forEach(function (el) { el.textContent = t(el.dataset.i18n); });
    paintSwatches();
    loadScripts(SCREEN_FILES, function () { renderNav(); route(); });
  }
  function setAccentQuiet() { if (state.accent === 'violet') document.body.removeAttribute('data-accent'); else document.body.setAttribute('data-accent', state.accent); }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
