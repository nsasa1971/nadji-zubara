/* Statične SEO stranice (grad, opština, ordinacija): kad za ordinaciju postoji objavljen profil,
   zamenjuje prikazani naziv, adresu i telefon. Na karticama (gradovi, opštine) dodaje i oznaku „Profil vodi ordinacija“
   i, ako je odobren i javan, logo umesto inicijala (potpisani URL, jedan zahtev za sve kartice na stranici).
   Naslov, opis stranice, JSON-LD i radno vreme/sajt ostaju iz uvezenih podataka (menjaju se pri narednom
   generisanju). Nema profila ili mreže = bez promene (kartice ostaju kao statički HTML sa inicijalima).
   Zavisi od: supabase-config.js, safe.js, profile-common.js. */
(function(){
  if(typeof PF === 'undefined' || !PF.configured()) return;
  // anonimna statistika: pregled stranice ordinacije i klikovi na „Pozovi“ (stranice ordinacija, gradova i opština)
  if(PF.initCallTracking){
    PF.initCallTracking();
    const art = document.querySelector('article.info-card[data-cid]');
    if(art && PF.recordView) PF.recordView(art.getAttribute('data-cid'));
  }
  const roots = document.querySelectorAll('[data-cid]');
  if(!roots.length) return;
  PF.withTimeout(s => PF.fetchProfiles(s), 4000, null).then(map => {
    if(!map) return;
    const withProfile = [];
    roots.forEach(root => {
      const p = map[root.getAttribute('data-cid')];
      if(!p) return;
      if(root.classList.contains('clinic-card')) withProfile.push(root);
      const targets = [];
      if(root.hasAttribute('data-pf')) targets.push(root);
      root.querySelectorAll('[data-pf]').forEach(n => targets.push(n));
      targets.forEach(n => {
        const kind = n.getAttribute('data-pf');
        if(kind === 'name' && p.name) n.textContent = p.name;
        else if(kind === 'address' && p.address) n.textContent = p.address;
        else if(kind === 'phone' && p.phones) n.textContent = p.phones[0];
        else if(kind === 'phone-link' && p.phones){
          n.setAttribute('href', 'tel:' + p.phones[0].replace(/\s/g, ''));
          if(!n.classList.contains('btn')) n.textContent = p.phones[0];
        }
        else if(kind === 'phone-p' && p.phones){
          // stranica ordinacije: red "Telefon" (i kad je ranije pisalo "nije dostupan")
          n.textContent = '';
          const b = document.createElement('strong'); b.textContent = 'Telefon:';
          const a = document.createElement('a');
          a.setAttribute('href', 'tel:' + p.phones[0].replace(/\s/g, '')); a.textContent = p.phones[0];
          n.appendChild(b); n.appendChild(document.createTextNode(' ')); n.appendChild(a);
        }
      });
    });
    addBadgesAndLogos(withProfile);
  });

  // profil postoji u mapi samo dok je objavljen i aktivan (RLS), pa je to isti uslov kao oznaka u pretrazi
  function addBadgesAndLogos(cards){
    if(!cards.length) return;
    cards.forEach(card => {
      const row = card.querySelector('.name-row');
      if(!row || row.querySelector('.badge-verified-inline')) return;
      const b = document.createElement('span');
      b.className = 'badge-verified-inline'; b.title = 'Profil vodi ordinacija';
      if(typeof ICONS !== 'undefined' && ICONS.checkCircle) b.innerHTML = ICONS.checkCircle;   // statična ikona iz icons.js
      b.appendChild(document.createTextNode(' Profil vodi ordinacija'));
      row.appendChild(b);
    });
    if(!PF.fetchBrand) return;
    PF.withTimeout(s => PF.fetchBrand(s), 4000, null).then(brand => {
      const logos = (brand && brand.logos) || {};
      const todo = cards.filter(c => logos[c.getAttribute('data-cid')]);
      if(!todo.length) return;
      PF.signUrls(todo.map(c => logos[c.getAttribute('data-cid')])).then(urls => {
        todo.forEach(card => {
          const u = urls[logos[card.getAttribute('data-cid')]];
          const av = card.querySelector('.avatar');
          if(!u || !av) return;   // bez URL-a ostaju inicijali
          const nameEl = card.querySelector('[data-pf="name"]');
          const im = document.createElement('img');
          im.className = 'logo-img'; im.width = 38; im.height = 38; im.decoding = 'async'; im.loading = 'lazy';
          im.alt = 'Logo: ' + (nameEl ? nameEl.textContent : '');
          im.addEventListener('load', () => av.classList.add('has-logo'));
          im.addEventListener('error', () => im.remove());
          PF.trimLogo(u).then(src => { im.src = src; });
          av.appendChild(im);
        });
      });
    });
  }
})();
