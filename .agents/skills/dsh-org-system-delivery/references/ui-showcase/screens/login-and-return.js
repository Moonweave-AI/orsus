/* Login window and the external-browser return page. Two registered screens: 'login' and 'login-return'. */
(function () {
  var SC = window.Showcase, I = SC.icon, esc = SC.esc, U = SC.ui, $ = SC.$, $$ = SC.$$;
  var S = SC.strings('lg', {
    zh: {
      s_default: '默认', s_loading: '等待浏览器', s_error: '失败', s_offline: '离线', demoState: '演示状态',
      brandT: '人与智能体，一起把事做成', brandD: '一个共享的工作空间：项目、对话、审批与计划，在同一张画布上。',
      f1: '智能体有预算、有心跳、有边界', f2: '每个动作都能追溯到来源与规则', f3: '键盘优先，随时 ⌘K',
      welcome: '登录 Cantilune', welcomeD: '使用浏览器完成登录，安全且无需在这里输入密码。', browser: '使用浏览器继续', sso: '使用企业单点登录', or: '或', code: '输入登录码', keep: '在这台设备上保持登录',
      terms: '继续即表示你同意<a class="lg-link">服务条款</a>与<a class="lg-link">隐私政策</a>。', help: '遇到问题？', version: '版本 2.4.0',
      waitT: '已在浏览器中打开登录页面', waitD: '请在浏览器中完成登录。完成后这个窗口会自动继续。', reopen: '重新打开浏览器', cancel: '取消', paste: '浏览器没有打开？粘贴登录码',
      codeLabel: '登录码', codePh: '例如 8F3K-29QD', verify: '验证', codeHint: '在浏览器返回页复制登录码。',
      errT: '登录没有完成', errD: '登录请求已过期或被拒绝。你可以重新发起一次。', retry: '重试', errCode: '错误码 AUTH_EXPIRED',
      offT: '你已离线', offD: '登录需要网络连接。恢复后可继续，已有工作不会丢失。', offBtn: '重新检查连接', tryAgain: '再试一次',
      secure: '安全连接 · 凭据不会保存在此设备上',
      /* return page */
      r_wait: '等待', r_ok: '成功', r_exp: '已过期', r_deny: '已拒绝', r_to: '超时', r_code: '粘贴登录码',
      tab: 'Cantilune · 登录', verifying: '正在验证登录…', verifyingD: '请稍候，这只需要几秒钟。', okT: '登录成功', okD: '正在返回 Cantilune。这个标签页将在 {n} 秒后自动关闭。', closeNow: '立即返回应用', manual: '没有自动关闭？可以直接关闭此标签页，回到 Cantilune 应用。',
      closed: '你可以关闭此标签页', closedD: '已返回 Cantilune 应用。', openApp: '打开 Cantilune', expT: '登录链接已过期', expD: '为了安全，登录链接 5 分钟后失效。回到应用重新发起即可。', backApp: '回到应用',
      denyT: '你拒绝了此次登录', denyD: '没有任何账户信息被共享。如果这不是你本人的操作，可以放心关闭此页面。', toT: '连接超时', toD: '我们没有在预期时间内收到应用的响应。请确认 Cantilune 正在运行。', retryLink: '重新发送',
      codeT: '无法自动返回？使用登录码', codeD: '在 Cantilune 登录窗口选择“输入登录码”，然后粘贴下面的码。', copy: '复制', copied: '已复制', expires: '2:59 后失效',
      sessionNote: '设备：MacBook Pro · 上海'
    },
    en: {
      s_default: 'Default', s_loading: 'Waiting', s_error: 'Failed', s_offline: 'Offline', demoState: 'Demo state',
      brandT: 'People and agents, getting it done together', brandD: 'One shared workspace: projects, chat, approvals and planning on a single canvas.',
      f1: 'Agents have budgets, heartbeats and boundaries', f2: 'Every action traces to a source and a rule', f3: 'Keyboard first, ⌘K anywhere',
      welcome: 'Sign in to Cantilune', welcomeD: 'Finish in your browser. It is secure, and you never type a password here.', browser: 'Continue in browser', sso: 'Use enterprise SSO', or: 'or', code: 'Enter a sign-in code', keep: 'Keep me signed in on this device',
      terms: 'By continuing you agree to the <a class="lg-link">Terms</a> and <a class="lg-link">Privacy Policy</a>.', help: 'Need help?', version: 'Version 2.4.0',
      waitT: 'Sign-in page opened in your browser', waitD: 'Finish signing in there. This window continues automatically.', reopen: 'Reopen browser', cancel: 'Cancel', paste: 'Browser did not open? Paste a sign-in code',
      codeLabel: 'Sign-in code', codePh: 'e.g. 8F3K-29QD', verify: 'Verify', codeHint: 'Copy the code from the browser return page.',
      errT: 'Sign-in did not complete', errD: 'The request expired or was denied. You can start again.', retry: 'Try again', errCode: 'Error code AUTH_EXPIRED',
      offT: 'You are offline', offD: 'Signing in needs a connection. You can continue once it returns; your work is safe.', offBtn: 'Check connection', tryAgain: 'Try again',
      secure: 'Secure connection · credentials are not stored on this device',
      r_wait: 'Waiting', r_ok: 'Success', r_exp: 'Expired', r_deny: 'Denied', r_to: 'Timeout', r_code: 'Paste code',
      tab: 'Cantilune · Sign in', verifying: 'Verifying sign-in…', verifyingD: 'One moment, this only takes a few seconds.', okT: 'Signed in', okD: 'Returning to Cantilune. This tab closes automatically in {n} s.', closeNow: 'Return to app now', manual: 'Did not close? You can close this tab yourself and go back to the Cantilune app.',
      closed: 'You can close this tab', closedD: 'You are back in the Cantilune app.', openApp: 'Open Cantilune', expT: 'This sign-in link has expired', expD: 'For your security, links expire after 5 minutes. Go back to the app and start again.', backApp: 'Back to app',
      denyT: 'You denied this sign-in', denyD: 'No account information was shared. If this was not you, you can safely close this page.', toT: 'Connection timed out', toD: 'We did not hear back from the app in time. Make sure Cantilune is running.', retryLink: 'Send again',
      codeT: 'Cannot return automatically? Use a code', codeD: 'In the Cantilune sign-in window choose "Enter a sign-in code", then paste the code below.', copy: 'Copy', copied: 'Copied', expires: 'Expires in 2:59',
      sessionNote: 'Device: MacBook Pro · Shanghai'
    }
  });

  SC.css('login', [
    '.lg{min-height:100%;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base);color:var(--dsw-alias-label-primary)}',
    '.lg-top{display:flex;align-items:center;gap:8px;padding:20px 28px}.lg-top .t-brand{font-size:var(--dsx-fs-title);line-height:var(--dsx-lh-title)}.lg-top .end{font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary);display:flex;gap:16px;align-items:center}',
    '.lg-mid{flex:1;display:flex;align-items:center;justify-content:center;padding:24px 20px}.lg-col{width:100%;max-width:360px;display:flex;flex-direction:column;gap:20px}',
    '.lg-col h1{font-size:var(--dsx-fs-display);line-height:var(--dsx-lh-display);font-weight:var(--dsx-fw-semibold);margin:0}.lg-col .lead{margin:8px 0 0;color:var(--dsw-alias-label-secondary)}',
    '.lg-link{color:var(--dsw-alias-link);text-decoration:none;cursor:pointer;background:none;border:0;padding:0;font:inherit}.lg-link:hover{text-decoration:underline}.lg-link:focus-visible{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px;border-radius:4px}',
    '.lg-opt{display:flex;align-items:center;gap:8px;font-size:var(--dsx-fs-dense);color:var(--dsw-alias-label-secondary);cursor:pointer}.lg-opt input{position:absolute;opacity:0;width:0;height:0}.lg-opt input:focus-visible+.check{outline:2px solid var(--dsw-alias-brand-accent);outline-offset:2px}.lg-opt .check svg{width:12px;height:12px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}.lg-opt input:not(:checked)+.check svg{display:none}.lg-opt input:checked+.check{background:var(--dsw-alias-brand-accent);box-shadow:none;color:#fff}',
    '.lg-alt{display:flex;flex-direction:column;gap:4px;align-items:flex-start;font-size:var(--dsx-fs-dense)}.lg-alt .btn{padding-inline:8px;margin-left:-8px;color:var(--dsw-alias-label-secondary)}',
    '.lg-code{font-family:var(--ds-font-family-code);letter-spacing:.14em;text-transform:uppercase;font-size:var(--dsx-fs-title)}',
    '.lg-fine{font-size:var(--dsx-fs-meta);line-height:var(--dsx-lh-meta);color:var(--dsw-alias-label-tertiary)}.lg-fine .ic{vertical-align:-2px;margin-right:4px}',
    '.lg-ind{height:2px;border-radius:1px;background:var(--dsw-alias-bg-multi-select);overflow:hidden;position:relative}.lg-ind::after{content:"";position:absolute;inset:0 auto 0 0;width:32%;background:var(--dsw-alias-brand-accent);border-radius:1px;animation:lg-ind 1.4s var(--dsx-ease) infinite}@keyframes lg-ind{from{transform:translateX(-100%)}to{transform:translateX(320%)}}',
    '.lg-foot{display:flex;align-items:center;gap:8px;justify-content:center;padding:16px 20px 20px;font-size:var(--dsx-fs-caption);color:var(--dsw-alias-label-tertiary);flex-wrap:wrap}',
    '.lg.is-xs .lg-top{padding:16px 20px}.lg.is-xs .lg-col h1{font-size:var(--dsx-fs-page);line-height:var(--dsx-lh-page)}.lg.is-xs .btn,.lg.is-xs .input{height:44px}.lg.is-xs .lg-alt .btn{height:44px}',
    '@media (prefers-reduced-motion:reduce){.lg-ind::after{animation:none;width:100%;opacity:.5}}'
  ].join(''));

  /* Narrow-width class driven by the screen's own size, so the page works in the 390px device frame as well as in a narrow window. */
  function watchWidth(el, root) {
    var ro = new ResizeObserver(function () { var w = el.getBoundingClientRect().width; $('.' + root, el) && $('.' + root, el).classList.toggle('is-xs', w < 560); });
    ro.observe(el); return function () { ro.disconnect(); };
  }

  /* ---------------------------------------------------- Login window */
  SC.register({
    id: 'login', group: 'entry', icon: 'log-in', title: { zh: '登录窗口', en: 'Sign-in window' }, desc: { zh: '账户登录窗口：默认、等待浏览器、失败、离线', en: 'Account sign-in window: default, waiting for browser, failed, offline' }, keywords: 'login sign in auth account',
    render: function (el) {
      var st = 'default', showCode = false, timer;
      function view() {
        var h = '<div class="lg"><header class="lg-top"><svg viewBox="0 0 24 24" style="width:20px;height:20px" aria-hidden="true"><use href="#i-logo"/></svg><span class="t-brand">Cantilune</span><span class="end"><span class="num">' + esc(S('version')) + '</span><a class="lg-link" tabindex="0">' + esc(S('help')) + '</a></span></header>' +
          '<main class="lg-mid"><div class="lg-col" aria-live="polite">';
        if (st === 'default' || st === 'error' || st === 'offline') {
          h += '<div><h1>' + esc(S('welcome')) + '</h1><p class="lead">' + esc(S('welcomeD')) + '</p></div>';
          if (st === 'error') h += '<div class="notice notice--bad" role="alert">' + I('alert-circle') + '<div><b style="font-weight:500">' + esc(S('errT')) + '</b><br>' + esc(S('errD')) + '<div class="mono c-3" style="margin-top:4px">' + esc(S('errCode')) + '</div></div></div>';
          if (st === 'offline') h += '<div class="notice notice--warn" role="alert">' + I('wifi-off') + '<div><b style="font-weight:500">' + esc(S('offT')) + '</b><br>' + esc(S('offD')) + '</div></div>';
          h += '<div class="stack gap-3"><button class="btn btn--primary" data-a="browser" type="button" style="width:100%"' + (st === 'offline' ? ' aria-disabled="true" disabled' : '') + '>' + I('external-link') + esc(st === 'error' ? S('retry') : S('browser')) + '</button>' +
            (st === 'offline' ? '<button class="btn btn--outline" data-a="check" type="button" style="width:100%">' + I('refresh') + esc(S('offBtn')) + '</button>' : '') + '</div>' +
            '<label class="lg-opt"><input type="checkbox" checked><span class="check">' + I('check') + '</span>' + esc(S('keep')) + '</label>' +
            '<div class="lg-alt">' + (st === 'offline' ? '' : '<button class="btn btn--ghost btn--sm" type="button" data-a="sso">' + I('building') + esc(S('sso')) + '</button>') + '<button class="btn btn--ghost btn--sm" type="button" data-a="code">' + I('key') + esc(S('code')) + '</button></div>';
          if (showCode) h += codeBox();
          h += '<p class="lg-fine">' + S('terms') + '</p>';
        } else {
          h += '<div><h1>' + esc(S('waitT')) + '</h1><p class="lead">' + esc(S('waitD')) + '</p></div><div class="lg-ind" role="progressbar" aria-label="' + esc(S('s_loading')) + '"></div>' +
            '<div class="hstack gap-2 wrap"><button class="btn btn--outline" type="button" data-a="browser">' + I('refresh') + esc(S('reopen')) + '</button><button class="btn btn--ghost" type="button" data-a="cancel">' + esc(S('cancel')) + '</button></div>' +
            '<button class="lg-link" style="text-align:left;font-size:var(--dsx-fs-dense)" type="button" data-a="code">' + esc(S('paste')) + '</button>' + (showCode ? codeBox() : '');
        }
        h += '<p class="lg-fine">' + I('lock', 14) + esc(S('secure')) + '</p></div></main>' +
          '<footer class="lg-foot"><span>' + esc(S('demoState')) + '</span><div class="seg" id="lg-seg">' + [['default', 's_default'], ['loading', 's_loading'], ['error', 's_error'], ['offline', 's_offline']].map(function (s) { return '<button type="button" data-s="' + s[0] + '" aria-pressed="' + (s[0] === st) + '">' + esc(S(s[1])) + '</button>'; }).join('') + '</div></footer></div>';
        el.innerHTML = h; var r = $('.lg', el); if (r) r.classList.toggle('is-xs', el.getBoundingClientRect().width < 560);
      }
      function codeBox() { return '<div class="field"><label for="lg-code">' + esc(S('codeLabel')) + '</label><div class="hstack gap-2"><input id="lg-code" class="input lg-code" placeholder="' + esc(S('codePh')) + '" maxlength="9" autocomplete="off" spellcheck="false"><button class="btn btn--primary" type="button" data-a="verify">' + esc(S('verify')) + '</button></div><span class="hint">' + esc(S('codeHint')) + '</span></div>'; }
      function set(s) { st = s; clearTimeout(timer); view(); if (s === 'loading') timer = setTimeout(function () { if (st === 'loading') { SC.toast({ title: SC.L('登录成功（演示）', 'Signed in (demo)'), tone: 'success' }); } }, 6000); }
      el.addEventListener('click', function (e) {
        var s = e.target.closest('[data-s]'); if (s) { set(s.dataset.s); return; }
        var a = e.target.closest('[data-a]'); if (!a) return;
        var act = a.dataset.a;
        if (act === 'browser') set('loading'); else if (act === 'cancel') set('default'); else if (act === 'code') { showCode = !showCode; view(); var c = $('#lg-code', el); if (c) c.focus(); }
        else if (act === 'verify') { var v = $('#lg-code', el).value.trim(); if (v.length < 4) { $('#lg-code', el).setAttribute('aria-invalid', 'true'); $('#lg-code', el).style.boxShadow = 'inset 0 0 0 1.5px var(--dsw-alias-state-error-primary)'; } else set('error'); }
        else if (act === 'check') set('default'); else if (act === 'sso') SC.toast({ title: SC.L('将跳转到企业 SSO', 'Redirecting to enterprise SSO'), tone: 'info' });
      });
      view(); var stop = watchWidth(el, 'lg');
      return function () { clearTimeout(timer); stop(); };
    }
  });

  /* ---------------------------------------------------- External-browser return page */
  SC.css('login-return', [
    '.rt{min-height:100%;display:flex;flex-direction:column;background:var(--dsw-alias-bg-base)}',
    '.rt-tabs{display:flex;justify-content:center;padding:12px 16px 0}.rt-tabs .seg{max-width:100%;overflow:auto;scrollbar-width:none}.rt-tabs .seg button{white-space:nowrap;flex:none}.rt.is-xs .rt-tabs{justify-content:flex-start}.rt.is-xs .rt-tabs .seg>button,.lg.is-xs .lg-foot .seg>button{min-height:44px}',
    '.rt-mid{flex:1;display:flex;align-items:center;justify-content:center;padding:24px 20px}.rt-col{width:100%;max-width:400px;display:flex;flex-direction:column;align-items:center;text-align:center;gap:14px}',
    '.rt-col h1{font-size:var(--dsx-fs-page);line-height:var(--dsx-lh-page);font-weight:var(--dsx-fw-semibold);margin:0}.rt-col p{margin:0;color:var(--dsw-alias-label-secondary)}.rt-col .ic--glyph{width:24px;height:24px;stroke-width:1.5}',
    '.rt-ok .ic--glyph{color:var(--dsw-alias-state-success-primary)}.rt-warn .ic--glyph{color:var(--dsw-alias-state-warn-primary)}.rt-bad .ic--glyph{color:var(--dsw-alias-state-error-primary)}.rt-info .ic--glyph{color:var(--dsw-alias-brand-accent)}',
    '.rt-check path{stroke-dasharray:24;stroke-dashoffset:24;animation:rt-draw .45s .1s var(--dsx-ease) forwards}@keyframes rt-draw{to{stroke-dashoffset:0}}',
    '.rt-count{width:160px}.rt-count .bar>i{transition:width .9s linear}.rt-col.is-closing{animation:rt-close .45s var(--dsx-ease) forwards}@keyframes rt-close{to{opacity:0;transform:translateY(6px)}}',
    '.rt-bigcode{font-family:var(--ds-font-family-code);font-size:var(--dsx-fs-display);line-height:var(--dsx-lh-display);letter-spacing:.18em;font-weight:var(--dsx-fw-semibold);padding:8px 0;user-select:all;font-variant-numeric:tabular-nums}',
    '.rt-small{font-size:var(--dsx-fs-meta);color:var(--dsw-alias-label-tertiary)}.rt-ind{width:160px}',
    '.rt.is-xs .btn{height:44px}.rt p{text-wrap:balance}@media (prefers-reduced-motion:reduce){.rt-col.is-closing{animation:none;opacity:0}}'
  ].join(''));

  SC.register({
    id: 'login-return', group: 'entry', icon: 'external-link', title: { zh: '浏览器登录返回页', en: 'Browser return page' }, desc: { zh: '外部浏览器完成登录后的返回页：等待、成功并自动关闭、过期、拒绝、超时、粘贴登录码', en: 'The page the external browser lands on: waiting, success with graceful close, expired, denied, timeout, paste-code fallback' }, keywords: 'return callback browser auth',
    render: function (el) {
      var st = 'wait', timer, left = 3;
      var TABS = [['wait', 'r_wait'], ['ok', 'r_ok'], ['exp', 'r_exp'], ['deny', 'r_deny'], ['to', 'r_to'], ['code', 'r_code']];
      function glyph(name, tone) { return '<span class="rt-' + tone + '">' + I(name, 24, 'ic--glyph') + '</span>'; }
      function body() {
        switch (st) {
          case 'wait': return glyph('hourglass', 'info') + '<h1>' + esc(S('verifying')) + '</h1><p>' + esc(S('verifyingD')) + '</p><div class="lg-ind rt-ind" role="progressbar"></div>';
          case 'ok': return '<span class="rt-ok"><svg class="ic ic--glyph rt-check" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg></span><h1>' + esc(S('okT')) + '</h1><p id="rt-d" class="num">' + esc(S('okD', { n: left })) + '</p><div class="rt-count"><div class="bar" id="rt-bar"><i style="width:' + (left / 3 * 100) + '%"></i></div></div><button class="btn btn--primary" type="button" data-a="close">' + esc(S('closeNow')) + '</button><p class="rt-small">' + esc(S('manual')) + '</p>';
          case 'closed': return glyph('check-circle', 'ok') + '<h1>' + esc(S('closed')) + '</h1><p>' + esc(S('closedD')) + '</p><button class="btn btn--outline" type="button" data-a="open">' + esc(S('openApp')) + '</button>';
          case 'exp': return glyph('hourglass', 'warn') + '<h1>' + esc(S('expT')) + '</h1><p>' + esc(S('expD')) + '</p><button class="btn btn--primary" type="button" data-a="open">' + esc(S('backApp')) + '</button>';
          case 'deny': return glyph('shield', 'bad') + '<h1>' + esc(S('denyT')) + '</h1><p>' + esc(S('denyD')) + '</p><button class="btn btn--outline" type="button" data-a="open">' + esc(S('backApp')) + '</button>';
          case 'to': return glyph('wifi-off', 'info') + '<h1>' + esc(S('toT')) + '</h1><p>' + esc(S('toD')) + '</p><div class="hstack gap-2 wrap" style="justify-content:center"><button class="btn btn--primary" type="button" data-a="retry">' + I('refresh') + esc(S('retryLink')) + '</button><button class="btn btn--ghost" type="button" data-a="code-tab">' + esc(S('r_code')) + '</button></div>';
          case 'code': return glyph('key', 'info') + '<h1>' + esc(S('codeT')) + '</h1><p>' + esc(S('codeD')) + '</p><div class="rt-bigcode" id="rt-code">8F3K-29QD</div><div class="hstack gap-3 wrap" style="justify-content:center"><button class="btn btn--primary" type="button" data-a="copy">' + I('copy') + esc(S('copy')) + '</button><span class="rt-small num">' + esc(S('expires')) + '</span></div>';
        }
      }
      function view() {
        el.innerHTML = '<div class="rt"><div class="rt-tabs"><div class="seg" id="rt-seg" role="group" aria-label="State">' + TABS.map(function (t) { return '<button type="button" data-s="' + t[0] + '" aria-pressed="' + (t[0] === st || (t[0] === 'ok' && st === 'closed')) + '">' + esc(S(t[1])) + '</button>'; }).join('') + '</div></div><main class="rt-mid"><div class="rt-col" id="rt-card" role="status" aria-live="polite">' + body() + '</div></main></div>';
        var r = $('.rt', el); if (r) r.classList.toggle('is-xs', el.getBoundingClientRect().width < 560);
      }
      function tick() {
        left--; var d = $('#rt-d', el), b = $('#rt-bar > i', el);
        if (left <= 0) { var c = $('#rt-card', el); if (c) c.classList.add('is-closing'); timer = setTimeout(function () { st = 'closed'; view(); }, 450); return; }
        if (d) d.textContent = S('okD', { n: left }); if (b) b.style.width = (left / 3 * 100) + '%';
        timer = setTimeout(tick, 1000);
      }
      function set(s) { clearTimeout(timer); st = s; left = 3; view(); if (s === 'ok') timer = setTimeout(tick, 1000); }
      el.addEventListener('click', function (e) {
        var s = e.target.closest('[data-s]'); if (s) { set(s.dataset.s); return; }
        var a = e.target.closest('[data-a]'); if (!a) return;
        var act = a.dataset.a;
        if (act === 'close') { left = 1; clearTimeout(timer); tick(); } else if (act === 'open') SC.go('login'); else if (act === 'retry') set('wait'); else if (act === 'code-tab') set('code');
        else if (act === 'copy') { try { navigator.clipboard.writeText('8F3K-29QD'); } catch (err) { /* clipboard unavailable on file://; toast still confirms the demo */ } SC.toast({ title: S('copied'), tone: 'success' }); }
      });
      set('wait'); timer = setTimeout(function () { if (st === 'wait') set('ok'); }, 1800);
      var stop = watchWidth(el, 'rt');
      return function () { clearTimeout(timer); stop(); };
    }
  });
})();
