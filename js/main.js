/* Link za oporavak/postavljanje lozinke (Supabase) stiže na adresu sajta sa #access_token=...&type=recovery.
   Ako ga nađemo na bilo kojoj stranici osim admin.html, odmah preusmeravamo na /admin.html sa istim hash-om.
   Hash se nigde ne beleži ni ne šalje. */
(function(){
  try{
    var h = location.hash;
    if(h && /(^#|&)type=recovery(&|$)/.test(h)){
      if(!/\/admin\.html$/.test(location.pathname)) location.replace('/admin.html' + h);
      else window.NZ_RECOVERY = true;   // admin.js ga čita; Supabase biblioteka čisti hash čim se učita
    }
    if(h && /(^#|&)error_code=otp_expired(&|$)/.test(h)) window.NZ_LINK_EXPIRED = true;
  }catch(e){}
})();

/* Zajednička logika: mobilni meni, footer godina, i sadržaj početne strane. */

document.addEventListener('DOMContentLoaded', () => {
  // Mobilni meni
  const burger = document.getElementById('burgerBtn');
  const mobileNav = document.getElementById('mobileNav');
  if(burger && mobileNav){
    burger.addEventListener('click', () => {
      mobileNav.classList.toggle('open');
      burger.innerHTML = mobileNav.classList.contains('open') ? ICONS.close : ICONS.menu;
    });
    mobileNav.querySelectorAll('a').forEach(a=>{
      a.addEventListener('click', ()=>{
        mobileNav.classList.remove('open');
        burger.innerHTML = ICONS.menu;
      });
    });
  }

  // Footer godina
  document.querySelectorAll('[data-year]').forEach(el => el.textContent = new Date().getFullYear());

  // Popuni ikone sa data-icon atributom
  document.querySelectorAll('[data-icon]').forEach(el=>{
    const name = el.getAttribute('data-icon');
    if(ICONS[name]) el.innerHTML = ICONS[name];
  });
});


/* ---------------------------------------------------------------------------------------------------------
   Prijava za ordinacije u zaglavlju (ikonica osobe + stavke u mobilnom meniju).
   Supabase se NE učitava pri otvaranju stranice: samo ako je sesija već sačuvana u pregledaču (tada u pauzi, posle
   učitavanja stranice) ili kad korisnik dodirne ikonicu. Do tada je to običan link na prijavu (moj-nalog.html).
   Ništa tajno: koristi se samo javni (publishable) ključ iz js/supabase-config.js. Admin se ovde ne pominje. */
(function(){
  const SB_CDN = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.118.0/dist/umd/supabase.js';
  const SB_SRI = 'sha384-TcHRA3zBbn+Lexh5n+Oil4guNPOS3rjNDpGRAN46u/s/mB2IZ50ceC6TYDU2yvgK';
  const btn = () => document.getElementById('acctBtn');

  function storedSession(){
    try{
      for(let i = 0; i < localStorage.length; i++){
        const k = localStorage.key(i);
        if(/^sb-[a-z0-9]+-auth-token$/.test(k)){
          const v = JSON.parse(localStorage.getItem(k) || 'null');
          if(v && (v.refresh_token || v.access_token)) return true;
        }
      }
    }catch(e){}
    return false;
  }
  let loggedIn = storedSession();

  function addScript(src, integrity){
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = src; s.async = false;
      if(integrity){ s.integrity = integrity; s.crossOrigin = 'anonymous'; }
      s.onload = () => res(); s.onerror = () => rej(new Error('load ' + src));
      document.head.appendChild(s);
    });
  }
  let sbPromise = null;
  function getSb(){
    if(sbPromise) return sbPromise;
    sbPromise = (async () => {
      try{
        if(typeof sb !== 'undefined' && sb) return sb;
        if(typeof supabase === 'undefined') await addScript(SB_CDN, SB_SRI);
        if(typeof SUPABASE_URL === 'undefined') await addScript('/js/supabase-config.js');
        if(typeof sb === 'undefined') await addScript('/js/supabase-client.js');
        return (typeof sb !== 'undefined' && sb) ? sb : null;
      }catch(e){ sbPromise = null; return null; }
    })();
    return sbPromise;
  }

  function paint(){
    const b = btn(); if(!b) return;
    const dot = document.getElementById('acctDot');
    b.setAttribute('aria-label', loggedIn ? 'Prijava za ordinacije (prijavljeni ste)' : 'Prijava za ordinacije');
    if(dot) dot.hidden = !loggedIn;
    // jedna stavka u meniju: "Za ordinacije" (prijavljen: "Moja ordinacija")
    document.querySelectorAll('a.nav-cta').forEach(a => { a.textContent = loggedIn ? 'Moja ordinacija' : 'Za ordinacije'; });
  }

  const pop = () => document.getElementById('acctPop');
  function closePop(){ const p = pop(), b = btn(); if(p) p.hidden = true; if(b) b.setAttribute('aria-expanded', 'false'); }
  function openPop(){ const p = pop(), b = btn(); if(p){ p.hidden = false; if(b) b.setAttribute('aria-expanded', 'true'); } }
  function setPop(nodes){ const p = pop(); if(!p) return; p.textContent = ''; nodes.forEach(n => p.appendChild(n)); }
  const mk = (tag, cls, text) => { const e = document.createElement(tag); if(cls) e.className = cls; if(text != null) e.textContent = text; return e; };

  async function signOut(){
    const c = await getSb();
    try{ if(c) await c.auth.signOut(); }catch(e){}
    loggedIn = false; paint(); closePop();
    // stranice vlasnika (Moj nalog, izmena profila) same reaguju na SIGNED_OUT; na ostalim ostajemo gde jesmo
  }
  function logoutBtn(){ const b = mk('button', 'acct-pop-item', 'Odjavi se'); b.type = 'button'; b.addEventListener('click', signOut); return b; }

  // Ordinacije prijavljenog naloga: {state:'nosession'|'unavailable'|'error'|'ok', ids}
  async function resolveClinics(){
    const c = await getSb();
    if(!c) return { state: 'unavailable', ids: [] };
    let session = null;
    try{ const r = await c.auth.getSession(); session = r.data && r.data.session; }catch(e){}
    if(!session){ loggedIn = false; paint(); return { state: 'nosession', ids: [] }; }
    const { data, error } = await c.from('claims').select('clinic_id').eq('status', 'verified');
    if(error) return { state: 'error', ids: [] };
    return { state: 'ok', ids: Array.from(new Set((data || []).map(r => r.clinic_id))) };
  }
  window.NZAcct = { isLoggedIn: () => loggedIn, resolveClinics, getSb };

  /* Admin: brojke pregleda i poziva ispod kartica ordinacija (js/admin-cards.js).
     Ništa se ne učitava i ne šalje dok nije prijavljen administrator: potreban je zapamćen znak administratora
     (admin aplikacija ga postavlja posle provere is_admin) koji odgovara sačuvanoj sesiji. Neprijavljeni posetioci i
     obični nalozi ne preuzimaju taj fajl i ne šalju nijedan dodatni upit. Pravu proveru radi baza (is_admin()). */
  (function(){
    function storedUserId(){
      try{
        for(let i = 0; i < localStorage.length; i++){
          const k = localStorage.key(i);
          if(/^sb-[a-z0-9]+-auth-token$/.test(k)){
            const v = JSON.parse(localStorage.getItem(k) || 'null');
            if(v && v.user && v.user.id) return String(v.user.id);
          }
        }
      }catch(e){}
      return '';
    }
    let hint = '';
    try{ hint = localStorage.getItem('nz_adm_v1') || ''; }catch(e){}
    if(!hint || storedUserId() !== hint) return;
    const go = () => {
      const search = /\/pretraga(\.html)?\/?$/.test(location.pathname);   // Netlify skraćuje adresu (bez .html)
      if(!search && !document.querySelector('.clinic-card[data-cid]')) return;
      addScript('/js/admin-cards.js').catch(() => {});
    };
    const start = () => { if('requestIdleCallback' in window) requestIdleCallback(go, {timeout: 4000}); else setTimeout(go, 2000); };
    if(document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
  })();

  // "Moja ordinacija": jedna → izmena profila; više → spisak (Moj nalog); nijedna → poruka
  async function myClinic(){
    openPop();
    setPop([mk('p', 'acct-pop-msg', 'Učitavanje…')]);
    const r = await resolveClinics();
    if(r.state === 'unavailable'){ setPop([mk('p', 'acct-pop-msg', 'Prijava trenutno nije dostupna. Pokušajte ponovo.'), logoutBtn()]); return; }
    if(r.state === 'nosession'){ location.href = '/moj-nalog.html'; return; }
    if(r.state === 'error'){ setPop([mk('p', 'acct-pop-msg', 'Podaci trenutno nisu dostupni. Pokušajte ponovo kasnije.'), logoutBtn()]); return; }
    const ids = r.ids;
    if(ids.length === 1){ location.href = '/izmena-profila.html?id=' + encodeURIComponent(ids[0]); return; }
    if(ids.length > 1){ location.href = '/moj-nalog.html'; return; }
    const a = mk('a', 'acct-pop-item', 'Pronađi svoju ordinaciju'); a.href = '/pretraga.html';
    setPop([mk('p', 'acct-pop-msg', 'Nijedna ordinacija još nije na vašem nalogu. Pronađite je i na njenoj stranici kliknite „Ovo je moja ordinacija“.'), a, logoutBtn()]);
  }

  function showMenu(){
    const mobileNav = document.getElementById('mobileNav');
    if(mobileNav && mobileNav.classList.contains('open')) mobileNav.classList.remove('open');
    const mine = mk('button', 'acct-pop-item', 'Moja ordinacija'); mine.type = 'button'; mine.addEventListener('click', myClinic);
    setPop([mine, logoutBtn()]);
    openPop();
  }

  document.addEventListener('DOMContentLoaded', () => {
    const b = btn(); if(!b) return;
    const dot = document.getElementById('acctDot');
    b.innerHTML = (typeof ICONS !== 'undefined' && ICONS.user) ? ICONS.user : '';
    if(dot) b.appendChild(dot);
    paint();
    b.addEventListener('click', () => {
      if(!loggedIn){ location.href = '/moj-nalog.html'; return; }
      const p = pop(); if(p && !p.hidden){ closePop(); return; }
      showMenu();
    });
    document.querySelectorAll('a.nav-cta').forEach(a => a.addEventListener('click', e => {
      if(!loggedIn) return;   // neprijavljen: običan link na stranicu "Za ordinacije"
      e.preventDefault();
      const m = document.getElementById('mobileNav'); if(m) m.classList.remove('open');
      const bg = document.getElementById('burgerBtn'); if(bg && typeof ICONS !== 'undefined') bg.innerHTML = ICONS.menu;
      myClinic();
    }));
    document.addEventListener('click', e => { const p = pop(); if(p && !p.hidden && !p.contains(e.target) && !b.contains(e.target) && !(e.target.closest && e.target.closest('a.nav-cta'))) closePop(); });
    document.addEventListener('keydown', e => { if(e.key === 'Escape'){ const p = pop(); if(p && !p.hidden){ closePop(); b.focus(); } } });
    if(loggedIn){
      // sesija je već sačuvana: proveri je u pauzi, da znak ne ostane ako je istekla
      const verify = () => getSb().then(async c => {
        if(!c) return;
        try{ const r = await c.auth.getSession(); loggedIn = !!(r.data && r.data.session); }catch(e){}
        paint();
        c.auth.onAuthStateChange(evt => { if(evt === 'SIGNED_OUT'){ loggedIn = false; paint(); closePop(); } else if(evt === 'SIGNED_IN'){ loggedIn = true; paint(); } });
      });
      if('requestIdleCallback' in window) requestIdleCallback(verify, {timeout: 4000}); else setTimeout(verify, 2500);
    }
  });
})();

/* Logika početne stranice je u js/home.js. */

/* Dugme "Na vrh": pojavljuje se posle skrolovanja, na svim stranicama koje učitavaju main.js. */
document.addEventListener('DOMContentLoaded', () => {
  const b = document.createElement('button');
  b.type = 'button'; b.className = 'to-top'; b.hidden = true;
  b.setAttribute('aria-label', 'Na vrh stranice'); b.title = 'Na vrh';
  b.innerHTML = '<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 19V5M5 12l7-7 7 7"/></svg>';
  document.body.appendChild(b);
  let on = false;
  const upd = () => { const s = window.scrollY > 700; if(s !== on){ on = s; b.hidden = false; b.classList.toggle('is-on', s); if(!s) setTimeout(() => { if(!on) b.hidden = true; }, 200); } };
  window.addEventListener('scroll', upd, {passive:true});
  b.addEventListener('click', () => window.scrollTo({top:0, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'}));
});
