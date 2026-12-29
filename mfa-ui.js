/* mfa-ui.js — two-step login (TOTP authenticator app) for ATB PRO. Uses the Supabase client that app.js shares as window.ctbSb.
   NOTE: this is the website part only. Server functions must also check aal2 before this protects against direct API calls. */
(function () {
  'use strict';
  var sb = null, box = null, btn = null, busy = false;
  var I = {
    bn: { on: '2FA চালু করুন', off: '2FA বন্ধ করুন', title: 'দুই-ধাপ যাচাই (2FA)', code: 'Authenticator অ্যাপের ৬ সংখ্যার কোড দিন', scan: 'Authenticator অ্যাপে QR স্ক্যান করুন, অথবা নিচের key বসান। ফোন হারানোর কথা ভেবে দ্বিতীয় ডিভাইসেও যোগ করুন।', open: 'এই ফোনের Authenticator অ্যাপে খুলুন', ok: 'যাচাই করুন', close: 'বন্ধ করুন', out: 'লগআউট', bad: 'ব্যর্থ: ', six: '৬ সংখ্যার কোড দিন।', done: '2FA চালু হয়েছে।', removed: '2FA বন্ধ হয়েছে।', ask: '2FA বন্ধ করতে এখনকার কোড দিন', np: 'নতুন পাসওয়ার্ড (কমপক্ষে ১০ অক্ষর)', np2: 'আবার লিখুন', short: 'কমপক্ষে ১০ অক্ষর, এবং দুটো ঘরে একই হতে হবে।', changed: 'পাসওয়ার্ড বদলানো হয়েছে।', save: 'পাসওয়ার্ড বদলান' },
    en: { on: 'Turn on 2FA', off: 'Turn off 2FA', title: 'Two-step verification (2FA)', code: 'Enter the 6-digit code from your authenticator app', scan: 'Scan the QR code in your authenticator app, or enter the key below. Add it to a second device in case you lose your phone.', open: 'Open in the authenticator app on this phone', ok: 'Verify', close: 'Close', out: 'Log out', bad: 'Failed: ', six: 'Enter the 6-digit code.', done: '2FA is on.', removed: '2FA is off.', ask: 'Enter a current code to turn off 2FA', np: 'New password (10 characters or more)', np2: 'Type it again', short: 'At least 10 characters, and both boxes must match.', changed: 'Password changed.', save: 'Change password' } };
  function T() { try { return I[localStorage.getItem('ctb-lang') === 'en' ? 'en' : 'bn']; } catch (e) { return I.bn; } }
  function el(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt !== undefined) e.textContent = txt; return e; }
  function input(type, ph, mode) { var i = el('input'); i.type = type; i.placeholder = ph; if (mode === 'code') { i.inputMode = 'numeric'; i.maxLength = 6; i.autocomplete = 'one-time-code'; } else i.autocomplete = 'new-password'; return i; }
  function close() { if (box) box.remove(); box = null; }
  function dialog(title) {
    close(); box = el('div', 'mfa-bg'); box.setAttribute('data-no-i18n', '');
    var p = el('div', 'mfa-p'); p.appendChild(el('h3', '', title)); box.appendChild(p); document.body.appendChild(box); return p;
  }
  function button(p, text, fn, plain) {
    var b = el('button', plain ? 'mfa-b plain' : 'mfa-b', text); b.type = 'button';
    b.onclick = function () {
      if (busy) return; busy = true; b.disabled = true;
      Promise.resolve().then(fn).catch(function (e) { say(p, T().bad + e.message); }).then(function () { busy = false; b.disabled = false; });
    };
    p.appendChild(b); return b;
  }
  function say(p, text) { var m = p.querySelector('.mfa-m'); if (!m) { m = el('div', 'mfa-m'); p.appendChild(m); } m.textContent = text; }
  function must(r) { if (r.error) throw r.error; return r.data; }
  function factors() { return sb.auth.mfa.listFactors().then(must); }
  function verified() { return factors().then(function (d) { return (d.totp || []).filter(function (f) { return f.status === 'verified'; }); }); }
  function needsCode() { return sb.auth.mfa.getAuthenticatorAssuranceLevel().then(must).then(function (d) { return d.nextLevel === 'aal2' && d.currentLevel !== 'aal2'; }); }
  function verify(factorId, code) { if (!/^\d{6}$/.test(code)) return Promise.reject(new Error(T().six)); return sb.auth.mfa.challengeAndVerify({ factorId: factorId, code: code }).then(must); }

  function askCode(title, after, canClose) {
    return verified().then(function (list) {
      if (!list.length) return after();
      var x = T(), p = dialog(title), i = input('text', '000000', 'code');
      p.appendChild(el('div', 'mfa-t', x.code)); p.appendChild(i);
      var go = button(p, x.ok, function () { return verify(list[0].id, i.value.trim()).then(function () { close(); return after(); }); });
      i.onkeydown = function (e) { if (e.key === 'Enter') go.click(); };
      if (canClose) button(p, x.close, close, true); else button(p, x.out, function () { return sb.auth.signOut().then(close); }, true);
      i.focus();
    });
  }
  function enroll() {
    return factors().then(function (d) {   // remove half-finished setups first
      return Promise.all((d.all || []).filter(function (f) { return f.status !== 'verified'; }).map(function (f) { return sb.auth.mfa.unenroll({ factorId: f.id }); }));
    }).then(function () { return sb.auth.mfa.enroll({ factorType: 'totp', friendlyName: 'ATB PRO ' + Date.now() }); }).then(must).then(function (f) {
      var x = T(), p = dialog(x.title), img = el('img', 'mfa-qr'), a = el('a', 'mfa-t', x.open), i = input('text', '000000', 'code');
      img.src = f.totp.qr_code; img.alt = 'QR'; a.href = f.totp.uri;
      p.appendChild(el('div', 'mfa-t', x.scan)); p.appendChild(img); p.appendChild(el('code', 'mfa-k', f.totp.secret)); p.appendChild(a);
      p.appendChild(el('div', 'mfa-t', x.code)); p.appendChild(i);
      button(p, x.ok, function () { return verify(f.id, i.value.trim()).then(function () { close(); alert(x.done); paint(); }); });
      button(p, x.close, function () { return sb.auth.mfa.unenroll({ factorId: f.id }).then(close); }, true);
    });
  }
  function disable() {
    var x = T();
    return askCode(x.ask, function () {
      return verified().then(function (list) { return Promise.all(list.map(function (f) { return sb.auth.mfa.unenroll({ factorId: f.id }).then(must); })); })
        .then(function () { return sb.auth.refreshSession(); }).then(function () { alert(x.removed); paint(); });
    }, true);
  }
  function newPassword() {
    var x = T(), p = dialog(x.save), a = input('password', x.np), b = input('password', x.np2);
    p.appendChild(a); p.appendChild(b);
    button(p, x.save, function () {
      if (a.value.length < 10 || a.value !== b.value) throw new Error(x.short);
      return sb.auth.updateUser({ password: a.value }).then(must).then(function () { close(); alert(x.changed); });
    });
    button(p, x.close, close, true);
  }
  function recover() { window.ctbRecovery = false; return askCode(T().title, newPassword, false); }   // code first, then the new password

  function paint() {
    var auth = document.getElementById('auth-btn'); if (!auth || !sb) return;
    sb.auth.getSession().then(function (r) {
      if (!r.data.session) { if (btn) btn.style.display = 'none'; return; }
      return verified().then(function (list) {
        if (!btn) { btn = el('button', 'mfa-open'); btn.type = 'button'; btn.setAttribute('data-no-i18n', ''); auth.insertAdjacentElement('afterend', btn); }
        btn.style.display = ''; btn.textContent = '🔐 ' + (list.length ? T().off : T().on);
        btn.onclick = function () { (list.length ? disable() : enroll()).catch(function (e) { alert(T().bad + e.message); }); };
      });
    }).catch(function () { /* offline: try again on the next auth event */ });
  }
  function gate() {
    if (window.ctbRecovery) { recover(); return; }
    needsCode().then(function (n) { if (n && !box) return askCode(T().title, paint, false); }).catch(function () {});
  }
  function start() {
    if (sb || !window.ctbSb) return; sb = window.ctbSb;
    var s = el('style'); s.textContent = '.mfa-bg{position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.92);display:flex;align-items:center;justify-content:center;padding:16px;overflow:auto}.mfa-p{width:100%;max-width:340px;max-height:100%;overflow:auto;background:#161a1e;color:#eaecef;border:1px solid #333;border-radius:12px;padding:16px;display:flex;flex-direction:column;gap:10px}.mfa-p h3{margin:0}.mfa-t{font-size:13px;color:#b7bdc6}.mfa-p input{font-size:18px;padding:10px;border-radius:8px;border:1px solid #444;background:#0b0e11;color:#eaecef}.mfa-qr{width:180px;height:180px;align-self:center;background:#fff;padding:8px;border-radius:8px}.mfa-k{font-size:13px;word-break:break-all;user-select:all}.mfa-b{padding:10px;border:0;border-radius:8px;background:#f0b90b;color:#111;font-weight:700}.mfa-b.plain{background:#2b3139;color:#eaecef}.mfa-m{color:#f6465d;font-size:13px}.mfa-open{font-size:12px;padding:6px 8px;margin-left:6px;border-radius:8px;border:1px solid rgba(128,128,128,.4);background:transparent;color:inherit}'; document.head.appendChild(s);
    if (window.CTBI18n) window.CTBI18n.onChange(paint);     // site language switched -> relabel the 2FA button
    sb.auth.onAuthStateChange(function (ev) { if (ev === 'TOKEN_REFRESHED') return; setTimeout(function () { paint(); gate(); }, 0); });
  }
  window.CTBMfa = { recover: function () { if (sb) recover(); } };
  window.addEventListener('ctb-sb', start); start();
})();
