/* Dashboards: KPI tiles, line / bar / donut / heatmap charts drawn as inline SVG, date range with period comparison, and a share dialog.
   Demo states: normal, loading, no data, error. Keyboard: KPI tiles select the metric, the line chart takes focus and Left/Right moves through points. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('db', {
    zh: {
      title: '仪表盘', space: '月织科技', demo: '演示状态', sNormal: '正常', sLoad: '加载中', sNone: '暂无数据', sErr: '加载出错',
      d1: '客户成功', d2: '智能体运行', d3: '预算', r7: '7 天', r30: '30 天', r90: '90 天', cmp: '对比上一周期', share: '分享', export: '导出', refresh: '刷新', updated: '更新于 2 分钟前',
      k1: '续约率', k2: '任务完成', k3: '智能体成功率', k4: '本周花费', vs: '较上一周期', goal: '目标 {g}', of: '预算 ¥{b}',
      lineT: '{m} 趋势', prev: '上一周期', now: '本周期', pointR: '{d}：{v}', hintKb: '聚焦图表后用 ← → 查看每个点',
      barT: '各项目完成的任务', barD: '本周期已完成任务数', donutT: '花费分布', donutD: '按智能体统计', total: '合计', heatT: '智能体活动热力图', heatD: '每个格子是 2 小时内的运行次数', less: '少', more: '多', runs: '{n} 次运行',
      days: '周一,周二,周三,周四,周五,周六,周日', p1: '客户成功自动化', p2: 'Atlas 发布', p3: '官网改版', p4: '竞品情报周报', p5: '帮助中心',
      a1: '小析', a2: '阿澜', a3: '夜巡', a4: '其他',
      shTitle: '分享仪表盘：{n}', shDesc: '收件人只会看到他们本来有权限查看的数据。', shLink: '链接', copy: '复制链接', copied: '链接已复制', shScope: '谁可以查看', sc1: '仅 Space 成员', sc2: '指定的人', sc3: '任何有链接的人', sc3d: 'Space 策略禁止公开链接', invite: '邀请', invitePh: '输入名字或邮箱', cancel: '取消', done: '完成', shared: '已更新分享设置',
      loading: '正在加载图表…', noneT: '这个时间段没有数据', noneD: '换一个日期范围，或等待智能体产生新的运行记录。', errT: '图表加载失败', errD: '数据服务没有响应（504）。其他区块不受影响。', retry: '重试', retried: '已刷新', undo: '撤销'
    },
    en: {
      title: 'Dashboards', space: 'Moonloom Labs', demo: 'Demo state', sNormal: 'Normal', sLoad: 'Loading', sNone: 'No data', sErr: 'Load error',
      d1: 'Customer success', d2: 'Agent runs', d3: 'Budget', r7: '7 days', r30: '30 days', r90: '90 days', cmp: 'Compare to previous', share: 'Share', export: 'Export', refresh: 'Refresh', updated: 'Updated 2 min ago',
      k1: 'Renewal rate', k2: 'Tasks done', k3: 'Agent success rate', k4: 'Spend this week', vs: 'vs previous period', goal: 'Goal {g}', of: 'Budget ¥{b}',
      lineT: '{m} over time', prev: 'Previous period', now: 'This period', pointR: '{d}: {v}', hintKb: 'Focus the chart and use ← → to step through points',
      barT: 'Tasks completed by project', barD: 'Completed tasks this period', donutT: 'Spend breakdown', donutD: 'By agent', total: 'Total', heatT: 'Agent activity heatmap', heatD: 'Each cell is the number of runs in a 2-hour block', less: 'Less', more: 'More', runs: '{n} runs',
      days: 'Mon,Tue,Wed,Thu,Fri,Sat,Sun', p1: 'Customer success automation', p2: 'Atlas launch', p3: 'Website redesign', p4: 'Competitor weekly', p5: 'Help center',
      a1: 'Xiaoxi', a2: 'Alan', a3: 'Night Watch', a4: 'Other',
      shTitle: 'Share dashboard: {n}', shDesc: 'Recipients only see data they already have permission to view.', shLink: 'Link', copy: 'Copy link', copied: 'Link copied', shScope: 'Who can view', sc1: 'Space members only', sc2: 'Specific people', sc3: 'Anyone with the link', sc3d: 'Space policy blocks public links', invite: 'Invite', invitePh: 'Name or email', cancel: 'Cancel', done: 'Done', shared: 'Sharing updated',
      loading: 'Loading charts…', noneT: 'No data in this period', noneD: 'Try another date range, or wait for agents to produce new runs.', errT: 'Charts failed to load', errD: 'The data service did not respond (504). Other blocks are unaffected.', retry: 'Retry', retried: 'Refreshed', undo: 'Undo'
    }
  });

  function rnd(seed) { var s = seed; return function () { s = (s * 9301 + 49297) % 233280; return s / 233280; }; }
  var KPIS = [
    { id: 'k1', v: [85, 94], fmt: function (x) { return x.toFixed(1) + '%'; }, base: 88, end: 94, delta: 3, goal: '92%', unit: '%', tone: 'success', ic: 'trending-up' },
    { id: 'k2', fmt: function (x) { return String(Math.round(x)); }, base: 11, end: 18, delta: 5, goal: '24', unit: '', tone: 'info', ic: 'check-circle', of: 24 },
    { id: 'k3', fmt: function (x) { return x.toFixed(1) + '%'; }, base: 83, end: 86, delta: 1.2, goal: '90%', unit: '%', tone: 'accent', ic: 'bot' },
    { id: 'k4', fmt: function (x) { return '¥' + Math.round(x); }, base: 380, end: 312, delta: -18, goal: '', unit: '', tone: 'warning', ic: 'wallet', low: true }
  ];
  function series(k, n, off) { var r = rnd(k.id.charCodeAt(1) * 17 + (off ? 9 : 0) + n), out = []; for (var i = 0; i < n; i++) { var t = i / (n - 1), b = off ? k.base * 0.985 : k.base; out.push(b + (k.end - b) * (off ? t * 0.7 : t) + (r() - 0.5) * Math.abs(k.end - k.base) * 0.45); } out[n - 1] = off ? out[n - 1] : k.end; return out; }
  var BARS = [['p1', 9], ['p2', 6], ['p4', 5], ['p3', 3], ['p5', 1]];
  var DON = [['a2', 128, 'accent'], ['a1', 102, 'info'], ['a3', 56, 'success'], ['a4', 26, 'warning']];
  function heat() { var r = rnd(7), g = []; for (var d = 0; d < 7; d++) { var row = []; for (var h = 0; h < 12; h++) { var work = d < 5 ? 1 : 0.25, peak = Math.exp(-Math.pow(h - 5, 2) / 6) * 1 + Math.exp(-Math.pow(h - 8, 2) / 4) * 0.7; row.push(Math.round(peak * work * 14 * (0.5 + r()))); } g.push(row); } return g; }

  SC.css('dashboards', `
.db{container:db/inline-size}
.db-in{padding:24px 32px 56px;max-width:1200px;margin:0 auto;display:flex;flex-direction:column;gap:28px}
.db-head{display:flex;align-items:flex-end;gap:12px 16px;flex-wrap:wrap}.db-demo{display:flex;align-items:center;gap:8px;margin-left:auto}.db-demo .seg{overflow:auto;scrollbar-width:none}.db-demo>span{white-space:nowrap}
.db-tools{display:flex;gap:8px;align-items:center;flex-wrap:wrap}.db-tools .tabs{border:0;flex:0 1 auto;gap:20px}.db-tools .tabs>button[aria-selected='true']::after{bottom:0}
.db-kpis{display:flex;flex-wrap:wrap;gap:0}
.db-k{all:unset;box-sizing:border-box;cursor:pointer;padding:6px 24px 10px;display:flex;flex-direction:column;gap:2px;position:relative;border-left:var(--dsx-hairline) solid var(--dsw-alias-border-l2);flex:1 1 0;min-width:170px}.db-k:first-child{padding-left:0;border-left:0}.db-k:hover .v{color:var(--dsw-alias-brand-accent)}.db-k:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px;border-radius:4px}
.db-k::after{content:'';position:absolute;left:24px;right:24px;bottom:0;height:2px;border-radius:2px;background:transparent}.db-k:first-child::after{left:0}.db-k[aria-pressed="true"]::after{background:var(--dsw-alias-brand-accent)}
.db-k .l{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}.db-k .v{font-size:20px;line-height:28px;font-weight:600;font-variant-numeric:tabular-nums}.db-k .d{font-size:12px;line-height:18px;display:flex;gap:6px;align-items:center;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}.db-k .d b{font-weight:500}.db-k .d .up{color:var(--dsw-alias-state-success-primary)}.db-k .d .dn{color:var(--dsw-alias-state-error-primary)}.db-k .sp{position:absolute;right:24px;top:8px;width:56px;height:22px}.db-k .sp svg{width:100%;height:100%;display:block}
.db-grid{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,1fr);gap:0 48px}.db-grid2{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:0 48px}
.db-c{display:flex;flex-direction:column;gap:14px;min-width:0;padding-top:24px;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.db-c h2{margin:0;font-size:14px;line-height:22px;font-weight:500}.db-c .s{font-size:12px;line-height:18px;color:var(--dsw-alias-label-tertiary)}
.db-chart{position:relative;min-width:0}.db-chart svg{display:block;width:100%;height:auto;overflow:visible}.db-ax{fill:var(--dsw-alias-label-tertiary);font-size:11px;font-variant-numeric:tabular-nums}.db-gl{stroke:var(--dsw-alias-border-l1);stroke-width:.75}.db-line{fill:none;stroke:var(--dsw-alias-brand-accent);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}.db-prev{fill:none;stroke:var(--dsw-alias-label-tertiary);stroke-width:1.25;stroke-dasharray:4 4}.db-area{fill:var(--dsw-alias-brand-accent);opacity:.1}.db-cur{stroke:var(--dsw-alias-border-l4);stroke-width:1;stroke-dasharray:3 3}.db-pt{fill:var(--dsw-alias-bg-base);stroke:var(--dsw-alias-brand-accent);stroke-width:2}.db-dl{font-size:11px;font-weight:500}.db-dl.n{fill:var(--dsw-alias-brand-accent)}.db-dl.p{fill:var(--dsw-alias-label-tertiary)}
.db-chart[tabindex]:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:4px;border-radius:6px}
.db-tip{position:absolute;pointer-events:none;z-index:5;background:var(--dsw-alias-tooltip-bg);color:var(--dsw-alias-toast-label);padding:4px 8px;border-radius:var(--dsw-radius-sm);font-size:12px;line-height:18px;white-space:nowrap;transform:translate(-50%,-120%);opacity:0;transition:opacity .1s}.db-tip.on{opacity:1}.db-tip b{font-variant-numeric:tabular-nums}
.db-bars{display:flex;flex-direction:column;gap:12px}.db-bar{display:grid;grid-template-columns:minmax(80px,150px) minmax(0,1fr) 28px;gap:12px;align-items:center;font-size:13px}.db-bar .t{height:8px;position:relative}.db-bar .t i{position:absolute;left:0;top:0;bottom:0;width:calc(var(--w) * 1%);background:var(--dsw-alias-brand-accent);border-radius:2px;transform-origin:left;animation:db-grow .7s var(--dsx-ease) both}.db-bar b{text-align:right;font-variant-numeric:tabular-nums;font-weight:500}.db-bar>span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--dsw-alias-label-secondary)}@keyframes db-grow{from{transform:scaleX(0)}}
.db-don{display:grid;grid-template-columns:150px minmax(0,1fr);gap:24px;align-items:center}.db-don svg{width:150px;height:150px}.db-seg{fill:none;stroke-width:16;transition:opacity .1s,stroke-width .1s;cursor:pointer}.db-seg:hover,.db-seg:focus-visible{stroke-width:20;outline:none}.db-don.hov .db-seg:not(.on){opacity:.35}.db-leg{display:flex;flex-direction:column;font-size:13px}.db-leg button{all:unset;box-sizing:border-box;display:grid;grid-template-columns:10px 1fr auto;gap:10px;align-items:center;cursor:pointer;min-height:32px;padding:0 6px;margin:0 -6px;border-radius:var(--dsw-radius-sm)}.db-leg button:hover,.db-leg button.on{background:var(--dsw-alias-interactive-bg-hover)}.db-leg button:focus-visible{outline:2px solid var(--dsw-alias-brand-accent)}.db-leg i{width:10px;height:10px;border-radius:50%}.db-leg b{font-variant-numeric:tabular-nums;font-weight:500}
.db-heat{overflow-x:auto;padding-bottom:4px}.db-hg{display:grid;grid-template-columns:34px repeat(12,minmax(22px,1fr));gap:3px;min-width:420px;font-size:11px;color:var(--dsw-alias-label-tertiary)}.db-hg .c{aspect-ratio:2.4;border-radius:4px;background:color-mix(in srgb,var(--dsw-alias-brand-accent) calc(6% + var(--a) * 94%),transparent);cursor:default;position:relative}.db-hg .c:hover,.db-hg .c:focus-visible{outline:1.5px solid var(--dsw-alias-label-primary);outline-offset:1px;z-index:2}.db-hg .dl{display:flex;align-items:center}.db-hg .hl{text-align:center;font-size:11px;font-variant-numeric:tabular-nums}.db-hl{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--dsw-alias-label-tertiary)}.db-hl i{width:14px;height:14px;border-radius:3px;background:color-mix(in srgb,var(--dsw-alias-brand-accent) calc(var(--a) * 100%),transparent)}
.db-skel{display:flex;flex-direction:column;gap:28px}.db-share{display:flex;flex-direction:column;gap:16px}.db-opt{display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);cursor:pointer;font-size:14px}.db-opt input{accent-color:var(--dsw-alias-brand-accent);margin:4px 0 0}.db-opt small{display:block;color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px}.db-opt.is-off{opacity:.55;cursor:not-allowed}.db-opt:has(input:focus-visible){outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}
@container db (max-width:1000px){.db-grid,.db-grid2{grid-template-columns:minmax(0,1fr);gap:28px}}
@container db (max-width:760px){.db-in{padding:20px}.db-k{flex:1 1 40%;border-left:0;padding:10px 0}.db-k::after,.db-k:first-child::after{left:0;right:0}}
@container db (max-width:560px){.db-leg button{min-height:44px}.db-tools .tabs{flex:1 1 100%}.db-tools .grow{display:none}.db-in{padding:16px 16px 32px}.db-demo{margin-left:0;width:100%}.db-k .sp{display:none}.db-don{grid-template-columns:1fr;justify-items:center}.db-leg{width:100%}.db-bar{grid-template-columns:90px minmax(0,1fr) 24px}}
`);


  SC.register({
    id: 'dashboards', group: 'insight', icon: 'bar-chart', title: { zh: '仪表盘', en: 'Dashboards' },
    desc: { zh: 'KPI 卡片与折线、条形、环形、热力图（内联 SVG），日期范围、对比与分享', en: 'KPI tiles and line, bar, donut and heatmap charts in inline SVG, with date range, comparison and sharing' }, keywords: 'dashboards charts kpi metrics heatmap donut 仪表盘 图表 指标',
    render: function (el) {
      var mode = 'normal', dash = 'd1', range = 30, cmp = true, metric = 'k1', idx = null, hovSeg = null, content, HEAT = heat();
      var DCOL = ['var(--dsw-alias-brand-accent)', 'color-mix(in srgb, var(--dsw-alias-brand-accent) 50%, transparent)', 'var(--dsw-alias-state-idle-primary)', 'var(--dsw-alias-border-l3)'];
      var W = 640, H = 230, PL = 40, PR = 72, PT = 12, PB = 26;
      function pts() { var k = KPIS.filter(function (x) { return x.id === metric; })[0], n = range === 7 ? 7 : range === 30 ? 30 : 13; return { k: k, n: n, cur: series(k, n), prev: series(k, n, true) }; }
      function dateLab(i, n) { var span = range, d = new Date(2026, 10, 16 - (n - 1 - i) * (span / (n - 1 || 1))); return SC.L((d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日', ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][d.getMonth()] + ' ' + d.getDate()); }
      function lineSVG(p) {
        var all = p.cur.concat(cmp ? p.prev : []), mn = Math.min.apply(null, all), mx = Math.max.apply(null, all), pad = (mx - mn) * .12 || 1; mn -= pad; mx += pad;
        var X = function (i) { return PL + i / (p.n - 1) * (W - PL - PR); }, Y = function (v) { return PT + (1 - (v - mn) / (mx - mn)) * (H - PT - PB); };
        var path = function (a) { return a.map(function (v, i) { return (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v).toFixed(1); }).join(' '); };
        var h = '<svg viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + esc(S('lineT', { m: S(metric) })) + '">';
        for (var g = 0; g <= 4; g++) { var gv = mn + (mx - mn) * g / 4, gy = Y(gv); h += '<line class="db-gl" x1="' + PL + '" x2="' + (W - PR) + '" y1="' + gy + '" y2="' + gy + '"/><text class="db-ax" x="' + (PL - 8) + '" y="' + (gy + 4) + '" text-anchor="end">' + esc(p.k.fmt(gv).replace(/\.\d/, '')) + '</text>'; }
        [0, Math.floor((p.n - 1) / 2), p.n - 1].forEach(function (i) { h += '<text class="db-ax" x="' + X(i) + '" y="' + (H - 6) + '" text-anchor="' + (i === 0 ? 'start' : i === p.n - 1 ? 'end' : 'middle') + '">' + esc(dateLab(i, p.n)) + '</text>'; });
        if (cmp) h += '<path class="db-prev" d="' + path(p.prev) + '"/>';
        h += '<path class="db-area" d="' + path(p.cur) + ' L' + X(p.n - 1) + ' ' + (H - PB) + ' L' + PL + ' ' + (H - PB) + 'Z"/><path class="db-line" d="' + path(p.cur) + '"/>';
        h += '<text class="db-dl n" x="' + (X(p.n - 1) + 8) + '" y="' + (Y(p.cur[p.n - 1]) + 4) + '">' + esc(S('now')) + '</text>' + (cmp ? '<text class="db-dl p" x="' + (X(p.n - 1) + 8) + '" y="' + (Y(p.prev[p.n - 1]) + 4) + '">' + esc(S('prev')) + '</text>' : '');
        var i = idx == null ? p.n - 1 : idx;
        h += '<line class="db-cur" x1="' + X(i) + '" x2="' + X(i) + '" y1="' + PT + '" y2="' + (H - PB) + '"/><circle class="db-pt" cx="' + X(i) + '" cy="' + Y(p.cur[i]) + '" r="5"/>';
        return { svg: h + '</svg>', X: X, Y: Y };
      }
      function donutSVG() {
        var tot = DON.reduce(function (a, d) { return a + d[1]; }, 0), R = 54, C = 2 * Math.PI * R, off = 0, h = '<svg viewBox="0 0 150 150" role="img" aria-label="' + esc(S('donutT')) + '"><g transform="rotate(-90 75 75)">';
        DON.forEach(function (d, i) { var len = d[1] / tot * C, gap = 2; h += '<circle class="db-seg' + (hovSeg === i ? ' on' : '') + '" data-seg="' + i + '" tabindex="0" cx="75" cy="75" r="' + R + '" stroke="' + DCOL[i] + '" stroke-dasharray="' + (len - gap) + ' ' + (C - len + gap) + '" stroke-dashoffset="' + (-off) + '" aria-label="' + esc(S(d[0]) + ' ¥' + d[1] + ' (' + Math.round(d[1] / tot * 100) + '%)') + '"/>'; off += len; });
        var hv = hovSeg != null ? DON[hovSeg] : null;
        return h + '</g><text x="75" y="70" text-anchor="middle" style="font-size:11px;fill:var(--dsw-alias-label-tertiary)">' + esc(hv ? S(hv[0]) : S('total')) + '</text><text x="75" y="92" text-anchor="middle" style="font-size:20px;font-weight:600;fill:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums">¥' + (hv ? hv[1] : tot) + '</text></svg>';
      }
      function body() {
        if (mode === 'load') return '<div class="db-skel" role="status" aria-label="' + esc(S('loading')) + '"><div class="db-kpis">' + [1, 2, 3, 4].map(function () { return '<div class="db-k" style="gap:10px;cursor:default"><div class="skel" style="width:50%"></div><div class="skel" style="height:22px;width:40%"></div><div class="skel" style="width:70%;height:10px"></div></div>'; }).join('') + '</div><div class="db-grid"><div class="db-c"><div class="skel" style="width:30%"></div><div class="skel" style="height:190px"></div></div><div class="db-c"><div class="skel" style="width:40%"></div><div class="skel" style="height:190px"></div></div></div></div>';
        if (mode === 'none') return '<div class="empty">' + I('bar-chart', 20) + '<div class="t-title">' + esc(S('noneT')) + '</div><div>' + esc(S('noneD')) + '</div><button class="btn btn--outline btn--sm" type="button" data-r="30">' + esc(S('r30')) + '</button></div>';
        var p = pts(), L = lineSVG(p), cur = p.cur[idx == null ? p.n - 1 : idx], h = '<div class="db-kpis">';
        KPIS.forEach(function (k) {
          var s = series(k, 12), good = k.low ? k.delta < 0 : k.delta > 0;
          h += '<button class="db-k" type="button" data-k="' + k.id + '" aria-pressed="' + (metric === k.id) + '"><span class="l">' + esc(S(k.id)) + '</span><span class="v">' + esc(k.fmt(k.end)) + (k.of ? '<small class="c-3" style="font-size:14px;font-weight:400"> / ' + k.of + '</small>' : '') + '</span><span class="d"><b class="' + (good ? 'up' : 'dn') + '">' + (k.delta > 0 ? '+' : '−') + Math.abs(k.delta) + (k.unit === '%' ? ' pt' : k.id === 'k4' ? '%' : '') + '</b><span>' + esc(S('vs')) + '</span></span><span class="d">' + (k.goal ? esc(S('goal', { g: k.goal })) : esc(S('of', { b: 500 }))) + '</span>' + '<span class="sp" aria-hidden="true">' + U.spark(s, {}) + '</span>' + '</button>';
        });
        h += '</div><div class="db-grid"><div class="db-c"><div><h2>' + esc(S('lineT', { m: S(metric) })) + '</h2><div class="s">' + esc(S('hintKb')) + '</div></div><div class="t-meta num" id="db-read" aria-live="polite">' + esc(S('pointR', { d: dateLab(idx == null ? p.n - 1 : idx, p.n), v: p.k.fmt(cur) })) + '</div><div class="db-chart" id="db-line" tabindex="0" role="group" aria-label="' + esc(S('lineT', { m: S(metric) })) + '">' + L.svg + '<div class="db-tip" id="db-tip"></div></div></div>';
        h += '<div class="db-c"><div><h2>' + esc(S('barT')) + '</h2><div class="s">' + esc(S('barD')) + '</div></div><div class="db-bars">' + BARS.map(function (b) { return '<div class="db-bar" title="' + esc(S(b[0])) + ': ' + b[1] + '"><span>' + esc(S(b[0])) + '</span><span class="t"><i style="--w:' + b[1] / 9 * 100 + '"></i></span><b>' + b[1] + '</b></div>'; }).join('') + '</div></div></div>';
        var tot = DON.reduce(function (a, d) { return a + d[1]; }, 0);
        h += '<div class="db-grid2"><div class="db-c"><div><h2>' + esc(S('donutT')) + '</h2><div class="s">' + esc(S('donutD')) + '</div></div><div class="db-don' + (hovSeg != null ? ' hov' : '') + '"><div id="db-donut">' + donutSVG() + '</div><div class="db-leg">' + DON.map(function (d, i) { return '<button type="button" data-leg="' + i + '" class="' + (hovSeg === i ? 'on' : '') + '"><i style="background:' + DCOL[i] + '"></i><span>' + esc(S(d[0])) + '</span><b>¥' + d[1] + ' <span class="c-3" style="font-weight:400">' + Math.round(d[1] / tot * 100) + '%</span></b></button>'; }).join('') + '</div></div></div>';
        var dn = S('days').split(',');
        h += '<div class="db-c"><div><h2>' + esc(S('heatT')) + '</h2><div class="s">' + esc(S('heatD')) + '</div></div><div class="db-heat"><div class="db-hg" role="grid" aria-label="' + esc(S('heatT')) + '"><span></span>' + [0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22].map(function (x) { return '<span class="hl">' + x + '</span>'; }).join('') + HEAT.map(function (row, d) { return '<span class="dl">' + esc(dn[d]) + '</span>' + row.map(function (v, hh) { return '<span class="c" tabindex="0" role="gridcell" style="--a:' + Math.min(1, v / 14).toFixed(2) + '" data-heat="' + esc(dn[d] + ' ' + hh * 2 + ':00 · ' + S('runs', { n: v })) + '" aria-label="' + esc(dn[d] + ' ' + hh * 2 + ':00, ' + S('runs', { n: v })) + '"></span>'; }).join(''); }).join('') + '</div></div><div class="db-hl"><span>' + esc(S('less')) + '</span>' + [0.06, 0.3, 0.55, 0.8, 1].map(function (a) { return '<i style="--a:' + a + '"></i>'; }).join('') + '<span>' + esc(S('more')) + '</span></div></div></div>';
        return h;
      }
      function view() {
        var segs = [['normal', 'sNormal'], ['load', 'sLoad'], ['none', 'sNone'], ['err', 'sErr']];
        var h = '<div class="db"><div class="db-in"><div class="db-head"><div><div class="t-meta">' + esc(S('space')) + '</div><h1 class="t-page">' + esc(S('title')) + '</h1></div><div class="db-demo"><span class="t-meta">' + esc(S('demo')) + '</span><div class="seg">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div></div>';
        h += '<div class="db-tools"><div class="tabs" role="tablist" aria-label="' + esc(S('title')) + '">' + ['d1', 'd2', 'd3'].map(function (d) { return '<button class="db-tab" role="tab" type="button" data-d="' + d + '" aria-selected="' + (dash === d) + '" tabindex="' + (dash === d ? 0 : -1) + '">' + esc(S(d)) + '</button>'; }).join('') + '</div><span class="grow"></span><div class="seg" role="group" aria-label="range">' + [7, 30, 90].map(function (r) { return '<button type="button" data-r="' + r + '" aria-pressed="' + (range === r) + '">' + esc(S('r' + r)) + '</button>'; }).join('') + '</div><button class="pill" type="button" data-cmp aria-pressed="' + cmp + '">' + I('git-branch', 12) + esc(S('cmp')) + '</button><button class="iconbtn" type="button" data-refresh title="' + esc(S('updated')) + '" aria-label="' + esc(S('refresh')) + '">' + I('refresh', 14) + '</button><button class="btn btn--outline btn--sm" type="button" data-share>' + I('external-link', 14) + esc(S('share')) + '</button></div>';
        if (mode === 'err') h += '<div class="notice notice--bad" role="alert">' + I('alert-circle') + '<div class="grow"><b>' + esc(S('errT')) + '</b> ' + esc(S('errD')) + '</div><button class="btn btn--outline btn--sm" type="button" data-retry>' + I('refresh', 13) + esc(S('retry')) + '</button></div>';
        h += mode === 'err' ? '<div class="empty">' + I('alert-triangle', 20) + '<div class="t-title">' + esc(S('errT')) + '</div><div>' + esc(S('errD')) + '</div></div>' : body();
        content.innerHTML = h + '</div></div>';
      }
      content = SC.mountShell(el, { active: 'dashboards', title: S('title'), actions: '' });
      view();

      function tipAt(i, p, L) {
        var box = $('#db-line', content), tip = $('#db-tip', content), svg = $('svg', box); if (!svg) return;
        var r = svg.getBoundingClientRect(), br = box.getBoundingClientRect(), sc = r.width / W;
        tip.innerHTML = esc(dateLab(i, p.n)) + '<br><b>' + esc(p.k.fmt(p.cur[i])) + '</b>' + (cmp ? ' <span style="opacity:.7">· ' + esc(S('prev')) + ' ' + esc(p.k.fmt(p.prev[i])) + '</span>' : '');
        tip.style.left = (r.left - br.left + L.X(i) * sc) + 'px'; tip.style.top = (r.top - br.top + L.Y(p.cur[i]) * sc) + 'px'; tip.classList.add('on');
      }
      function setIdx(i) {
        var p = pts(); i = Math.max(0, Math.min(p.n - 1, i)); idx = i;
        var L = lineSVG(p), box = $('#db-line', content); $('svg', box).outerHTML = L.svg; $('#db-read', content).textContent = S('pointR', { d: dateLab(i, p.n), v: p.k.fmt(p.cur[i]) }); tipAt(i, p, L);
      }
      el.addEventListener('mousemove', function (e) {
        var box = e.target.closest && e.target.closest('#db-line'); if (box) { var p = pts(), svg = $('svg', box), r = svg.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * W; setIdx(Math.round((x - PL) / (W - PL - PR) * (p.n - 1))); return; }
        var c = e.target.closest && e.target.closest('.c[data-heat]'); var tip = $('#db-tip', content);
        if (e.target.closest && e.target.closest('[data-seg]')) { var s = +e.target.closest('[data-seg]').dataset.seg; if (hovSeg !== s) { hovSeg = s; refreshDonut(); } }
      });
      function refreshDonut() { var d = $('.db-don', content); if (!d) return; d.classList.toggle('hov', hovSeg != null); $('#db-donut', content).innerHTML = donutSVG(); $$('[data-leg]', content).forEach(function (b) { b.classList.toggle('on', +b.dataset.leg === hovSeg); }); }
      el.addEventListener('mouseleave', function () { var t = $('#db-tip', content); if (t) t.classList.remove('on'); }, true);
      el.addEventListener('mouseover', function (e) { var l = e.target.closest && e.target.closest('[data-leg]'); if (l) { hovSeg = +l.dataset.leg; refreshDonut(); } var sg = e.target.closest && e.target.closest('[data-seg]'); if (sg) { hovSeg = +sg.dataset.seg; refreshDonut(); } });
      el.addEventListener('mouseout', function (e) { if (e.target.closest && (e.target.closest('[data-leg]') || e.target.closest('[data-seg]')) && hovSeg != null && !(e.relatedTarget && e.relatedTarget.closest && (e.relatedTarget.closest('[data-leg]') || e.relatedTarget.closest('[data-seg]')))) { hovSeg = null; refreshDonut(); } });
      el.addEventListener('focusin', function (e) { var s = e.target.closest && e.target.closest('[data-seg]'); if (s) { hovSeg = +s.dataset.seg; refreshDonut(); var n = $('[data-seg="' + hovSeg + '"]', content); if (n) n.focus(); } });
      el.addEventListener('keydown', function (e) {
        var t = e.target;
        if (t.id === 'db-line' && (e.key === 'ArrowLeft' || e.key === 'ArrowRight' || e.key === 'Home' || e.key === 'End')) { e.preventDefault(); var p = pts(), cur = idx == null ? p.n - 1 : idx; setIdx(e.key === 'Home' ? 0 : e.key === 'End' ? p.n - 1 : cur + (e.key === 'ArrowRight' ? 1 : -1)); }
        if (t.classList && t.classList.contains('db-tab') && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) { var tabs = $$('.db-tab', content), j = tabs.indexOf(t); tabs[(j + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length].click(); }
      });
      el.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b || !el.contains(b)) return; var d = b.dataset;
        if (d.m) { mode = d.m; view(); return; }
        if (d.d) { dash = d.d; view(); var tb = $('.db-tab[aria-selected="true"]', content); if (tb) tb.focus(); return; }
        if (d.r) { range = +d.r; mode = mode === 'none' ? 'normal' : mode; idx = null; view(); var rb = $('[data-r="' + d.r + '"]', content); if (rb) rb.focus(); return; }
        if (b.hasAttribute('data-cmp')) { cmp = !cmp; view(); var cb = $('[data-cmp]', content); if (cb) cb.focus(); return; }
        if (d.k) { metric = d.k; idx = null; view(); var kb = $('[data-k="' + d.k + '"]', content); if (kb) kb.focus(); return; }
        if (b.hasAttribute('data-refresh') || b.hasAttribute('data-retry')) { var was = mode; mode = 'load'; view(); setTimeout(function () { mode = 'normal'; view(); SC.toast({ title: S('retried'), tone: 'success' }); }, 700); return; }
        if (d.leg != null) { hovSeg = hovSeg === +d.leg ? null : +d.leg; refreshDonut(); return; }
        if (b.hasAttribute('data-share')) {
          var scope = 'sc1', name = S(dash);
          SC.dialog({ title: S('shTitle', { n: name }), desc: S('shDesc'), body: '<div class="db-share"><label class="field"><span style="font-size:13px;font-weight:500">' + esc(S('shLink')) + '</span><span class="hstack gap-2"><input class="input" readonly value="cantilune.app/s/moonweave/d/cs-7f3a"><button class="btn btn--outline" type="button" data-cp>' + I('copy', 14) + esc(S('copy')) + '</button></span></label><fieldset style="border:0;padding:0;margin:0;display:flex;flex-direction:column"><legend style="font-size:13px;font-weight:500;margin-bottom:6px;padding:0">' + esc(S('shScope')) + '</legend>' +
            ['sc1', 'sc2', 'sc3'].map(function (k, i) { return '<label class="db-opt' + (i === 2 ? ' is-off' : '') + '"><input type="radio" name="db-sc" value="' + k + '"' + (i === 0 ? ' checked' : '') + (i === 2 ? ' disabled' : '') + '><span>' + esc(S(k)) + (i === 2 ? '<small>' + esc(S('sc3d')) + '</small>' : '') + '</span></label>'; }).join('') + '</fieldset><label class="field"><span style="font-size:13px;font-weight:500">' + esc(S('invite')) + '</span><input class="input" placeholder="' + esc(S('invitePh')) + '"></label></div>',
            actions: [{ label: S('cancel'), value: false }, { label: S('done'), value: 'ok', tone: 'primary' }],
            onOpen: function (dlg) { dlg.addEventListener('click', function (ev) { if (ev.target.closest('[data-cp]')) SC.toast({ title: S('copied'), tone: 'success' }); }); dlg.addEventListener('change', function (ev) { if (ev.target.name === 'db-sc') scope = ev.target.value; }); } })
            .then(function (v) { if (v === 'ok') SC.toast({ title: S('shared'), desc: S(scope), tone: 'success' }); });
        }
      });
    }
  });
})();
