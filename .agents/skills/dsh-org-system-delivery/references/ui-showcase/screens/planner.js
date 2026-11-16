/* Planner: day/week time blocking. Drag blocks to move, drag the bottom edge to resize, drag tasks from the tray onto the grid.
   Keyboard on a focused block: arrows move (15 min / 1 day), Shift+Up/Down resizes, Enter accepts a proposal, Delete returns it to the tray. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('pl', {
    zh: {
      title: '计划', today: '今天', week: '周', day: '日', weekend: '周末', range: '11 月 16 日 – 22 日', dayRange: '11 月 {d} 日', tray: '待安排', trayD: '拖到日程里，或点击“安排”自动找空档', trayEmpty: '没有待安排的任务', schedule: '安排', overdue: '已逾期',
      proposals: '智能体提议', acceptAll: '全部接受', accept: '接受', dismiss: '忽略', accepted: '已接受', dismissed: '已忽略', undo: '撤销', moved: '已移动到 {t}', placed: '已安排到 {t}', unplaced: '已放回待安排', fixed: '固定日程', conflict: '与其他日程冲突', capacity: '{h} / 7 小时', over: '超出容量',
      empty: '这一天还没有安排', emptyD: '从左侧拖一个任务进来，或让智能体给出提议。', legend: '图例', kEvent: '日程', kFocus: '专注', kTask: '任务', kProp: '提议', announce: '{ti}，{t}', hint: '拖动移动，拖下边缘调整时长；聚焦后用方向键，Shift + 上下调整时长',
      d0: '周一', d1: '周二', d2: '周三', d3: '周四', d4: '周五', d5: '周六', d6: '周日', prev: '上一段', next: '下一段', pBy: '{a} 提议', now: '现在',
      e_standup: '站会 · 产品组', e_interview: '客户访谈 · 星河教育', e_review: '产品评审', e_legal: '法务评审', e_launch: 'Atlas 发布', e_retro: '复盘', e_team: '团队时间', f_atlas: '专注：Atlas 发布清单', f_web: '专注：官网改版文案', f_rehearse: '专注：Atlas 发布演练', t_reply: '回复周报评论', t_budget: '预算复核', t_review: '审阅竞品摘要', t_partner: '回复渠道合作邮件', t_weekly: '写周报', p_notes: '准备访谈纪要', p_code: '代码审阅窗口', p_focus: '保护一段专注时间',
      u_feedback: '整理客户反馈', u_help: '更新帮助中心', u_partner: '回复渠道合作邮件', u_okr: '起草季度目标', u_contract: '复习合同条款'
    },
    en: {
      title: 'Planner', today: 'Today', week: 'Week', day: 'Day', weekend: 'Weekend', range: 'Nov 16 – 22', dayRange: 'Nov {d}', tray: 'To schedule', trayD: 'Drag onto the calendar, or press Schedule to find a slot', trayEmpty: 'Nothing left to schedule', schedule: 'Schedule', overdue: 'Overdue',
      proposals: 'Agent proposals', acceptAll: 'Accept all', accept: 'Accept', dismiss: 'Dismiss', accepted: 'Accepted', dismissed: 'Dismissed', undo: 'Undo', moved: 'Moved to {t}', placed: 'Scheduled for {t}', unplaced: 'Returned to the tray', fixed: 'Fixed event', conflict: 'Conflicts with another item', capacity: '{h} / 7 h', over: 'Over capacity',
      empty: 'Nothing planned for this day', emptyD: 'Drag a task in from the tray, or let an agent propose blocks.', legend: 'Legend', kEvent: 'Event', kFocus: 'Focus', kTask: 'Task', kProp: 'Proposal', announce: '{ti}, {t}', hint: 'Drag to move, drag the bottom edge to resize; when focused use arrow keys, Shift + Up/Down to resize',
      d0: 'Mon', d1: 'Tue', d2: 'Wed', d3: 'Thu', d4: 'Fri', d5: 'Sat', d6: 'Sun', prev: 'Previous', next: 'Next', pBy: 'Proposed by {a}', now: 'Now',
      e_standup: 'Stand-up · Product', e_interview: 'Customer interview · Galaxy Edu', e_review: 'Product review', e_legal: 'Legal review', e_launch: 'Atlas launch', e_retro: 'Retro', e_team: 'Team time', f_atlas: 'Focus: Atlas launch checklist', f_web: 'Focus: website copy', f_rehearse: 'Focus: Atlas launch rehearsal', t_reply: 'Reply to report comments', t_budget: 'Budget review', t_review: 'Review competitor summary', t_partner: 'Reply to partner email', t_weekly: 'Write weekly report', p_notes: 'Prepare interview notes', p_code: 'Code review window', p_focus: 'Protect a focus block',
      u_feedback: 'Organise customer feedback', u_help: 'Update help center', u_partner: 'Reply to channel partner email', u_okr: 'Draft quarterly goals', u_contract: 'Review contract terms'
    }
  });
  var START = 8 * 60, END = 20 * 60, SNAP = 15, CAP = 420, NOWMIN = 13 * 60 + 20;
  var BLOCKS = [
    [1, 0, 570, 30, 'event', 'e_standup'], [2, 0, 600, 90, 'focus', 'f_atlas'], [3, 0, 690, 30, 'task', 't_reply'], [4, 0, 840, 60, 'event', 'e_interview', 'guests'], [5, 0, 930, 45, 'task', 't_budget'], [6, 0, 1020, 30, 'task', 't_review', 'agent'], [7, 0, 975, 45, 'prop', 'p_notes', '阿澜|Alan'],
    [8, 1, 600, 90, 'event', 'e_review', 'guests'], [9, 1, 780, 120, 'focus', 'f_web'], [10, 1, 900, 60, 'prop', 'p_code', '夜巡|Night Watch'],
    [11, 2, 570, 30, 'event', 'e_standup'], [12, 2, 660, 60, 'event', 'e_legal', 'guests'], [13, 2, 690, 30, 'task', 't_partner'], [14, 2, 840, 120, 'focus', 'f_rehearse'],
    [15, 3, 600, 120, 'event', 'e_launch', 'guests'], [16, 3, 900, 60, 'event', 'e_retro'],
    [17, 4, 570, 30, 'event', 'e_standup'], [18, 4, 840, 60, 'task', 't_weekly'], [19, 4, 960, 60, 'event', 'e_team'], [20, 4, 600, 120, 'prop', 'p_focus', '阿澜|Alan']
  ].map(function (b) { return { id: b[0], day: b[1], s: b[2], d: b[3], k: b[4], t: b[5], x: b[6] }; });
  var TRAY = [[101, 'u_feedback', 45, 0], [102, 'u_help', 60, 1], [103, 'u_partner', 30, 1], [104, 'u_okr', 90, 0], [105, 'u_contract', 30, 0]];

  function fmt(m) { var h = Math.floor(m / 60), mm = m % 60; return (h < 10 ? '0' : '') + h + ':' + (mm < 10 ? '0' : '') + mm; }
  SC.css('planner', [
    '.pl{--hh:56px;display:grid;grid-template-columns:232px 0 minmax(0,1fr);height:100%;min-height:0}[data-density="compact"] .pl{--hh:44px}[data-density="comfortable"] .pl{--hh:68px}',
    '.pl-tray{display:flex;flex-direction:column;min-height:0;padding:16px 16px 12px;gap:12px;overflow:auto}.pl-tray h2{margin:0;font-size:var(--dsx-fs-body);line-height:var(--dsx-lh-body);font-weight:var(--dsx-fw-medium);display:flex;gap:8px;align-items:center}.pl-tray p{margin:2px 0 0;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary)}.pl-tray.is-over{background:var(--dsw-alias-interactive-bg-hover-accent)}',
    '.pl-chip{display:flex;align-items:center;gap:8px;min-height:var(--dsx-row-h);padding:6px 8px;margin:0 -8px;border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1);cursor:grab;touch-action:none;user-select:none}.pl-chip:hover{background:var(--dsw-alias-interactive-bg-hover)}.pl-chip:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:-2px}.pl-chip .ti{font-size:var(--dsx-fs-dense);line-height:var(--dsx-lh-dense);flex:1;min-width:0}.pl-chip .du{font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}',
    '.pl-ghost{position:fixed;z-index:300;pointer-events:none;width:200px;opacity:.95;box-shadow:var(--dsw-elevation-panel);background:var(--dsw-alias-bg-layer-3);border-radius:var(--dsw-radius-md);padding:0 8px}',
    '.pl-main{display:flex;flex-direction:column;min-width:0;min-height:0}.pl-bar{display:flex;align-items:center;gap:10px;padding:8px 20px;flex-wrap:wrap;flex:none}.pl-bar .rg{font-size:var(--dsx-fs-title);line-height:var(--dsx-lh-title);font-weight:var(--dsx-fw-semibold);min-width:110px;font-variant-numeric:tabular-nums}.pl-bar .sw{display:flex;align-items:center;gap:6px;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-secondary)}',
    '.pl-scroll{flex:1;min-height:0;overflow:auto;position:relative;scrollbar-width:thin;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.pl-grid{display:grid;grid-template-columns:52px repeat(var(--n),minmax(96px,1fr));min-width:min-content}',
    '.pl-h{position:sticky;top:0;z-index:12;background:var(--dsw-alias-bg-base);border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l2);padding:8px 10px;display:flex;flex-direction:column;gap:4px;min-height:56px}',
    '.pl-h button.dn{all:unset;cursor:pointer;display:flex;align-items:center;gap:6px;border-radius:6px;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-secondary)}.pl-h button.dn:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}.pl-h .dn b{font-size:var(--dsx-fs-title);font-weight:var(--dsx-fw-semibold);color:var(--dsw-alias-label-primary);font-variant-numeric:tabular-nums;min-width:28px;height:28px;display:grid;place-items:center;border-radius:50%}.pl-h.is-today .dn b{background:var(--dsw-alias-brand-accent);color:#fff}',
    '.pl-h .cap{display:flex;gap:6px;align-items:center;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}.pl-h .cap .bar{flex:1;height:2px}.pl-h .cap.over{color:var(--dsw-alias-state-error-primary)}.pl-h .cap.over .bar>i{background:var(--dsw-alias-state-error-primary)}',
    '.pl-corner{position:sticky;top:0;left:0;z-index:13;background:var(--dsw-alias-bg-base);border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l2)}.pl-axis{position:sticky;left:0;z-index:11;background:var(--dsw-alias-bg-base);height:calc(var(--hh)*12)}.pl-axis span{position:absolute;right:8px;transform:translateY(-50%);font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums}',
    '.pl-col{position:relative;height:calc(var(--hh)*12);border-left:var(--dsx-hairline) solid var(--dsw-alias-border-l2);background-image:linear-gradient(var(--dsw-alias-border-l1) var(--dsx-hairline),transparent var(--dsx-hairline));background-size:100% var(--hh)}.pl-col.is-weekend{background-color:var(--dsx-tonal)}.pl-col.is-drop::after{content:"";position:absolute;inset:0;background:var(--dsw-alias-interactive-bg-hover-accent);pointer-events:none}',
    '.pl-b{position:absolute;top:calc(var(--hh)*(var(--s) - 480)/60 + 1px);height:calc(var(--hh)*var(--d)/60 - 2px);left:calc(var(--l)*100%/var(--w) + 2px);width:calc(100%/var(--w) - 4px);box-sizing:border-box;padding:4px 8px;border-radius:var(--dsw-radius-sm);background:color-mix(in srgb,var(--dsw-alias-label-primary) 9%,transparent);color:var(--dsw-alias-label-primary);overflow:hidden;cursor:grab;touch-action:none;user-select:none;font-size:var(--dsx-fs-meta);line-height:var(--dsx-lh-meta);transition:background .1s,top .18s var(--dsx-ease),height .18s var(--dsx-ease),left .18s var(--dsx-ease);outline:none}',
    '.pl-b:hover{background:var(--dsw-alias-bg-multi-select);z-index:4}.pl-b:focus-visible{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-brand-accent);z-index:5}.pl-b.is-drag{transition:none;box-shadow:var(--dsw-elevation-panel);background:var(--dsw-alias-bg-layer-3);z-index:20;cursor:grabbing}',
    '.pl-b .t{font-weight:var(--dsx-fw-medium);display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}.pl-b .t .ic{width:12px;height:12px;margin-right:4px;vertical-align:-2px}.pl-b .m{font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;display:flex;gap:6px;align-items:center;white-space:nowrap}.pl-b .m .ic{width:12px;height:12px}',
    '.pl-b.k-event{cursor:default}.pl-b.k-prop{background:transparent;box-shadow:inset 0 0 0 var(--dsx-hairline) var(--dsw-alias-border-l4)}.pl-b.k-prop:hover{background:var(--dsw-alias-interactive-bg-hover)}.pl-b.has-conflict{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-state-error-primary)}.pl-b.has-conflict:focus-visible{box-shadow:inset 0 0 0 1.5px var(--dsw-alias-brand-accent)}',
    '.pl-b .rs{position:absolute;left:0;right:0;bottom:0;height:8px;cursor:ns-resize}.pl-b.k-event .rs{display:none}.pl-b .pa{display:flex;gap:4px;margin-top:4px}.pl-b .pa .btn{height:22px;padding:0 8px;font-size:var(--dsx-fs-caption);line-height:16px;border-radius:var(--dsw-radius-xs)}',
    '.pl-b .time{position:absolute;right:6px;top:4px;font-size:var(--dsx-fs-caption);background:var(--dsw-alias-tooltip-bg);color:var(--dsw-alias-toast-label);padding:0 5px;border-radius:4px;display:none;font-variant-numeric:tabular-nums}.pl-b.is-drag .time{display:block}',
    '.pl-now{position:absolute;left:0;right:0;height:0;border-top:1.5px solid var(--dsw-alias-brand-accent);z-index:6;pointer-events:none;top:calc(var(--hh)*(var(--s) - 480)/60)}.pl-now::before{content:"";position:absolute;left:-4px;top:-5px;width:8px;height:8px;border-radius:50%;background:var(--dsw-alias-brand-accent)}',
    '.pl-lg{display:flex;gap:14px;align-items:center;font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);margin-left:auto}.pl-lg span{display:inline-flex;gap:5px;align-items:center}.pl-lg .ic{width:12px;height:12px}.pl-note{font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);padding:6px 20px;border-top:var(--dsx-hairline) solid var(--dsw-alias-border-l2);flex:none;display:flex;gap:6px;align-items:center}.pl-note .ic{width:12px;height:12px}.pl-emptyday{position:absolute;inset:0;display:grid;place-items:center;pointer-events:none}.pl-emptyday>div{pointer-events:auto}',
    '.pl.is-narrow{grid-template-columns:minmax(0,1fr);grid-template-rows:auto minmax(0,1fr)}.pl.is-narrow .vr{display:none}.pl.is-narrow .pl-tray{flex-direction:row;overflow:auto;scrollbar-width:none;padding:8px 12px;align-items:center;gap:8px}.pl.is-narrow .pl-tray .hd{display:none}.pl.is-narrow .pl-chip .ti{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}.pl.is-narrow .pl-chip .du{margin-left:auto}.pl.is-narrow .pl-chip>div{min-width:0}.pl.is-narrow .pl-tray .list{flex-direction:row!important;gap:8px}.pl.is-narrow .pl-chip{min-width:232px;flex:none;margin:0;border-bottom:0;border-radius:var(--dsw-radius-md);box-shadow:inset 0 0 0 var(--dsx-hairline) var(--dsw-alias-border-l3)}.pl.is-narrow .pl-lg,.pl.is-narrow .pl-note{display:none}.pl.is-narrow .pl-grid{grid-template-columns:44px repeat(var(--n),minmax(0,1fr))}.pl.is-narrow .pl-bar{padding:8px 12px}.pl.is-narrow .pl-h button.dn{min-height:44px}.pl.is-narrow .pl-bar .btn,.pl.is-narrow .pl-bar .iconbtn{min-height:44px}.pl.is-narrow .iconbtn{width:36px;height:36px}'
  ].join(''));

  SC.register({
    id: 'planner', group: 'daily', icon: 'calendar-clock', title: { zh: '计划（时间块）', en: 'Planner' }, desc: { zh: '日 / 周时间块：拖动移动，拖下边缘调整时长，从待安排拖入；智能体提议可接受或忽略', en: 'Day / week time blocking: drag to move, resize from the bottom edge, drag tasks in; accept or dismiss agent proposals' }, keywords: 'planner calendar time blocking schedule drag',
    render: function (el) {
      var blocks = BLOCKS.map(function (b) { return Object.assign({}, b); }), tray = TRAY.map(function (t) { return { id: t[0], t: t[1], d: t[2], over: t[3] }; });
      var view = 'week', weekend = false, dayIdx = 0, nid = 200, live;
      var narrow = function () { return el.getBoundingClientRect().width < 900; };
      var content, root;
      function days() { return view === 'day' || narrow() ? [dayIdx] : weekend ? [0, 1, 2, 3, 4, 5, 6] : [0, 1, 2, 3, 4]; }
      function lanes(dayBlocks) {
        var sorted = dayBlocks.slice().sort(function (a, b) { return a.s - b.s || b.d - a.d; }), groups = [], cur = null, end = 0;
        sorted.forEach(function (b) { if (!cur || b.s >= end) { cur = []; groups.push(cur); end = 0; } cur.push(b); end = Math.max(end, b.s + b.d); });
        groups.forEach(function (g) { var cols = []; g.forEach(function (b) { var c = 0; while (cols[c] && cols[c] > b.s) c++; cols[c] = b.s + b.d; b._l = c; }); g.forEach(function (b) { b._w = cols.length; }); });
      }
      function conflicts(b) { return blocks.some(function (o) { return o !== b && o.day === b.day && o.k !== 'prop' && b.k !== 'prop' && o.s < b.s + b.d && b.s < o.s + o.d; }); }
      function dayLoad(d) { return blocks.filter(function (b) { return b.day === d && b.k !== 'prop'; }).reduce(function (a, b) { return a + b.d; }, 0); }
      function blockHTML(b) {
        var by = b.x && b.x.indexOf('|') > 0 ? b.x.split('|')[SC.state.lang === 'zh' ? 0 : 1] : '';
        var cf = conflicts(b);
        return '<div class="pl-b k-' + b.k + (cf ? ' has-conflict' : '') + '" tabindex="0" role="button" data-id="' + b.id + '" style="--s:' + b.s + ';--d:' + b.d + ';--l:' + (b._l || 0) + ';--w:' + (b._w || 1) + '" aria-label="' + esc(S('announce', { ti: S(b.t), t: fmt(b.s) + '–' + fmt(b.s + b.d) }) + (cf ? '. ' + S('conflict') : '') + (b.k === 'event' ? '. ' + S('fixed') : '')) + '">' +
          '<div class="time">' + fmt(b.s) + '–' + fmt(b.s + b.d) + '</div><div class="t">' + I({ event: 'lock', focus: 'target', task: 'circle', prop: 'sparkles' }[b.k], 12) + ' ' + esc(S(b.t)) + '</div>' + (b.d >= 45 ? '<div class="m">' + fmt(b.s) + '–' + fmt(b.s + b.d) + (b.x === 'guests' ? I('users', 12) : '') + (b.x === 'agent' ? I('bot', 12) : '') + (cf ? ' ' + I('alert-triangle', 12) : '') + '</div>' : '') +
          (b.k === 'prop' ? (b.d >= 45 ? '<div class="m" style="margin-top:2px">' + I('sparkles', 11) + esc(S('pBy', { a: by })) + '</div>' : '') + '<div class="pa"><button class="btn btn--primary" type="button" data-acc="' + b.id + '">' + esc(S('accept')) + '</button><button class="btn btn--ghost" type="button" data-dis="' + b.id + '">' + esc(S('dismiss')) + '</button></div>' : '') + '<i class="rs" data-rs></i></div>';
      }
      function gridHTML() {
        var ds = days(), names = ['d0', 'd1', 'd2', 'd3', 'd4', 'd5', 'd6'];
        var h = '<div class="pl-grid" id="pl-grid" style="--n:' + ds.length + '"><div class="pl-corner"></div>';
        ds.forEach(function (d) {
          var load = dayLoad(d), pct = Math.min(100, Math.round(load / CAP * 100)), over = load > CAP;
          h += '<div class="pl-h' + (d === 0 ? ' is-today' : '') + '"><button class="dn" type="button" data-day="' + d + '"><span>' + esc(S(names[d])) + '</span><b>' + (16 + d) + '</b></button><div class="cap' + (over ? ' over' : '') + '" title="' + esc(over ? S('over') : '') + '"><span>' + esc(S('capacity', { h: (load / 60).toFixed(1).replace('.0', '') })) + '</span><div class="bar"><i style="width:' + pct + '%"></i></div></div></div>';
        });
        h += '<div class="pl-axis">';
        for (var m = START + 60; m < END; m += 60) h += '<span style="top:calc(var(--hh)*' + ((m - START) / 60) + ')">' + fmt(m) + '</span>';
        h += '</div>';
        ds.forEach(function (d) {
          var db = blocks.filter(function (b) { return b.day === d; }); lanes(db);
          h += '<div class="pl-col' + (d === 0 ? ' is-today' : '') + (d > 4 ? ' is-weekend' : '') + '" data-day="' + d + '">' + db.map(blockHTML).join('') + (d === 0 ? '<div class="pl-now" style="--s:' + NOWMIN + '" aria-label="' + esc(S('now')) + '"></div>' : '') +
            (!db.length ? '<div class="pl-emptyday"><div class="empty">' + I('calendar', 20, 'ic--lg') + '<div class="t-title">' + esc(S('empty')) + '</div><div>' + esc(S('emptyD')) + '</div></div></div>' : '') + '</div>';
        });
        return h + '</div>';
      }
      function trayHTML() {
        return '<div class="hd"><h2>' + I('list-checks') + esc(S('tray')) + ' <span class="tag num">' + tray.length + '</span></h2><p>' + esc(S('trayD')) + '</p></div><div class="list stack">' + (tray.length ? tray.map(function (t) {
          return '<div class="pl-chip" data-tray="' + t.id + '" tabindex="0" role="button" aria-label="' + esc(S(t.t)) + '">' + '<span class="dot' + (t.over ? ' dot--bad' : '') + '"></span>' + '<div><div class="ti">' + esc(S(t.t)) + '</div>' + (t.over ? '<div class="c-bad" style="font-size:var(--dsx-fs-caption)">' + esc(S('overdue')) + '</div>' : '') + '</div><span class="du">' + t.d + 'm</span></div>';
        }).join('') : '<div class="empty" style="padding:20px 8px">' + I('check-circle', 20, 'ic--lg') + '<div>' + esc(S('trayEmpty')) + '</div></div>') + '</div>';
      }
      function barHTML() {
        var nProp = blocks.filter(function (b) { return b.k === 'prop'; }).length, ds = days();
        var label = view === 'day' || narrow() ? S('dayRange', { d: 16 + dayIdx }) : S('range');
        return '<div class="hstack gap-1"><button class="iconbtn" type="button" data-step="-1" aria-label="' + esc(S('prev')) + '">' + I('chevron-left') + '</button><button class="iconbtn" type="button" data-step="1" aria-label="' + esc(S('next')) + '">' + I('chevron-right') + '</button></div><span class="rg">' + esc(label) + '</span><button class="btn btn--outline btn--sm" type="button" data-today>' + esc(S('today')) + '</button>' +
          '<div class="seg" id="pl-view">' + [['week', 'week'], ['day', 'day']].map(function (v) { return '<button type="button" data-view="' + v[0] + '" aria-pressed="' + (narrow() ? v[0] === 'day' : view === v[0]) + '">' + esc(S(v[1])) + '</button>'; }).join('') + '</div>' +
          (view === 'week' && !narrow() ? '<label class="sw"><button class="switch" type="button" role="switch" data-weekend aria-checked="' + weekend + '" aria-label="' + esc(S('weekend')) + '"></button>' + esc(S('weekend')) + '</label>' : '') +
          (nProp ? '<button class="btn btn--outline btn--sm" type="button" data-acceptall>' + I('sparkles', 14) + esc(S('proposals')) + ' · ' + nProp + '<span> · ' + esc(S('acceptAll')) + '</span></button>' : '') +
          '<div class="pl-lg" aria-label="' + esc(S('legend')) + '">' + [['kEvent', 'lock'], ['kFocus', 'target'], ['kTask', 'circle'], ['kProp', 'sparkles']].map(function (k) { return '<span>' + I(k[1], 12) + esc(S(k[0])) + '</span>'; }).join('') + '</div>';
      }
      function render() {
        var keep = $('.pl-scroll', content), top = keep ? keep.scrollTop : 0, left = keep ? keep.scrollLeft : 0;
        content.innerHTML = '<div class="pl' + (narrow() ? ' is-narrow' : '') + '" id="pl"><aside class="pl-tray" id="pl-tray">' + trayHTML() + '</aside><span class="vr"></span><section class="pl-main"><div class="pl-bar">' + barHTML() + '</div><div class="pl-scroll" id="pl-scroll">' + gridHTML() + '</div><div class="pl-note">' + I('info', 12) + ' ' + esc(S('hint')) + '</div></section><div style="position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0)" aria-live="polite" id="pl-live"></div></div>';
        var sc = $('.pl-scroll', content); sc.scrollTop = keep ? top : Math.max(0, parseFloat(getComputedStyle($('.pl', content)).getPropertyValue('--hh')) * 1); sc.scrollLeft = left; live = $('#pl-live', content);
        if (!keep) sc.scrollTop = 0;
      }
      function say(t) { if (live) live.textContent = t; }
      function ppm() { var h = parseFloat(getComputedStyle($('.pl', content)).getPropertyValue('--hh')) || 56; return h / 60; }
      function snap(v) { return Math.round(v / SNAP) * SNAP; }
      function colAt(x) { var cols = $$('.pl-col', content); for (var i = 0; i < cols.length; i++) { var r = cols[i].getBoundingClientRect(); if (x >= r.left && x < r.right) return cols[i]; } return null; }

      /* ------ pointer drag: move / resize blocks ------ */
      function onDown(e) {
        var accept = e.target.closest('[data-acc],[data-dis]'); if (accept) return;
        var bEl = e.target.closest('.pl-b'); if (!bEl || e.button > 0) return;
        var b = blocks.filter(function (x) { return x.id === +bEl.dataset.id; })[0]; if (!b || b.k === 'event') return;
        var resize = !!e.target.closest('[data-rs]'), pp = ppm(), startY = e.clientY, st = { s: b.s, d: b.d, day: b.day }, moved = false;
        var col0 = bEl.parentNode, colRect = col0.getBoundingClientRect(), offsetY = e.clientY - bEl.getBoundingClientRect().top;
        function mv(ev) {
          if (!moved && Math.abs(ev.clientY - startY) < 3 && !resize) { var dx = 0; }
          moved = true; bEl.classList.add('is-drag');
          if (resize) { b.d = Math.max(SNAP, Math.min(END - b.s, snap(st.d + (ev.clientY - startY) / pp))); }
          else {
            var cols = $$('.pl-col', content), c = colAt(ev.clientX); if (c) { b.day = +c.dataset.day; if (c !== bEl.parentNode) { c.appendChild(bEl); bEl.style.setProperty('--l', 0); bEl.style.setProperty('--w', 1); } colRect = c.getBoundingClientRect(); cols.forEach(function (x) { x.classList.toggle('is-drop', x === c); }); }
            b.s = Math.max(START, Math.min(END - b.d, snap(START + (ev.clientY - offsetY - colRect.top) / pp)));
          }
          bEl.style.setProperty('--s', b.s); bEl.style.setProperty('--d', b.d); $('.time', bEl).textContent = fmt(b.s) + '–' + fmt(b.s + b.d);
        }
        function up() {
          window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up);
          $$('.pl-col', content).forEach(function (x) { x.classList.remove('is-drop'); });
          if (moved && (b.s !== st.s || b.d !== st.d || b.day !== st.day)) { say(S('moved', { t: fmt(b.s) })); render(); var nm = $('[data-id="' + b.id + '"]', content); if (nm) nm.focus({ preventScroll: true }); SC.toast({ title: S('moved', { t: SC.L(['周一', '周二', '周三', '周四', '周五', '周六', '周日'][b.day], ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'][b.day]) + ' ' + fmt(b.s) }), desc: S(b.t), tone: 'accent', action: { label: S('undo'), onClick: function () { b.s = st.s; b.d = st.d; b.day = st.day; render(); } } }); }
          else bEl.classList.remove('is-drag');
        }
        window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
      }
      /* ------ drag from tray ------ */
      function onTrayDown(e) {
        var c = e.target.closest('.pl-chip'); if (!c || e.button > 0) return; var t = tray.filter(function (x) { return x.id === +c.dataset.tray; })[0]; if (!t) return;
        var sx = e.clientX, sy = e.clientY, ghost = null;
        function mv(ev) {
          if (!ghost && Math.hypot(ev.clientX - sx, ev.clientY - sy) > 5) { ghost = c.cloneNode(true); ghost.classList.add('pl-ghost'); document.body.appendChild(ghost); c.style.opacity = .4; }
          if (ghost) { ghost.style.left = ev.clientX - 100 + 'px'; ghost.style.top = ev.clientY - 20 + 'px'; var col = colAt(ev.clientX), g = $('.pl-scroll', content).getBoundingClientRect(); $$('.pl-col', content).forEach(function (x) { x.classList.toggle('is-drop', x === col && ev.clientY > g.top); }); }
        }
        function up(ev) {
          window.removeEventListener('pointermove', mv); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', up); c.style.opacity = '';
          if (ghost) {
            ghost.remove(); var col = colAt(ev.clientX), g = $('.pl-scroll', content).getBoundingClientRect();
            $$('.pl-col', content).forEach(function (x) { x.classList.remove('is-drop'); });
            if (col && ev.clientY > g.top && ev.clientY < g.bottom) { var cr = col.getBoundingClientRect(); place(t, +col.dataset.day, Math.max(START, Math.min(END - t.d, snap(START + (ev.clientY - 14 - cr.top) / ppm())))); }
          } else { var auto = findSlot(t.d); place(t, auto.day, auto.s); }
        }
        window.addEventListener('pointermove', mv); window.addEventListener('pointerup', up); window.addEventListener('pointercancel', up);
      }
      function findSlot(d) { var ds = days(); for (var i = 0; i < ds.length; i++) { for (var s = Math.max(START, ds[i] === 0 ? NOWMIN + 10 : START); s + d <= END; s += SNAP) { var ok = !blocks.some(function (b) { return b.day === ds[i] && b.k !== 'prop' && b.s < s + d && s < b.s + b.d; }); if (ok) return { day: ds[i], s: s }; } } return { day: ds[0], s: START }; }
      function place(t, day, s) {
        tray = tray.filter(function (x) { return x !== t; }); var nb = { id: nid++, day: day, s: s, d: t.d, k: 'task', t: t.t }; blocks.push(nb); render(); say(S('placed', { t: fmt(s) }));
        var el2 = $('[data-id="' + nb.id + '"]', content); if (el2) { el2.focus({ preventScroll: true }); el2.scrollIntoView({ block: 'nearest' }); }
        SC.toast({ title: S('placed', { t: fmt(s) }), desc: S(t.t), tone: 'success', action: { label: S('undo'), onClick: function () { blocks = blocks.filter(function (b) { return b !== nb; }); tray.push(t); render(); } } });
      }
      function unplace(b) { blocks = blocks.filter(function (x) { return x !== b; }); tray.push({ id: b.id, t: b.t, d: b.d, over: 0 }); render(); say(S('unplaced')); SC.toast({ title: S('unplaced'), desc: S(b.t), tone: 'info' }); }

      content = SC.mountShell(el, { active: 'planner', title: S('title'), actions: '<button class="btn btn--primary btn--sm" type="button" data-newblock>' + I('plus', 14) + esc(SC.t('shell.new')) + '</button>' });
      render();
      var rzo = new ResizeObserver(function () { var n = narrow(); if (n !== rzo._n) { rzo._n = n; render(); } }); rzo._n = narrow(); rzo.observe(el);
      el.addEventListener('pointerdown', function (e) { if (e.target.closest('.pl-tray')) onTrayDown(e); else onDown(e); });
      el.addEventListener('click', function (e) {
        var t = e.target.closest('button'); if (!t) return;
        if (t.dataset.acc) { var b = blocks.filter(function (x) { return x.id === +t.dataset.acc; })[0]; b.k = b.t === 'p_focus' ? 'focus' : 'task'; b.x = ''; render(); SC.toast({ title: S('accepted'), desc: S(b.t), tone: 'success', action: { label: S('undo'), onClick: function () { b.k = 'prop'; render(); } } }); return; }
        if (t.dataset.dis) { var d = blocks.filter(function (x) { return x.id === +t.dataset.dis; })[0]; blocks = blocks.filter(function (x) { return x !== d; }); render(); SC.toast({ title: S('dismissed'), desc: S(d.t), tone: 'info', action: { label: S('undo'), onClick: function () { blocks.push(d); render(); } } }); return; }
        if (t.hasAttribute('data-acceptall')) { var ps = blocks.filter(function (x) { return x.k === 'prop'; }); ps.forEach(function (b) { b.k = b.t === 'p_focus' ? 'focus' : 'task'; b.x = ''; }); render(); SC.toast({ title: S('accepted') + ' · ' + ps.length, tone: 'success', action: { label: S('undo'), onClick: function () { ps.forEach(function (b) { b.k = 'prop'; }); render(); } } }); return; }
        if (t.hasAttribute('data-weekend')) { weekend = !weekend; render(); return; }
        if (t.dataset.view) { view = t.dataset.view; render(); return; }
        if (t.dataset.day != null && t.classList.contains('dn')) { dayIdx = +t.dataset.day; view = 'day'; render(); return; }
        if (t.dataset.step) { if (view === 'day' || narrow()) dayIdx = Math.max(0, Math.min(6, dayIdx + +t.dataset.step)); else SC.toast({ title: SC.L('演示仅包含本周数据', 'The demo only has this week'), tone: 'info' }); render(); return; }
        if (t.hasAttribute('data-today')) { dayIdx = 0; render(); return; }
        if (t.hasAttribute('data-newblock')) SC.toast({ title: SC.L('在日程上拖动即可新建时间块（演示）', 'Drag on the calendar to create a block (demo)'), tone: 'info' });
      });
      /* weekend switch is handled in the click listener */
      el.addEventListener('keydown', function (e) {
        var bEl = e.target.closest && e.target.closest('.pl-b'), chip = e.target.closest && e.target.closest('.pl-chip');
        if (chip && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); var t = tray.filter(function (x) { return x.id === +chip.dataset.tray; })[0]; var sl = findSlot(t.d); place(t, sl.day, sl.s); return; }
        if (!bEl) return; var b = blocks.filter(function (x) { return x.id === +bEl.dataset.id; })[0]; if (!b) return;
        var k = e.key, ch = false;
        if (k === 'Enter' && b.k === 'prop') { $('[data-acc]', bEl).click(); return; }
        if (b.k === 'event') return;
        if (k === 'ArrowUp') { if (e.shiftKey) b.d = Math.max(SNAP, b.d - SNAP); else b.s = Math.max(START, b.s - SNAP); ch = true; } else if (k === 'ArrowDown') { if (e.shiftKey) b.d = Math.min(END - b.s, b.d + SNAP); else b.s = Math.min(END - b.d, b.s + SNAP); ch = true; }
        else if (k === 'ArrowLeft' || k === 'ArrowRight') { var ds = days(), i = ds.indexOf(b.day), n = ds[Math.max(0, Math.min(ds.length - 1, i + (k === 'ArrowRight' ? 1 : -1)))]; if (n !== b.day) { b.day = n; ch = true; } }
        else if (k === 'Delete' || k === 'Backspace') { e.preventDefault(); unplace(b); return; }
        if (ch) { e.preventDefault(); render(); var nb = $('[data-id="' + b.id + '"]', content); if (nb) nb.focus({ preventScroll: true }); say(S('announce', { ti: S(b.t), t: fmt(b.s) + '–' + fmt(b.s + b.d) })); }
      });
      return function () { rzo.disconnect(); $$('.pl-ghost').forEach(function (g) { g.remove(); }); };
    }
  });
})();
