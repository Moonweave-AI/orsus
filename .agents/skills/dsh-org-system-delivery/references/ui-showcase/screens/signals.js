/* Signals: radar of information sources grouped into stories. Relevance threshold, source-type filter, per-story sources, save-to-Space and
   create-task actions. Demo states: normal, no sources yet, source error. Keyboard: radar dots and story headers are buttons; Esc closes the save menu. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$, P = SC.pick;
  var S = SC.strings('sg', {
    zh: {
      title: '信号', sub: '把外部信息按与你目标的相关度整理成故事', demo: '演示状态', sNormal: '正常', sEmpty: '尚未添加来源', sErr: '来源异常',
      addSrc: '添加来源', radar: '信号雷达', radarD: '越靠近中心，与你当前目标越相关', minRel: '最低相关度', t_all: '全部来源', t_rss: 'RSS', t_news: '新闻', t_social: '社交', t_mail: '邮件订阅', t_dash: '仪表盘',
      stories: '故事', storyN: '{n} 个故事 · {m} 条信号', fresh: '新', rel: '相关度', srcs: '{n} 个来源', why: '为什么相关', save: '保存到 Space', saveTo: '保存到…', saved: '已保存到 {d}', undo: '撤销', dismiss: '忽略', dismissed: '已忽略这个故事', mkTask: '创建任务', taskMade: '已创建任务：跟进“{t}”', ask: '问问小析', asking: '已把这个故事发给小析，稍后会在对话里回复', open: '展开来源', close: '收起来源',
      sources: '来源', health: '来源状态', ok: '正常', err: '授权已过期', fetched: '{t} 前更新', reconnect: '重新连接', reconnected: '已重新连接', noneT: '没有达到相关度的故事', noneD: '降低最低相关度，或换一个来源类型。', clear: '重置筛选',
      emptyT: '还没有信号来源', emptyD: '添加 RSS、新闻、社交账号、邮件订阅或仪表盘告警。小析会按你的目标去重、聚类并评分。', emptyBtn: '添加第一个来源', errB: '社交媒体监测的授权已过期', errD: '最近 2 天没有新信号。重新连接后会补抓。',
      d1: '客户成功自动化 · 资料', d2: 'Atlas 发布 · 竞品', d3: '个人空间 · 稍后读',
      s1: '竞品 Lumen 发布 v3，下调入门档价格', s1s: '5 个来源都提到入门档从 ¥99 降到 ¥79，并新增团队协作功能。小析认为这会影响 Atlas 的定价页措辞。', s1w: '关联：Atlas 定价页（被阻塞）· 目标“Atlas 按期发布”',
      s2: '本周续约率 94%，超过目标 3 个百分点', s2s: '仪表盘本周数据：到期 48 位客户，续约 45 位。自动化提醒贡献了 6 位。', s2w: '关联：目标“续约率 ≥ 92%”',
      s3: '欧盟新规要求 AI 生成邮件标注来源', s3s: '3 篇报道指出新规 2027 年 3 月生效，自动发送的商务邮件需要披露由 AI 起草。', s3w: '关联：自动化“续约率低于 90% 时起草合同”',
      s4: '星河教育在社交媒体提到导出功能卡顿', s4s: '2 条公开帖子，情绪偏负面。该客户 12 月到期。', s4w: '关联：客户星河教育 · 续约',
      s5: '行业报告：2027 年企业 AI 预算趋势', s5s: '4 个来源转载同一份报告，结论为预算向“可审计的智能体”倾斜。', s5w: '关联：长期规划',
      s6: '某开源依赖发布低危安全公告', s6s: '只影响未启用的功能，建议下次升级时处理。', s6w: '关联：代码审阅流水线',
      i1a: '“Lumen v3 发布：团队协作与新定价”', i1b: '价格页更新对比（截图）', i1c: '产品论坛讨论串', i1d: '行业周刊转述', i1e: '分析师短评', i2a: '续约率周报（仪表盘）', i2b: '自动化贡献明细', i3a: '路透：欧盟 AI 透明度细则', i3b: '行业律所解读', i3c: '合规博客摘要', i4a: '公开帖：导出又卡住了', i4b: '回复：同感', i5a: '报告全文节选', i5b: '媒体 A 转载', i5c: '媒体 B 转载', i5d: '播客节目笔记', i6a: '安全公告 GHSA',
      srcA: '竞品博客', srcB: '行业新闻聚合', srcC: '社交媒体监测', srcD: '客户邮件订阅', srcE: '仪表盘告警', ago1: '12 分钟', ago2: '35 分钟', ago3: '2 天', topic1: '竞品', topic2: '客户', topic3: '合规', topic4: '趋势', topic5: '工程'
    },
    en: {
      title: 'Signals', sub: 'External information organised into stories by relevance to your goals', demo: 'Demo state', sNormal: 'Normal', sEmpty: 'No sources yet', sErr: 'Source error',
      addSrc: 'Add source', radar: 'Signal radar', radarD: 'The closer to the centre, the more relevant to your current goals', minRel: 'Minimum relevance', t_all: 'All sources', t_rss: 'RSS', t_news: 'News', t_social: 'Social', t_mail: 'Newsletters', t_dash: 'Dashboards',
      stories: 'Stories', storyN: '{n} stories · {m} signals', fresh: 'New', rel: 'Relevance', srcs: '{n} sources', why: 'Why it matters', save: 'Save to Space', saveTo: 'Save to…', saved: 'Saved to {d}', undo: 'Undo', dismiss: 'Dismiss', dismissed: 'Story dismissed', mkTask: 'Create task', taskMade: 'Task created: follow up on “{t}”', ask: 'Ask Xiaoxi', asking: 'Sent to Xiaoxi; the reply will arrive in chat', open: 'Show sources', close: 'Hide sources',
      sources: 'Sources', health: 'Source health', ok: 'Healthy', err: 'Authorisation expired', fetched: 'Updated {t} ago', reconnect: 'Reconnect', reconnected: 'Reconnected', noneT: 'No stories reach this relevance', noneD: 'Lower the minimum relevance or pick another source type.', clear: 'Reset filters',
      emptyT: 'No signal sources yet', emptyD: 'Add RSS, news, social accounts, newsletters or dashboard alerts. Xiaoxi de-duplicates, clusters and scores them against your goals.', emptyBtn: 'Add the first source', errB: 'Authorisation for social monitoring has expired', errD: 'No new signals for 2 days. They are back-filled after reconnecting.',
      d1: 'Customer success automation · Research', d2: 'Atlas launch · Competitors', d3: 'Personal · Read later',
      s1: 'Competitor Lumen ships v3 and cuts the entry price', s1s: 'All 5 sources mention the entry tier dropping from ¥99 to ¥79 plus new team collaboration. Xiaoxi thinks it affects the wording of the Atlas pricing page.', s1w: 'Linked: Atlas pricing page (blocked) · goal “Ship Atlas on time”',
      s2: 'Renewal rate is 94% this week, 3 points over target', s2s: 'Dashboard data for the week: 48 customers expired, 45 renewed. Automated reminders contributed 6.', s2w: 'Linked: goal “Renewal rate ≥ 92%”',
      s3: 'EU rule requires AI-drafted emails to disclose their source', s3s: '3 reports say the rule applies from March 2027; automatically sent business email must disclose AI drafting.', s3w: 'Linked: automation “Draft renewal contracts when the rate drops below 90%”',
      s4: 'Galaxy Edu mentions slow exports on social media', s4s: '2 public posts with negative sentiment. The customer expires in December.', s4w: 'Linked: customer Galaxy Edu · renewal',
      s5: 'Industry report: 2027 enterprise AI budget trends', s5s: '4 sources repeat the same report; budgets shift toward auditable agents.', s5w: 'Linked: long-term planning',
      s6: 'An open-source dependency posts a low-severity advisory', s6s: 'Only affects an unused feature; handle it at the next upgrade.', s6w: 'Linked: code review pipeline',
      i1a: '“Lumen v3 is here: teams and new pricing”', i1b: 'Pricing page comparison (screenshot)', i1c: 'Product forum thread', i1d: 'Industry weekly recap', i1e: 'Analyst note', i2a: 'Weekly renewal report (dashboard)', i2b: 'Automation contribution breakdown', i3a: 'Reuters: EU AI transparency details', i3b: 'Law firm commentary', i3c: 'Compliance blog digest', i4a: 'Public post: export is stuck again', i4b: 'Reply: same here', i5a: 'Report excerpt', i5b: 'Outlet A repost', i5c: 'Outlet B repost', i5d: 'Podcast show notes', i6a: 'Security advisory GHSA',
      srcA: 'Competitor blog', srcB: 'Industry news aggregator', srcC: 'Social monitoring', srcD: 'Customer newsletters', srcE: 'Dashboard alerts', ago1: '12 min', ago2: '35 min', ago3: '2 days', topic1: 'Competitors', topic2: 'Customers', topic3: 'Compliance', topic4: 'Trends', topic5: 'Engineering'
    }
  });

  var STORIES = [
    { id: 1, rel: 92, topic: 1, types: ['rss', 'news'], n: 5, fresh: 1, items: [['i1a', 'srcA', 'rss', 96], ['i1b', 'srcA', 'rss', 90], ['i1c', 'srcB', 'news', 82], ['i1d', 'srcB', 'news', 74], ['i1e', 'srcB', 'news', 70]] },
    { id: 2, rel: 88, topic: 2, types: ['dash'], n: 2, fresh: 1, items: [['i2a', 'srcE', 'dash', 90], ['i2b', 'srcE', 'dash', 84]] },
    { id: 3, rel: 74, topic: 3, types: ['news'], n: 3, fresh: 0, items: [['i3a', 'srcB', 'news', 78], ['i3b', 'srcB', 'news', 72], ['i3c', 'srcB', 'news', 62]] },
    { id: 4, rel: 68, topic: 2, types: ['social'], n: 2, fresh: 0, items: [['i4a', 'srcC', 'social', 70], ['i4b', 'srcC', 'social', 55]] },
    { id: 5, rel: 45, topic: 4, types: ['news', 'mail'], n: 4, fresh: 0, items: [['i5a', 'srcD', 'mail', 50], ['i5b', 'srcB', 'news', 42], ['i5c', 'srcB', 'news', 40], ['i5d', 'srcB', 'news', 33]] },
    { id: 6, rel: 38, topic: 5, types: ['rss'], n: 1, fresh: 0, items: [['i6a', 'srcA', 'rss', 38]] }
  ];
  var SOURCES = [['srcA', 'rss', 12, 'ago1'], ['srcB', 'news', 8, 'ago2'], ['srcC', 'social', 2, 'ago3'], ['srcD', 'mail', 3, 'ago2'], ['srcE', 'dash', 4, 'ago1']];
  var TI = { rss: 'rss', news: 'globe', social: 'message-circle', mail: 'mail', dash: 'bar-chart' };
  function relTone(r) { return r >= 80 ? 'accent' : r >= 60 ? 'info' : ''; }

  SC.css('signals', `
.sg{container:sg/inline-size}
.sg-in{padding:24px 32px 56px;max-width:1200px;margin:0 auto;display:flex;flex-direction:column;gap:20px}
.sg-head{display:flex;align-items:flex-end;gap:12px 16px;flex-wrap:wrap}.sg-head .t-meta{margin-top:4px}.sg-demo{display:flex;align-items:center;gap:8px;margin-left:auto}.sg-demo .seg{overflow:auto;scrollbar-width:none}.sg-demo>span{white-space:nowrap}
.sg-cols{display:grid;grid-template-columns:320px minmax(0,1fr);gap:48px;align-items:start}.sg-col{display:flex;flex-direction:column;gap:16px;min-width:0}.sg-side{position:sticky;top:12px;gap:28px}
.sg-radar{display:flex;flex-direction:column;gap:10px}.sg-radar svg{width:100%;height:auto;display:block}.sg-ring{fill:none;stroke:var(--dsw-alias-border-l2);stroke-width:.75}.sg-ring.in{fill:none}.sg-ax{stroke:var(--dsw-alias-border-l1);stroke-width:.75}.sg-rl{fill:var(--dsw-alias-label-tertiary);font-size:9.5px}.sg-tl{fill:var(--dsw-alias-label-secondary);font-size:11px;font-weight:500}.sg-sweep{transform-origin:160px 160px;animation:sg-sw 6s linear infinite}@keyframes sg-sw{to{transform:rotate(360deg)}}
.sg-dot{cursor:pointer;outline:none}.sg-dot circle.c{fill:var(--dsw-alias-brand-accent);transition:r .15s var(--dsx-ease),opacity .15s}.sg-dot.low circle.c{fill:var(--dsw-alias-state-idle-primary)}.sg-dot:hover circle.c,.sg-dot:focus-visible circle.c,.sg-dot.is-sel circle.c{r:9}.sg-dot:focus-visible circle.f{stroke:var(--dsw-alias-brand-accent);stroke-width:2;fill:none}.sg-dot circle.f{fill:none}.sg-dot.is-sel circle.p{animation:sg-p 1.6s ease-out infinite}.sg-dot circle.p{fill:none;stroke:var(--dsw-alias-brand-accent);opacity:0}@keyframes sg-p{from{r:9;opacity:.6}to{r:18;opacity:0}}.sg-dot.is-dim{opacity:.2}.sg-dot text{fill:var(--dsw-alias-label-primary);font-size:10px;font-weight:600;pointer-events:none;font-variant-numeric:tabular-nums}
.sg-ctl label{display:flex;align-items:center;gap:10px;font-size:13px;color:var(--dsw-alias-label-secondary)}.sg-ctl input[type=range]{flex:1;accent-color:var(--dsw-alias-brand-accent);height:24px;min-width:0}.sg-ctl output{font-variant-numeric:tabular-nums;font-weight:500;color:var(--dsw-alias-label-primary);min-width:24px;text-align:right}
.sg-sr{min-height:48px;font-size:14px;margin:0;width:100%;padding-inline:0}.sg-sr small{display:block;font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}.sg-sr.is-err small{color:var(--dsw-alias-state-error-primary)}
.sg-bar{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.sg-st{position:relative;padding:16px 8px;margin:0 -8px;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l2);transition:opacity .2s}.sg-st:first-of-type{border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.sg-st.is-sel{background:var(--dsw-specific-sidebar-nav-item-active)}.sg-st.is-gone{opacity:0;transition:opacity .25s ease}
.sg-sh{display:grid;grid-template-columns:8px minmax(0,1fr) auto;gap:12px;align-items:baseline}.sg-sh .dot{translate:0 -1px}.sg-sh h3{margin:0;font-size:14px;line-height:22px;font-weight:500;display:flex;gap:8px;align-items:baseline;flex-wrap:wrap}.sg-rel{font-size:12px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}.sg-rel b{font-weight:600;font-size:14px;color:var(--dsw-alias-label-primary)}
.sg-body{padding-left:20px;display:flex;flex-direction:column;gap:6px;margin-top:4px}.sg-body p{margin:0;font-size:14px;line-height:22px;color:var(--dsw-alias-label-secondary);max-width:68ch}.sg-why{font-size:12px;line-height:18px;color:var(--dsw-alias-link)}.sg-meta{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}
.sg-sf{display:flex;gap:4px;align-items:center;flex-wrap:wrap;position:relative;padding-left:12px;margin-top:8px}.sg-menu{position:absolute;left:12px;bottom:calc(100% - 4px);width:min(300px,calc(100% - 28px));z-index:20;animation:sg-pop .14s var(--dsx-ease)}@keyframes sg-pop{from{opacity:0;transform:translateY(4px) scale(.98)}}
.sg-it{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:baseline;padding:8px 0 8px 20px;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l1);font-size:13px}.sg-it:first-of-type{margin-top:8px}.sg-it small{display:block;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.sg-it .r{font-size:12px;font-variant-numeric:tabular-nums;color:var(--dsw-alias-label-tertiary)}
@container sg (max-width:1000px){.sg-cols{grid-template-columns:minmax(0,1fr);gap:32px}.sg-side{position:static}.sg-radar{max-width:420px;width:100%}}
@container sg (max-width:760px){.sg-in{padding:20px}}
@container sg (max-width:560px){.sg-in{padding:16px 16px 32px}.sg-demo{margin-left:0;width:100%}.sg-sf .btn span.lb{display:none}.sg-sf .btn{min-width:44px;height:44px}.sg-body{padding-left:0}.sg-it{padding-left:0}.sg-sf{padding-left:0}}
`);

  SC.register({
    id: 'signals', group: 'insight', icon: 'radar', title: { zh: '信号', en: 'Signals' },
    desc: { zh: '信号雷达：按相关度聚类的来源故事，可保存到 Space 或转成任务', en: 'Signals radar: source stories clustered by relevance, saved to a Space or turned into tasks' }, keywords: 'signals radar sources stories relevance rss 信号 雷达 来源',
    render: function (el) {
      var mode = 'normal', minRel = 40, ft = 'all', selId = null, openId = null, menuId = null, gone = {}, saved = {}, content, fixed = false;
      function filtered() { return STORIES.filter(function (s) { return !gone[s.id] && s.rel >= minRel && (ft === 'all' || s.types.indexOf(ft) >= 0); }); }
      function pos(s) { var ang = (s.topic - 1) / 5 * Math.PI * 2 - Math.PI / 2 + (s.id % 2 ? 0.18 : -0.18), r = (100 - s.rel) / 100 * 124 + 14; return [160 + r * Math.cos(ang), 160 + r * Math.sin(ang), ang]; }
      function radarHTML(list) {
        var inList = {}; list.forEach(function (s) { inList[s.id] = 1; });
        var h = '<svg viewBox="-36 0 392 320" role="group" aria-label="' + esc(S('radar')) + '"><circle class="sg-ring in" cx="160" cy="160" r="138"/>';
        [0.75, 0.5, 0.25].forEach(function (f) { h += '<circle class="sg-ring" cx="160" cy="160" r="' + 138 * f + '"/>'; });
        for (var i = 0; i < 5; i++) { var a = i / 5 * Math.PI * 2 - Math.PI / 2; h += '<line class="sg-ax" x1="160" y1="160" x2="' + (160 + 138 * Math.cos(a)) + '" y2="' + (160 + 138 * Math.sin(a)) + '"/>'; var la = a + Math.PI / 5; h += '<text class="sg-tl" text-anchor="middle" x="' + (160 + 150 * Math.cos(la)) + '" y="' + (163 + 150 * Math.sin(la)) + '">' + esc(S('topic' + (i + 1))) + '</text>'; }
        h += '<text class="sg-rl" x="164" y="' + (160 - 138 * 0.25 + 3) + '">75</text><text class="sg-rl" x="164" y="' + (160 - 138 * 0.5 + 3) + '">50</text><text class="sg-rl" x="164" y="' + (160 - 138 * 0.75 + 3) + '">25</text>';
        h += '<g class="sg-sweep" aria-hidden="true"><path d="M160 160 L160 22 A138 138 0 0 1 218 35 Z" fill="var(--dsw-alias-brand-accent)" opacity=".1"/></g>';
        STORIES.forEach(function (s) {
          if (gone[s.id]) return; var p = pos(s), on = !!inList[s.id];
          h += '<g class="sg-dot' + (s.rel < 60 ? ' low' : '') + (selId === s.id ? ' is-sel' : '') + (on ? '' : ' is-dim') + '" tabindex="0" role="button" data-dot="' + s.id + '" aria-pressed="' + (selId === s.id) + '" aria-label="' + esc(S('s' + s.id) + ', ' + S('rel') + ' ' + s.rel) + '"><circle class="p" cx="' + p[0] + '" cy="' + p[1] + '" r="9"/><circle class="c" cx="' + p[0] + '" cy="' + p[1] + '" r="7"/><circle class="f" cx="' + p[0] + '" cy="' + p[1] + '" r="11"/><text x="' + (p[0] + 12) + '" y="' + (p[1] + 3.5) + '">' + s.rel + '</text></g>';
        });
        return h + '</svg>';
      }
      function storyHTML(s) {
        var open = openId === s.id, isSaved = saved[s.id], types = s.types.map(function (t) { return S('t_' + t); }).join(' · ');
        var dot = s.rel >= 80 ? 'dot--info' : s.rel >= 60 ? 'dot--warn' : '';
        return '<article class="sg-st' + (selId === s.id ? ' is-sel' : '') + '" data-story="' + s.id + '"><div class="sg-sh"><i class="dot ' + dot + '"></i><h3><span>' + esc(S('s' + s.id)) + '</span>' + (s.fresh ? '<span class="tag tag--info">' + esc(S('fresh')) + '</span>' : '') + '</h3><span class="sg-rel">' + esc(S('rel')) + ' <b>' + s.rel + '</b></span></div><div class="sg-body"><p>' + esc(S('s' + s.id + 's')) + '</p><div class="sg-why">' + esc(S('s' + s.id + 'w')) + '</div><div class="sg-meta">' + esc(types) + ' · ' + esc(S('srcs', { n: s.n })) + ' · ' + esc(S('topic' + s.topic)) + '</div></div>' +
          '<div class="sg-sf">' + '<button class="btn btn--sm ' + (isSaved ? 'btn--outline c-ok' : 'btn--outline') + '" type="button" data-save="' + s.id + '" aria-haspopup="menu" aria-expanded="' + (menuId === s.id) + '" aria-label="' + esc(S('save')) + '">' + I(isSaved ? 'check' : 'archive', 13) + '<span class="lb">' + esc(isSaved ? S('saved', { d: S(isSaved) }) : S('save')) + '</span></button>' +
          '<button class="btn btn--ghost btn--sm" type="button" data-task="' + s.id + '" aria-label="' + esc(S('mkTask')) + '">' + I('check-square', 13) + '<span class="lb">' + esc(S('mkTask')) + '</span></button><button class="btn btn--ghost btn--sm" type="button" data-ask="' + s.id + '" aria-label="' + esc(S('ask')) + '">' + I('message', 13) + '<span class="lb">' + esc(S('ask')) + '</span></button><span class="grow"></span><button class="btn btn--ghost btn--sm" type="button" data-toggle="' + s.id + '" aria-expanded="' + open + '">' + I(open ? 'chevron-up' : 'chevron-down', 13) + esc(S(open ? 'close' : 'open')) + '</button><button class="iconbtn" type="button" data-dis="' + s.id + '" aria-label="' + esc(S('dismiss')) + '" title="' + esc(S('dismiss')) + '">' + I('x', 14) + '</button>' +
          (menuId === s.id ? '<div class="menu sg-menu" role="menu" aria-label="' + esc(S('saveTo')) + '"><div class="t-meta" style="padding:6px 8px 2px">' + esc(S('saveTo')) + '</div>' + ['d1', 'd2', 'd3'].map(function (d, i) { return '<button class="menu__item" role="menuitem" type="button" data-dest="' + d + '" data-sid="' + s.id + '">' + I(['folder', 'folder', 'pin'][i], 14) + S(d) + '</button>'; }).join('') + '</div>' : '') + '</div>' +
          (open ? s.items.map(function (it) { return '<div class="sg-it"><div style="min-width:0"><div style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">' + esc(S(it[0])) + '</div><small>' + esc(S(it[1])) + ' · ' + esc(S('t_' + it[2])) + ' · ' + esc(S('ago' + (it[2] === 'social' ? 3 : it[2] === 'dash' ? 1 : 2))) + '</small></div><span class="r">' + it[3] + '</span></div>'; }).join('') : '') + '</article>';
      }
      function srcHTML() {
        return '<div><div class="sec-head"><span class="t-title">' + esc(S('sources')) + '</span></div><div class="rows">' + SOURCES.map(function (s) {
          var err = mode === 'err' && s[0] === 'srcC' && !fixed;
          return '<div class="row sg-sr' + (err ? ' is-err' : '') + '"><i class="dot' + (err ? ' dot--bad' : ' dot--ok') + '"></i><div class="row__main"><div class="row__title" style="font-weight:400">' + esc(S(s[0])) + '</div><small>' + esc(err ? S('err') : S('fetched', { t: S(s[3]) })) + '</small></div>' + (err ? '<button class="btn btn--outline btn--sm" type="button" data-rc>' + esc(S('reconnect')) + '</button>' : '<span class="t-meta num">' + s[2] + '</span>') + '</div>';
        }).join('') + '</div></div>';
      }
      function view() {
        var list = filtered(), segs = [['normal', 'sNormal'], ['empty', 'sEmpty'], ['err', 'sErr']], total = list.reduce(function (a, s) { return a + s.n; }, 0);
        var h = '<div class="sg"><div class="sg-in"><div class="sg-head"><div><h1 class="t-page">' + esc(S('title')) + '</h1><div class="t-meta">' + esc(S('sub')) + '</div></div><div class="sg-demo"><span class="t-meta">' + esc(S('demo')) + '</span><div class="seg">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div></div>';
        if (mode === 'empty') { content.innerHTML = h + '<div class="empty">' + I('radar', 20) + '<div class="t-title">' + esc(S('emptyT')) + '</div><div style="max-width:460px">' + esc(S('emptyD')) + '</div><button class="btn btn--primary" type="button" data-add>' + I('plus', 14) + esc(S('emptyBtn')) + '</button></div></div></div>'; return; }
        if (mode === 'err' && !fixed) h += '<div class="notice notice--warn" role="status">' + I('alert-triangle') + '<div class="grow"><b>' + esc(S('errB')) + '</b> ' + esc(S('errD')) + '</div><button class="btn btn--outline btn--sm" type="button" data-rc>' + esc(S('reconnect')) + '</button></div>';
        h += '<div class="sg-cols"><aside class="sg-col sg-side"><div class="sg-radar"><div><div class="t-title" style="font-size:14px;line-height:22px;font-weight:500">' + esc(S('radar')) + '</div><div class="t-meta">' + esc(S('radarD')) + '</div></div>' + radarHTML(list) + '<div class="sg-ctl"><label for="sg-rel">' + esc(S('minRel')) + '<input id="sg-rel" type="range" min="0" max="90" step="5" value="' + minRel + '"><output id="sg-out">' + minRel + '</output></label></div></div>' + srcHTML() + '</aside>';
        h += '<div class="sg-col"><div class="sg-bar">' + ['all', 'rss', 'news', 'social', 'mail', 'dash'].map(function (t) { return '<button class="pill" type="button" data-ft="' + t + '" aria-pressed="' + (ft === t) + '">' + esc(S('t_' + t)) + '</button>'; }).join('') + '<span class="grow"></span><button class="btn btn--outline btn--sm" type="button" data-add>' + I('plus', 14) + esc(S('addSrc')) + '</button></div><div class="t-meta" aria-live="polite">' + esc(S('storyN', { n: list.length, m: total })) + '</div><div>';
        h += list.length ? list.map(storyHTML).join('') : '<div class="empty">' + I('filter', 20) + '<div class="t-title">' + esc(S('noneT')) + '</div><div>' + esc(S('noneD')) + '</div><button class="btn btn--outline btn--sm" type="button" data-clr>' + esc(S('clear')) + '</button></div>';
        content.innerHTML = h + '</div></div></div></div>';
      }
      content = SC.mountShell(el, { active: 'signals', title: S('title'), actions: '<button class="btn btn--primary btn--sm" type="button" data-add>' + I('plus', 14) + '<span>' + esc(S('addSrc')) + '</span></button>' });
      view();

      function keep(sel) { var n = $(sel, content); if (n) n.focus(); }
      el.addEventListener('click', function (e) {
        var b = e.target.closest('button,.sg-dot'); if (!b || !el.contains(b)) { if (menuId && !e.target.closest('.sg-menu')) { menuId = null; view(); } return; }
        var d = b.dataset;
        if (d.m) { mode = d.m; fixed = false; menuId = null; view(); return; }
        if (d.ft) { ft = d.ft; view(); return; }
        if (b.hasAttribute('data-clr')) { ft = 'all'; minRel = 0; view(); return; }
        if (b.hasAttribute('data-add')) { SC.toast({ title: S('addSrc') + SC.L('（演示）', ' (demo)'), tone: 'info' }); if (mode === 'empty') { mode = 'normal'; view(); } return; }
        if (b.hasAttribute('data-rc')) { fixed = true; view(); SC.toast({ title: S('reconnected'), tone: 'success' }); return; }
        if (d.dot) { var id = +d.dot; selId = selId === id ? null : id; view(); var card = $('[data-story="' + id + '"]', content); if (card && selId) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); keep('[data-dot="' + id + '"]'); return; }
        if (d.toggle) { var t = +d.toggle; openId = openId === t ? null : t; selId = t; view(); keep('[data-toggle="' + t + '"]'); return; }
        if (d.save) { var sid = +d.save; menuId = menuId === sid ? null : sid; view(); if (menuId) keep('.sg-menu [role=menuitem]'); else keep('[data-save="' + sid + '"]'); return; }
        if (d.dest) { var s2 = +d.sid, prev = saved[s2]; saved[s2] = d.dest; menuId = null; view(); keep('[data-save="' + s2 + '"]'); SC.toast({ title: S('saved', { d: S(d.dest) }), desc: S('s' + s2), tone: 'success', action: { label: S('undo'), onClick: function () { saved[s2] = prev; view(); } } }); return; }
        if (d.task) { SC.toast({ title: S('taskMade', { t: S('s' + d.task).slice(0, 18) + '…' }), tone: 'success' }); return; }
        if (d.ask) { SC.toast({ title: S('asking'), tone: 'accent' }); return; }
        if (d.dis) { var did = +d.dis, card2 = $('[data-story="' + did + '"]', content); if (card2) card2.classList.add('is-gone'); setTimeout(function () { gone[did] = 1; view(); }, 300); SC.toast({ title: S('dismissed'), tone: 'info', action: { label: S('undo'), onClick: function () { delete gone[did]; view(); } } }); return; }
      });
      el.addEventListener('input', function (e) { if (e.target.id === 'sg-rel') { minRel = +e.target.value; $('#sg-out', content).textContent = minRel; } });
      el.addEventListener('change', function (e) { if (e.target.id === 'sg-rel') { view(); keep('#sg-rel'); } });
      el.addEventListener('keydown', function (e) {
        var t = e.target;
        if (e.key === 'Escape' && menuId) { var m = menuId; menuId = null; e.stopPropagation(); view(); keep('[data-save="' + m + '"]'); return; }
        if (menuId && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) { e.preventDefault(); var it = $$('.sg-menu [role=menuitem]', content), i = it.indexOf(document.activeElement); it[(i + (e.key === 'ArrowDown' ? 1 : it.length - 1)) % it.length].focus(); }
        if (t.dataset && t.dataset.dot && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); t.dispatchEvent(new MouseEvent('click', { bubbles: true })); }
      });
    }
  });
})();
