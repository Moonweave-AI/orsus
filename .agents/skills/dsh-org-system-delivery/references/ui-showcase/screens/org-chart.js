/* Org chart: circles and roles as nested circles (graph) or an indented tree list, with a detail side panel.
   Registered as #/org so the product sidebar link resolves.
   Keyboard: arrows move between nodes, Enter opens the panel, "/" focuses search, + / - / 0 zoom, Left/Right collapse or expand circles in the list. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('ocg', {
    zh: {
      title: '组织架构', demo: '演示状态', sNormal: '正常', sLoad: '加载中', sEmpty: '空组织', sErr: '加载失败', vGraph: '圈图', vList: '列表', view: '视图', search: '搜索圈、角色或成员', zoomIn: '放大', zoomOut: '缩小', zoomFit: '还原缩放', zoom: '缩放',
      sum: '{c} 个圈 · {r} 个角色 · {m} 位成员', sumAg: '其中 {a} 位智能体', budget: '今日预算', coord: '协调员', purpose: '目的', holders: '持有者', noHolder: '空缺', agent: '智能体', human: '成员', collapse: '收起', expand: '展开', roles: '{n} 个角色', link: '链接角色',
      hbT: '心跳', auto: '自主度', bud: '今日预算', prob: '试用期 第 {d} / 14 天', unresp: '无响应', paused: '已暂停', ok: '正常', openProfile: '打开档案', msg: '发消息', close: '关闭面板', details: '详情', members: '成员', resp: '职责', pickH: '选择一个圈或角色', pickD: '点击节点查看目的、成员与智能体状态。',
      l0: '观察', l1: '提议', l2: '批准后执行', l3: '范围内自主', fOnly: '仅显示匹配项', matches: '{n} 个匹配', none: '没有匹配项', clear: '清除',
      emptyT: '还没有圈', emptyD: '圈是围绕同一目的协作的一组角色。先创建第一个圈，再把成员和智能体放进角色里。', emptyBtn: '创建第一个圈', errT: '组织数据加载失败', errD: '显示的是 3 分钟前的缓存，夜巡 的状态可能已变化。', retry: '重试', retried: '已刷新组织数据',
      cRoot: '月织科技', cRootP: '让团队与智能体像一个组织一样稳定协作，并持续交付 Atlas。', cProd: '产品圈', cProdP: '让 Atlas 在 12 月按时发布，并让客户读得懂。', cOps: '运营圈', cOpsP: '让续约顺畅，让每周运营有节奏。', cEng: '工程圈', cEngP: '稳定交付，缺陷不过周。',
      r1: '组织协调', r1d: '维护圈的边界，召开治理会议，分配预算', r2: '预算与合规', r2d: '审核预算上限与自主度变更申请', r3: '产品经理', r3d: '维护路线图，对发布范围负责', r4: '交互设计', r4d: '交付可用、可访问的界面方案', r5: '竞品研究', r5d: '每日巡检竞品，生成带来源的摘要', r6: '客户成功', r6d: '跟进续约，处理客户反馈', r7: '运营协调', r7d: '安排每周运营节奏与复盘', r8: '发布工程', r8d: '管理发布流程与回滚预案', r9: '后端开发', r9d: '维护同步与存储服务', r10: '代码审阅', r10d: '对每个合并请求给出审阅意见',
      pl: '林知夏', pz: '周远', ps: '沈砚', pg: '顾川', pc: '陈野', px: '许青', ax: '小析', aa: '阿澜', an: '夜巡', hlp: '搜索框内按 Esc 清除；画布中用方向键切换节点'
    },
    en: {
      title: 'Org chart', demo: 'Demo state', sNormal: 'Normal', sLoad: 'Loading', sEmpty: 'Empty org', sErr: 'Load failed', vGraph: 'Circles', vList: 'List', view: 'View', search: 'Search circles, roles or members', zoomIn: 'Zoom in', zoomOut: 'Zoom out', zoomFit: 'Reset zoom', zoom: 'Zoom',
      sum: '{c} circles · {r} roles · {m} members', sumAg: '{a} are agents', budget: 'Today’s budget', coord: 'Coordinator', purpose: 'Purpose', holders: 'Holders', noHolder: 'Vacant', agent: 'Agent', human: 'Member', collapse: 'Collapse', expand: 'Expand', roles: '{n} roles', link: 'Link role',
      hbT: 'Heartbeat', auto: 'Autonomy', bud: 'Today’s budget', prob: 'Probation day {d} of 14', unresp: 'Unresponsive', paused: 'Paused', ok: 'Healthy', openProfile: 'Open profile', msg: 'Message', close: 'Close panel', details: 'Details', members: 'Members', resp: 'Accountabilities', pickH: 'Select a circle or role', pickD: 'Click a node to see its purpose, members and agent status.',
      l0: 'Observe', l1: 'Propose', l2: 'Act after approval', l3: 'Autonomous in scope', fOnly: 'Matches only', matches: '{n} matches', none: 'No matches', clear: 'Clear',
      emptyT: 'No circles yet', emptyD: 'A circle is a group of roles working toward one purpose. Create the first circle, then place people and agents into roles.', emptyBtn: 'Create the first circle', errT: 'Could not load the organization', errD: 'Showing a cache from 3 minutes ago; Night Watch may have changed status.', retry: 'Retry', retried: 'Organization data refreshed',
      cRoot: 'Moonloom Labs', cRootP: 'Let people and agents work together as one steady organization and keep shipping Atlas.', cProd: 'Product circle', cProdP: 'Ship Atlas on time in December and make it understandable to customers.', cOps: 'Operations circle', cOpsP: 'Keep renewals smooth and the weekly operating rhythm steady.', cEng: 'Engineering circle', cEngP: 'Ship reliably; no defect survives the week.',
      r1: 'Organization coordination', r1d: 'Keeps circle boundaries, runs governance, allocates budget', r2: 'Budget and compliance', r2d: 'Reviews budget caps and autonomy change requests', r3: 'Product manager', r3d: 'Owns the roadmap and release scope', r4: 'Interaction design', r4d: 'Delivers usable, accessible interface designs', r5: 'Competitor research', r5d: 'Scans competitors daily and writes cited summaries', r6: 'Customer success', r6d: 'Follows renewals and handles customer feedback', r7: 'Operations coordination', r7d: 'Sets the weekly operating rhythm and retros', r8: 'Release engineering', r8d: 'Owns the release process and rollback plan', r9: 'Backend development', r9d: 'Maintains sync and storage services', r10: 'Code review', r10d: 'Gives review feedback on every merge request',
      pl: 'Lin Zhixia', pz: 'Zhou Yuan', ps: 'Shen Yan', pg: 'Gu Chuan', pc: 'Chen Ye', px: 'Xu Qing', ax: 'Xiaoxi', aa: 'Alan', an: 'Night Watch', hlp: 'Press Esc in the search box to clear; use arrow keys to move between nodes'
    }
  });
  SC.css('org', [
    '.ocg{display:grid;grid-template-columns:minmax(0,1fr);height:100%;min-height:0;position:relative}.ocg.has-panel{grid-template-columns:minmax(0,1fr) 340px}.ocg-main{display:flex;flex-direction:column;min-width:0;min-height:0}',
    '.ocg-top{display:flex;flex-direction:column;gap:12px;padding:12px 24px 12px;flex:none}.ocg-demo{display:flex;align-items:center;gap:8px;overflow:auto;scrollbar-width:none}.ocg-demo>span{white-space:nowrap;font-size:12px;color:var(--dsw-alias-label-tertiary)}.ocg-demo .seg>button{white-space:nowrap}',
    '.ocg-tools{display:flex;gap:12px;align-items:center;flex-wrap:wrap}.ocg-find{position:relative;flex:1;min-width:180px;max-width:320px}.ocg-find .ic{position:absolute;left:12px;top:10px}.ocg-find .input{padding-left:34px;padding-right:34px}.ocg-find .kbd{position:absolute;right:10px;top:9px}',
    '.ocg-sum{font-size:12px;color:var(--dsw-alias-label-tertiary);margin-left:auto;display:flex;gap:6px;align-items:center;flex-wrap:wrap}.ocg-sum b{color:var(--dsw-alias-label-secondary);font-weight:500}.ocg-zoom{display:inline-flex;align-items:center;gap:2px}.ocg-zoom output{min-width:44px;text-align:center;font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-secondary)}',
    '.ocg-stage{flex:1;min-height:0;overflow:auto;padding:16px 24px 48px;scrollbar-width:thin}.ocg-cv{zoom:var(--z,1);width:max-content;min-width:100%;display:flex;justify-content:center;transition:zoom var(--ds-transition-duration-fast,.15s) var(--dsx-ease)}',
    /* tree: hairline connectors only */
    '.ocg-tree{display:flex;flex-direction:column;align-items:center}.ocg-ch{display:flex;flex-direction:column;align-items:center;gap:4px;text-align:center;max-width:264px}.ocg-ch__r{display:flex;align-items:center;gap:6px;min-width:0}',
    '.ocg-ch .tg{all:unset;cursor:pointer;width:24px;height:24px;border-radius:var(--dsw-radius-sm);display:grid;place-items:center;color:var(--dsw-alias-label-tertiary);flex:none}.ocg-ch .tg:hover{background:var(--dsw-alias-interactive-bg-hover)}.ocg-ch .tg:focus-visible,.ocg-ch .nm:focus-visible,.ocg-node:focus-visible,.ocg-tr:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:1px}.ocg-ch .tg .ic{transition:transform .15s}.ocg-tree.is-closed>.ocg-ch .tg .ic{transform:rotate(-90deg)}',
    '.ocg-ch .nm{all:unset;cursor:pointer;display:flex;align-items:center;gap:8px;min-width:0;padding:2px 8px;border-radius:var(--dsw-radius-sm);font-size:14px;line-height:22px;font-weight:600}.ocg-ch .nm:hover{background:var(--dsw-alias-interactive-bg-hover)}.ocg-ch .nm[aria-pressed="true"]{background:var(--dsw-specific-sidebar-nav-item-active)}.ocg-ch .nm span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.ocg-ch__p{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.ocg-ch__c{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--dsw-alias-label-tertiary)}',
    '.ocg-tree.is-dim>.ocg-ch{opacity:.35}.ocg-tree.is-closed>.ocg-roles,.ocg-tree.is-closed>.ocg-kids{display:none}',
    /* roles under a heading: vertical spine, one tick per node */
    '.ocg-roles{display:flex;flex-direction:column;gap:8px;width:248px;margin-top:12px;padding-left:20px;position:relative}.ocg-roles::before{content:"";position:absolute;left:0;top:-12px;bottom:22px;border-left:1px solid var(--dsw-alias-border-l4)}.ocg-roles>*{position:relative}.ocg-roles>*::before{content:"";position:absolute;left:-20px;top:50%;width:20px;border-top:1px solid var(--dsw-alias-border-l4)}',
    '.ocg-tree[data-d="0"]>.ocg-roles{flex-direction:row;flex-wrap:wrap;width:auto;justify-content:center;padding-left:0;margin-top:20px;position:relative}.ocg-tree[data-d="0"]>.ocg-roles::before,.ocg-tree[data-d="0"]>.ocg-roles>*::before{display:none}.ocg-tree[data-d="0"]>.ocg-roles>*{width:248px}',
    /* child branches: elbow connectors */
    '.ocg-kids{display:flex;gap:32px;justify-content:center;align-items:flex-start;margin-top:32px;position:relative}.ocg-kids::before{content:"";position:absolute;left:50%;top:-32px;height:16px;border-left:1px solid var(--dsw-alias-border-l4)}',
    '.ocg-br{position:relative}.ocg-br::before{content:"";position:absolute;top:-16px;height:16px;left:50%;border-left:1px solid var(--dsw-alias-border-l4)}.ocg-br::after{content:"";position:absolute;top:-16px;left:-16px;right:-16px;border-top:1px solid var(--dsw-alias-border-l4)}.ocg-br:first-child::after{left:50%}.ocg-br:last-child::after{right:50%}.ocg-br:only-child::after{display:none}',
    /* node: the only card level. tonal fill, no border */
    '.ocg-node{all:unset;box-sizing:border-box;cursor:pointer;display:flex;align-items:center;gap:10px;min-width:0;padding:10px 12px;border-radius:var(--dsw-radius-md);background:var(--dsx-tonal);transition:background .12s var(--dsx-ease)}.ocg-node:hover{background:var(--dsw-alias-interactive-bg-active)}.ocg-node[aria-pressed="true"]{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-brand-accent)}',
    '.ocg-node__t{min-width:0;flex:1;display:flex;flex-direction:column}.ocg-node__n{font-size:13px;line-height:20px;font-weight:500;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ocg-node__s{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
    '.ocg-node.is-vacant{background:transparent;border:1px dashed var(--dsw-alias-border-l4);padding:9px 11px}.ocg-node.is-vacant:hover{background:var(--dsw-alias-interactive-bg-hover)}.ocg-node.is-vacant .ocg-node__s{color:var(--dsw-alias-label-tertiary)}.ocg-node.is-dim{opacity:.35}.ocg-node.is-match{background:color-mix(in srgb,var(--dsw-alias-brand-accent) 14%,transparent)}',
    '.ocg-av{position:relative;display:inline-flex;flex:none}.ocg-av .dot{position:absolute;right:-2px;bottom:-2px;width:9px;height:9px;box-shadow:0 0 0 2px var(--_bg,var(--dsx-tonal))}.ocg-node .avs>.av+.av{box-shadow:0 0 0 2px var(--dsx-tonal)}.ocg-pm .avs>.av+.av{box-shadow:0 0 0 2px var(--dsw-alias-bg-base)}.ocg-node .av--v{background:transparent;box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l4)}',
    '.ocg-hb{display:inline-flex;gap:3px;align-items:center;flex:none}.ocg-hb i{width:5px;height:5px;border-radius:50%;background:var(--dsw-alias-state-success-primary)}.ocg-hb i[data-s="work"]{background:var(--dsw-alias-brand-accent)}.ocg-hb i[data-s="slow"]{background:var(--dsw-alias-state-warn-primary)}.ocg-hb i[data-s="miss"]{background:var(--dsw-alias-state-error-primary)}.ocg-hb i[data-s="idle"]{background:var(--dsw-alias-state-idle-primary)}',
    /* list view */
    '.ocg-list{padding:0 0 16px}.ocg-hd,.ocg-tr{display:grid;grid-template-columns:minmax(220px,2.4fr) minmax(140px,1.4fr) 76px 92px minmax(110px,1fr);gap:12px;align-items:center;padding:0 8px}.ocg-hd{height:32px;font-size:12px;color:var(--dsw-alias-label-tertiary);border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l2);position:sticky;top:0;background:var(--dsw-alias-bg-base);z-index:2}',
    '.ocg-tr{min-height:calc(var(--dsx-row-h) + 4px);border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);font-size:13px;cursor:pointer;position:relative}.ocg-tr:hover{background:var(--dsw-alias-interactive-bg-hover)}.ocg-tr.is-sel{background:var(--dsw-specific-sidebar-nav-item-active)}.ocg-tr.is-dim{opacity:.4}.ocg-tr.is-match{background:color-mix(in srgb,var(--dsw-alias-brand-accent) 10%,transparent)}',
    '.ocg-tr .c0{display:flex;align-items:center;gap:8px;min-width:0;padding-left:calc(var(--lv,0)*20px)}.ocg-tr .c0 .n{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.ocg-tr.is-circle .c0 .n{font-weight:600}.ocg-tr .cx{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary);display:flex;gap:6px;align-items:center}.ocg-tr .tg{all:unset;width:20px;height:20px;border-radius:var(--dsw-radius-sm);display:grid;place-items:center;color:var(--dsw-alias-label-tertiary);cursor:pointer;flex:none}.ocg-tr .tg:hover{background:var(--dsw-alias-interactive-bg-active)}.ocg-tr .tg .ic{transition:transform .15s}.ocg-tr.is-closed .tg .ic{transform:rotate(-90deg)}.ocg-tr .sp{width:20px;flex:none}',
    /* detail column: plain, one hairline */
    '.ocg-panel{box-sizing:border-box;border-left:var(--dsx-hairline) solid var(--dsw-alias-border-l2);overflow:auto;padding:20px;display:flex;flex-direction:column;gap:20px;min-height:0;scrollbar-width:thin;background:var(--dsw-alias-bg-base)}.ocg-ph{display:flex;gap:12px;align-items:center}.ocg-ph h2{font-size:16px;line-height:24px;font-weight:600}.ocg-ph p{font-size:12px;color:var(--dsw-alias-label-tertiary)}.ocg-ph .g{flex:1;min-width:0}',
    '.ocg-ps h3{font-size:12px;line-height:18px;font-weight:500;color:var(--dsw-alias-label-tertiary);margin-bottom:6px}.ocg-ps p{font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary)}.ocg-pm{display:flex;align-items:center;gap:10px;padding:6px 0;font-size:13px;min-height:44px}.ocg-pm .tx{flex:1;min-width:0;line-height:18px}.ocg-pm small{display:block;font-size:12px;color:var(--dsw-alias-label-tertiary)}',
    '.ocg-kv{align-items:center}.ocg-kv dd{display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-variant-numeric:tabular-nums}.ocg-kv .bar{width:80px}.ocg-pa{display:flex;gap:8px;flex-wrap:wrap}.ocg-x{display:none;position:absolute;right:12px;top:12px}',
    '.ocg-sk{display:grid;gap:16px;padding:8px 0}.ocg-state{display:grid;place-items:center;min-height:320px}',
    '@container app (max-width:1180px){.ocg.has-panel{grid-template-columns:minmax(0,1fr)}.ocg-panel{position:absolute;z-index:20;top:0;right:0;bottom:0;width:min(340px,92%);border-left:0;background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-elevation-panel)}.ocg-x{display:inline-grid}}',
    '@container app (max-width:760px){.ocg-ch .tg{width:44px;height:44px}.ocg-ch .nm{min-height:44px}.ocg-hd,.ocg-tr{grid-template-columns:minmax(0,1fr) 84px}.ocg-hd .h2,.ocg-hd .h3,.ocg-hd .h4,.ocg-tr .x2,.ocg-tr .x3,.ocg-tr .x4{display:none}.ocg-stage{padding:12px 16px 48px}.ocg-top{padding:8px 16px}.ocg-sum{margin-left:0}.ocg-tree[data-d="0"]>.ocg-roles>*{width:100%}.ocg-panel{width:100%;top:auto;height:72%;border-radius:var(--dsw-radius-panel) var(--dsw-radius-panel) 0 0}.ocg-tr{min-height:44px}.ocg-kids{flex-direction:column;align-items:center;gap:32px}.ocg-br::after{display:none}.ocg-br::before{height:16px;top:-24px}}'
  ].join(''));

  var P = { pl: { k: 'pl', hue: 300 }, pz: { k: 'pz', hue: 30 }, ps: { k: 'ps', hue: 330 }, pg: { k: 'pg', hue: 120 }, pc: { k: 'pc', hue: 240 }, px: { k: 'px', hue: 60 },
    ax: { k: 'ax', agent: 1, hue: 200, lvl: 1, lim: 60, sp: 38, hb: 'ooowoooswoo', state: 'ok' }, aa: { k: 'aa', agent: 1, hue: 150, lvl: 2, lim: 100, sp: 41, hb: 'oooooowooooo', state: 'ok' }, an: { k: 'an', agent: 1, hue: 70, lvl: 1, lim: 50, sp: 6, hb: 'oooiiiiiiiii', state: 'paused', prob: 9 } };
  /* r11 is an open requisition: a role with no holder renders as a dashed vacancy node. */
  var TREE = { id: 'c0', k: 'cRoot', coord: 'pl', roles: [['r1', ['pl']], ['r2', ['px']]], kids: [
    { id: 'c1', k: 'cProd', coord: 'pz', roles: [['r3', ['pz']], ['r4', ['ps']], ['r5', ['ax']]], kids: [] },
    { id: 'c2', k: 'cOps', coord: 'pl', roles: [['r6', ['aa', 'px']], ['r7', ['pl']], ['r11', []]], kids: [] },
    { id: 'c3', k: 'cEng', coord: 'pg', roles: [['r8', ['pg']], ['r9', ['pc']], ['r10', ['an']]], kids: [] }] };
  function allCircles(c, out) { out = out || []; out.push(c); c.kids.forEach(function (k) { allCircles(k, out); }); return out; }
  function agentOf(role) { return role[1].map(function (id) { return P[id]; }).filter(function (p) { return p.agent; })[0]; }
  var HBS = { o: 'ok', m: 'miss', s: 'slow', i: 'idle', w: 'work' };
  function hbDots(pattern) { return '<span class="ocg-hb" role="img" aria-label="' + esc(S('hbT')) + '">' + pattern.split('').map(function (c) { return '<i data-s="' + (HBS[c] || 'ok') + '"></i>'; }).join('') + '</span>'; }
  function tag(text, tone, dot) { return '<span class="tag' + (tone ? ' tag--' + tone : '') + '">' + (dot ? '<i class="dot dot--' + dot + '"></i>' : '') + esc(text) + '</span>'; }

  SC.register({
    id: 'org', group: 'org', icon: 'network', title: { zh: '组织架构（圈与角色）', en: 'Org chart (circles & roles)' },
    desc: { zh: '圈与角色的嵌套图或缩进列表：成员、协调员、心跳点、自主度与预算一目了然，可缩放并带侧边详情', en: 'Circles and roles as nested circles or an indented list: members, coordinator, heartbeat, autonomy and budget at a glance, zoomable, with a detail panel' }, keywords: 'org chart circles roles holacracy sociocracy tree graph zoom vacancy',
    render: function (el) {
      var mode = 'normal', view = 'graph', zoom = 1, q = '', sel = { t: 'r', id: 'r5' }, closed = {}, content, panelOpen = el.clientWidth > 900;
      var pName = function (id) { return S(P[id].k); };
      var rName = function (id) { return id === 'r11' ? SC.L('招聘专员', 'Recruiter') : S(id); };
      var rDesc = function (id) { return id === 'r11' ? SC.L('负责运营圈的招聘与入职协调，目前空缺。', 'Owns hiring and onboarding coordination for the Ops circle. Currently vacant.') : S(id + 'd'); };
      function allRoles() { var r = []; allCircles(TREE).forEach(function (c) { c.roles.forEach(function (x) { r.push({ role: x, circle: c }); }); }); return r; }
      function matchesRole(rl, c) { if (!q) return null; var t = (rName(rl[0]) + ' ' + rl[1].map(pName).join(' ') + ' ' + S(c.k)).toLowerCase(); return t.indexOf(q.toLowerCase()) >= 0; }
      function matchesCircle(c) { if (!q) return null; return (S(c.k).toLowerCase().indexOf(q.toLowerCase()) >= 0) || c.roles.some(function (r) { return matchesRole(r, c); }) || c.kids.some(matchesCircle); }
      function pres(id) { var p = P[id]; return mode === 'error' && id === 'an' ? 'bad' : p.state === 'paused' ? 'warn' : p.agent ? (id === 'ax' ? 'info' : 'ok') : 'ok'; }
      function pidOf(ag) { return ag ? Object.keys(P).filter(function (k) { return P[k] === ag; })[0] : null; }
      function av(id, size) { var p = P[id]; return '<span class="ocg-av"><span class="av' + (p.agent ? ' av--agent' : '') + (size ? ' av--' + size : '') + '" role="img" aria-label="' + esc(pName(id) + (p.agent ? SC.L('（智能体）', ' (agent)') : '')) + '">' + esc(pName(id).charAt(0)) + '</span>' + (p.agent ? '<i class="dot dot--' + pres(id) + '"></i>' : '') + '</span>'; }
      function avs(ids, size) { return '<span class="avs">' + ids.map(function (id) { return av(id, size); }).join('') + '</span>'; }
      function roleHTML(rl, c) {
        var ag = agentOf(rl), m = matchesRole(rl, c), isSel = sel && sel.t === 'r' && sel.id === rl[0], vac = !rl[1].length;
        var names = vac ? S('noHolder') : rl[1].map(pName).join(' · ');
        return '<button class="ocg-node' + (vac ? ' is-vacant' : '') + (m === true ? ' is-match' : m === false ? ' is-dim' : '') + '" type="button" data-node="r:' + rl[0] + '" tabindex="-1" aria-pressed="' + !!isSel + '">' + (vac ? '<span class="av av--v" aria-hidden="true">' + I('plus', 14) + '</span>' : avs(rl[1])) + '<span class="ocg-node__t"><span class="ocg-node__n">' + esc(rName(rl[0])) + '</span><span class="ocg-node__s">' + esc(names) + (ag && ag.prob ? ' · ' + esc(S('prob', { d: ag.prob })) : '') + '</span></span></button>';
      }
      function circleHTML(c, d) {
        var isC = !!closed[c.id], m = matchesCircle(c), isSel = sel && sel.t === 'c' && sel.id === c.id;
        var nRoles = c.roles.length + c.kids.reduce(function (n, k) { return n + k.roles.length; }, 0);
        var h = '<div class="ocg-tree' + (isC ? ' is-closed' : '') + (m === false ? ' is-dim' : '') + '" data-d="' + d + '" role="group" aria-label="' + esc(S(c.k)) + '"><div class="ocg-ch"><div class="ocg-ch__r"><button class="tg" type="button" data-tg="' + c.id + '" aria-expanded="' + !isC + '" aria-label="' + esc(S(isC ? 'expand' : 'collapse') + ' ' + S(c.k)) + '">' + I('chevron-down', 16) + '</button><button class="nm" type="button" data-node="c:' + c.id + '" tabindex="-1" aria-pressed="' + !!isSel + '">' + I('circle', 14) + '<span>' + esc(S(c.k)) + '</span></button></div><span class="ocg-ch__p">' + esc(S(c.k + 'P')) + '</span><span class="ocg-ch__c">' + esc(S('roles', { n: nRoles })) + ' · ' + esc(S('coord')) + ' ' + av(c.coord, 'sm') + '</span></div>';
        if (c.roles.length) h += '<div class="ocg-roles">' + c.roles.map(function (r) { return roleHTML(r, c); }).join('') + '</div>';
        if (c.kids.length) h += '<div class="ocg-kids">' + c.kids.map(function (k) { return '<div class="ocg-br">' + circleHTML(k, d + 1) + '</div>'; }).join('') + '</div>';
        return h + '</div>';
      }
      function rows(c, lv, out) {
        var isC = !!closed[c.id], m = matchesCircle(c);
        out.push({ t: 'c', c: c, lv: lv, closed: isC, dim: m === false, match: m === true && S(c.k).toLowerCase().indexOf(q.toLowerCase()) >= 0 });
        if (isC) return out;
        c.roles.forEach(function (r) { var mm = matchesRole(r, c); out.push({ t: 'r', r: r, c: c, lv: lv + 1, dim: mm === false, match: mm === true }); });
        c.kids.forEach(function (k) { rows(k, lv + 1, out); });
        return out;
      }
      function listHTML() {
        var rs = rows(TREE, 0, []);
        var h = '<div class="ocg-list" role="tree" aria-label="' + esc(S('title')) + '"><div class="ocg-hd" aria-hidden="true"><span>' + esc(S('title')) + '</span><span class="h2">' + esc(S('holders')) + '</span><span class="h3">' + esc(S('auto')) + '</span><span class="h4">' + esc(S('bud')) + '</span><span>' + esc(S('hbT')) + '</span></div>';
        rs.forEach(function (r) {
          if (r.t === 'c') {
            var c = r.c, isSel = sel && sel.t === 'c' && sel.id === c.id;
            h += '<div class="ocg-tr is-circle' + (r.closed ? ' is-closed' : '') + (isSel ? ' is-sel' : '') + (r.dim ? ' is-dim' : '') + (r.match ? ' is-match' : '') + '" role="treeitem" aria-level="' + (r.lv + 1) + '" aria-expanded="' + !r.closed + '" aria-selected="' + !!isSel + '" tabindex="-1" data-node="c:' + c.id + '" style="--lv:' + r.lv + '"><span class="c0"><button class="tg" type="button" data-tg="' + c.id + '" tabindex="-1" aria-label="' + esc(S(r.closed ? 'expand' : 'collapse') + ' ' + S(c.k)) + '">' + I('chevron-down', 14) + '</button>' + I('circle', 14) + '<span class="n">' + esc(S(c.k)) + '</span></span><span class="cx x2">' + av(c.coord, 'sm') + esc(pName(c.coord)) + '</span><span class="x3"></span><span class="x4"></span><span class="cx c-3">' + esc(S('roles', { n: c.roles.length })) + '</span></div>';
          } else {
            var rl = r.r, ag = agentOf(rl), isSel2 = sel && sel.t === 'r' && sel.id === rl[0], bad = mode === 'error' && pidOf(ag) === 'an', vac = !rl[1].length;
            h += '<div class="ocg-tr' + (isSel2 ? ' is-sel' : '') + (r.dim ? ' is-dim' : '') + (r.match ? ' is-match' : '') + '" role="treeitem" aria-level="' + (r.lv + 1) + '" aria-selected="' + !!isSel2 + '" tabindex="-1" data-node="r:' + rl[0] + '" style="--lv:' + r.lv + '"><span class="c0"><span class="sp"></span>' + I(vac ? 'circle-dashed' : 'user', 14) + '<span class="n">' + esc(rName(rl[0])) + '</span></span><span class="cx x2">' + (vac ? '<span class="c-3">' + esc(S('noHolder')) + '</span>' : avs(rl[1], 'sm') + '<span style="overflow:hidden;text-overflow:ellipsis">' + esc(rl[1].map(pName).join(' · ')) + '</span>') + '</span><span class="cx x3">' + (ag ? 'L' + ag.lvl : '') + '</span><span class="cx x4 num">' + (ag ? '¥' + ag.sp + '/' + ag.lim : '') + '</span><span class="cx">' + (ag ? hbDots(bad ? 'oooommmmmmmm' : ag.hb) : '') + '</span></div>';
          }
        });
        return h + '</div>';
      }
      function personRow(id) { return '<div class="ocg-pm">' + av(id, 'lg') + '<div class="tx">' + esc(pName(id)) + '<small>' + esc(S(P[id].agent ? 'agent' : 'human')) + '</small></div></div>'; }
      function panelHTML() {
        var h = '<button class="iconbtn ocg-x" type="button" data-pclose aria-label="' + esc(S('close')) + '">' + I('x', 16) + '</button>';
        if (!sel) return '<div class="empty">' + I('network', 20) + '<div class="t-title">' + esc(S('pickH')) + '</div><div class="t-meta">' + esc(S('pickD')) + '</div></div>' + h;
        if (sel.t === 'c') {
          var c = allCircles(TREE).filter(function (x) { return x.id === sel.id; })[0], mem = {}; (function collect(cc) { cc.roles.forEach(function (r) { r[1].forEach(function (id) { mem[id] = 1; }); }); cc.kids.forEach(collect); })(c);
          return h + '<div class="ocg-ph"><div class="g"><h2>' + esc(S(c.k)) + '</h2><p>' + esc(S('roles', { n: c.roles.length })) + '</p></div></div><div class="ocg-ps"><h3>' + esc(S('purpose')) + '</h3><p>' + esc(S(c.k + 'P')) + '</p></div><div class="ocg-ps"><h3>' + esc(S('coord')) + '</h3>' + personRow(c.coord) + '</div><div class="ocg-ps"><h3>' + esc(S('members')) + ' · ' + Object.keys(mem).length + '</h3>' + Object.keys(mem).map(personRow).join('') + '</div>';
        }
        var rr = allRoles().filter(function (x) { return x.role[0] === sel.id; })[0], rl = rr.role, ag = agentOf(rl), bad = mode === 'error' && pidOf(ag) === 'an', vac = !rl[1].length;
        h += '<div class="ocg-ph">' + (vac ? '<span class="av av--lg" aria-hidden="true">' + I('plus', 14) + '</span>' : avs(rl[1], 'lg')) + '<div class="g"><h2>' + esc(rName(rl[0])) + '</h2><p>' + esc(S(rr.circle.k)) + '</p></div></div><div class="ocg-ps"><h3>' + esc(S('resp')) + '</h3><p>' + esc(rDesc(rl[0])) + '</p></div><div class="ocg-ps"><h3>' + esc(S('holders')) + '</h3>' + (vac ? '<p>' + esc(S('noHolder')) + '</p>' : rl[1].map(personRow).join('')) + '</div>';
        if (ag) {
          var pct = Math.round(ag.sp / ag.lim * 100);
          h += '<div class="ocg-ps"><h3>' + esc(S('agent')) + '</h3><dl class="kv ocg-kv"><dt>' + esc(S('hbT')) + '</dt><dd>' + hbDots(bad ? 'oooommmmmmmm' : ag.hb) + (bad ? tag(S('unresp'), 'bad', 'bad') : ag.state === 'paused' ? tag(S('paused'), '', 'warn') : tag(S('ok'), 'ok', 'ok')) + '</dd><dt>' + esc(S('auto')) + '</dt><dd>L' + ag.lvl + ' ' + esc(S('l' + ag.lvl)) + '</dd><dt>' + esc(S('bud')) + '</dt><dd>¥' + ag.sp + ' / ¥' + ag.lim + '<span class="bar bar--' + (pct > 90 ? 'bad' : pct > 75 ? 'warn' : 'acc') + '" role="progressbar" aria-valuenow="' + pct + '" aria-valuemin="0" aria-valuemax="100"><i style="width:' + pct + '%"></i></span></dd>' + (ag.prob ? '<dt>' + esc(SC.L('试用期', 'Probation')) + '</dt><dd>' + esc(S('prob', { d: ag.prob })) + '</dd>' : '') + '</dl></div>' +
            '<div class="ocg-pa"><button class="btn btn--primary btn--sm" type="button" data-go="agents">' + I('id-card', 14) + esc(S('openProfile')) + '</button><button class="btn btn--outline btn--sm" type="button" data-go="chat">' + I('message', 14) + esc(S('msg')) + '</button></div>';
        } else if (!vac) h += '<div class="ocg-pa"><button class="btn btn--outline btn--sm" type="button" data-go="chat">' + I('message', 14) + esc(S('msg')) + '</button></div>';
        else h += '<div class="ocg-pa"><button class="btn btn--primary btn--sm" type="button" data-go="workforce-requisitions">' + I('plus', 14) + esc(SC.L('查看招聘需求', 'Open requisition')) + '</button></div>';
        return h;
      }
      function nodes() { return $$('[data-node]', content).filter(function (n) { return n.offsetParent !== null; }); }
      function stats() { var cs = allCircles(TREE), r = allRoles(), ids = {}; r.forEach(function (x) { x.role[1].forEach(function (id) { ids[id] = 1; }); }); var ag = Object.keys(ids).filter(function (i) { return P[i].agent; }).length; return { c: cs.length - 1, r: r.length, m: Object.keys(ids).length, a: ag }; }
      function view_() {
        var st = stats(), segs = [['normal', 'sNormal'], ['loading', 'sLoad'], ['empty', 'sEmpty'], ['error', 'sErr']];
        var h = '<div class="ocg' + (panelOpen && mode !== 'empty' && mode !== 'loading' ? ' has-panel' : '') + '"><div class="ocg-main"><div class="ocg-top"><div class="ocg-demo"><span>' + esc(S('demo')) + '</span><div class="seg" role="group" aria-label="' + esc(S('demo')) + '">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div>';
        if (mode !== 'empty') h += '<div class="ocg-tools"><div class="ocg-find">' + I('search', 16) + '<input class="input" id="ocg-q" type="search" placeholder="' + esc(S('search')) + '" aria-label="' + esc(S('search')) + '" value="' + esc(q) + '"><span class="kbd" style="' + (q ? 'display:none' : '') + '">/</span></div><div class="seg" role="group" aria-label="' + esc(S('view')) + '"><button type="button" data-v="graph" aria-pressed="' + (view === 'graph') + '">' + I('network', 14) + esc(S('vGraph')) + '</button><button type="button" data-v="list" aria-pressed="' + (view === 'list') + '">' + I('list', 14) + esc(S('vList')) + '</button></div>' +
          (view === 'graph' ? '<div class="ocg-zoom" role="group" aria-label="' + esc(S('zoom')) + '"><button class="iconbtn" type="button" data-z="-" aria-label="' + esc(S('zoomOut')) + '" ' + (zoom <= 0.5 ? 'disabled' : '') + '>' + I('minus', 14) + '</button><output aria-live="polite">' + Math.round(zoom * 100) + '%</output><button class="iconbtn" type="button" data-z="+" aria-label="' + esc(S('zoomIn')) + '" ' + (zoom >= 1.5 ? 'disabled' : '') + '>' + I('plus', 14) + '</button><button class="btn btn--sm btn--ghost" type="button" data-z="0">' + esc(S('zoomFit')) + '</button></div>' : '') +
          '<div class="ocg-sum"><b>' + esc(S('sum', { c: st.c, r: st.r, m: st.m })) + '</b><span>· ' + esc(S('sumAg', { a: st.a })) + '</span></div></div>';
        h += '</div>';
        if (mode === 'loading') h += '<div class="ocg-stage" aria-busy="true"><div class="ocg-sk"><span class="skel" style="height:20px;width:180px"></span><span class="skel" style="height:12px;width:260px"></span>' + [1, 2, 3].map(function () { return '<span class="skel" style="height:44px;width:248px;border-radius:12px"></span>'; }).join('') + '</div></div>';
        else if (mode === 'empty') h += '<div class="ocg-stage"><div class="ocg-state"><div class="empty">' + I('network', 20) + '<div class="t-title">' + esc(S('emptyT')) + '</div><div class="t-meta">' + esc(S('emptyD')) + '</div><button class="btn btn--primary" type="button" data-create>' + I('plus', 14) + esc(S('emptyBtn')) + '</button></div></div></div>';
        else {
          h += '<div class="ocg-stage" id="ocg-stage">';
          if (mode === 'error') h += '<div class="notice notice--warn" role="alert" style="margin-bottom:12px">' + I('alert-triangle', 16) + '<div class="grow"><b style="font-weight:500">' + esc(S('errT')) + '</b> ' + esc(S('errD')) + '</div><button class="btn btn--sm btn--outline" type="button" data-retry>' + I('refresh', 14) + esc(S('retry')) + '</button></div>';
          if (q) { var n = allRoles().filter(function (x) { return matchesRole(x.role, x.circle); }).length; h += '<div class="t-meta" style="margin-bottom:8px" role="status">' + esc(n ? S('matches', { n: n }) : S('none')) + ' · <button type="button" data-qclear style="all:unset;cursor:pointer;color:var(--dsw-alias-link)">' + esc(S('clear')) + '</button></div>'; }
          h += view === 'graph' ? '<div class="ocg-cv" style="--z:' + zoom + '">' + circleHTML(TREE, 0) + '</div>' : listHTML();
          h += '</div>';
        }
        h += '</div>';
        if (panelOpen && mode !== 'empty' && mode !== 'loading') h += '<aside class="ocg-panel" aria-label="' + esc(S('details')) + '" id="ocg-panel">' + panelHTML() + '</aside>';
        content.innerHTML = h + '</div>';
        var ns = nodes(); var cur = sel ? ns.filter(function (n) { return n.dataset.node === sel.t + ':' + sel.id; })[0] : null; (cur || ns[0]) && (cur || ns[0]).setAttribute('tabindex', '0');
      }
      function rerender(focusSel) { var st = $('#ocg-stage', content), sl = st ? st.scrollLeft : 0, sc = st ? st.scrollTop : 0; view_(); var s2 = $('#ocg-stage', content); if (s2) { s2.scrollLeft = sl; s2.scrollTop = sc; } if (focusSel) { var n = $(focusSel, content); if (n) n.focus(); } }
      function select(key, open) { var p = key.split(':'); sel = { t: p[0], id: p[1] }; if (open !== false) panelOpen = true; rerender('[data-node="' + key + '"]'); }

      content = SC.mountShell(el, { active: 'org', title: S('title'), actions: '<button class="btn btn--primary btn--sm" type="button" data-create>' + I('plus', 14) + '<span>' + esc(S('emptyBtn')) + '</span></button>' });
      content.style.overflow = 'hidden'; view_();

      el.addEventListener('click', function (e) {
        var b = e.target.closest('button,[data-node]'); if (!b || !content.contains(b)) return;
        if (b.dataset.m) { mode = b.dataset.m; rerender(); return; }
        if (b.dataset.v) { view = b.dataset.v; rerender('[data-v="' + view + '"]'); return; }
        if (b.dataset.z) { zoom = b.dataset.z === '0' ? 1 : Math.max(0.5, Math.min(1.5, Math.round((zoom + (b.dataset.z === '+' ? 0.1 : -0.1)) * 10) / 10)); rerender('[data-z="' + b.dataset.z + '"]'); return; }
        if (b.dataset.tg) { closed[b.dataset.tg] = !closed[b.dataset.tg]; rerender('[data-tg="' + b.dataset.tg + '"]'); return; }
        if (b.hasAttribute('data-pclose')) { panelOpen = false; rerender(); return; }
        if (b.dataset.go) { SC.go(b.dataset.go); return; }
        if (b.hasAttribute('data-retry')) { mode = 'normal'; rerender(); SC.toast({ title: S('retried'), tone: 'success' }); return; }
        if (b.hasAttribute('data-qclear')) { q = ''; rerender('#ocg-q'); return; }
        if (b.hasAttribute('data-create')) { SC.toast({ title: S('emptyBtn'), desc: SC.L('（演示）', '(demo)'), tone: 'info' }); if (mode === 'empty') { mode = 'normal'; rerender(); } return; }
        if (b.dataset.node) select(b.dataset.node);
      });
      el.addEventListener('input', function (e) { if (e.target.id === 'ocg-q') { q = e.target.value; var pos = e.target.selectionStart; rerender('#ocg-q'); var n = $('#ocg-q', content); n.setSelectionRange(pos, pos); } });
      var kd = function (e) {
        if (!el.isConnected) return; var t = e.target;
        if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(t.tagName)) { var qi = $('#ocg-q', content); if (qi) { e.preventDefault(); qi.focus(); } return; }
        if (t.id === 'ocg-q') { if (e.key === 'Escape') { q = ''; rerender('#ocg-q'); } else if (e.key === 'ArrowDown') { var ns0 = nodes(); if (ns0[0]) { e.preventDefault(); ns0[0].focus(); } } return; }
        if (!content.contains(t) || /INPUT|TEXTAREA|SELECT/.test(t.tagName)) return;
        if (e.key === '+' || e.key === '=') { if (view === 'graph') { e.preventDefault(); zoom = Math.min(1.5, Math.round((zoom + 0.1) * 10) / 10); rerender(); } return; }
        if (e.key === '-') { if (view === 'graph') { e.preventDefault(); zoom = Math.max(0.5, Math.round((zoom - 0.1) * 10) / 10); rerender(); } return; }
        if (e.key === '0' && view === 'graph') { zoom = 1; rerender(); return; }
        var node = t.closest('[data-node]'); if (!node) return;
        var ns = nodes(), i = ns.indexOf(node);
        var move = function (ni) { ni = Math.max(0, Math.min(ns.length - 1, ni)); ns.forEach(function (n) { n.tabIndex = -1; }); ns[ni].tabIndex = 0; ns[ni].focus(); ns[ni].scrollIntoView({ block: 'nearest', inline: 'nearest' }); };
        if (e.key === 'ArrowDown' || e.key === 'ArrowRight' && view === 'graph') { e.preventDefault(); move(i + 1); }
        else if (e.key === 'ArrowUp' || e.key === 'ArrowLeft' && view === 'graph') { e.preventDefault(); move(i - 1); }
        else if (e.key === 'Home') { e.preventDefault(); move(0); } else if (e.key === 'End') { e.preventDefault(); move(ns.length - 1); }
        else if (e.key === 'Enter' || e.key === ' ') { if (t === node && node.tagName !== 'BUTTON') { e.preventDefault(); select(node.dataset.node); } }
        else if (view === 'list' && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && node.dataset.node.charAt(0) === 'c') { var cid = node.dataset.node.slice(2); e.preventDefault(); var want = e.key === 'ArrowLeft'; if (!!closed[cid] !== want) { closed[cid] = want; rerender('[data-node="c:' + cid + '"]'); } }
        else if (e.key === 'Escape' && panelOpen) { panelOpen = false; rerender(); }
      };
      document.addEventListener('keydown', kd);
      return function () { document.removeEventListener('keydown', kd); };
    }
  });
})();
