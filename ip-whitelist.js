// VPS IP Whitelist: IP আসে 'vps-ip' Edge Function থেকে (লগইন করা ইউজার)
(function(){
  const $=id=>document.getElementById(id);
  let ip='', seq=0;
  const msg=(t,c)=>{ const e=$('ipw-msg'); e.textContent=t; e.className='notice '+(c||''); };
  const clear=t=>{ ip=''; $('ipw-ip').textContent='—'; $('ipw-copy').disabled=true; msg(t); };
  async function load(session){
    const n=++seq;
    if(!session) return clear('IP দেখতে লগইন করুন।');
    clear('IP আনা হচ্ছে…');
    try{
      const {data,error}=await window.ctbSb.functions.invoke('vps-ip');
      if(n!==seq) return;
      if(error||!data||!data.ip) throw 0;
      ip=data.ip; $('ipw-ip').textContent=ip; $('ipw-copy').disabled=false;
      if(data.ready) msg('এই IP আপনার Exchange API Key-র whitelist-এ যোগ করুন।','green');
      else msg('⚠ এখনই whitelist করবেন না। সার্ভার পুরোপুরি চালু হওয়ার আগে করলে Key যাচাই ও অর্ডার আটকে যেতে পারে।','red');
    }catch(e){ if(n===seq) msg('IP আনা যায়নি। পরে আবার চেষ্টা করুন।','red'); }
  }
  function hook(){
    window.ctbSb.auth.onAuthStateChange((ev,s)=>{ if(ev!=='TOKEN_REFRESHED') setTimeout(()=>load(s),0); });
  }
  if(window.ctbSb) hook(); else window.addEventListener('ctb-sb',hook,{once:true});
  $('ipw-copy').addEventListener('click',async()=>{
    try{ await navigator.clipboard.writeText(ip); $('ipw-copy').textContent='Copied ✓'; setTimeout(()=>$('ipw-copy').textContent='Copy',1500); }
    catch(e){ msg('Copy হয়নি। IP-র উপর চেপে ধরে নিজে copy করুন।','red'); }
  });
})();
