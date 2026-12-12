/* Logika stranice pojedinačne ordinacije (ordinacija.html) */

document.addEventListener('DOMContentLoaded', () => {
  // sačekaj objavljene profile (najviše 1,5 s) da stranica odmah prikaže izmene vlasnika
  (window.profilesReady || Promise.resolve()).then(initClinicPage);
});

function initClinicPage(){
  const params = new URLSearchParams(window.location.search);
  const id = params.get('id');
  const token = params.get('pregled');
  if(token && !id){ initPreview(token); return; }
  const clinic = id ? getClinicById(id) : null;

  if(!clinic){
    // bez id-ja ili sa nepoznatim id-om: nema šta da se indeksira (bez canonical-a uz noindex)
    setRobots('noindex,follow');
    document.getElementById('notFound').style.display = 'block';
    return;
  }
  setCanonical(clinic.id);
  document.getElementById('detailContent').style.display = 'block';
  renderClinic(clinic);
  bindTabs();
  bindActions(clinic);
  renderContactActionsCard(clinic);
  if(typeof PF !== 'undefined' && PF.recordView) PF.recordView(clinic.id);   // anonimni pregled (jedan po posetiocu dnevno)
  const statePromise = (typeof PF !== 'undefined' && PF.claimState) ? PF.claimState(clinic.id) : Promise.resolve('none');
  statePromise.then(st => applyClaimState(clinic, st)).catch(() => applyClaimState(clinic, 'none'));
}


// <meta name="robots">: postavlja ili menja postojeći; uz noindex se ukida canonical.
function setRobots(content){
  let m = document.querySelector('meta[name="robots"]');
  if(!m){ m = document.createElement('meta'); m.name = 'robots'; document.head.appendChild(m); }
  m.content = content;
  if(/noindex/.test(content)) document.querySelectorAll('link[rel="canonical"]').forEach(l => l.remove());
}


// Poznat id: canonical je statična stranica iste ordinacije (ako je već generisana), da dinamička adresa ne bude duplikat.
// Bez statične stranice (nova, još neobjavljena u build-u) canonical se ne postavlja.
function setCanonical(id){
  const u = (typeof staticPageUrl === 'function') ? staticPageUrl(id) : null;
  if(!u) return;
  let l = document.querySelector('link[rel="canonical"]');
  if(!l){ l = document.createElement('link'); l.rel = 'canonical'; document.head.appendChild(l); }
  l.href = u;
}


// Pregled nove ordinacije pre objave (?pregled=<token>): radi bez prijave, ne indeksira se, nema radnji nad profilom.
function initPreview(token){
  setRobots('noindex, nofollow');
  const done = c => {
    if(!c){ document.getElementById('notFound').style.display = 'block'; return; }
    const bar = document.getElementById('previewBar');
    if(bar){
      bar.textContent = '';
      if(c.status === 'published'){
        bar.appendChild(document.createTextNode('Ova ordinacija je objavljena. '));
        bar.appendChild(el('a', {href:'ordinacija.html?id=' + encodeURIComponent(c.id)}, 'Otvorite javnu stranicu'));
      } else {
        bar.appendChild(el('strong', {}, 'Pregled — još nije objavljeno. '));
        bar.appendChild(document.createTextNode('Ovako će stranica izgledati posle provere. Sačuvajte ovaj link; vide ga samo oni koji ga imaju.'));
      }
      bar.hidden = false;
    }
    document.getElementById('detailContent').style.display = 'block';
    renderClinic(c);
    bindTabs();
    bindActions(c);
    renderContactActionsCard(c);
    ['claimLink','reportLink','removeLink'].forEach(i => { const n = document.getElementById(i); if(n) n.style.display = 'none'; });
    const rw = document.getElementById('removeWrap'); if(rw) rw.style.display = 'none';
  };
  if(typeof NEWC === 'undefined') { done(null); return; }
  NEWC.fetchPreview(token).then(done, () => done(null));
}

