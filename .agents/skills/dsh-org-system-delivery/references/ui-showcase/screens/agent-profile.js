/* Agent profile (resident agent): charter, heartbeat timeline, autonomy dial with change-request flow, daily budget with forecast,
   memory facts with their sources, recent duties ledger, probation badge. Registered as #/agents so the product sidebar link resolves.
   Keyboard: arrows move across heartbeat ticks and autonomy levels; Enter/Space activates; Esc cancels inline edits. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('agp', {
    zh: {
      title: '智能体', crumb: '智能体', demo: '演示状态', sNormal: '正常', sLoad: '加载中', sEmpty: '新成员', sErr: '心跳异常',
      name: '小析', role: '研究助理 · 月织科技', since: '11 月 6 日入职', msg: '发消息', pause: '暂停', resume: '恢复', paused: '已暂停', running: '运行中', onduty: '值守中', more: '更多',
      prob: '试用期', probDay: '第 {d} / {n} 天', probGo: '查看试用评估', probNew: '试用期未开始', probNewD: '入职后第一次心跳起开始计算 14 天。',
      charter: '章程', charterV: 'v3 · 林知夏 11 月 2 日更新', edit: '编辑', save: '保存', cancel: '取消', mission: '使命', duties: '职责', never: '禁区', tools: '可用工具',
      mTxt: '为产品与运营团队持续收集、整理并核对市场与竞品信息，让每一条结论都带来源与日期。', d1: '每日 08:00 巡检竞品与行业动态', d2: '按请求生成竞品对比与调研摘要', d3: '维护共享资料库，并标注过期内容', n1: '不对外发送任何邮件或消息', n2: '不修改定价页、合同与代码', n3: '不引用没有来源的数据',
      saved: '章程已保存为 v4', hbT: '心跳', hbSub: '最近 12 小时，每格 15 分钟', hbLast: '最近心跳', hbAgo: '12 秒前', hbNext: '下一次', hbNextV: '约 18 秒后', hbUp: '24 小时可用率', hbOk: '正常', hbWork: '工作中', hbSlow: '延迟', hbMiss: '丢失', hbIdle: '空闲', hbStale: '心跳超时 {m} 分钟，已切换为“无响应”', hbStaleD: '最后一次成功心跳在 13:14。排队中的任务不会被执行。', restart: '重启心跳', restarted: '心跳已恢复，3 个排队任务继续执行', unresp: '无响应',
      hbN1: '正常响应 · 平均延迟 0.8 秒', hbN2: '正在执行任务：整理竞品资料', hbN3: '延迟较高：模型接口 2.4 秒', hbN4: '心跳丢失：连续 3 次未响应，已自动重试', hbN5: '空闲，没有排队任务', tickAt: '{t}',
      auto: '自主度', autoSub: '决定它在没有你的情况下能做什么', cur: '当前', req: '申请中', l0: '观察', l0d: '只读，不产生外部影响', l1: '提议', l1d: '起草并提交，由你决定', l2: '批准后执行', l2d: '执行前逐项请求批准', l3: '范围内自主', l3d: '限额内自行执行，事后审计',
      c0: '它只会阅读和总结，不会创建或修改任何内容。', c1: '它会起草内容并提交给你，所有会产生外部影响的动作都需要你来执行。', c2: '它会在范围内准备好动作，执行前请求你批准，批准后自动完成。', c3: '它会在预算和范围内直接执行，所有动作进入审计账本，并可撤销。',
      capProb: '试用期内自主度上限为 L2，L3 需通过试用评估后才能申请。', lowered: '自主度已降为 {l}，立即生效', lowUndo: '撤销', reqT: '申请提高自主度', reqTo: '从 {a} 提高到 {b}', reqWhy: '申请理由', reqWhyPh: '说明为什么需要更高的自主度，例如最近 9 天的表现', reqTtl: '有效期', ttl7: '7 天后自动回落', ttl30: '30 天后自动回落', ttlInf: '长期有效', reqSubmit: '提交申请', reqErr: '请填写理由，审批人需要依据来判断。', reqPending: '申请已提交，等待 林知夏 与 安全负责人 批准', reqPendD: '批准前仍按 {a} 运行。系统不会自动提高自主度。', reqWithdraw: '撤回申请', reqSim: '（演示）模拟批准', reqDone: '自主度已提高到 {l}，7 天后自动回落', reqSent: '申请已发送给审批人', reqWithdrawn: '申请已撤回', changeReq: '变更需经审批', pendingNote: '待审批',
      bud: '今日预算', budSub: '随时可调整，达到上限时按所选策略处理', spent: '已用', limit: '每日上限', fc: '预计全天', hit: '按当前速度预计 {t} 触达上限', fine: '按当前速度不会触达上限', burn: '近 12 小时消耗', policy: '达到 100% 时', pPause: '暂停并通知我', pAsk: '请求我延长', lim: '调整上限', inc: '增加 ¥10', dec: '减少 ¥10', limSet: '每日上限已设为 ¥{n}',
      mem: '记忆', memSub: '{n} 条事实，每一条都能追溯来源', memPh: '搜索记忆', add: '添加事实', addPh: '写下一条它应该记住的事实', fgot: '已遗忘', fUndo: '撤销', fAdded: '已添加到记忆', fEmpty: '没有匹配的记忆', fEmptyD: '换个关键词，或直接添加一条。', forget: '遗忘', stale: '超过 30 天未确认', confirmed: '确认于 {d}', provChat: '对话', provDoc: '文档', provCrm: '业务数据', provMe: '手动添加', confirm: '再次确认', fconfirmed: '已确认',
      f1: '林知夏偏好简洁的周报，结论放在第一段。', f1s: '对话 · 周报讨论', f1d: '11 月 12 日', f2: '月织科技当前的主要竞品是 Lumen 与 Orbit。', f2s: '竞品摘要 v2 · 第 3 页', f2d: '11 月 14 日', f3: '客户星河教育的续约窗口在 12 月 3 日。', f3s: 'CRM · 星河教育', f3d: '11 月 9 日', f4: '引用数据时必须标注来源与日期。', f4s: '林知夏 · 章程', f4d: '11 月 6 日', f5: '周远不在周五下午接收评审请求。', f5s: '对话 · #产品', f5d: '10 月 8 日',
      led: '近期职责', ledSub: '今天的动作账本，可展开查看依据', fAll: '全部', fFail: '失败', fWait: '待你处理', sDone: '完成', sRun: '进行中', sWait: '待批准', sFail: '失败', why: '依据', io: '输入与输出', retry: '重试', retried: '已重试，抓取成功', undoable: '可撤销', irrev: '不可撤销', ledEmpty: '还没有记录', ledEmptyD: '它完成的每一项职责都会出现在这里，包含成本与依据。', noMatch: '没有符合筛选的记录',
      du1: '整理 12 份竞品资料', du1w: '来自每日 08:00 巡检规则', du1io: '输入：12 份 PDF；输出：进行中，已完成 7 份',
      du2: '生成竞品对比表 v2', du2w: '来自 阿澜 在 #产品 的请求', du2io: '输入：Lumen v3 定价页；输出：对比表（4 家），每条带来源',
      du3: '汇总本周周报草稿', du3w: '来自周一固定任务', du3io: '输出：草稿 1 篇，等待你批准后发布到共享空间',
      du4: '抓取 Lumen 定价页', du4w: '来自“对比表 v2”子任务', du4io: '失败：站点返回 503，已重试 2 次；未写入任何内容',
      du5: '每日资料巡检', du5w: '来自每日 08:00 规则', du5io: '输出：新增 3 条动态，已入库',
      errBanner: '无法加载智能体档案', errBannerD: '连接被中断，已显示的内容可能不是最新。', ld: '加载中',
      emptyMem: '还没有记忆', emptyMemD: '它会在对话与文档里学习，也可以由你直接添加。每条记忆都带来源，随时可以遗忘。', hbEmpty: '尚无心跳记录', hbEmptyD: '首次启动后，这里会显示最近 12 小时的心跳。'
    },
    en: {
      title: 'Agents', crumb: 'Agents', demo: 'Demo state', sNormal: 'Normal', sLoad: 'Loading', sEmpty: 'New hire', sErr: 'Heartbeat issue',
      name: 'Xiaoxi', role: 'Research assistant · Moonloom Labs', since: 'Joined Nov 6', msg: 'Message', pause: 'Pause', resume: 'Resume', paused: 'Paused', running: 'Running', onduty: 'On duty', more: 'More',
      prob: 'Probation', probDay: 'Day {d} of {n}', probGo: 'View probation review', probNew: 'Probation not started', probNewD: 'The 14 days start from the first heartbeat after joining.',
      charter: 'Charter', charterV: 'v3 · updated by Lin Zhixia on Nov 2', edit: 'Edit', save: 'Save', cancel: 'Cancel', mission: 'Mission', duties: 'Duties', never: 'Never', tools: 'Tools',
      mTxt: 'Keep gathering, organising and verifying market and competitor information for product and ops, so every conclusion carries a source and a date.', d1: 'Scan competitors and industry news daily at 08:00', d2: 'Produce comparisons and research summaries on request', d3: 'Maintain the shared library and flag stale content', n1: 'Never send external email or messages', n2: 'Never edit pricing pages, contracts or code', n3: 'Never cite data without a source',
      saved: 'Charter saved as v4', hbT: 'Heartbeat', hbSub: 'Last 12 hours, 15 minutes per cell', hbLast: 'Last beat', hbAgo: '12 s ago', hbNext: 'Next', hbNextV: 'in about 18 s', hbUp: '24 h uptime', hbOk: 'OK', hbWork: 'Working', hbSlow: 'Slow', hbMiss: 'Missed', hbIdle: 'Idle', hbStale: 'Heartbeat overdue by {m} min, switched to “unresponsive”', hbStaleD: 'The last successful beat was at 13:14. Queued tasks will not run.', restart: 'Restart heartbeat', restarted: 'Heartbeat is back, 3 queued tasks resumed', unresp: 'Unresponsive',
      hbN1: 'Responding normally · average latency 0.8 s', hbN2: 'Running a task: organising competitor documents', hbN3: 'Slow: model endpoint took 2.4 s', hbN4: 'Missed: 3 consecutive beats without a response, retried automatically', hbN5: 'Idle, nothing queued', tickAt: '{t}',
      auto: 'Autonomy', autoSub: 'What it may do when you are not looking', cur: 'Current', req: 'Requested', l0: 'Observe', l0d: 'Read-only, no external effect', l1: 'Propose', l1d: 'Drafts and submits, you decide', l2: 'Act after approval', l2d: 'Asks before each action', l3: 'Autonomous in scope', l3d: 'Acts within limits, audited after',
      c0: 'It only reads and summarises. It never creates or changes anything.', c1: 'It drafts and submits to you. Every action with an external effect is carried out by you.', c2: 'It prepares actions inside its scope, asks you to approve, and completes them once approved.', c3: 'It acts directly within budget and scope. Every action enters the audit ledger and can be undone.',
      capProb: 'During probation the autonomy ceiling is L2. L3 can be requested after the probation review.', lowered: 'Autonomy lowered to {l}, effective immediately', lowUndo: 'Undo', reqT: 'Request higher autonomy', reqTo: 'From {a} to {b}', reqWhy: 'Reason', reqWhyPh: 'Explain why it needs more autonomy, for example its last 9 days', reqTtl: 'Duration', ttl7: 'Falls back after 7 days', ttl30: 'Falls back after 30 days', ttlInf: 'Until changed', reqSubmit: 'Submit request', reqErr: 'Add a reason; approvers need evidence to decide.', reqPending: 'Request sent, waiting for Lin Zhixia and the security owner', reqPendD: 'It keeps running at {a} until approved. The system never raises autonomy by itself.', reqWithdraw: 'Withdraw request', reqSim: '(Demo) Simulate approval', reqDone: 'Autonomy raised to {l}, falls back after 7 days', reqSent: 'Request sent to approvers', reqWithdrawn: 'Request withdrawn', changeReq: 'Raising needs approval', pendingNote: 'Pending',
      bud: 'Today’s budget', budSub: 'Adjust any time; the policy applies at the limit', spent: 'Spent', limit: 'Daily limit', fc: 'Forecast for the day', hit: 'At the current pace it hits the limit at {t}', fine: 'At the current pace it stays under the limit', burn: 'Last 12 hours', policy: 'At 100%', pPause: 'Pause and notify me', pAsk: 'Ask me to extend', lim: 'Adjust limit', inc: 'Add ¥10', dec: 'Remove ¥10', limSet: 'Daily limit set to ¥{n}',
      mem: 'Memory', memSub: '{n} facts, each traceable to a source', memPh: 'Search memory', add: 'Add fact', addPh: 'Write a fact it should remember', fgot: 'Forgotten', fUndo: 'Undo', fAdded: 'Added to memory', fEmpty: 'No matching memory', fEmptyD: 'Try another keyword, or add one directly.', forget: 'Forget', stale: 'Not confirmed for over 30 days', confirmed: 'Confirmed {d}', provChat: 'Chat', provDoc: 'Document', provCrm: 'Business data', provMe: 'Added by hand', confirm: 'Confirm again', fconfirmed: 'Confirmed',
      f1: 'Lin Zhixia prefers short weekly reports with the conclusion in the first paragraph.', f1s: 'Chat · weekly report', f1d: 'Nov 12', f2: 'Moonloom Labs’s main competitors right now are Lumen and Orbit.', f2s: 'Competitor summary v2 · p.3', f2d: 'Nov 14', f3: 'Customer Galaxy Edu’s renewal window is December 3.', f3s: 'CRM · Galaxy Edu', f3d: 'Nov 9', f4: 'Always cite the source and date when quoting data.', f4s: 'Lin Zhixia · charter', f4d: 'Nov 6', f5: 'Zhou Yuan does not take review requests on Friday afternoons.', f5s: 'Chat · #product', f5d: 'Oct 8',
      led: 'Recent duties', ledSub: 'Today’s action ledger; expand a row for the basis', fAll: 'All', fFail: 'Failed', fWait: 'Needs you', sDone: 'Done', sRun: 'Running', sWait: 'Needs approval', sFail: 'Failed', why: 'Basis', io: 'Input and output', retry: 'Retry', retried: 'Retried, fetch succeeded', undoable: 'Undoable', irrev: 'Not undoable', ledEmpty: 'No records yet', ledEmptyD: 'Every duty it completes appears here with cost and basis.', noMatch: 'No records match this filter',
      du1: 'Organise 12 competitor documents', du1w: 'From the daily 08:00 scan rule', du1io: 'Input: 12 PDFs; output: in progress, 7 done',
      du2: 'Generate competitor comparison v2', du2w: 'Requested by Alan in #product', du2io: 'Input: Lumen v3 pricing page; output: comparison of 4 vendors, each row cited',
      du3: 'Compile this week’s report draft', du3w: 'From the standing Monday task', du3io: 'Output: 1 draft, waiting for your approval to publish to the shared space',
      du4: 'Fetch the Lumen pricing page', du4w: 'Subtask of “comparison v2”', du4io: 'Failed: the site returned 503 after 2 retries; nothing was written',
      du5: 'Daily library scan', du5w: 'From the daily 08:00 rule', du5io: 'Output: 3 new items stored',
      errBanner: 'Could not load the agent profile', errBannerD: 'The connection was interrupted; what you see may be out of date.', ld: 'Loading',
      emptyMem: 'No memory yet', emptyMemD: 'It learns from chats and documents, and you can add facts directly. Each one keeps its source and can be forgotten.', hbEmpty: 'No heartbeat yet', hbEmptyD: 'After the first start, the last 12 hours of heartbeats appear here.'
    }
  });
  SC.css('agent', [
    '.agp{container:agpw/inline-size;max-width:var(--dsx-page-max);margin:0 auto;padding:20px 32px 64px}',
    '.agp-facts .fact__v{white-space:nowrap}@container agpw (max-width:700px){.agp-facts{grid-template-columns:repeat(2,minmax(0,1fr))}.agp-facts .fact{padding:0 16px}.agp-facts .fact:nth-child(odd){padding-left:0;border-left:0}}',
    '.agp-demo{display:flex;align-items:center;gap:8px;overflow:auto;scrollbar-width:none;padding-bottom:20px}.agp-demo>span{font-size:12px;color:var(--dsw-alias-label-tertiary);white-space:nowrap}.agp-demo .seg>button{white-space:nowrap}',
    '.agp-id{display:flex;gap:16px;align-items:center;flex-wrap:wrap}.agp-id .av{--s:64px;font-size:26px}.agp-id__t{flex:1 1 240px;min-width:0}.agp-id__n{display:flex;align-items:center;gap:8px;flex-wrap:wrap}.agp-id__n h1{font-size:var(--dsx-fs-page);line-height:var(--dsx-lh-page);font-weight:600}.agp-id__s{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-top:6px}.agp-id__a{display:flex;gap:8px;align-items:center}',
    '.agp-facts{padding:20px 0 4px}.agp-facts .fact{min-width:0}.agp-facts a,.agp-link{align-self:flex-start;text-align:left;color:var(--dsw-alias-link);background:none;border:0;padding:0;font-size:12px;cursor:pointer}.agp-link:hover{text-decoration:underline}@media (max-width:640px){.agp-link{padding:11px 0;margin:-11px 0}}',
    '.agp .sec-head{align-items:center}.agp .sec-head .t-meta{flex:1;min-width:0}.agp-p{max-width:68ch;color:var(--dsw-alias-label-secondary)}',
    '.agp-h{display:flex;align-items:baseline;gap:8px;margin:16px 0 4px;font-size:12px;font-weight:500;color:var(--dsw-alias-label-tertiary)}.agp-h:first-child{margin-top:0}',
    '.agp .row__title{white-space:normal}.agp .row .ic.ok{color:var(--dsw-alias-state-success-primary)}.agp .row .ic.no{color:var(--dsw-alias-state-error-primary)}',
    '.agp-tools{display:flex;gap:6px;flex-wrap:wrap;padding-top:4px}',
    '.agp-dots{display:flex;align-items:center;justify-content:space-between;height:24px}.agp-dot{all:unset;box-sizing:border-box;flex:1 1 0;min-width:0;height:24px;display:grid;place-items:center;cursor:pointer;border-radius:4px}.agp-dot::before{content:"";width:6px;height:6px;border-radius:50%;corner-shape:round;background:var(--_c)}.agp-dot[aria-pressed="true"]::before{width:8px;height:8px;box-shadow:0 0 0 2px var(--dsw-alias-bg-base),0 0 0 3px var(--_c)}.agp-dot:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:-1px}',
    '.agp-dot[data-s="o"],.agp-k[data-s="o"]{--_c:var(--dsw-alias-state-success-primary)}.agp-dot[data-s="w"],.agp-k[data-s="w"]{--_c:var(--dsw-alias-brand-accent)}.agp-dot[data-s="s"],.agp-k[data-s="s"]{--_c:var(--dsw-alias-state-warn-primary)}.agp-dot[data-s="m"],.agp-k[data-s="m"]{--_c:var(--dsw-alias-state-error-primary)}.agp-dot[data-s="i"],.agp-k[data-s="i"]{--_c:var(--dsw-alias-state-idle-primary)}',
    '.agp-k{width:8px;height:8px;border-radius:50%;corner-shape:round;background:var(--_c);display:inline-block;flex:none}.agp-axis{display:flex;justify-content:space-between;font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;margin-top:2px}.agp-sel{display:flex;gap:8px;align-items:baseline;margin-top:12px;font-size:13px}.agp-sel b{font-weight:600;font-variant-numeric:tabular-nums}.agp-sel .dot{align-self:center}',
    '.agp-legend{display:flex;gap:16px;flex-wrap:wrap;margin-top:8px;font-size:12px;color:var(--dsw-alias-label-tertiary)}.agp-legend span{display:inline-flex;gap:6px;align-items:center}',
    '.agp-lv{text-align:left}.agp-lv .radio{width:16px;height:16px;border-radius:50%;corner-shape:round;box-shadow:inset 0 0 0 1px var(--dsw-alias-border-l4);flex:none;display:grid;place-items:center}.agp-lv[aria-checked="true"] .radio{box-shadow:inset 0 0 0 5px var(--dsw-alias-brand-accent)}.agp-lv[aria-disabled="true"] .row__title{color:var(--dsw-alias-label-tertiary)}.agp-lv .row__sub{white-space:normal}',
    '.agp-form{display:grid;gap:12px;margin-top:12px}.agp-form h3{font-size:14px;line-height:22px;font-weight:500}.agp-foot{display:flex;gap:8px;justify-content:flex-end;flex-wrap:wrap}.agp-err{display:flex;gap:6px;align-items:center;font-size:12px;color:var(--dsw-alias-state-error-primary)}',
    '.agp-meter{position:relative;height:4px;border-radius:2px;background:var(--dsw-alias-bg-multi-select);margin:20px 0 6px}.agp-meter .f{position:absolute;inset:0 auto 0 0;width:var(--sp);border-radius:2px;background:var(--dsw-alias-brand-accent)}.agp-meter .f[data-t="warn"]{background:var(--dsw-alias-state-warn-primary)}.agp-meter .f[data-t="bad"]{background:var(--dsw-alias-state-error-primary)}.agp-meter .p{position:absolute;top:-3px;bottom:-3px;left:var(--fp);width:0;border-left:1.5px dashed var(--dsw-alias-label-tertiary)}.agp-meter .l{position:absolute;top:-6px;bottom:-6px;left:var(--lp);width:1.5px;background:var(--dsw-alias-label-secondary)}.agp-meter .l::after{content:attr(data-l);position:absolute;bottom:100%;right:0;transform:translateX(50%);font-size:11px;line-height:16px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;white-space:nowrap}',
    '.agp-spark{display:block;width:100%;height:28px;color:var(--dsw-alias-label-tertiary)}.agp-spark svg{width:100%;height:28px;display:block}',
    '.agp-step{display:inline-flex;align-items:center;gap:8px}.agp-step output{min-width:48px;text-align:center;font-variant-numeric:tabular-nums;font-weight:500}',
    '.agp-f .ac{display:flex;gap:2px;flex:none;flex-wrap:wrap;justify-content:flex-end}.agp-f .input{flex:1}',
    '.agp-it{border-bottom:var(--dsx-hairline) solid var(--dsw-alias-border-l1)}.agp-it>.row{border-bottom:0}.agp-it .t{font-size:12px;color:var(--dsw-alias-label-tertiary);font-variant-numeric:tabular-nums;width:40px;flex:none}.agp-it .chev{transition:transform .15s}.agp-it[data-open="1"] .chev{transform:rotate(180deg)}.agp-rd{display:none;padding:0 0 12px 52px;font-size:13px;line-height:20px;color:var(--dsw-alias-label-secondary);gap:4px}.agp-it[data-open="1"] .agp-rd{display:grid}.agp-rd b{font-weight:500;color:var(--dsw-alias-label-primary)}.agp-rd .r2{display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:4px}',
    '.agp-pills{display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px}.agp-find{position:relative;margin:8px 0}.agp-find .ic{position:absolute;left:12px;top:10px}.agp-find .input{padding-left:34px}',
    '.agp .empty{padding:32px 8px}.agp-skel{display:grid;gap:12px;padding-top:12px}',
    '@media (max-width:640px){.agp{padding:16px 16px 48px}.agp-id__a{width:100%}.agp-facts .fact{padding:0 14px}.agp-facts .fact:nth-child(odd){padding-left:0;border-left:0}.agp-facts{row-gap:12px}.agp .row,.agp button.row{min-height:44px}.agp-rd{padding-left:0}.agp-f{flex-wrap:wrap}.agp-f .ac{width:100%;justify-content:flex-start}.agp-it .row__title{white-space:normal}}'
  ].join(''));

  var HB = 'ooooowwwwwoooooiiiioooooswwwwooooooooooooowwwwwoooo'.slice(0, 48);
  var TXT = { o: 'hbN1', w: 'hbN2', s: 'hbN3', m: 'hbN4', i: 'hbN5' }, NAME = { o: 'hbOk', w: 'hbWork', s: 'hbSlow', m: 'hbMiss', i: 'hbIdle' };
  var BURN = [1.2, 1.8, 2.4, 3.1, 3.6, 4.2, 3.8, 3.4, 3.9, 3.7, 3.5, 3.6];
  function tickTime(i) { var mins = 13 * 60 + 15 - (47 - i) * 15; if (mins < 0) mins += 1440; var h = Math.floor(mins / 60), m = mins % 60; return (h < 10 ? '0' : '') + h + ':' + (m < 10 ? '0' : '') + m; }
  function fmtTime(h) { var hh = Math.floor(h), mm = Math.round((h - hh) * 60); return (hh < 10 ? '0' : '') + hh + ':' + (mm < 10 ? '0' : '') + mm; }
  function tag(text, tone, dot) { return '<span class="tag' + (tone ? ' tag--' + tone : '') + '">' + (dot ? '<i class="dot dot--' + dot + '"></i>' : '') + esc(text) + '</span>'; }
  function sparkline(data) {
    var w = 100, h = 28, min = Math.min.apply(null, data), max = Math.max.apply(null, data), r = max - min || 1;
    var d = data.map(function (v, i) { return (i ? 'L' : 'M') + (i / (data.length - 1) * w).toFixed(1) + ' ' + (h - 3 - (v - min) / r * (h - 6)).toFixed(1); }).join(' ');
    return '<span class="agp-spark"><svg viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" aria-hidden="true"><path d="' + d + '" fill="none" stroke="currentColor" stroke-width="1.5" vector-effect="non-scaling-stroke" stroke-linecap="round" stroke-linejoin="round"/></svg></span>';
  }

  SC.register({
    id: 'agents', group: 'org', icon: 'bot', title: { zh: '智能体档案', en: 'Agent profile' },
    desc: { zh: '常驻智能体：章程、心跳、自主度（含变更申请）、每日预算与预测、记忆来源、职责账本、试用期', en: 'Resident agent: charter, heartbeat, autonomy with change requests, daily budget forecast, memory sources, duties ledger, probation' }, keywords: 'agent profile charter heartbeat autonomy budget memory duties probation',
    render: function (el) {
      var mode = 'normal', content, paused = false, level = 1, pick = null /* level being requested */, reqErr = false, request = null, limit = 60, policy = 'pause', edit = false, hbSel = 47;
      var charter = { mission: 'mTxt', duties: ['d1', 'd2', 'd3'], never: ['n1', 'n2', 'n3'], version: 3 };
      var facts = [{ id: 1, k: 'f1', p: 'chat' }, { id: 2, k: 'f2', p: 'doc' }, { id: 3, k: 'f3', p: 'crm' }, { id: 4, k: 'f4', p: 'me' }, { id: 5, k: 'f5', p: 'chat', stale: 1 }].map(function (f) { f.text = null; return f; });
      var duties = [{ id: 1, t: '13:05', k: 'du1', st: 'run', c: 3.2 }, { id: 2, t: '11:42', k: 'du2', st: 'done', c: 1.85 }, { id: 3, t: '10:30', k: 'du3', st: 'wait', c: 0.6 }, { id: 4, t: '09:12', k: 'du4', st: 'fail', c: 0 }, { id: 5, t: '08:00', k: 'du5', st: 'done', c: 0.42 }];
      var open = {}, dfilter = 'all', fq = '', editFact = null, adding = false, hb = HB, spent = 38.4, nid = 10;
      var lvName = function (n) { return S('l' + n); };
      function ftext(f) { return f.text != null ? f.text : S(f.k); }
      function budgetCalc() { var rate = 3.6, remain = 22 - 13.333, fc = spent + rate * remain, hitAt = spent >= limit ? 13.333 : 13.333 + (limit - spent) / rate; return { fc: fc, hit: fc > limit, at: hitAt }; }
      function secHead(title, sub, actions) { return '<div class="sec-head"><h2 class="t-title">' + esc(title) + '</h2>' + (sub ? '<span class="t-meta">' + esc(sub) + '</span>' : '<span class="grow"></span>') + (actions || '') + '</div>'; }
      function emptyBlock(icon, title, desc) { return '<div class="empty">' + I(icon, 20) + '<div class="t-title">' + esc(title) + '</div><div class="t-meta">' + esc(desc) + '</div></div>'; }

      function heroHTML() {
        var stale = mode === 'error', newbie = mode === 'empty';
        var st = paused ? tag(S('paused'), '', 'warn') : stale ? tag(S('unresp'), 'bad', 'bad') : tag(S('running'), 'info', 'info');
        var b = budgetCalc();
        var head = '<div class="agp-id"><span class="av av--agent" role="img" aria-label="' + esc(S('name')) + '">' + esc(S('name').charAt(0)) + '</span><div class="agp-id__t"><div class="agp-id__n"><h1>' + esc(S('name')) + '</h1>' + st + '</div><div class="t-meta" style="margin-top:2px">' + esc(S('role')) + '</div><div class="agp-id__s">' + tag('L' + level + ' ' + lvName(level), 'outline') + tag(S('prob'), 'outline') + '<span class="t-meta">' + esc(S('since')) + '</span></div></div>' +
          '<div class="agp-id__a"><button class="btn btn--outline" type="button" data-go="chat">' + I('message', 16) + esc(S('msg')) + '</button><button class="btn btn--outline" type="button" data-pause aria-pressed="' + paused + '">' + I(paused ? 'play' : 'pause', 16) + esc(paused ? S('resume') : S('pause')) + '</button><button class="iconbtn iconbtn--md" type="button" data-tip="' + esc(S('more')) + '" aria-label="' + esc(S('more')) + '">' + I('more', 16) + '</button></div></div>';
        var facts_ = '<div class="facts agp-facts">' +
          '<div class="fact"><span class="fact__v num">' + (stale ? '6' : newbie ? '—' : '12') + '<small> ' + esc(stale ? SC.L('分钟前', 'min ago') : newbie ? '' : SC.L('秒前', 's ago')) + '</small></span><span class="fact__k">' + esc(S('hbLast')) + '</span></div>' +
          '<div class="fact"><span class="fact__v num">¥' + spent.toFixed(1) + '<small> / ¥' + limit + '</small></span><span class="fact__k">' + esc(S('bud')) + (b.hit ? ' · ' + SC.L('预计 ', 'hits ') + fmtTime(b.at) : '') + '</span></div>' +
          '<div class="fact"><span class="fact__v num">L' + level + '<small> ' + esc(lvName(level)) + '</small></span><span class="fact__k">' + esc(S('auto')) + '</span></div>' +
          '<div class="fact"><span class="fact__v num">' + (newbie ? '—' : '9<small> / 14</small>') + '</span><span class="fact__k">' + esc(S('prob')) + '</span>' + (newbie ? '<span class="fact__k">' + esc(S('probNew')) + '</span>' : '<button type="button" class="agp-link" data-go="workforce-probation">' + esc(S('probGo')) + '</button>') + '</div></div>';
        return head + facts_ + (newbie ? '<div class="notice" style="margin-top:16px">' + I('clock', 16) + '<span>' + esc(S('probNewD')) + '</span></div>' : '');
      }
      function charterHTML() {
        var act = edit ? '<button class="btn btn--sm btn--ghost" type="button" data-cedit="cancel">' + esc(S('cancel')) + '</button><button class="btn btn--sm btn--primary" type="button" data-cedit="save">' + esc(S('save')) + '</button>' : '<button class="btn btn--sm btn--ghost" type="button" data-cedit="open">' + I('edit', 14) + esc(S('edit')) + '</button>';
        var h = '<section class="sec" aria-label="' + esc(S('charter')) + '">' + secHead(S('charter'), S('charterV').replace(/v3/, 'v' + charter.version), act);
        if (edit) return h + '<label class="agp-h" for="agp-ct">' + esc(S('mission')) + ' / ' + esc(S('duties')) + ' / ' + esc(S('never')) + '</label><textarea class="textarea" id="agp-ct" rows="12">' + esc(S('mission').toUpperCase() + '\n' + S(charter.mission) + '\n\n' + S('duties').toUpperCase() + '\n' + charter.duties.map(function (k) { return '- ' + S(k); }).join('\n') + '\n\n' + S('never').toUpperCase() + '\n' + charter.never.map(function (k) { return '- ' + S(k); }).join('\n')) + '</textarea></section>';
        return h + '<div class="agp-h">' + esc(S('mission')) + '</div><p class="agp-p">' + esc(S(charter.mission)) + '</p>' +
          '<div class="agp-h" style="margin-top:20px">' + esc(S('duties')) + '</div><div class="rows">' + charter.duties.map(function (k) { return '<div class="row">' + I('check-circle', 16).replace('class="', 'class="ok ') + '<div class="row__main"><div class="row__title">' + esc(S(k)) + '</div></div></div>'; }).join('') + '</div>' +
          '<div class="agp-h" style="margin-top:20px">' + esc(S('never')) + '</div><div class="rows">' + charter.never.map(function (k) { return '<div class="row">' + I('x-circle', 16).replace('class="', 'class="no ') + '<div class="row__main"><div class="row__title">' + esc(S(k)) + '</div></div></div>'; }).join('') + '</div>' +
          '<div class="agp-h" style="margin-top:20px">' + esc(S('tools')) + '</div><div class="agp-tools">' + ['web.search', 'docs.read', 'docs.write', 'crm.read'].map(function (x) { return '<span class="tag tag--outline mono">' + x + '</span>'; }).join('') + '</div></section>';
      }
      function hbHTML() {
        var h = '<section class="sec" aria-label="' + esc(S('hbT')) + '">';
        if (mode === 'empty') return h + secHead(S('hbT')) + emptyBlock('activity', S('hbEmpty'), S('hbEmptyD')) + '</section>';
        var sel = hb.charAt(hbSel), stale = mode === 'error';
        var st = stale ? tag(S('unresp'), 'bad', 'bad') : paused ? tag(S('paused'), '', 'warn') : tag(S('hbOk'), 'ok', 'ok');
        h += secHead(S('hbT'), S('hbSub'), st);
        if (stale) h += '<div class="notice notice--bad" role="alert" style="margin-bottom:12px">' + I('alert-triangle', 16) + '<div class="grow"><b style="font-weight:500">' + esc(S('hbStale', { m: 6 })) + '</b><div class="c-2">' + esc(S('hbStaleD')) + '</div></div><button class="btn btn--sm btn--outline" type="button" data-restart>' + I('refresh', 14) + esc(S('restart')) + '</button></div>';
        h += '<div class="agp-dots" role="group" aria-label="' + esc(S('hbT') + ' ' + S('hbSub')) + '" id="agp-ticks">' + hb.split('').map(function (c, i) { return '<button class="agp-dot" type="button" data-i="' + i + '" data-s="' + c + '" tabindex="' + (i === hbSel ? 0 : -1) + '" aria-pressed="' + (i === hbSel) + '" aria-label="' + esc(tickTime(i) + ' ' + S(NAME[c])) + '"></button>'; }).join('') + '</div>' +
          '<div class="agp-axis" aria-hidden="true"><span>' + tickTime(0) + '</span><span>' + tickTime(16) + '</span><span>' + tickTime(32) + '</span><span>' + tickTime(47) + '</span></div>' +
          '<div class="agp-sel" aria-live="polite">' + selHTML(sel, hbSel) + '</div>' +
          '<dl class="kv" style="margin-top:16px"><dt>' + esc(S('hbLast')) + '</dt><dd class="num">' + esc(stale ? '6 ' + SC.L('分钟前', 'min ago') : S('hbAgo')) + '</dd><dt>' + esc(S('hbNext')) + '</dt><dd class="num">' + esc(stale ? '—' : S('hbNextV')) + '</dd><dt>' + esc(S('hbUp')) + '</dt><dd class="num">' + (stale ? '94.1%' : '98.2%') + '</dd></dl>' +
          '<div class="agp-legend" aria-hidden="true">' + ['o', 'w', 's', 'm', 'i'].map(function (c) { return '<span><i class="agp-k" data-s="' + c + '"></i>' + esc(S(NAME[c])) + '</span>'; }).join('') + '</div></section>';
        return h;
      }
      function selHTML(sel, i) { return '<i class="agp-k" data-s="' + sel + '"></i><b>' + tickTime(i) + '</b><span class="c-2">' + esc(S(TXT[sel])) + '</span>'; }
      function autoHTML() {
        var h = '<section class="sec" aria-label="' + esc(S('auto')) + '">' + secHead(S('auto'), S('autoSub'), tag(S('cur') + ' L' + level, 'info'));
        h += '<div class="rows" role="radiogroup" aria-label="' + esc(S('auto')) + '" id="agp-dial">' + [0, 1, 2, 3].map(function (n) {
          var locked = n === 3, isReq = request && request.to === n;
          return '<button class="row agp-lv" type="button" role="radio" data-lv="' + n + '" aria-checked="' + (level === n) + '" tabindex="' + (level === n ? 0 : -1) + '"' + (locked ? ' aria-disabled="true" aria-describedby="agp-cap"' : '') + '><span class="radio" aria-hidden="true"></span><span class="row__main"><span class="row__title">L' + n + ' · ' + esc(lvName(n)) + '</span><span class="row__sub">' + esc(S('l' + n + 'd')) + '</span></span>' + (locked ? I('lock', 14) : '') + (isReq ? tag(S('pendingNote'), 'warn') : '') + '</button>';
        }).join('') + '</div><div class="notice" role="status" style="margin-top:12px">' + I('shield-check', 16) + '<span>' + esc(S('c' + level)) + '</span></div><div class="t-meta" id="agp-cap" style="margin-top:8px;display:flex;gap:6px;align-items:center">' + I('lock', 12) + esc(S('capProb')) + '</div>';
        if (request) h += '<div class="notice notice--warn" role="status" style="margin-top:12px">' + I('hourglass', 16) + '<div class="grow"><b style="font-weight:500">' + esc(S('reqPending')) + '</b><div class="c-2">' + esc(S('reqPendD', { a: 'L' + level })) + '</div><div class="hstack gap-2" style="margin-top:8px"><button class="btn btn--sm btn--outline" type="button" data-rq="withdraw">' + esc(S('reqWithdraw')) + '</button><button class="btn btn--sm btn--ghost" type="button" data-rq="sim">' + esc(S('reqSim')) + '</button></div></div></div>';
        else if (pick != null) h += '<form class="agp-form well" id="agp-rq" novalidate><h3>' + esc(S('reqT')) + '</h3><div class="t-meta">' + esc(S('reqTo', { a: 'L' + level + ' ' + lvName(level), b: 'L' + pick + ' ' + lvName(pick) })) + '</div><div class="field"><label for="agp-why">' + esc(S('reqWhy')) + '</label><textarea class="textarea" id="agp-why" rows="3" placeholder="' + esc(S('reqWhyPh')) + '"' + (reqErr ? ' aria-invalid="true" aria-describedby="agp-why-e"' : '') + '></textarea>' + (reqErr ? '<div class="agp-err" id="agp-why-e">' + I('alert-triangle', 12) + esc(S('reqErr')) + '</div>' : '') + '</div><div class="field"><label for="agp-ttl">' + esc(S('reqTtl')) + '</label><select class="select" id="agp-ttl"><option>' + esc(S('ttl7')) + '</option><option>' + esc(S('ttl30')) + '</option><option>' + esc(S('ttlInf')) + '</option></select></div><div class="agp-foot"><button class="btn btn--sm btn--ghost" type="button" data-rq="cancel">' + esc(S('cancel')) + '</button><button class="btn btn--sm btn--primary" type="submit">' + esc(S('reqSubmit')) + '</button></div></form>';
        return h + '</section>';
      }
      function budgetHTML() {
        var b = budgetCalc(), max = Math.max(limit, b.fc) * 1.08, sp = spent / max * 100, fp = b.fc / max * 100, lp = limit / max * 100;
        var pct = Math.round(spent / limit * 100), tone = pct >= 95 ? 'bad' : pct >= 75 ? 'warn' : '';
        return '<section class="sec" aria-label="' + esc(S('bud')) + '">' + secHead(S('bud'), S('budSub'), b.hit ? tag(SC.L('预计 ', 'Hits at ') + fmtTime(b.at), 'warn') : tag('OK', 'ok')) +
          '<div class="hstack gap-3 wrap" style="align-items:baseline"><span class="t-page num">¥' + spent.toFixed(1) + '</span><span class="t-meta num">' + esc(S('spent')) + ' · ' + pct + '% / ' + esc(S('limit')) + ' ¥' + limit + '</span></div>' +
          '<div class="agp-meter" role="meter" aria-label="' + esc(S('bud')) + '" aria-valuemin="0" aria-valuemax="' + limit + '" aria-valuenow="' + spent + '" aria-valuetext="¥' + spent + ' / ¥' + limit + '" style="--sp:' + sp + '%;--fp:' + fp + '%;--lp:' + lp + '%"><span class="f" data-t="' + tone + '"></span><span class="p"></span><span class="l" data-l="¥' + limit + '"></span></div>' +
          '<div class="notice' + (b.hit ? ' notice--warn' : ' notice--ok') + '" role="status" style="margin-top:16px">' + I(b.hit ? 'alert-triangle' : 'check-circle', 16) + '<span><b style="font-weight:500">' + esc(S('fc')) + ' ¥' + b.fc.toFixed(1) + '</b> · ' + esc(b.hit ? S('hit', { t: fmtTime(b.at) }) : S('fine')) + '</span></div>' +
          '<div class="agp-h" style="margin-top:16px">' + esc(S('burn')) + ' (¥/h)</div>' + sparkline(BURN) +
          '<div class="rows" style="margin-top:12px"><div class="row"><div class="row__main"><div class="row__title">' + esc(S('lim')) + '</div></div><div class="agp-step" role="group" aria-label="' + esc(S('lim')) + '"><button class="iconbtn" type="button" data-lim="-10" aria-label="' + esc(S('dec')) + '" ' + (limit <= 20 ? 'disabled' : '') + '>' + I('minus', 14) + '</button><output aria-live="polite">¥' + limit + '</output><button class="iconbtn" type="button" data-lim="10" aria-label="' + esc(S('inc')) + '" ' + (limit >= 200 ? 'disabled' : '') + '>' + I('plus', 14) + '</button></div></div>' +
          '<div class="row"><label class="row__main" for="agp-pol"><span class="row__title">' + esc(S('policy')) + '</span></label><select class="select" id="agp-pol" style="width:auto;max-width:60%"><option value="pause"' + (policy === 'pause' ? ' selected' : '') + '>' + esc(S('pPause')) + '</option><option value="ask"' + (policy === 'ask' ? ' selected' : '') + '>' + esc(S('pAsk')) + '</option></select></div></div></section>';
      }
      var PROV = { chat: ['message', 'provChat'], doc: ['clipboard', 'provDoc'], crm: ['database', 'provCrm'], me: ['user', 'provMe'] };
      function memHTML() {
        var list = facts.filter(function (f) { return !fq || ftext(f).toLowerCase().indexOf(fq.toLowerCase()) >= 0; });
        if (mode === 'empty') list = [];
        var h = '<section class="sec" aria-label="' + esc(S('mem')) + '">' + secHead(S('mem'), S('memSub', { n: mode === 'empty' ? 0 : facts.length }), '<button class="btn btn--sm btn--ghost" type="button" data-fadd>' + I('plus', 14) + esc(S('add')) + '</button>');
        if (adding) h += '<form class="hstack gap-2" id="agp-addf" style="margin-bottom:8px"><input class="input grow" id="agp-addi" placeholder="' + esc(S('addPh')) + '" aria-label="' + esc(S('addPh')) + '"><button class="btn btn--primary" type="submit">' + esc(S('save')) + '</button></form>';
        if (mode === 'empty' && !facts.some(function (f) { return f.added; })) return h + emptyBlock('layers', S('emptyMem'), S('emptyMemD')) + '</section>';
        h += '<div class="agp-find">' + I('search', 16) + '<input class="input" id="agp-fq" type="search" placeholder="' + esc(S('memPh')) + '" aria-label="' + esc(S('memPh')) + '" value="' + esc(fq) + '"></div><div class="rows" id="agp-mem">';
        h += list.length ? list.map(function (f) {
          var p = PROV[f.p], ed = editFact === f.id;
          return '<div class="row agp-f" data-f="' + f.id + '">' + I(p[0], 16) + '<div class="row__main">' + (ed ? '<input class="input" id="agp-fe" value="' + esc(ftext(f)) + '" aria-label="' + esc(S('edit')) + '">' : '<span class="row__title">' + esc(ftext(f)) + '</span>') + '<span class="row__sub" title="' + esc(S(p[1])) + '">' + esc(f.added ? S('provMe') : S(f.k + 's')) + ' · ' + esc(S('confirmed', { d: f.added ? SC.L('刚刚', 'just now') : S(f.k + 'd') })) + '</span></div>' + (f.stale && !f.ok ? tag(S('stale'), 'warn') : '') +
            '<div class="ac">' + (ed ? '<button class="btn btn--sm btn--primary" type="button" data-fa="save">' + esc(S('save')) + '</button><button class="btn btn--sm btn--ghost" type="button" data-fa="cancel">' + esc(S('cancel')) + '</button>' : (f.stale && !f.ok ? '<button class="btn btn--sm btn--ghost" type="button" data-fa="confirm">' + I('check', 14) + esc(S('confirm')) + '</button>' : '') + '<button class="btn btn--sm btn--ghost" type="button" data-fa="edit">' + I('edit', 14) + esc(S('edit')) + '</button><button class="btn btn--sm btn--ghost" type="button" data-fa="forget">' + I('trash', 14) + esc(S('forget')) + '</button>') + '</div></div>';
        }).join('') : '<div class="empty"><div class="t-title">' + esc(S('fEmpty')) + '</div><div class="t-meta">' + esc(S('fEmptyD')) + '</div></div>';
        return h + '</div></section>';
      }
      var STM = { done: ['ok', 'sDone'], run: ['info', 'sRun'], wait: ['warn', 'sWait'], fail: ['bad', 'sFail'] };
      function ledHTML() {
        var list = mode === 'empty' ? [] : duties.filter(function (d) { return dfilter === 'all' || (dfilter === 'fail' && d.st === 'fail') || (dfilter === 'wait' && d.st === 'wait'); });
        var h = '<section class="sec" aria-label="' + esc(S('led')) + '">' + secHead(S('led'), S('ledSub')) + '<div class="agp-pills" role="group" aria-label="filter">' + [['all', 'fAll'], ['fail', 'fFail'], ['wait', 'fWait']].map(function (f) { return '<button class="pill" type="button" data-df="' + f[0] + '" aria-pressed="' + (dfilter === f[0]) + '">' + esc(S(f[1])) + '</button>'; }).join('') + '</div>';
        if (mode === 'empty') return h + emptyBlock('clipboard', S('ledEmpty'), S('ledEmptyD')) + '</section>';
        h += '<div class="rows">' + (list.length ? list.map(function (d) {
          var st = mode === 'error' && d.id === 1 ? ['bad', 'sFail'] : STM[d.st], isOpen = !!open[d.id];
          return '<div class="agp-it" data-open="' + (isOpen ? 1 : 0) + '"><button class="row" type="button" data-row="' + d.id + '" aria-expanded="' + isOpen + '"><span class="t">' + d.t + '</span><span class="row__main"><span class="row__title">' + esc(S(d.k)) + '</span></span>' + tag(S(st[1]), st[0]) + '<span class="row__meta">¥' + d.c.toFixed(2) + '</span>' + I('chevron-down', 14, 'chev') + '</button><div class="agp-rd"><div><b>' + esc(S('why')) + '</b> ' + esc(S(d.k + 'w')) + '</div><div><b>' + esc(S('io')) + '</b> ' + esc(S(d.k + 'io')) + '</div><div class="r2">' + tag(d.st === 'done' ? S('irrev') : S('undoable'), 'outline') + (d.st === 'fail' ? '<button class="btn btn--sm btn--outline" type="button" data-retry="' + d.id + '">' + I('refresh', 14) + esc(S('retry')) + '</button>' : '') + '</div></div></div>';
        }).join('') : '<div class="empty"><div class="t-meta">' + esc(S('noMatch')) + '</div></div>') + '</div></section>';
        return h;
      }
      function loadingHTML() {
        var sk = function (w, h) { return '<span class="skel" style="display:block;width:' + w + ';height:' + (h || 12) + 'px"></span>'; };
        return '<div aria-busy="true" aria-label="' + esc(S('ld')) + '"><div class="agp-id"><span class="skel" style="width:64px;height:64px;border-radius:19px"></span><div class="agp-id__t" style="display:grid;gap:10px">' + sk('160px', 20) + sk('260px') + '</div></div>' +
          [1, 2, 3].map(function () { return '<div class="agp-skel sec">' + sk('120px', 14) + sk('100%') + sk('86%') + sk('92%') + sk('60%') + '</div>'; }).join('') + '</div>';
      }
      function view() {
        var segs = [['normal', 'sNormal'], ['loading', 'sLoad'], ['empty', 'sEmpty'], ['error', 'sErr']];
        var h = '<div class="agp"><div class="agp-demo"><span>' + esc(S('demo')) + '</span><div class="seg" role="group" aria-label="' + esc(S('demo')) + '">' + segs.map(function (s) { return '<button type="button" data-m="' + s[0] + '" aria-pressed="' + (mode === s[0]) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></div>';
        if (mode === 'loading') h += loadingHTML();
        else h += heroHTML() + charterHTML() + hbHTML() + autoHTML() + budgetHTML() + memHTML() + ledHTML();
        content.innerHTML = h + '</div>';
      }
      function rerender(keepFocusSel) { var sc = content.scrollTop; view(); content.scrollTop = sc; if (keepFocusSel) { var n = $(keepFocusSel, content); if (n) n.focus(); } }
      function paintTick() {
        var all = $$('.agp-dot[data-i]', content); all.forEach(function (t, i) { t.setAttribute('aria-pressed', i === hbSel); t.tabIndex = i === hbSel ? 0 : -1; });
        $('.agp-sel', content).innerHTML = selHTML(hb.charAt(hbSel), hbSel);
        return all;
      }

      function setLevel(n) {
        if (n === level) return;
        if (n < level) { var from = level; level = n; request = null; pick = null; rerender('[data-lv="' + n + '"]'); SC.toast({ title: S('lowered', { l: 'L' + n + ' ' + lvName(n) }), tone: 'info', action: { label: S('lowUndo'), onClick: function () { level = from; rerender(); } } }); return; }
        if (n === 3) { SC.toast({ title: S('capProb'), tone: 'warning' }); return; }
        pick = n; reqErr = false; rerender('#agp-why');
      }

      content = SC.mountShell(el, { active: 'agents', title: S('title'), crumbs: '<span class="c-3">' + esc(S('crumb')) + '</span> <span class="c-3">/</span> ' + esc(S('name')), actions: '<button class="btn btn--sm btn--outline" type="button" data-go="chat">' + I('message', 14) + '<span>' + esc(S('msg')) + '</span></button>' });
      view();

      el.addEventListener('click', function (e) {
        var b = e.target.closest('button'); if (!b || !content.contains(b)) return;
        if (b.dataset.m) { mode = b.dataset.m; if (mode === 'error') hb = HB.slice(0, 44) + 'mmmm'; else hb = HB; hbSel = 47; rerender(); return; }
        if (b.dataset.go) { SC.go(b.dataset.go); return; }
        if (b.hasAttribute('data-pause')) { paused = !paused; rerender('[data-pause]'); SC.toast({ title: paused ? S('paused') : S('running'), desc: S('name'), tone: paused ? 'warning' : 'success' }); return; }
        if (b.dataset.cedit) { var a = b.dataset.cedit; if (a === 'open') { edit = true; rerender('#agp-ct'); } else if (a === 'cancel') { edit = false; rerender(); } else { edit = false; charter.version++; rerender(); SC.toast({ title: S('saved'), tone: 'success' }); } return; }
        if (b.dataset.i != null) { hbSel = +b.dataset.i; paintTick(); return; }
        if (b.hasAttribute('data-restart')) { mode = 'normal'; hb = HB; rerender(); SC.toast({ title: S('restarted'), tone: 'success' }); return; }
        if (b.dataset.lv != null) { setLevel(+b.dataset.lv); return; }
        if (b.dataset.rq) { var r = b.dataset.rq; if (r === 'cancel') { pick = null; rerender(); } else if (r === 'withdraw') { request = null; rerender(); SC.toast({ title: S('reqWithdrawn'), tone: 'info' }); } else if (r === 'sim') { level = request.to; request = null; pick = null; rerender(); SC.toast({ title: S('reqDone', { l: 'L' + level + ' ' + lvName(level) }), tone: 'success' }); } return; }
        if (b.dataset.lim) { limit = Math.max(20, Math.min(200, limit + +b.dataset.lim)); rerender('[data-lim="' + b.dataset.lim + '"]'); return; }
        if (b.hasAttribute('data-fadd')) { adding = !adding; rerender(adding ? '#agp-addi' : null); return; }
        if (b.dataset.fa) {
          var row = b.closest('[data-f]'), f = facts.filter(function (x) { return x.id === +row.dataset.f; })[0], fa = b.dataset.fa;
          if (fa === 'edit') { editFact = f.id; rerender('#agp-fe'); }
          else if (fa === 'cancel') { editFact = null; rerender(); }
          else if (fa === 'save') { var v = $('#agp-fe', content).value.trim(); if (v) f.text = v; editFact = null; rerender(); }
          else if (fa === 'confirm') { f.ok = true; rerender(); }
          else if (fa === 'forget') { var idx = facts.indexOf(f); facts.splice(idx, 1); rerender(); SC.toast({ title: S('fgot'), desc: ftext(f), tone: 'info', action: { label: S('fUndo'), onClick: function () { facts.splice(idx, 0, f); rerender(); } } }); }
          return;
        }
        if (b.dataset.df) { dfilter = b.dataset.df; rerender('[data-df="' + dfilter + '"]'); return; }
        if (b.dataset.row) { var id = +b.dataset.row; open[id] = !open[id]; var rr = b.closest('.agp-it'); rr.dataset.open = open[id] ? 1 : 0; b.setAttribute('aria-expanded', open[id]); return; }
        if (b.dataset.retry) { var d = duties.filter(function (x) { return x.id === +b.dataset.retry; })[0]; d.st = 'done'; d.c = 0.08; rerender(); SC.toast({ title: S('retried'), tone: 'success' }); }
      });
      el.addEventListener('submit', function (e) {
        e.preventDefault();
        if (e.target.id === 'agp-rq') { var v = $('#agp-why', content).value.trim(); if (!v) { reqErr = true; rerender('#agp-why'); return; } request = { to: pick }; pick = null; rerender(); SC.toast({ title: S('reqSent'), tone: 'success' }); }
        else if (e.target.id === 'agp-addf') { var t = $('#agp-addi', content).value.trim(); if (!t) return; facts.unshift({ id: nid++, k: 'f4', p: 'me', text: t, added: 1 }); adding = false; rerender(); SC.toast({ title: S('fAdded'), tone: 'success' }); }
      });
      el.addEventListener('change', function (e) { if (e.target.id === 'agp-pol') { policy = e.target.value; SC.toast({ title: S('policy') + ': ' + S(policy === 'pause' ? 'pPause' : 'pAsk'), tone: 'info' }); } });
      el.addEventListener('input', function (e) { if (e.target.id === 'agp-fq') { fq = e.target.value; var pos = e.target.selectionStart; rerender('#agp-fq'); var n = $('#agp-fq', content); n.setSelectionRange(pos, pos); } });
      el.addEventListener('keydown', function (e) {
        var t = e.target;
        if (t.classList.contains('agp-dot')) {
          var d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : e.key === 'Home' ? -99 : e.key === 'End' ? 99 : 0; if (!d) return; e.preventDefault();
          hbSel = Math.max(0, Math.min(47, d === -99 ? 0 : d === 99 ? 47 : hbSel + d)); paintTick()[hbSel].focus();
        } else if (t.classList.contains('agp-lv')) {
          var dd = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0; if (!dd) return; e.preventDefault();
          var nl = Math.max(0, Math.min(3, +t.dataset.lv + dd)); $('[data-lv="' + nl + '"]', content).focus();
        } else if (e.key === 'Escape') {
          if (editFact != null && t.id === 'agp-fe') { editFact = null; rerender(); } else if (pick != null && t.closest('#agp-rq')) { pick = null; rerender(); } else if (edit && t.id === 'agp-ct') { edit = false; rerender(); }
        } else if (e.key === 'Enter' && t.id === 'agp-fe') { e.preventDefault(); $('[data-fa="save"]', content).click(); }
      });
    }
  });
})();
