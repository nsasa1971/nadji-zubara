/* Javni profili ordinacija (Supabase, samo čitanje, publishable ključ).
   Deli ga profile-overrides.js (dinamičke stranice) i seo-overlay.js (statične SEO stranice).
   Podaci stižu običnim fetch-om ka PostgREST adresi (bez Supabase biblioteke) i ponovo se
   proveravaju/čiste na klijentu, bez obzira na CHECK ograničenja u bazi.
   Zavisi od: supabase-config.js, safe.js (safeUrl). */
const PF = (function(){
  const HOURS_KEYS = ['mon','tue','wed','thu','fri','sat','sun'];
  const SOCIAL_KEYS = ['facebook','instagram','linkedin','tiktok','youtube'];
  const PROFILE_COLS = 'clinic_id,phones,hours,services,description,website,socials,name,address,team_public,updated_at,price_list,custom_services,price_list_updated_at';
  // fiksna lista kategorija cenovnika (ista kao u bazi i u formi vlasnika)
  const PRICE_CATEGORIES = ['Opšta stomatologija','Dečja stomatologija','Ortodoncija','Protetika','Hirurgija','Implantologija','Parodontologija','Endodoncija','Estetska stomatologija','Preventiva i higijena','Ostalo'];
  const SIGN_TTL_S = 3600;

  function configured(){ return typeof SUPABASE_URL !== 'undefined' && typeof SUPABASE_PUBLISHABLE_KEY !== 'undefined'; }

  function text(s, min, max){
    if(typeof s !== 'string') return '';
    const t = s.trim();
    return (t.length >= min && t.length <= max) ? t : '';
  }

  // Telefon u obliku +381 XX XXXXXXX (8–10 cifara posle pozivnog broja); inače ''.
  function normalizePhone(p){
    if(typeof p !== 'string' || p.length > 30) return '';
    let d = p.replace(/[^0-9+]/g, '');
    if(d.startsWith('00381')) d = '+' + d.slice(2);
    else if(d.startsWith('381')) d = '+' + d;
    else if(d.startsWith('0')) d = '+381' + d.slice(1);
    if(!/^\+381[0-9]{8,10}$/.test(d)) return '';
    const rest = d.slice(4);
    return '+381 ' + rest.slice(0, 2) + ' ' + rest.slice(2);
  }

  // Čisti jedan red iz profile_overrides; vraća samo ispravna polja.
  function cleanProfile(r){
    if(!r || typeof r !== 'object' || typeof r.clinic_id !== 'string') return null;
    const o = {id: r.clinic_id};
    const name = text(r.name, 2, 150); if(name) o.name = name;
    const address = text(r.address, 3, 200); if(address) o.address = address;
    if(Array.isArray(r.phones)){
      const ph = []; r.phones.slice(0, 3).forEach(p => { const n = normalizePhone(p); if(n && ph.indexOf(n) < 0) ph.push(n); });
      if(ph.length) o.phones = ph;
    }
    if(r.hours && typeof r.hours === 'object' && !Array.isArray(r.hours)){
      const h = {}; let n = 0;
      HOURS_KEYS.forEach(k => { const t = text(r.hours[k], 1, 60); if(t){ h[k] = t; n++; } });
      if(n) o.hours = h;
    }
    if(Array.isArray(r.services)){
      const s = r.services.filter(x => typeof x === 'string' && x.length <= 80).slice(0, 40);
      if(s.length) o.services = s;
    }
    const description = text(r.description, 1, 1000); if(description) o.description = description;
    if(typeof r.website === 'string' && r.website.length <= 300){ const u = safeUrl(r.website); if(u) o.website = u; }
    if(r.socials && typeof r.socials === 'object' && !Array.isArray(r.socials)){
      const so = {}; let n = 0;
      SOCIAL_KEYS.forEach(k => { if(typeof r.socials[k] === 'string' && r.socials[k].length <= 300){ const u = safeUrl(r.socials[k]); if(u){ so[k] = u; n++; } } });
      if(n) o.socials = so;
    }
    if(Array.isArray(r.team_public)){
      const t = [];
      r.team_public.slice(0, 30).forEach(m => {
        if(!m || typeof m !== 'object') return;
        const nm = text(m.name, 1, 100); if(!nm) return;
        const role = text(m.role, 1, 100);
        t.push(role ? {name: nm, role} : {name: nm});
      });
      if(t.length) o.team = t;
    }
    // cenovnik: do 100 stavki {kategorija, naziv, cena (ceo broj ili null), od}; neispravne stavke se odbacuju
    if(Array.isArray(r.price_list)){
      const pl = [];
      r.price_list.slice(0, 100).forEach(it => {
        if(!it || typeof it !== 'object') return;
        const kat = PRICE_CATEGORIES.indexOf(it.kategorija) >= 0 ? it.kategorija : '';
        const naziv = text(it.naziv, 1, 80);
        if(!kat || !naziv) return;
        let cena = null;
        if(it.cena !== null && it.cena !== undefined){
          if(typeof it.cena !== 'number' || !Number.isInteger(it.cena) || it.cena < 0 || it.cena > 10000000) return;
          cena = it.cena;
        }
        pl.push({kategorija: kat, naziv, cena, od: it.od === true});
      });
      if(pl.length){
        o.priceList = pl;
        const d = r.price_list_updated_at ? new Date(r.price_list_updated_at) : null;
        if(d && !isNaN(d.getTime())) o.priceListUpdated = d.toISOString();
      }
    }
    if(Array.isArray(r.custom_services)){
      const cs = r.custom_services.filter(x => typeof x === 'string').map(x => x.trim()).filter(x => x.length >= 1 && x.length <= 60).slice(0, 10);
      if(cs.length) o.customServices = cs;
    }
    return o;
  }

  function get(path, signal){
    return fetch(SUPABASE_URL + path, {headers:{apikey: SUPABASE_PUBLISHABLE_KEY, Accept:'application/json'}, signal})
      .then(r => { if(!r.ok) throw new Error('http ' + r.status); return r.json(); });
  }

  // Sve objavljene profile (RLS vraća samo status = 'published'). {clinic_id: očišćen profil}
  function fetchProfiles(signal){
    return get('/rest/v1/profile_overrides?select=' + PROFILE_COLS + '&limit=1000', signal).then(rows => {
      const map = {};
      (Array.isArray(rows) ? rows : []).forEach(r => { const p = cleanProfile(r); if(p) map[p.id] = p; });
      return map;
    });
  }

  // Odobrene fotografije: {clinic_id: [putanje po redosledu]} (logo se ne računa; kind kolona postoji posle migracije 70)
  function fetchImages(signal){
    const base = '/rest/v1/clinic_images?select=clinic_id,storage_path&status=eq.approved&order=position.asc,created_at.asc&limit=1000';
    return get(base + '&kind=eq.photo', signal).catch(() => get(base, signal)).then(rows => {
      const map = {};
      (Array.isArray(rows) ? rows : []).forEach(r => {
        if(typeof r.clinic_id === 'string' && typeof r.storage_path === 'string' &&
           /^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+\.(jpe?g|png|webp)$/.test(r.storage_path)){
          (map[r.clinic_id] = map[r.clinic_id] || []).push(r.storage_path);
        }
      });
      return map;
    });
  }

  // Odobreni logoi i naslovne slike: {logos:{clinic_id: putanja}, covers:{clinic_id: putanja}}. RLS vraća samo aktivne profile.
  // Bez kolone kind (pre migracije 70) = nema ni jednih ni drugih.
  function fetchBrand(signal){
    return get('/rest/v1/clinic_images?select=clinic_id,storage_path,kind&kind=in.(logo,cover)&status=eq.approved&limit=3000', signal).then(rows => {
      const out = {logos:{}, covers:{}};
      (Array.isArray(rows) ? rows : []).forEach(r => {
        if(typeof r.clinic_id !== 'string' || typeof r.storage_path !== 'string') return;
        if(r.kind === 'logo' && /^[A-Za-z0-9._-]+\/logo-[A-Za-z0-9._-]+\.(jpe?g|png|webp)$/.test(r.storage_path)) out.logos[r.clinic_id] = r.storage_path;
        else if(r.kind === 'cover' && /^[A-Za-z0-9._-]+\/cover-[A-Za-z0-9._-]+\.(jpe?g|png|webp)$/.test(r.storage_path)) out.covers[r.clinic_id] = r.storage_path;
      });
      return out;
    }).catch(() => ({logos:{}, covers:{}}));
  }

  /* Logo: uklanjanje praznih margina (providnih ili jednobojnih), da logo popuni okvir umesto da lebdi u sredini velike slike.
     logoBounds vraća pravougaonik sa sadržajem (uz malu marginu) ili null kad nema šta da se skrati ili pozadina nije jasna
     (uglovi nisu providni ni približno iste boje). Isto se koristi pri otpremanju (owner-form.js) i pri prikazu starijih logoa. */
  function logoBounds(data, w, h){
    if(!data || w < 8 || h < 8) return null;
    const at = (x, y) => { const i = (y * w + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]]; };
    const corners = [at(0, 0), at(w - 1, 0), at(0, h - 1), at(w - 1, h - 1)];
    const dist = (a, b) => Math.abs(a[0] - b[0]) + Math.abs(a[1] - b[1]) + Math.abs(a[2] - b[2]);
    const transparentBg = corners.every(c => c[3] < 16);
    const opaqueBg = !transparentBg && corners.every(c => c[3] >= 200 && dist(c, corners[0]) <= 36);
    if(!transparentBg && !opaqueBg) return null;
    const bg = corners[0];
    const isBg = (i) => data[i + 3] < 16 || (opaqueBg && Math.abs(data[i] - bg[0]) + Math.abs(data[i + 1] - bg[1]) + Math.abs(data[i + 2] - bg[2]) <= 36);
    // red/kolona sadrže sadržaj tek ako ima bar 2 piksela koja nisu pozadina (otporno na usamljen šum)
    const rowHas = y => { let n = 0; for(let x = 0; x < w; x++){ if(!isBg((y * w + x) * 4) && ++n >= 2) return true; } return false; };
    const colHas = x => { let n = 0; for(let y = 0; y < h; y++){ if(!isBg((y * w + x) * 4) && ++n >= 2) return true; } return false; };
    let y0 = 0, y1 = h - 1, x0 = 0, x1 = w - 1;
    while(y0 < y1 && !rowHas(y0)) y0++;
    while(y1 > y0 && !rowHas(y1)) y1--;
    while(x0 < x1 && !colHas(x0)) x0++;
    while(x1 > x0 && !colHas(x1)) x1--;
    const cw = x1 - x0 + 1, ch = y1 - y0 + 1;
    if(cw < 4 || ch < 4) return null;
    const pad = Math.max(2, Math.round(Math.max(cw, ch) * 0.03));
    const x = Math.max(0, x0 - pad), y = Math.max(0, y0 - pad);
    const rw = Math.min(w, x1 + pad + 1) - x, rh = Math.min(h, y1 + pad + 1) - y;
    if(rw >= w * 0.94 && rh >= h * 0.94) return null;   // nema se šta skratiti
    return {x, y, w: rw, h: rh};
  }
  // isto za učitanu sliku (ImageBitmap ili <img>): vraća pravougaonik ili null
  function logoRect(src, w, h){
    if(!w || !h || w * h > 16e6) return null;
    try{
      const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d', {willReadFrequently:true}); ctx.drawImage(src, 0, 0);
      return logoBounds(ctx.getImageData(0, 0, w, h).data, w, h);
    }catch(e){ return null; }
  }
  // starija slika sa prazninom (već otpremljen logo): skratite je pri prikazu; bilo koja greška = original
  const trimCache = {};
  function trimLogo(url){
    if(trimCache[url]) return trimCache[url];
    trimCache[url] = fetch(url).then(r => r.ok ? r.blob() : Promise.reject(new Error('http'))).then(b => createImageBitmap(b)).then(bmp => {
      const w = bmp.width, h = bmp.height;
      const r = logoRect(bmp, w, h);
      if(!r) return url;
      const out = document.createElement('canvas'); out.width = r.w; out.height = r.h;
      out.getContext('2d').drawImage(bmp, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
      const du = out.toDataURL('image/webp', 0.92);
      return /^data:image\//.test(du) ? du : url;
    }).catch(() => url);
    return trimCache[url];
  }

  // Potpisani URL-ovi (privatan bucket); keš u memoriji dok ne isteknu.
  const urlCache = {};
  function signUrls(paths){
    const now = Date.now();
    const need = Array.from(new Set(paths)).filter(p => !(urlCache[p] && urlCache[p].exp > now));
    const done = () => { const o = {}; paths.forEach(p => { if(urlCache[p]) o[p] = urlCache[p].url; }); return o; };
    if(!need.length || !configured()) return Promise.resolve(done());
    return fetch(SUPABASE_URL + '/storage/v1/object/sign/clinic-images', {
      method:'POST', headers:{apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type':'application/json'},
      body: JSON.stringify({expiresIn: SIGN_TTL_S, paths: need})
    }).then(r => r.ok ? r.json() : []).then(rows => {
      (Array.isArray(rows) ? rows : []).forEach(x => {
        if(x && x.path && x.signedURL && !x.error && typeof x.signedURL === 'string' && x.signedURL.startsWith('/object/sign/')){
          urlCache[x.path] = {url: SUPABASE_URL + '/storage/v1' + x.signedURL, exp: now + (SIGN_TTL_S - 300) * 1000};
        }
      });
      return done();
    }).catch(() => done());
  }

  // Zahtev sa vremenskim ograničenjem; ako ne uspe u roku, vraća fallback (stranica radi i bez profila).
  function withTimeout(factory, ms, fallback){
    const ctl = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    const timer = ctl ? setTimeout(() => ctl.abort(), ms) : null;
    return factory(ctl ? ctl.signal : undefined).then(v => { clearTimeout(timer); return v; }, () => { clearTimeout(timer); return fallback; });
  }

  // Stanje potvrde profila: 'none' | 'active' | 'expired' (RPC clinic_claim_state; vraća samo jednu od te tri reči).
  // Mreža/greška/neočekivan odgovor = 'none' (stranica radi kao za nepotvrđen profil, bez greške).
  function claimState(clinicId){
    if(!configured() || typeof clinicId !== 'string' || !clinicId) return Promise.resolve('none');
    return withTimeout(signal => fetch(SUPABASE_URL + '/rest/v1/rpc/clinic_claim_state', {
      method:'POST', signal,
      headers:{apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type':'application/json', Accept:'application/json'},
      body: JSON.stringify({p_clinic_id: clinicId})
    }).then(r => { if(!r.ok) throw new Error('http ' + r.status); return r.json(); }), 3000, 'none')
      .then(v => (v === 'active' || v === 'expired') ? v : 'none');
  }

  // Da li je prijavljeni posetilac verifikovan vlasnik ordinacije? Bez Supabase biblioteke: čita se sesija
  // iz localStorage (ista koju pravi prijava vlasnika) i jedan upit ka claims (RLS vraća samo posetiočeve
  // redove). Istekla/nepostojeća sesija = false (dugme "Izmeni profil" se tada ne prikazuje).
  function myVerifiedClaim(clinicId){
    try{
      if(!configured()) return Promise.resolve(false);
      const ref = new URL(SUPABASE_URL).hostname.split('.')[0];
      const raw = localStorage.getItem('sb-' + ref + '-auth-token');
      const s = raw ? JSON.parse(raw) : null;
      if(!s || typeof s.access_token !== 'string' || !(s.expires_at > Date.now() / 1000)) return Promise.resolve(false);
      return fetch(SUPABASE_URL + '/rest/v1/claims?select=id&status=eq.verified&clinic_id=eq.' + encodeURIComponent(clinicId) + '&limit=1',
        {headers:{apikey: SUPABASE_PUBLISHABLE_KEY, Authorization:'Bearer ' + s.access_token, Accept:'application/json'}})
        .then(r => r.ok ? r.json() : []).then(rows => Array.isArray(rows) && rows.length > 0).catch(() => false);
    } catch(e){ return Promise.resolve(false); }
  }


  /* ------------------------------------------------ anonimna statistika (pregledi i pozivi)
     Šalje se samo id ordinacije (RPC record_clinic_view / record_clinic_call). Nema kolačića, IP adrese ni identifikatora
     posetioca; localStorage čuva samo spisak ordinacija koje je ovaj pregledač danas već brojao (jedan pregled i jedan poziv po
     ordinaciji dnevno). Ne broje se botovi (osnovna provera user-agent-a), prijavljeni admin ni vlasnik te ordinacije, hostovi koji nisu nadjizubara.rs
     ni pregledači sa oznakom ?nostat=1. */
  const STATS_KEY = 'nz_stats_v1';
  const STATS_ID = /^(imp|nova)-[a-z0-9-]{3,190}$/;
  const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|pingdom|gtmetrix|facebookexternalhit|preview|monitor|curl|wget|python|httpclient|phantom/i;

  function isBot(){
    const ua = (typeof navigator !== 'undefined' && navigator.userAgent) || '';
    return !ua || BOT_RE.test(ua) || (typeof navigator !== 'undefined' && navigator.webdriver === true);
  }
  function statsDay(){ return new Date().toISOString().slice(0, 10); }
  function statsLoad(){
    try{ const o = JSON.parse(localStorage.getItem(STATS_KEY) || 'null'); if(o && o.d === statsDay() && Array.isArray(o.v) && Array.isArray(o.c)) return o; }catch(e){}
    return {d: statsDay(), v: [], c: []};
  }
  function statsSave(o){ try{ localStorage.setItem(STATS_KEY, JSON.stringify(o)); }catch(e){} }
  function sessionToken(){
    try{
      const ref = new URL(SUPABASE_URL).hostname.split('.')[0];
      const s = JSON.parse(localStorage.getItem('sb-' + ref + '-auth-token') || 'null');
      return (s && typeof s.access_token === 'string' && s.expires_at > Date.now() / 1000) ? s.access_token : '';
    }catch(e){ return ''; }
  }
  // true = prijavljen je admin ili vlasnik ove ordinacije (ne broji se); greška = ne broji se (bezbednije)
  function isAdminOrOwner(clinicId, token){
    const h = {apikey: SUPABASE_PUBLISHABLE_KEY, Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Accept: 'application/json'};
    const admin = fetch(SUPABASE_URL + '/rest/v1/rpc/is_admin', {method: 'POST', headers: h, body: '{}'}).then(r => r.ok ? r.json() : Promise.reject()).then(v => v === true);
    const owner = fetch(SUPABASE_URL + '/rest/v1/claims?select=id&status=eq.verified&clinic_id=eq.' + encodeURIComponent(clinicId) + '&limit=1', {headers: h})
      .then(r => r.ok ? r.json() : Promise.reject()).then(rows => Array.isArray(rows) && rows.length > 0);
    return Promise.all([admin, owner]).then(([a, o]) => a || o).catch(() => true);
  }
  // Isključivanje brojanja po pregledaču: ?nostat=1 postavlja oznaku (i ništa više ne šalje), ?nostat=0 je briše.
  // Ne broje se ni posete na drugim hostovima (preview-i *.netlify.app, localhost): testiranje ne ulazi u brojače.
  const NOSTAT_KEY = 'nz_nostat_v1';
  function noStatSet(){ try{ return localStorage.getItem(NOSTAT_KEY) === '1'; }catch(e){ return false; } }
  function countingHost(){
    const h = (typeof location !== 'undefined' && location.hostname) || '';
    return h === 'nadjizubara.rs' || h === 'www.nadjizubara.rs';
  }
  function noStatNote(){
    if(typeof document === 'undefined' || !document.body) return;
    const n = document.createElement('div');
    n.setAttribute('role', 'status');
    n.textContent = 'Vaše posete se ne broje u statistici';
    const st = n.style;
    st.position = 'fixed'; st.left = '16px'; st.right = '16px'; st.bottom = '16px'; st.maxWidth = '420px'; st.margin = '0 auto';
    st.padding = '12px 16px'; st.borderRadius = '12px'; st.background = '#0b2545'; st.color = '#fff'; st.fontSize = '14px';
    st.textAlign = 'center'; st.zIndex = '2000'; st.boxShadow = '0 6px 20px rgba(0,0,0,.25)';
    document.body.appendChild(n);
    setTimeout(() => { if(n.parentNode) n.parentNode.removeChild(n); }, 6000);
  }
  (function initNoStat(){
    try{
      if(typeof location === 'undefined') return;
      const v = new URLSearchParams(location.search).get('nostat');
      if(v === '1'){
        const was = noStatSet();
        localStorage.setItem(NOSTAT_KEY, '1');
        if(!was){ if(document.body) noStatNote(); else document.addEventListener('DOMContentLoaded', noStatNote); }   // poruka samo pri postavljanju oznake
      } else if(v === '0'){
        localStorage.removeItem(NOSTAT_KEY);
      }
    }catch(e){}
  })();
  function recordStat(kind, clinicId){
    if(!configured() || typeof clinicId !== 'string' || !STATS_ID.test(clinicId) || isBot()) return;
    if(!countingHost() || noStatSet()) return;
    const seen = statsLoad(), list = kind === 'view' ? seen.v : seen.c;
    if(list.indexOf(clinicId) >= 0) return;
    const send = () => {
      list.push(clinicId); statsSave(seen);   // označi pre slanja: dupli klik/učitavanje se ne računa dvaput
      fetch(SUPABASE_URL + '/rest/v1/rpc/' + (kind === 'view' ? 'record_clinic_view' : 'record_clinic_call'), {
        method: 'POST', keepalive: true,
        headers: {apikey: SUPABASE_PUBLISHABLE_KEY, 'Content-Type': 'application/json'},
        body: JSON.stringify({p_clinic_id: clinicId})
      }).catch(() => {});
    };
    const proceed = () => {
      const token = sessionToken();
      if(!token) send(); else isAdminOrOwner(clinicId, token).then(skip => { if(!skip) send(); });
    };
    // Poziv (klik na „Pozovi“) je već radnja posetioca. Pregled se beleži tek posle radnje (v. whenHuman).
    if(kind === 'view') whenHuman(clinicId, proceed); else proceed();
  }
  /* Pregled se beleži tek kad posetilac nešto uradi (prvi dodir, pomeranje miša, skrol ili taster), najranije
     HUMAN_MIN_MS posle učitavanja stranice i dok je kartica vidljiva. Stranica koja je samo otvorena i ostavljena
     (program koji izvršava skripte, a nije na listi botova) ne šalje ništa. */
  const HUMAN_MIN_MS = 3000;
  const HUMAN_EVENTS = ['touchstart', 'mousemove', 'scroll', 'keydown'];
  const humanQueue = new Map();   // clinicId -> funkcija koja šalje pregled
  let humanActed = false, humanWired = false, humanTimer = null;
  function humanReady(){
    return humanActed && typeof document !== 'undefined' && document.visibilityState === 'visible'
      && (typeof performance === 'undefined' || performance.now() >= HUMAN_MIN_MS);
  }
  function humanFlush(){
    if(!humanReady()){
      if(humanActed && humanQueue.size && typeof performance !== 'undefined' && document.visibilityState === 'visible' && !humanTimer){
        humanTimer = setTimeout(() => { humanTimer = null; humanFlush(); }, Math.max(50, HUMAN_MIN_MS - performance.now() + 20));
      }
      return;
    }
    const fns = Array.from(humanQueue.values()); humanQueue.clear();
    fns.forEach(fn => { try{ fn(); }catch(e){} });
  }
  function humanWire(){
    if(humanWired || typeof document === 'undefined') return;
    humanWired = true;
    let lastX = null, lastY = null;
    const onAct = e => {
      if(e && e.isTrusted === false) return;   // događaji koje je napravio skript, ne posetilac
      if(e && e.type === 'mousemove'){
        // preglednik sam šalje „lažni“ mousemove posle iscrtavanja (miš miruje): računa se tek stvarno pomeranje
        const x = e.clientX, y = e.clientY;
        if(lastX === null){ lastX = x; lastY = y; return; }
        if(x === lastX && y === lastY) return;
      }
      humanActed = true;
      HUMAN_EVENTS.forEach(ev => document.removeEventListener(ev, onAct, true));
      humanFlush();
    };
    HUMAN_EVENTS.forEach(ev => document.addEventListener(ev, onAct, {capture: true, passive: true}));
    document.addEventListener('visibilitychange', humanFlush);
  }
  function whenHuman(clinicId, fn){
    if(typeof document === 'undefined') return;
    humanQueue.set(clinicId, fn);
    humanWire();
    humanFlush();
  }
  function recordView(clinicId){ recordStat('view', clinicId); }
  function recordCall(clinicId){ recordStat('call', clinicId); }

  // Klik na tel: link: id ordinacije je na najbližoj kartici (data-cid ili data-id) ili, na stranici ordinacije, u adresi (?id=)
  let callTracking = false;
  function initCallTracking(){
    if(callTracking || typeof document === 'undefined') return;
    callTracking = true;
    document.addEventListener('click', e => {
      const a = e.target && e.target.closest ? e.target.closest('a[href^="tel:"]') : null;
      if(!a) return;
      const holder = a.closest('[data-cid],[data-id]');
      let id = holder ? (holder.getAttribute('data-cid') || holder.getAttribute('data-id')) : null;
      if(!id && /ordinacija\.html$/.test(location.pathname)) id = new URLSearchParams(location.search).get('id');
      if(id) recordCall(id);
    }, true);
  }

  return {recordView, recordCall, initCallTracking, PRICE_CATEGORIES, configured, claimState, logoBounds, logoRect, trimLogo, myVerifiedClaim, normalizePhone, cleanProfile, fetchProfiles, fetchImages, fetchBrand, signUrls, withTimeout, HOURS_KEYS, SOCIAL_KEYS};
})();
