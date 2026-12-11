/* Pretraga ordinacija po nazivu i gradu (uvezene i objavljene nove) za tokove „Moja ordinacija je već na sajtu“ i „Da li je već na listi?“.
   Podaci se učitavaju samo kad su potrebni (na stranicama koje ih nemaju učitavaju se tek kad korisnik krene da kuca).
   Zavisi od: safe.js (el). NZSearch.mount(container, {pickLabel, hint, onPick(clinic)}). */
const NZSearch = (function(){
  const DATA = ['js/services.js', 'js/data.js', 'js/imported-clinics.js', 'js/imported-fixes.js'];
  let dataP = null, index = null;

  function loadScript(src){
    return new Promise((res, rej) => {
      const s = document.createElement('script'); s.src = src; s.async = false;
      s.onload = () => res(); s.onerror = () => rej(new Error('load ' + src));
      document.head.appendChild(s);
    });
  }
  function ensureData(){
    if(dataP) return dataP;
    dataP = (async () => {
      if(typeof getAllPublicListings !== 'function'){
        for(const src of DATA){ if(!(src === 'js/services.js' && typeof SERVICE_CATALOG !== 'undefined')) await loadScript(src); }
      }
      try{ if(typeof NEWC !== 'undefined' && typeof PF !== 'undefined' && PF.configured()) await NEWC.loadPublished(); }catch(e){}
    })();
    return dataP;
  }
  function norm(s){ return typeof normalizeText === 'function' ? normalizeText(s) : String(s || '').toLowerCase(); }
  function buildIndex(){
    if(!index) index = getAllPublicListings().map(c => ({c, t: norm([c.name, c.city, c.address].join(' '))}));
    return index;
  }
  function search(q, city){
    const toks = norm(q).split(/[^a-z0-9]+/).filter(t => t.length > 0);
    const cityN = norm(city).trim();
    if(!toks.length && !cityN) return [];
    const out = [];
    for(const it of buildIndex()){
      if(cityN && norm(it.c.city).indexOf(cityN) < 0) continue;
      if(toks.every(t => it.t.indexOf(t) >= 0)) out.push(it.c);
      if(out.length > 40) break;
    }
    return out;
  }

  function mount(container, opts){
    opts = opts || {};
    const qIn = el('input', {type:'search', id:'nzsQ', maxlength:'80', autocomplete:'off', placeholder:'Npr. Dental Petrović', 'aria-label':'Naziv ordinacije'});
    const cityIn = el('input', {type:'search', id:'nzsCity', maxlength:'60', autocomplete:'off', placeholder:'Npr. Niš', 'aria-label':'Grad'});
    const list = el('ul', {class:'nzs-list', 'aria-live':'polite'});
    const note = el('p', {class:'nzs-note', role:'status'});
    container.appendChild(el('div', {class:'nzs'}, [
      el('div', {class:'form-field'}, [el('label', {for:'nzsQ'}, 'Naziv ordinacije'), qIn]),
      el('div', {class:'form-field'}, [el('label', {for:'nzsCity'}, 'Grad (nije obavezno)'), cityIn]),
      note, list
    ]));
    let timer = null, seq = 0;
    async function run(){
      const my = ++seq;
      const q = qIn.value.trim(), city = cityIn.value.trim();
      list.textContent = '';
      if(q.length < 2 && !city){ note.textContent = opts.hint || 'Upišite bar dva slova naziva.'; return; }
      note.textContent = 'Tražim…';
      try{ await ensureData(); }catch(e){ note.textContent = 'Pretraga trenutno nije dostupna. Pokušajte ponovo kasnije.'; return; }
      if(my !== seq) return;
      const res = search(q, city);
      if(!res.length){ note.textContent = opts.emptyText || 'Nema rezultata.'; if(typeof opts.onEmpty === 'function') opts.onEmpty(q, city); return; }
      note.textContent = res.length > 8 ? 'Prikazano je prvih 8 rezultata. Dopunite naziv ili grad.' : (res.length === 1 ? 'Nađena je 1 ordinacija.' : 'Nađeno: ' + res.length + '.');
      res.slice(0, 8).forEach(c => {
        const b = el('button', {type:'button', class:'btn btn-primary btn-sm'}, opts.pickLabel || 'Izaberi');
        b.addEventListener('click', () => opts.onPick && opts.onPick(c));
        list.appendChild(el('li', {class:'nzs-item'}, [
          el('div', {class:'nzs-main'}, [el('strong', {}, c.name || ''), el('span', {}, [c.address, c.city].filter(Boolean).join(', '))]), b]));
      });
    }
    const later = () => { clearTimeout(timer); timer = setTimeout(run, 180); };
    qIn.addEventListener('input', later); cityIn.addEventListener('input', later);
    qIn.addEventListener('focus', () => { ensureData().catch(() => {}); }, {once:true});
    run();
    return {input: qIn, run, list, note};
  }
  return {mount, search, ensureData};
})();
