/* Admin: pregledi i pozivi za poslednjih 30 dana ispod kartica ordinacija (pretraga, stranice gradova i opština).
   Ovaj fajl učitava SAMO js/main.js, i samo kad je u pregledaču prijavljen administrator (v. tamo). Obični posetioci ga ne
   preuzimaju i ne šalju nijedan upit. Brojevi se nikad ne upisuju u HTML stranica: dodaju se ovde, u pregledaču, posle provere.
   Provera: is_admin() u bazi (isto kao admin aplikacija), pa jedan poziv admin_clinic_stats_bulk za sve kartice na ekranu
   (najviše 200 id-jeva po pozivu; kartice koje su već učitane se ne traže ponovo). Greška = tiho se ne prikazuje ništa.
   Ništa tajno: samo prijavljena sesija i javni ključ. Zavisi od: js/main.js (NZAcct.getSb), migracije 170. */
(function(){
  'use strict';
  const DAYS = 30, CHUNK = 200;
  const ID = /^(imp|nova)-[a-z0-9-]{3,190}$/;
  const stats = new Map();      // id -> {v, c}
  const asked = new Set();      // id-jevi za koje je upit već poslat (uspeo ili ne): nema ponavljanja
  let sbc = null, dead = false, timer = null, running = false, again = false;

  const idOf = card => card.getAttribute('data-id') || card.getAttribute('data-cid') || '';

  function paint(card){
    const id = idOf(card), s = stats.get(id);
    if(!s) return;
    let row = card.querySelector(':scope > .adm-stat-row');
    if(!row){ row = document.createElement('div'); card.appendChild(row); }
    row.className = 'adm-stat-row' + (s.c > 0 ? ' has-calls' : (s.v === 0 && s.c === 0 ? ' is-zero' : ''));
    row.textContent = '\uD83D\uDC41 ' + s.v + ' \u00B7 \uD83D\uDCDE ' + s.c + ' \u00B7 ' + DAYS + ' dana';
    row.setAttribute('aria-label', 'Poslednjih ' + DAYS + ' dana: ' + s.v + ' pregleda, ' + s.c + ' poziva (vidi samo administrator)');
  }

  async function fetchChunk(ids){
    const r = await sbc.rpc('admin_clinic_stats_bulk', {p_clinic_ids: ids, p_days: DAYS});
    if(r.error || !Array.isArray(r.data)){
      const m = ((r.error && r.error.message) || '') + ' ' + ((r.error && r.error.code) || '');
      if(/not_admin|PGRST202|42883|admin_clinic_stats_bulk|42501/.test(m)) dead = true;   // nije admin ili migracija nije primenjena: ne pokušavaj ponovo
      return;
    }
    ids.forEach(id => stats.set(id, {v: 0, c: 0}));   // ordinacije bez redova u bazi = 0 i 0
    r.data.forEach(x => { if(x && stats.has(x.clinic_id)) stats.set(x.clinic_id, {v: Number(x.pregledi) || 0, c: Number(x.pozivi) || 0}); });
  }

  // Učitava brojke za zadate id-jeve (najviše CHUNK po pozivu, do 4 poziva istovremeno); već tražene se preskaču.
  async function loadIds(ids){
    const need = [];
    ids.forEach(id => { if(ID.test(id) && !asked.has(id) && need.indexOf(id) < 0) need.push(id); });
    const parts = [];
    for(let i = 0; i < need.length; i += CHUNK) parts.push(need.slice(i, i + CHUNK));
    parts.forEach(part => part.forEach(id => asked.add(id)));
    let next = 0;
    const worker = async () => {
      while(next < parts.length && !dead){
        const part = parts[next++];
        try{ await fetchChunk(part); }catch(e){}
      }
    };
    await Promise.all([worker(), worker(), worker(), worker()]);
    return need.length;
  }

  // Sortiranje pretrage "Najviše pregleda": ordinacije bez brojki se računaju kao 0 i 0
  const num = id => stats.get(id) || {v: 0, c: 0};
  window.NZAdminStats = { cmp: (a, b) => { const x = num(a), y = num(b); return (y.v - x.v) || (y.c - x.c); } };

  async function run(){
    if(dead || !sbc) return;
    if(running){ again = true; return; }
    running = true;
    try{
      const ids = Array.from(document.querySelectorAll('.clinic-card')).map(idOf);
      await loadIds(ids);
      if(!dead) document.querySelectorAll('.clinic-card').forEach(paint);
      // izabrano sortiranje po pregledima: brojke za sve ordinacije u rezultatu (ne samo za prikazane kartice)
      const sel = document.getElementById('sortSelect');
      if(!dead && sel && sel.value === 'views' && typeof getFilteredClinics === 'function' && typeof applyFilters === 'function'){
        sel.disabled = true;
        let added = 0;
        try{ added = await loadIds(getFilteredClinics().map(c => c.id)); }catch(e){}
        sel.disabled = false;
        if(added > 0) applyFilters(false);   // ponovo poređa; kartice se iscrtavaju iznova pa red dobijaju iz keša
      }
    }catch(e){}
    running = false;
    if(again){ again = false; schedule(); }
  }
  function schedule(){ if(dead) return; clearTimeout(timer); timer = setTimeout(run, 250); }

  async function start(){
    const A = window.NZAcct;
    if(!A || typeof A.getSb !== 'function') return;
    sbc = await A.getSb();
    if(!sbc) return;
    let session = null;
    try{ const r = await sbc.auth.getSession(); session = r.data && r.data.session; }catch(e){}
    if(!session || !session.user) return;
    const ck = 'nz_adm_ok_' + session.user.id;
    let ok = false;
    try{ ok = sessionStorage.getItem(ck) === '1'; }catch(e){}
    if(!ok){
      const r = await sbc.rpc('is_admin');
      if(r.error || r.data !== true){
        try{ localStorage.removeItem('nz_adm_v1'); }catch(e){}   // znak je zastareo
        return;
      }
      try{ sessionStorage.setItem(ck, '1'); }catch(e){}
    }
    // admin: dodatno sortiranje u pretrazi (samo kad stranica ima izbor sortiranja)
    const sort = document.getElementById('sortSelect');
    if(sort && !sort.querySelector('option[value="views"]')){
      const o = document.createElement('option'); o.value = 'views'; o.textContent = 'Najviše pregleda (admin, 30 dana)';
      sort.appendChild(o);
      sort.addEventListener('change', () => { if(sort.value === 'views') schedule(); });
    }
    // kartice se iscrtavaju iznova (učitaj još, filteri, sortiranje): nove kartice se prate posmatračem promena
    new MutationObserver(schedule).observe(document.body, {childList: true, subtree: true});
    run();
  }
  start().catch(() => {});
})();