function renderClinic(c){
  const contactBase = '&clinic=' + encodeURIComponent(c.name) + '&city=' + encodeURIComponent(c.city) +
    '&id=' + encodeURIComponent(c.id);
  const reportLink = document.getElementById('reportLink');
  if(reportLink) reportLink.href = 'kontakt.html?subject=netacan-podatak' + contactBase;
  const removeLink = document.getElementById('removeLink');
  if(removeLink) removeLink.href = 'kontakt.html?subject=uklanjanje-profila' + contactBase;
  // preuzet profil: uklanjanje ide preko vlasnika ili administratora (link "Prijavi netačan podatak" ostaje)
  const removeWrap = document.getElementById('removeWrap');
  if(removeWrap) removeWrap.style.display = c.claimed ? 'none' : '';
  document.title = c.name + ' — Nađi Zubara';
  document.getElementById('pageTitle').textContent = c.name + ' — Nađi Zubara';

  document.getElementById('coverImg').src = clinicImageUrl(c.images[0], 1600, 500);
  document.getElementById('coverImg').alt = c.name;
  document.getElementById('coverImg').setAttribute('data-cover-id', c.id);   // odobrena slika vlasnika zamenjuje opštu

  const avatarBox = document.getElementById('avatarBox');
  avatarBox.textContent = c.logoInitials;
  avatarBox.style.background = avatarBg(c.logoColor);
  if(c.logoPath){ avatarBox.setAttribute('data-logo-id', c.id); avatarBox.setAttribute('data-logo-size', '102'); avatarBox.setAttribute('data-logo-eager', ''); }   // odobren logo (potpisani URL kroz hydrateCovers)

  document.getElementById('clinicName').textContent = c.name;
  document.getElementById('verifiedBadge').style.display = c.verified ? 'inline-flex' : 'none';
  document.getElementById('clinicShort').innerHTML =
    `<span style="display:inline-flex;width:14px;height:14px;vertical-align:-2px;margin-right:4px;color:var(--muted)">${ICONS.location}</span>${esc(c.address)}`;

  const totalReviewCount = c.reviewCount;
  const hasReviews = totalReviewCount > 0;

  document.getElementById('clinicStars').innerHTML = hasReviews
    ? starRow(c.rating)
    : `<span style="color:var(--muted);font-size:13.5px;">Nema recenzija još</span>`;
  document.getElementById('reviewCountLine').textContent = hasReviews ? (totalReviewCount + ' recenzija') : '';

  const hoursKnown = !c.hoursUnknown;
  const open = hoursKnown ? openNowState(c.hours) : null;
  const statusHtml = !hoursKnown
    ? `<span class="status-pill" style="color:var(--muted);">${c.hoursText ? 'Pogledajte radno vreme' : 'Radno vreme nepoznato'}</span>`
    : (open === null
        ? `<span class="status-pill" style="color:var(--muted);">Pogledajte radno vreme</span>`
        : `<span class="status-pill ${open?'open':'closed'}">${open?'Otvoreno sada':'Zatvoreno'}</span>`);
  document.getElementById('statusPillTop').innerHTML = statusHtml;
  document.getElementById('statusPillSide').innerHTML = statusHtml;

  const priceBox = document.getElementById('priceRangeBox');
  const priceWrap = priceBox.closest('.price-range-box');
  if(c.priceRange){
    priceBox.textContent = priceLabel(c.priceRange);
    priceWrap.style.display = '';
  } else {
    priceWrap.style.display = 'none';
  }

  const callBtn = document.getElementById('callNowBtn');
  if(isValidPhone(c.phone)){
    callBtn.href = 'tel:' + c.phone.replace(/\s/g,'');
    callBtn.style.display = '';
  } else {
    callBtn.style.display = 'none';
  }

  document.getElementById('directionsChip').href = 'https://www.google.com/maps/dir/?api=1&destination=' + encodeURIComponent(c.address);
  const siteUrl = (c.website && c.website !== '#') ? safeUrl(c.website) : '';   // samo http/https
  document.getElementById('websiteChip').href = siteUrl || '#';
  document.getElementById('websiteChip').style.display = siteUrl ? '' : 'none';
  document.getElementById('websiteLink').href = siteUrl || '#';
  document.getElementById('websiteLink').textContent = siteUrl ? siteUrl.replace(/^https?:\/\//,'') : '';
  const phoneOk = isValidPhone(c.phone);
  document.getElementById('phoneLink').href = phoneOk ? 'tel:' + c.phone.replace(/\s/g,'') : '#';
  document.getElementById('phoneLink').textContent = phoneOk ? c.phone : 'Nije dostupno';


  // preuzet profil bez opisa: bez šablona "Ako ste vlasnik..."; nepreuzete ordinacije ostaju kao pre
  document.getElementById('clinicDescription').textContent =
    (c.claimed && !c.description) ? 'Ordinacija još nije dodala opis.'
    : (PLACEHOLDER_DESCRIPTION_RE.test(c.description || '') ? 'Opis ove ordinacije još nije dostupan. Ako ste vlasnik ove ordinacije, preuzmite profil i dopunite ga.' : c.description);

  // Radno vreme
  const order = ['mon','tue','wed','thu','fri','sat','sun'];
  const today = todayKey();
  document.getElementById('hoursTable').innerHTML = (c.hoursText && !hoursKnown) ? `
    <tr class="today"><td>Radno vreme</td><td>${esc(c.hoursText)}</td></tr>` : order.map(k=>`
    <tr class="${k===today?'today':''}">
      <td>${DAY_LABELS[k]}</td>
      <td>${esc(!hoursKnown ? 'Pozovite ordinaciju' : (c.hours[k] ? c.hours[k] : (c.hoursFromProfile ? 'Nije navedeno' : 'Zatvoreno')))}</td>
    </tr>`).join('');

  document.getElementById('addressText').textContent = c.address;
  document.getElementById('mapFrame').src = 'https://www.google.com/maps?q=' + encodeURIComponent(c.address) + '&output=embed';

  // Usluge: sekcija (tab) se prikazuje samo kad ordinacija ima bar jednu uslugu iz kataloga
  const serviceKeys = knownServices(c.services);
  const customServices = Array.isArray(c.customServices) ? c.customServices : [];
  const servicesTab = document.querySelector('.tab-btn[data-tab="usluge"]');
  if(servicesTab) servicesTab.style.display = (serviceKeys.length || customServices.length) ? '' : 'none';
  // Izvor usluga (sajt ordinacije), ako postoji: "Usluge prema sajtu ordinacije" + link
  const srcNote = document.getElementById('servicesSourceNote');
  if(srcNote){
    if(serviceKeys.length && c.servicesSource){
      const link = document.getElementById('servicesSourceLink');
      link.href = c.servicesSource;
      link.textContent = 'izvor: ' + c.servicesSource.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');
      srcNote.style.display = '';
    } else {
      srcNote.style.display = 'none';
    }
  }
  // grupe usluga: ikonica i naslov grupe, pa jednostavan spisak sa crticama (bez ikonica)
  const svcList = document.getElementById('servicesList');
  svcList.textContent = '';
  groupServices(serviceKeys).forEach(g => {
    const ic = el('span', {class:'icon-wrap'}); ic.innerHTML = serviceIcon(g.key);   // statična ilustracija iz kataloga
    const head = el('div', {class:'svc-head'}, [ic, el('a', {class:'s-link', href:'pretraga.html?service=' + encodeURIComponent(g.key), title:'Sve ordinacije: ' + g.name}, g.name)]);
    const kids = [head];
    if(g.items.length) kids.push(el('ul', {class:'svc-items'}, g.items.map(n => el('li', {}, n))));
    svcList.appendChild(el('li', {class:'svc-group'}, kids));
  });
  // sopstvene usluge vlasnika: posebna grupa "Ostale usluge" (običan tekst; ne ulaze u /usluge/ ni u filtere)
  if(customServices.length){
    const ic = el('span', {class:'icon-wrap'}); ic.innerHTML = ICONS.tooth;   // statična ikona iz icons.js, bez korisničkog teksta
    svcList.appendChild(el('li', {class:'svc-group'}, [el('div', {class:'svc-head'}, [ic, el('span', {}, 'Ostale usluge')]),
      el('ul', {class:'svc-items'}, customServices.map(n => el('li', {}, n)))]));
  }

  renderProfileExtras(c);
  renderPriceList(c);
  renderReviews(c);
  renderSimilar(c);
  if(typeof hydrateCovers === 'function') hydrateCovers(document);
}

// Dodaci iz profila koji je preuzeo vlasnik: dodatni telefoni, društvene mreže, tim, fotografije.
const SOCIAL_LABELS = {facebook:'Facebook', instagram:'Instagram', linkedin:'LinkedIn', tiktok:'TikTok', youtube:'YouTube'};
function renderProfileExtras(c){
  // dodatni telefoni (prvi je već prikazan)
  const more = document.getElementById('morePhones');
  if(more){
    more.textContent = '';
    (c.phones || []).slice(1).forEach(p => {
      const a = el('a', {href:'tel:' + p.replace(/\s/g,'')}, p);
      more.appendChild(el('p', {style:'margin:0 0 6px;'}, [a]));
    });
  }
  // društvene mreže
  const soc = document.getElementById('socialsLine');
  if(soc){
    soc.textContent = '';
    const keys = Object.keys(c.socials || {});
    keys.forEach((k, i) => {
      const u = safeUrl(c.socials[k]);
      if(!u || !SOCIAL_LABELS[k]) return;
      if(soc.childNodes.length) soc.appendChild(document.createTextNode(' · '));
      soc.appendChild(el('a', {href:u, target:'_blank', rel:'noopener nofollow ugc'}, SOCIAL_LABELS[k]));
    });
    if(!soc.childNodes.length && c.socialsText) soc.appendChild(document.createTextNode(c.socialsText));
    soc.style.display = soc.childNodes.length ? '' : 'none';
  }
  // tim (samo odobren, bez fotografija)
  const teamCard = document.getElementById('teamCard');
  if(teamCard){
    const list = document.getElementById('teamList');
    list.textContent = '';
    (c.team || []).forEach(m => {
      list.appendChild(el('li', {}, [el('strong', {}, m.name)].concat(m.role ? [document.createTextNode(' — ' + m.role)] : [])));
    });
    teamCard.style.display = (c.team && c.team.length) ? '' : 'none';
  }
  // fotografije: odeljak tek sa 2 ili više odobrenih slika
  const photosCard = document.getElementById('photosCard');
  if(photosCard){
    const paths = c.approvedImages || [];
    if(paths.length >= 2 && typeof PF !== 'undefined'){
      PF.signUrls(paths).then(urls => {
        const grid = document.getElementById('photosGrid');
        grid.textContent = '';
        paths.forEach(p => { if(urls[p]){ const im = el('img', {alt: c.name, loading:'lazy'}); im.src = urls[p]; grid.appendChild(im); } });
        photosCard.style.display = grid.childNodes.length >= 2 ? '' : 'none';
      });
    } else photosCard.style.display = 'none';
  }
}

function renderReviews(c){
  const allReviews = c.reviews;
  const totalCount = c.reviewCount;
  const hasReviews = totalCount > 0;

  document.getElementById('tabReviewCount').textContent = totalCount;
  // Recenzije se prikazuju samo ako postoje u podacima; ostavljanje recenzija nije omogućeno.
  const reviewChip = document.getElementById('reviewChip');
  const reviewTab = document.querySelector('.tab-btn[data-tab="recenzije"]');
  if(reviewChip) reviewChip.style.display = hasReviews ? '' : 'none';
  if(reviewTab) reviewTab.style.display = hasReviews ? '' : 'none';
  document.getElementById('reviewCountLine').textContent = hasReviews ? (totalCount + ' recenzija') : '';
  document.getElementById('reviewScoreBig').textContent = hasReviews ? c.rating.toFixed(1) : '—';
  document.getElementById('reviewScoreStars').innerHTML = hasReviews ? starRow(c.rating) : '';
  document.getElementById('reviewScoreCount').textContent = hasReviews ? (totalCount + ' recenzija') : 'Nema recenzija još';

  document.getElementById('reviewsList').innerHTML = allReviews.map(r => {
    return `
    <div class="review-item">
      <div class="review-head">
        <div class="review-avatar">${r.name.charAt(0)}</div>
        <div class="review-meta">
          <b>${r.name}</b>
          <span>${r.date}</span>
        </div>
      </div>
      ${starRow(r.rating)}
      <p>${r.text}</p>
      ${r.reply ? `
        <div style="background:var(--bg);border-radius:10px;padding:12px 14px;margin-top:10px;">
          <b style="font-size:12.5px;color:var(--navy);">Odgovor ordinacije ${c.name}:</b>
          <p style="margin:4px 0 0;font-size:13.5px;">${r.reply.text}</p>
        </div>` : ''}
    </div>`;
  }).join('');

}

// Slične ordinacije: isti grad, bez ocena; najbliže po udaljenosti ako
// postoje koordinate, inače redom kojim su u podacima.
function renderSimilar(c){
  const grid = document.getElementById('similarGrid');
  let similar = getAllPublicListings().filter(x => x.id !== c.id && x.city === c.city);
  if(hasVerifiedCoords(c)){
    const d = x => hasVerifiedCoords(x)
      ? distanceKm(c.lat, c.lng, x.lat, x.lng) : 1e9;
    similar.sort((a,b) => d(a) - d(b));
  }
  similar = similar.slice(0,3);
  // sekcija (naslov + kartice) se krije ako u gradu nema drugih ordinacija
  const section = grid.previousElementSibling;
  if(!similar.length){
    grid.style.display = 'none';
    if(section) section.style.display = 'none';
    return;
  }
  grid.innerHTML = similar.map(x => renderClinicCard(x)).join('');
  bindFavoriteButtons(grid);
}

function bindTabs(){
  document.querySelectorAll('.tab-btn').forEach(btn=>{
    btn.addEventListener('click', ()=>{
      document.querySelectorAll('.tab-btn').forEach(b=>b.classList.remove('active'));
      document.querySelectorAll('.tab-panel').forEach(p=>p.classList.remove('active'));
      btn.classList.add('active');
      document.getElementById('tab-'+btn.getAttribute('data-tab')).classList.add('active');
    });
  });
}

function bindActions(c){
  const bookmarkChip = document.getElementById('bookmarkChip');
  const isFav = getFavorites().includes(c.id);
  updateBookmarkChip(bookmarkChip, isFav);
  bookmarkChip.addEventListener('click', ()=>{
    const active = toggleFavorite(c.id);
    updateBookmarkChip(bookmarkChip, active);
  });

  const shareChip = document.getElementById('shareChip');
  shareChip.addEventListener('click', ()=>{
    const url = window.location.href;
    const done = () => {
      const original = shareChip.innerHTML;
      shareChip.innerHTML = `${ICONS.check} Link kopiran!`;
      setTimeout(()=>{ shareChip.innerHTML = original; }, 2000);
    };
    if(navigator.clipboard && navigator.clipboard.writeText){
      navigator.clipboard.writeText(url).then(done).catch(()=>window.prompt('Kopirajte link:', url));
    } else {
      window.prompt('Kopirajte link:', url);
    }
  });
}

function updateBookmarkChip(chip, active){
  chip.classList.toggle('active', active);
  chip.innerHTML = active
    ? `${ICONS.heartFilled} Sačuvano`
    : `${ICONS.heart} Sačuvaj`;
}

// Kartica "Pozovite ordinaciju": dugme "Pozovi" samo za važeći telefon + link "Prijavi netačan podatak".
function renderContactActionsCard(c){
  const card = document.getElementById('contactActionsCard');
  if(!card) return;
  const callBtn = document.getElementById('cardCallBtn');
  if(isValidPhone(c.phone)){
    callBtn.href = 'tel:' + c.phone.replace(/\s/g,'');
    callBtn.style.display = '';
  } else {
    callBtn.style.display = 'none';
  }
  const reportLink = document.getElementById('reportLink');
  document.getElementById('cardReportLink').href = reportLink ? reportLink.getAttribute('href') : 'kontakt.html?subject=netacan-podatak';
  // dugme "Ovo je moja ordinacija" je skriveno dok ne stigne stanje potvrde (applyClaimState), pa nema treperenja
  card.style.display = '';
}

// Stanje potvrde profila: none = nepotvrđen (dugme "Ovo je moja ordinacija"), active = potvrđen (značka, bez dugmeta;
// verifikovanom vlasniku "Izmeni profil"), expired = osnovni prikaz bez dugmeta i bez napomene o isteku (samo sitan link za vlasnika).
function applyClaimState(c, state){
  if(state === 'none' && c.claimed) state = 'active';   // profil se već prikazuje kao potvrđen (npr. greška RPC-a)
  const claimLink = document.getElementById('claimLink');
  const ownerHint = document.getElementById('ownerHint');
  if(claimLink) claimLink.style.display = 'none';
  if(ownerHint) ownerHint.style.display = 'none';
  if(state === 'none'){
    if(claimLink){
      claimLink.href = 'preuzmi.html?id=' + encodeURIComponent(c.id); claimLink.textContent = 'Ovo je moja ordinacija'; claimLink.style.display = '';
    }
    return;
  }
  if(state === 'expired'){
    if(ownerHint) ownerHint.style.display = '';
    // osnovni prikaz: kratak neutralan tekst, bez poziva na potvrdu i bez napomene o isteku
    const ed = document.getElementById('clinicDescription');
    if(ed && (!c.description || (typeof PLACEHOLDER_DESCRIPTION_RE !== 'undefined' && PLACEHOLDER_DESCRIPTION_RE.test(c.description)))) ed.textContent = 'Opis ove ordinacije još nije dostupan.';
    return;
  }
  // active
  const badge = document.getElementById('verifiedBadge');
  if(badge) badge.style.display = 'inline-flex';
  const removeWrap = document.getElementById('removeWrap');
  if(removeWrap) removeWrap.style.display = 'none';
  const desc = document.getElementById('clinicDescription');
  if(desc && (!c.description || (typeof PLACEHOLDER_DESCRIPTION_RE !== 'undefined' && PLACEHOLDER_DESCRIPTION_RE.test(c.description)))) desc.textContent = 'Ordinacija još nije dodala opis.';
  if(claimLink && typeof PF !== 'undefined' && PF.myVerifiedClaim){
    PF.myVerifiedClaim(c.id).then(ok => {
      if(!ok) return;
      claimLink.textContent = 'Izmeni profil';
      claimLink.href = 'izmena-profila.html?id=' + encodeURIComponent(c.id);
      claimLink.style.display = '';
    });
  }
}

// Cenovnik (Profil+): tabela po kategorijama; prva kategorija otvorena (na većim ekranima sve), sav tekst preko textContent.
function formatPrice(it){
  if(it.cena === null || it.cena === undefined) return 'Na upit';
  return (it.od ? 'od ' : '') + it.cena.toLocaleString('sr-RS') + ' RSD';
}
function renderPriceList(c){
  const card = document.getElementById('priceCard');
  if(!card) return;
  const items = Array.isArray(c.priceList) ? c.priceList : [];
  if(!items.length){ card.style.display = 'none'; return; }
  const box = document.getElementById('priceList');
  box.textContent = '';
  const cats = (typeof PF !== 'undefined' && PF.PRICE_CATEGORIES) ? PF.PRICE_CATEGORIES : [];
  const order = cats.filter(k => items.some(i => i.kategorija === k));
  const wide = window.matchMedia && window.matchMedia('(min-width: 768px)').matches;
  order.forEach((kat, idx) => {
    const rows = items.filter(i => i.kategorija === kat);
    const det = el('details', {class:'price-cat'}, [
      el('summary', {}, [document.createTextNode(kat + ' '), el('span', {class:'price-count'}, '(' + rows.length + ')')]),
      el('table', {class:'price-table'}, [el('tbody', {}, rows.map(it => el('tr', {}, [el('td', {class:'pn'}, it.naziv), el('td', {class:'pp'}, formatPrice(it))])))])
    ]);
    if(idx === 0 || wide) det.setAttribute('open', '');
    box.appendChild(det);
  });
  const upd = document.getElementById('priceUpdated');
  if(upd){
    upd.textContent = c.priceListUpdated ? 'Cenovnik ažuriran: ' + new Date(c.priceListUpdated).toLocaleDateString('sr-Latn-RS', {day:'numeric', month:'long', year:'numeric'}).replace(/\.$/, '') + '.' : '';
  }
  const rep = document.getElementById('reportLink'), rl = document.getElementById('priceReportLink');
  if(rl && rep) rl.href = rep.getAttribute('href');
  card.style.display = '';
}
