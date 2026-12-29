// অ্যাডমিন প্যানেল: Auto-Exit-এর মান হাতে কমানো/বাড়ানো
(function () {
  const panel = document.getElementById('admin-panel'); if (!panel) return;
  const F = [['be_r', 'Break-even কখন (R)', 0.3, 5, 1], ['partial_r', 'আংশিক ক্লোজ কখন (R)', 0.3, 8, 1.5],
    ['partial_pct', 'আংশিক ক্লোজ কত (%)', 10, 90, 50], ['trail_r', 'Trailing শুরু (R)', 0.5, 10, 2]];
  const box = document.createElement('div');
  box.innerHTML = '<h3>Auto-Exit মান (সব ইউজারের জন্য)</h3>' +
    F.map(f => `<label style="display:block;margin:6px 0">${f[1]}<input type="number" step="0.1" min="${f[2]}" max="${f[3]}" id="xr-${f[0]}"></label>`).join('') +
    '<button type="button" id="xr-load">বর্তমান মান দেখুন</button> <button type="button" id="xr-def">আগের মান বসান</button> <button type="button" class="button-primary" id="xr-save" disabled>সংরক্ষণ</button><div id="xr-msg" class="notice"></div>';
  panel.appendChild(box);
  const $x = id => document.getElementById(id), say = t => { $x('xr-msg').textContent = t; };
  async function call(p) {
    const { data, error } = await window.ctbSb.rpc('atb_exit_cfg', { p });
    if (error) throw new Error(error.message);
    F.forEach(f => { $x('xr-' + f[0]).value = Number(data[f[0]]); });
    $x('xr-save').disabled = false;
  }
  $x('xr-load').onclick = () => call(null).then(() => say('বর্তমান মান দেখানো হচ্ছে।')).catch(e => say(e.message));
  $x('xr-def').onclick = () => { F.forEach(f => { $x('xr-' + f[0]).value = f[4]; }); say('আগের মান বসানো হয়েছে। চালু করতে “সংরক্ষণ” চাপুন।'); };
  $x('xr-save').onclick = () => {
    const p = {};
    for (const f of F) { const v = Number($x('xr-' + f[0]).value); if (!(v >= f[2] && v <= f[3])) return say(`${f[1]}: ${f[2]} থেকে ${f[3]} এর মধ্যে দিন`); p[f[0]] = v; }
    if (!confirm('খোলা পজিশনেও নতুন মান লাগবে। সংরক্ষণ করবেন?')) return;
    call(p).then(() => say('সংরক্ষণ হয়েছে।')).catch(e => say(e.message));
  };
})();
