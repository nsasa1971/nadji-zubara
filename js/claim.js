/* preuzmi.html — „Ovo je moja ordinacija“: izbor paketa, registracija ili prijava, pa odmah preuzimanje profila.
   Vlasništvo se NE proverava pozivom ni kodom (odluka vlasnika sajta). Zaštite: potvrđena e-adresa (Google nalog je već
   potvrđen), izjava o ovlašćenju sa verzijom saglasnosti, Turnstile na prijavi i registraciji, limiti po nalogu u bazi
   (claim_clinic_now), opoziv i vraćanje izmena u adminu. Zavisi od: owner-auth.js, turnstile.js, profile-common.js. */
(function(){
  const app = document.getElementById('claimApp');
  if(!app) return;
  const params = new URLSearchParams(location.search);
  const clinicId = params.get('id') || '';
  const clinic = clinicId ? getClinicById(clinicId) : null;
  const PLANS = {
    'profil-plus': {name:'Profil+', price:'6 meseci besplatno, zatim 500 RSD mesečno ili 5.000 RSD godišnje',
      items:['Radno vreme, usluge i cenovnik','Kratak opis, sajt i društvene mreže','Fotografije i naslovna slika, uz naše odobrenje']},
    'osnovni': {name:'Osnovni', price:'Besplatno, uvek', items:['Naziv, adresa i telefon','Prikaz u pretrazi i na stranici grada']}
  };

  const ERRORS = {
    email_not_confirmed:'E-adresa vašeg naloga još nije potvrđena. Otvorite link iz poruke koju smo vam poslali, pa pokušajte ponovo.',
    attestation_required:'Potvrdite izjavu da ste ovlašćeni da zastupate ordinaciju.',
    access_revoked:'Pristup ovoj ordinaciji vašem nalogu je ukinut. Za pitanja nas kontaktirajte.',
    claim_limit_24h:'Poslali ste previše zahteva u poslednja 24 sata. Pokušajte ponovo kasnije.',
    claim_limit_verified:'Na jedan nalog može da se preuzme najviše 5 ordinacija.',
    claim_rejected_wait:'Zahtev za ovu ordinaciju je nedavno odbijen. Novi zahtev možete poslati posle 30 dana.',
    invalid_clinic:'Ova ordinacija ne može da se preuzme.',
    not_authenticated:'Prijava je istekla. Prijavite se ponovo.'
  };
  function errorText(error){
    const m = (error && error.message) || '';
    for(const k in ERRORS) if(m.indexOf(k) >= 0) return ERRORS[k];
    if(error && (error.code === 'PGRST202' || /could not find the function|not found/i.test(m))) return 'Preuzimanje trenutno nije dostupno. Pokušajte ponovo kasnije.';
    return 'Preuzimanje nije uspelo. Pokušajte ponovo kasnije.';
  }

  function card(title, children){
    app.textContent = '';
    app.appendChild(el('div', {class:'info-card'}, [el('h3', {}, title)].concat(children)));
  }
  function para(t, style){ return el('p', {style: style || 'margin:0 0 12px;'}, t); }
  function clinicBox(){
    return el('div', {style:'background:var(--primary-light);border-radius:12px;padding:14px 16px;margin:0 0 18px;'}, [
      el('strong', {}, clinic.name),
      el('div', {style:'color:var(--muted);font-size:14px;'}, clinic.address || '')
    ]);
  }
  const editUrl = () => 'izmena-profila.html?id=' + encodeURIComponent(clinicId);

  // Izbor paketa i kvačice se pamte van ekrana: ponovno iscrtavanje (npr. SIGNED_IN pri povratku u karticu) ih ne sme resetovati
  let chosenPlan = null, chosenAttest = false, chosenTerms = false, shownUserId = null;

  function planCards(selected){
    if(chosenPlan in PLANS) selected = chosenPlan;
    const cards = Object.keys(PLANS).map(k => {
      const p = PLANS[k];
      const input = el('input', {type:'radio', name:'plan', value:k});
      if(k === selected) input.checked = true;
      const lab = el('label', {class:'pl-card' + (k === selected ? ' is-selected' : '')}, [
        input, el('span', {class:'pl-name'}, p.name), el('span', {class:'pl-price'}, p.price),
        el('ul', {class:'pl-list'}, p.items.map(t => el('li', {}, t)))
      ]);
      input.addEventListener('change', () => {
        chosenPlan = k;
        lab.parentNode && lab.parentNode.querySelectorAll('.pl-card').forEach(c => c.classList.toggle('is-selected', c === lab));
      });
      return lab;
    });
    const wrap = el('div', {}, [el('div', {class:'pl-grid'}, cards), el('p', {class:'hint', style:'margin:6px 0 0;'}, 'Bez plaćanja i bez unosa kartice.')]);
    wrap.value = () => { const r = wrap.querySelector('input[name=plan]:checked'); return r ? r.value : 'profil-plus'; };
    return wrap;
  }

  function alreadyClaimed(){
    card('Ova ordinacija je već preuzeta', [clinicBox(),
      para(['Ova ordinacija je već preuzeta. Ako mislite da je greška, ',
        el('a', {href:'kontakt.html?subject=zloupotreba&id=' + encodeURIComponent(clinicId) + '&clinic=' + encodeURIComponent(clinic.name) + '&city=' + encodeURIComponent(clinic.city || '')}, 'prijavite zloupotrebu'), '.']),
      el('a', {class:'btn btn-outline-navy', href:'ordinacija.html?id=' + encodeURIComponent(clinicId)}, 'Stranica ordinacije')]);
  }

  let busy = false;
  async function doClaim(plan){
    if(busy) return; busy = true;
    card('Preuzimamo ordinaciju…', [clinicBox(), para('Samo trenutak.')]);
    const { data, error } = await sb.rpc('claim_clinic_now', {p_clinic_id: clinicId, p_plan: plan, p_consent_version: OWNER_CONSENT_VERSION, p_attested: true});
    busy = false;
    if(error){
      if(/clinic_already_claimed/.test(error.message || '')){ ownerIntentClear(); return alreadyClaimed(); }
      ownerIntentClear();
      card('Ordinacija nije preuzeta', [clinicBox(), para(errorText(error), 'margin:0 0 12px;color:var(--closed);'),
        el('a', {class:'btn btn-primary', href:'preuzmi.html?id=' + encodeURIComponent(clinicId)}, 'Pokušaj ponovo')]);
      return;
    }
    ownerIntentClear();
    card('Ordinacija je preuzeta', [clinicBox(), para('Sada možete da uredite profil. Prvih 6 meseci Profila+ teče od danas.'),
      el('a', {class:'btn btn-primary', href: editUrl()}, 'Uredi profil')]);
    setTimeout(() => { location.href = editUrl(); }, 1800);
  }

  function renderStart(intent){
    shownUserId = null;
    app.textContent = '';
    const planSel = planCards(params.get('plan') in PLANS ? params.get('plan') : (intent && intent.plan in PLANS ? intent.plan : 'profil-plus'));
    const accBox = el('div', {id:'accountBox'});
    app.appendChild(el('div', {class:'info-card'}, [
      el('h3', {}, 'Preuzmite profil ordinacije'), clinicBox(),
      el('p', {class:'claim-step'}, '1. Izaberite paket'), planSel,
      el('p', {class:'claim-step', style:'margin-top:22px;'}, '2. Napravite nalog ili se prijavite'), accBox
    ]));
    ownerAccountFlow(accBox, {
      mode:'register', allowRegister:true, requireAttest:true,
      redirectPath:'preuzmi.html?id=' + encodeURIComponent(clinicId),
      saveIntent: () => ownerIntentSave({type:'claim', clinicId, plan: planSel.value(), attested:true}),
      onSignedIn: () => { doClaim(planSel.value()); }
    });
  }

  function renderSignedIn(user){
    app.textContent = '';
    const planSel = planCards(params.get('plan') in PLANS ? params.get('plan') : 'profil-plus');
    shownUserId = user.id;
    const attest = el('input', {type:'checkbox', id:'cAttest'});
    const terms = el('input', {type:'checkbox', id:'cTerms'});
    attest.checked = chosenAttest; terms.checked = chosenTerms;
    attest.addEventListener('change', () => { chosenAttest = attest.checked; });
    terms.addEventListener('change', () => { chosenTerms = terms.checked; });
    const msg = el('p', {class:'oa-msg', role:'status'});
    const btn = el('button', {type:'button', class:'btn btn-primary btn-block'}, 'Preuzmi ordinaciju');
    const out = el('button', {type:'button', class:'oa-link'}, 'Odjavi se i koristi drugi nalog');
    app.appendChild(el('div', {class:'info-card oa'}, [
      el('h3', {}, 'Preuzmite profil ordinacije'), clinicBox(),
      el('p', {class:'oa-intro'}, ['Prijavljeni ste kao ', el('strong', {}, user.email || ''), '.']),
      el('p', {class:'claim-step'}, 'Izaberite paket'), planSel,
      el('div', {class:'oa-checks'}, [
        el('label', {class:'oa-check'}, [attest, el('span', {}, OWNER_ATTEST_TEXT)]),
        el('label', {class:'oa-check'}, [terms, el('span', {}, ['Slažem se sa ', el('a', {href:'uslovi.html', target:'_blank', rel:'noopener'}, 'uslovima korišćenja'), ' i ',
          el('a', {href:'privatnost.html', target:'_blank', rel:'noopener'}, 'obaveštenjem o privatnosti'), ' (nacrt).'])])
      ]),
      btn, msg, el('div', {class:'oa-links'}, [out])
    ]));
    btn.addEventListener('click', () => {
      msg.className = 'oa-msg oa-err';
      if(!attest.checked){ msg.textContent = 'Potvrdite izjavu da ste ovlašćeni da zastupate ordinaciju.'; return; }
      if(!terms.checked){ msg.textContent = 'Morate prihvatiti uslove i obaveštenje o privatnosti.'; return; }
      doClaim(planSel.value());
    });
    out.addEventListener('click', async () => { await ownerSignOut(); render(); });
  }

  async function render(){
    if(!clinic){
      card('Ordinacija nije pronađena', [para('Otvorite stranicu ordinacije i kliknite „Ovo je moja ordinacija“.'), el('a', {class:'btn btn-primary', href:'pretraga.html'}, 'Pronađi ordinaciju')]);
      return;
    }
    if(!sb){ card('Preuzimanje profila', [para('Ova funkcija trenutno nije dostupna.')]); return; }
    const [state, user] = await Promise.all([PF.claimState(clinicId), getOwnerUser()]);

    if(user && state !== 'none'){
      // da li je ordinacija na ovom nalogu (RLS vraća samo korisnikove redove)
      const { data } = await sb.from('claims').select('id').eq('clinic_id', clinicId).eq('status', 'verified').limit(1);
      if(data && data.length){
        ownerIntentClear();
        return card('Ova ordinacija je na vašem nalogu', [clinicBox(), para('Možete da uredite profil.'), el('a', {class:'btn btn-primary', href: editUrl()}, 'Uredi profil'),
          el('a', {class:'btn btn-outline-navy', href:'moj-nalog.html', style:'margin-left:8px;'}, 'Moj nalog')]);
      }
    }
    if(state !== 'none') return alreadyClaimed();

    const intent = ownerIntentLoad();
    const mine = intent && intent.type === 'claim' && intent.clinicId === clinicId ? intent : null;
    if(user){
      if(!user.email_confirmed_at){
        const so = el('button', {type:'button', class:'btn btn-outline-navy'}, 'Odjavi se');
        so.addEventListener('click', async () => { await ownerSignOut(); render(); });
        return card('Potvrdite e-adresu', [clinicBox(), para(ERRORS.email_not_confirmed), so]);
      }
      // povratak sa Google naloga ili sa linka za potvrdu: izjava je data pre odlaska, pa se preuzima odmah
      if(mine && mine.attested && mine.plan in PLANS) return doClaim(mine.plan);
      return renderSignedIn(user);
    }
    renderStart(mine);
  }

  // SIGNED_IN stiže i pri povratku u karticu / osvežavanju tokena: ako je ekran već prikazan za istog korisnika, ne iscrtava se ponovo
  if(sb) sb.auth.onAuthStateChange((evt, session) => {
    if(evt === 'SIGNED_IN' && !busy){
      if(session && session.user && session.user.id === shownUserId) return;
      setTimeout(render, 0);
    } else if(evt === 'SIGNED_OUT'){ shownUserId = null; setTimeout(render, 0); }
  });
  render();
})();
