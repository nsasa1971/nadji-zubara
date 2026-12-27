/* admin.html — administratorska stranica (skrivena, noindex). Sve radnje idu kroz RPC funkcije u bazi
   (security definer, proveravaju is_admin()); ovde nema nikakvog tajnog ključa, samo publishable.
   Podaci iz baze se prikazuju isključivo preko textContent (el()). Naziv, adresa i telefon ordinacije
   iz imenika (imported-clinics.js) spajaju se u pregledaču. */
(function(){
  const app = document.getElementById('adminApp');
  if(!app) return;
  const BUCKET = 'clinic-images';
  // „Spremna za kontakt“ (tab Posete): u izabranom periodu pregledi >= READY_MIN_VIEWS ILI klikovi na „Pozovi“ >= READY_MIN_CALLS,
  // profil nije potvrđen (osnovni ili istekao) i kampanja nije „odbila“. Pragove menjate ovde.
  const READY_MIN_VIEWS = 15;
  const READY_MIN_CALLS = 2;
  // link za oporavak lozinke: hash ima type=recovery (Supabase ga čisti sam, zato se čita odmah pri učitavanju)
  let recovery = window.NZ_RECOVERY === true || /(^#|&)type=recovery(&|$)/.test(location.hash);
  const linkExpired = window.NZ_LINK_EXPIRED === true || /(^#|&)error_code=otp_expired(&|$)/.test(location.hash);
  if(linkExpired) { try{ history.replaceState(null, '', location.pathname + location.search); }catch(e){} }

  const ERRORS = {
    not_admin:'Nemate administratorski pristup.',
    invalid_transition:'Taj prelaz statusa nije dozvoljen (zahtev je u drugom stanju nego što prikaz pokazuje; osvežite listu).',
    invalid_status:'Nedozvoljen status.',
    note_required:'Napomena je obavezna.',
    note_too_long:'Napomena je predugačka (najviše 500 znakova).',
    claim_not_found:'Zahtev ne postoji.',
    claim_limit_verified:'Taj nalog već ima 5 verifikovanih ordinacija (najviše je 5).',
    change_not_found:'Izmena ne postoji ili je već obrađena.',
    owner_not_verified:'Podnosilac izmene nije (više) verifikovan vlasnik ove ordinacije.',
    no_pending_images:'Nijedna slika iz izmene više ne čeka (vlasnik ih je uklonio).',
    profile_not_found:'Profil ne postoji.',
    image_not_found:'Slika nije pronađena među odobrenima.',
    invalid_period:'Nedozvoljen period (mesec ili godina).',
    outreach_note:'Beleška je predugačka (najviše 1000 znakova).',
    invalid_input:'Neki podatak nije prihvaćen (naziv, adresa i opis ne smeju sadržati linkove, e-adrese ni brojeve telefona; proverite i dužine i koordinate).',
    not_found:'Ordinacija ne postoji (osvežite listu).',
    use_admin_review_logo:'Logo se odobrava preko posebne radnje (osvežite listu).',
    use_admin_review_cover:'Naslovna slika se odobrava preko posebne radnje (osvežite listu).',
    invalid_action:'Nepoznata radnja.',
    invalid_channel:'Izaberite kanal (Viber, mejl ili poziv).',
    invalid_clinic:'Neispravan id ordinacije.',
    clinic_not_published:'Ordinacija nije objavljena (potvrda vlasnika je moguća samo za objavljene nove ordinacije).',
    already_verified:'Ordinacija već ima potvrđenog vlasnika.',
    preauth_not_found:'Za ovu ordinaciju nema odobrenog vlasnika.',
    invalid_range:'Neispravan period (početak mora biti pre kraja).',
    newer_edit_exists:'Za ovo polje postoji novija izmena vlasnika. Prvo vratite nju.',
    revert_invalid:'Prethodna vrednost više ne prolazi današnja pravila (npr. sadrži link ili telefon), pa se ne može vratiti. Ispravite je ručno.',
    no_profile:'Profil ove ordinacije više ne postoji.',
    file_not_found:'Fajl loga nije pronađen u skladištu. Pokušajte ponovo.',
    no_previous_logo:'Ordinacija nema prethodni logo koji može da se vrati.',
    'row-level security':'Nemate pravo da otpremite logo (prijavite se ponovo kao admin).',
    'Payload too large':'Slika je prevelika. Izaberite manju.'
  };
  function errText(error){
    const m = (error && error.message) || '';
    for(const k in ERRORS) if(m.indexOf(k) >= 0) return ERRORS[k];
    return 'Radnja nije uspela: ' + (m || 'nepoznata greška');
  }
  function fmtDate(d){ return d ? new Date(d).toLocaleString('sr-Latn-RS', {day:'numeric', month:'numeric', year:'numeric', hour:'2-digit', minute:'2-digit'}) : ''; }
  function fmtDay(d){ return d ? new Date(d).toLocaleDateString('sr-Latn-RS', {day:'numeric', month:'numeric', year:'numeric'}) : ''; }
  const FIELD = {name:'Naziv', address:'Adresa', team:'Tim', images:'Slike', logo:'Logo', cover:'Naslovna slika'};
  const CLAIM_STATUS = {pending:['Na čekanju','chip-pending'], verified:['Verifikovano','chip-open'], rejected:['Odbijeno','chip-closed'], revoked:['Opozvano','chip-closed']};

  let tab = 'overview';
  let claimFilter = 'pending';
  let counts = {claims:0, changes:0, expiring:0, expired:0, due:0, newc:0, newTakeovers:0, newEdits:0, loaded:false};
  let newFilter = 'pending';
  let flash = null;     // {text, ok}
  const content = el('div', {id:'adminContent'});

  /* ------------------------------------------------------------- dijalog potvrde */
  // Vraća Promise<{ok, note}>. noteMode: 'none' | 'optional' | 'required'
  function confirmDialog(opts){
    return new Promise(resolve => {
      const note = el('textarea', {rows:'3', maxlength:'500', placeholder: opts.notePlaceholder || 'Napomena', id:'dlgNote'});
      const err = el('p', {style:'color:var(--closed);font-size:13.5px;margin:6px 0 0;min-height:18px;', role:'alert'});
      const ok = el('button', {type:'button', class:'btn btn-primary'}, opts.confirmLabel || 'Potvrdi');
      const cancel = el('button', {type:'button', class:'btn btn-outline-navy'}, 'Otkaži');
      const kids = [el('h3', {id:'dlgTitle', style:'margin:0 0 8px;'}, opts.title), el('p', {style:'margin:0 0 12px;'}, opts.text)];
      let choice = null;
      if(opts.choices){
        choice = el('select', {id:'dlgChoice'}, opts.choices.map(c => el('option', {value:c.value}, c.label)));
        kids.push(el('div', {class:'form-field'}, [el('label', {for:'dlgChoice'}, opts.choiceLabel || 'Izbor'), choice]));
      }
      if(opts.noteMode && opts.noteMode !== 'none'){
        kids.push(el('div', {class:'form-field'}, [el('label', {for:'dlgNote'}, opts.noteMode === 'required' ? 'Napomena (obavezna)' : 'Napomena (nije obavezna)'), note]));
      }
      kids.push(err, el('div', {style:'display:flex;gap:10px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap;'}, [cancel, ok]));
      const box = el('div', {class:'admin-dialog', role:'dialog', 'aria-modal':'true', 'aria-labelledby':'dlgTitle'}, kids);
      const overlay = el('div', {class:'admin-overlay'}, [box]);
      function close(v){ document.removeEventListener('keydown', onKey); overlay.remove(); resolve(v); }
      function onKey(e){ if(e.key === 'Escape') close({ok:false}); }
      document.addEventListener('keydown', onKey);
      cancel.addEventListener('click', () => close({ok:false}));
      overlay.addEventListener('click', e => { if(e.target === overlay) close({ok:false}); });
      ok.addEventListener('click', () => {
        const v = note.value.trim();
        if(opts.noteMode === 'required' && !v){ err.textContent = 'Napomena je obavezna.'; note.focus(); return; }
        close({ok:true, note: v || null, choice: choice ? choice.value : null});
      });
      document.body.appendChild(overlay);
      (opts.noteMode && opts.noteMode !== 'none' ? note : (choice || cancel)).focus();
    });
  }

  /* ------------------------------------------------------------ pomoćni elementi */
  function clinicInfo(clinicId){
    const c = typeof getClinicById === 'function' ? getClinicById(clinicId) : null;
    return c ? {name:c.name, address:c.address || '', phone:c.phone || '', city:c.city || ''} : {name:clinicId, address:'', phone:'', city:''};
  }
  function telHref(p){ const d = String(p || '').replace(/[^0-9+]/g, ''); return /^\+?[0-9]{5,20}$/.test(d) ? 'tel:' + d : null; }
  function chip(label, cls){ return el('span', {class:'chip ' + cls}, label); }
  function row(label, value, big){
    return el('div', {style:'margin:6px 0;'}, [el('span', {style:'color:var(--muted);font-size:13px;display:block;'}, label), el('span', {style: big ? 'font-size:22px;font-weight:700;color:var(--navy);' : 'font-size:14.5px;'}, value)]);
  }
  function actionBtn(label, cls, handler){
    const b = el('button', {type:'button', class:'btn ' + cls + ' btn-sm'}, label);
    b.addEventListener('click', async () => { b.disabled = true; try{ await handler(); } finally { b.disabled = false; } });
    return b;
  }
  async function run(promiseFactory, okText){
    const { error } = await promiseFactory();
    flash = error ? {text: errText(error), ok:false} : {text: okText, ok:true};
    await render();
  }

  /* ---------------------------------------------------------------- Zahtevi */
  async function viewClaims(){
    const sel = el('select', {id:'claimFilter', 'aria-label':'Status zahteva'},
      [['pending','Na čekanju'],['verified','Verifikovani'],['rejected','Odbijeni'],['revoked','Opozvani'],['','Svi']].map(([v,l]) => {
        const o = el('option', {value:v}, l); if(v === claimFilter) o.selected = true; return o; }));
    sel.addEventListener('change', () => { claimFilter = sel.value; render(); });
    const out = [el('div', {style:'margin-bottom:14px;'}, [sel])];
    const { data, error } = await sb.rpc('admin_list_claims', {p_status: claimFilter || null});
    if(error){ out.push(el('div', {class:'info-card'}, errText(error))); return out; }
    if(!data.length) out.push(el('div', {class:'info-card'}, 'Nema zahteva u ovom statusu.'));
    data.forEach(c => {
      const info = clinicInfo(c.clinic_id);
      const [lbl, cls] = CLAIM_STATUS[c.status] || [c.status, ''];
      const tel = telHref(info.phone);
      const kids = [
        el('div', {style:'display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap;'}, [
          el('div', {}, [el('strong', {}, info.name), el('div', {style:'color:var(--muted);font-size:14px;'}, info.address)]), el('div', {style:'display:flex;gap:6px;flex-wrap:wrap;'}, [newChip('claims', c.requested_at), chip(lbl, cls)].filter(Boolean))]),
        tel ? el('a', {class:'btn btn-primary adm-call', href:tel}, '☎ Pozovi ' + info.phone) : null,
        row('Broj iz imenika (zovem)', tel ? el('a', {href:tel}, info.phone) : (info.phone || 'Nema broja'), true),
        row('Kod za proveru', c.verification_code, true),
        row('E-adresa podnosioca', c.email || ''),
        row('Poslato', fmtDate(c.requested_at))
      ].filter(Boolean);
      if(c.notes) kids.push(row('Napomena podnosioca', c.notes));
      if(c.admin_note) kids.push(row('Naša napomena (vidi je podnosilac)', c.admin_note));
      if(c.decided_at) kids.push(row('Rešeno', fmtDate(c.decided_at)));
      const btns = [];
      const label = info.name;
      if(c.status === 'pending'){
        btns.push(actionBtn('Verifikuj', 'btn-primary', async () => {
          const r = await confirmDialog({title:'Verifikovati zahtev?', text:'Ordinacija „' + label + '“ — ' + c.email + '. Od tog trenutka teče 6 besplatnih meseci, a vlasnik dobija pristup formi za izmenu profila.', noteMode:'optional', confirmLabel:'Verifikuj'});
          if(r.ok) await run(() => sb.rpc('admin_set_claim_status', {p_id:c.id, p_status:'verified', p_note:r.note}), 'Zahtev je verifikovan.');
        }));
        btns.push(actionBtn('Odbij', 'btn-outline-navy', async () => {
          const r = await confirmDialog({title:'Odbiti zahtev?', text:'Ordinacija „' + label + '“ — ' + c.email + '. Podnosilac vidi napomenu kao razlog i može ponovo da se prijavi tek posle 30 dana.', noteMode:'required', confirmLabel:'Odbij'});
          if(r.ok) await run(() => sb.rpc('admin_set_claim_status', {p_id:c.id, p_status:'rejected', p_note:r.note}), 'Zahtev je odbijen.');
        }));
      }
      if(c.status === 'verified'){
        btns.push(actionBtn('Opozovi', 'btn-outline-navy', async () => {
          const r = await confirmDialog({title:'Opozvati pristup?', text:'Ordinacija „' + label + '“ — ' + c.email + '. Vlasnik odmah gubi pristup, a javni profil se sakriva.', noteMode:'required', confirmLabel:'Opozovi'});
          if(r.ok) await run(() => sb.rpc('admin_set_claim_status', {p_id:c.id, p_status:'revoked', p_note:r.note}), 'Pristup je opozvan, profil je sakriven.');
        }));
      }
      if(btns.length) kids.push(el('div', {style:'display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;'}, btns));
      out.push(el('div', {class:'info-card'}, kids));
    });
    return out;
  }

  /* ----------------------------------------------------------------- Izmene */
  // Logo: odobri/odbij; baza vraća putanje fajlova koje treba obrisati iz bucket-a (stari zamenjeni logo, odnosno odbijeni fajl)
  async function reviewLogo(c, info, approve, note){
    const what = c.field === 'cover' ? 'Naslovna slika' : 'Logo';
    const { data, error } = await sb.rpc(c.field === 'cover' ? 'admin_review_cover' : 'admin_review_logo', {p_id:c.id, p_approve:approve, p_note:note});
    if(error){ flash = {text: errText(error), ok:false}; return render(); }
    let delFailed = false;
    if(Array.isArray(data) && data.length){ const del = await sb.storage.from(BUCKET).remove(data); delFailed = !!del.error; }
    const f = c.field === 'cover';
    flash = {text: what + (approve ? (f ? ' je odobrena (' : ' je odobren (') : (f ? ' je odbijena (' : ' je odbijen (')) + info.name + ').' + (delFailed ? ' Brisanje starog fajla iz skladišta nije uspelo (obriši ga ručno u Storage-u).' : ''), ok: !delFailed};
    await render();
  }

  async function viewChanges(){
    const out = [];
    const { data, error } = await sb.rpc('admin_list_changes');
    if(error){ out.push(el('div', {class:'info-card'}, errText(error))); return out; }
    if(!data.length) out.push(el('div', {class:'info-card'}, 'Nema izmena na čekanju.'));
    // izmena adrese nove ordinacije: treba nam red iz new_clinics (id, grad, koordinate) da bi se koordinate sačuvale u istom koraku
    let ncByClinic = {};
    if(data.some(c => c.field === 'address' && /^nova-/.test(c.clinic_id || ''))){
      const r = await sb.rpc('admin_list_new_clinics');
      (r.data || []).forEach(n => { ncByClinic[n.clinic_id] = n; });
    }

    // potpisani URL-ovi za sve slike na čekanju (admin ima SELECT politiku nad bucketom)
    const paths = [];
    data.forEach(c => { if(c.field === 'images' && c.new_value && Array.isArray(c.new_value.paths)) c.new_value.paths.forEach(p => paths.push(p)); });
    data.forEach(c => { if((c.field === 'logo' || c.field === 'cover') && c.new_value && typeof c.new_value.path === 'string') paths.push(c.new_value.path); });
    const urls = {};
    if(paths.length){
      const { data: signed } = await sb.storage.from(BUCKET).createSignedUrls(paths, 3600);
      (signed || []).forEach(s => { if(s && s.signedUrl) urls[s.path] = s.signedUrl; });
    }

    data.forEach(c => {
      const info = clinicInfo(c.clinic_id);
      const kids = [
        el('div', {style:'display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap;'}, [
          el('div', {}, [el('strong', {}, (FIELD[c.field] || c.field) + ' — ' + info.name), el('div', {style:'color:var(--muted);font-size:14px;'}, info.address)]),
          el('div', {style:'display:flex;gap:6px;flex-wrap:wrap;'}, [newChip('changes', c.created_at), chip(c.owner_verified ? 'Vlasnik verifikovan' : 'Vlasnik NIJE verifikovan', c.owner_verified ? 'chip-open' : 'chip-closed')].filter(Boolean))]),
        row('Podnosilac', c.email || ''), row('Poslato', fmtDate(c.created_at))
      ];
      let addrBlock = null;   // polje za nove koordinate kad je adresa zaista promenjena (nova ordinacija)
      if(c.field === 'name' || c.field === 'address'){
        const cur = c.current_value != null ? String(c.current_value) : (c.field === 'name' ? info.name : info.address);
        kids.push(row('Sada javno', cur), row('Predloženo', String(c.new_value), true));
        if(c.field === 'address'){
          const nc = ncByClinic[c.clinic_id] || null;
          const cl = typeof getClinicById === 'function' ? getClinicById(c.clinic_id) : null;
          const city = (nc && nc.grad) || (cl && cl.city) || '';
          if(sameAddress(nc ? nc.adresa : cur, String(c.new_value), city)){
            kids.push(el('p', {class:'adm-hint', style:'margin:6px 0 0;'}, 'Adresa je u suštini ista (samo drugačiji zapis): pin na mapi ostaje.'));
          } else if(nc){
            addrBlock = addressCoordsBlock(String(c.new_value), city);
            kids.push(addrBlock.node);
          } else {
            kids.push(el('div', {class:'nc-coords-prev is-bad', role:'status'}, 'Adresa je promenjena. Pin ove ordinacije je sakriven dok se koordinate ne ažuriraju. Koordinate uvezenih ordinacija ne unose se ovde (tok geokodiranja, tools/geocode_clinics.py).'));
          }
        }
      } else if(c.field === 'team'){
        const fmt = list => (Array.isArray(list) && list.length) ? list.map(m => m.name + (m.role ? ' (' + m.role + ')' : '')).join(', ') : '— (nema)';
        kids.push(row('Sada javno', fmt(c.current_value)), row('Predloženo', fmt(c.new_value), true));
      } else if(c.field === 'images'){
        const ps = (c.new_value && c.new_value.paths) || [];
        const grid = el('div', {class:'owner-thumbs'}, ps.map(p => {
          if(!urls[p]) return el('div', {class:'owner-thumb'}, [el('div', {class:'owner-thumb-empty'}, 'Nedostupna')]);
          const im = el('img', {alt:'', loading:'lazy'}); im.src = urls[p];
          return el('div', {class:'owner-thumb'}, [el('a', {href:urls[p], target:'_blank', rel:'noopener'}, [im])]);
        }));
        kids.push(row('Slike na čekanju (' + ps.length + ')', ''), grid);
      }
      if(c.field === 'logo' || c.field === 'cover'){
        const u = c.new_value && urls[c.new_value.path];
        const cover = c.field === 'cover';
        const frame = (cls, size) => { const f = el('div', {class:(cover ? 'cover-frame' : 'logo-frame') + (cls ? ' ' + cls : '')}); if(u){ const im = el('img', {alt:(cover ? 'Naslovna slika' : 'Logo') + ' na čekanju: ' + info.name, width:String(cover ? 300 : size), height:String(cover ? 110 : size)}); if(!cover && typeof PF !== 'undefined' && PF.trimLogo) PF.trimLogo(u).then(s => { im.src = s; }); else im.src = u; f.appendChild(im); } else f.textContent = 'Nedostupna'; return f; };
        kids.push(row((cover ? 'Naslovna slika' : 'Logo') + ' na čekanju', ''));
        if(cover) kids.push(el('div', {class:'logo-meta'}, [el('span', {class:'hint'}, 'Ovako izgleda na kartici:'), frame('card'), el('span', {class:'hint'}, 'Ovako izgleda u zaglavlju stranice:'), frame('head'), el('strong', {}, info.name)]));
        else kids.push(el('div', {class:'logo-row'}, [frame('', 96), el('div', {class:'logo-meta'}, [el('span', {class:'hint'}, 'Ovako izgleda na kartici:'), frame('sm', 44), el('strong', {}, info.name)])]));
      }
      kids.push(el('div', {style:'display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;'}, [
        actionBtn('Odobri', 'btn-primary', async () => {
          if(c.field === 'logo' || c.field === 'cover') return reviewLogo(c, info, true, null);
          if(addrBlock){
            const pc = addrBlock.get();
            if(pc.error){ addrBlock.focus(); return; }   // greška je već prikazana ispod polja
            if(pc.empty){
              const r = await confirmDialog({title:'Odobriti bez koordinata?', text:'Adresa je promenjena, a koordinate nisu unete. Pin ove ordinacije ostaje sakriven dok ih ne unesete (tab Nove, Izmeni).', confirmLabel:'Odobri bez koordinata'});
              if(!r.ok) return;
            }
            const nc = ncByClinic[c.clinic_id];
            const rv = await sb.rpc('admin_review_change', {p_id:c.id, p_approve:true, p_note:null});
            if(rv.error){ flash = {text:errText(rv.error), ok:false}; await render(); return; }
            // isti korak: nova adresa (bez grada na kraju) i koordinate u new_clinics, pa pin ostaje na mapi
            const p = {adresa: stripCityFromAddress(String(c.new_value), nc.grad)};
            if(!pc.empty){ p.lat = pc.lat; p.lng = pc.lng; }
            const up = await sb.rpc('admin_update_new_clinic', {p_id:nc.id, p});
            if(!pc.empty && !up.error) autoLocSet(nc.id, false);
            flash = up.error ? {text:'Izmena adrese je odobrena, ali koordinate nisu sačuvane (' + errText(up.error) + '). Unesite ih u tabu Nove, Izmeni.', ok:false}
                             : {text:'Izmena je odobrena (Adresa — ' + info.name + ').' + (pc.empty ? ' Bez koordinata: pin ostaje sakriven.' : ' Koordinate su sačuvane.'), ok:true};
            await render(); return;
          }
          await run(() => sb.rpc('admin_review_change', {p_id:c.id, p_approve:true, p_note:null}), 'Izmena je odobrena (' + (FIELD[c.field] || c.field) + ' — ' + info.name + ').');
        }),
        actionBtn('Odbij', 'btn-outline-navy', async () => {
          const isLogo = c.field === 'logo' || c.field === 'cover';
          const r = await confirmDialog({title: isLogo ? 'Odbiti sliku?' : 'Odbiti izmenu?', text:(FIELD[c.field] || c.field) + ' za „' + info.name + '“ se ne objavljuje. Vlasnik vidi napomenu kao razlog.', noteMode: isLogo ? 'optional' : 'required', confirmLabel:'Odbij', notePlaceholder:'Razlog (vlasnik ga vidi)'});
          if(!r.ok) return;
          if(isLogo) return reviewLogo(c, info, false, r.note);
          await run(() => sb.rpc('admin_review_change', {p_id:c.id, p_approve:false, p_note:r.note}), 'Izmena je odbijena.');
        })
      ]));
      out.push(el('div', {class:'info-card'}, kids));
    });
    const sec = await ownerEditsSection();
    // „2 čeka + 5 novih“: izmene koje čekaju odobrenje, posebno od izmena vlasnika objavljenih posle mog poslednjeg ulaska u ovaj tab
    out.unshift(el('p', {class:'adm-sum', role:'status'}, data.length + ' čeka + ' + (sec.newCount || 0) + ' novih'));
    sec.forEach(n => out.push(n));
    return out;
  }

  /* -------------------------------------------- izmene vlasnika koje su odmah objavljene (migracija 130) */
  const EDIT_FIELD = {phones:'Telefoni', website:'Sajt', description:'Opis', services:'Usluge', custom_services:'Druge usluge', hours:'Radno vreme', socials:'Društvene mreže', price_list:'Cenovnik'};
  const DAY_FULL = {mon:'Ponedeljak', tue:'Utorak', wed:'Sreda', thu:'Četvrtak', fri:'Petak', sat:'Subota', sun:'Nedelja'};
  const SOCIAL_NAME = {facebook:'Facebook', instagram:'Instagram', tiktok:'TikTok', youtube:'YouTube', linkedin:'LinkedIn', x:'X', twitter:'X'};
  const EMPTY_TXT = '— (prazno)';
  // domen i prvi deo putanje, bez https:// i www.
  function shortLink(u){
    const raw = String(u || '').trim();
    if(!raw) return '';
    const t = raw.replace(/^[a-z]+:\/\//i, '').replace(/^www\./i, '').split(/[?#]/)[0].replace(/\/+$/, '');
    const parts = t.split('/');
    const out = parts.slice(0, 2).join('/');
    return out.length > 38 ? out.slice(0, 37) + '…' : out + (parts.length > 2 ? '/…' : '');
  }
  function linkNode(u){
    const raw = String(u || '').trim();
    const href = /^https?:\/\//i.test(raw) ? raw : (/^[\w.-]+\.[a-z]{2,}/i.test(raw) ? 'https://' + raw : null);
    if(!href) return document.createTextNode(raw);
    return el('a', {href, target:'_blank', rel:'noopener noreferrer'}, shortLink(raw) || raw);
  }
  function lineNode(parts){ return el('div', {class:'oe-line'}, parts); }
  // Čitljiva vrednost izmene (čvor): nikad sirov JSON ili ključevi
  function editValueNode(field, v){
    const wrap = el('div', {class:'oe-val'});
    const empty = () => { wrap.appendChild(document.createTextNode(EMPTY_TXT)); return wrap; };
    if(v == null || v === '' || (Array.isArray(v) && !v.length) || (typeof v === 'object' && !Array.isArray(v) && !Object.keys(v).length)) return empty();
    if(field === 'socials' && typeof v === 'object' && !Array.isArray(v)){
      Object.keys(v).filter(k => v[k]).forEach(k => wrap.appendChild(lineNode([(SOCIAL_NAME[k] || k.charAt(0).toUpperCase() + k.slice(1)) + ': ', linkNode(v[k])])));
      return wrap.childNodes.length ? wrap : empty();
    }
    if(field === 'website'){ wrap.appendChild(lineNode([linkNode(v)])); return wrap; }
    if(field === 'hours' && typeof v === 'object' && !Array.isArray(v)){
      Object.keys(DAY_FULL).filter(k => k in v).forEach(k => wrap.appendChild(lineNode([DAY_FULL[k] + ': ' + (v[k] || 'zatvoreno')])));
      return wrap.childNodes.length ? wrap : empty();
    }
    if(field === 'services' && Array.isArray(v)){
      wrap.appendChild(document.createTextNode(v.map(k => (typeof serviceName === 'function' ? serviceName(k) : k)).join(', ')));
      return wrap;
    }
    if(field === 'phones' && Array.isArray(v)){ v.forEach(x => wrap.appendChild(lineNode([String(x)]))); return wrap; }
    if(field === 'price_list' && Array.isArray(v)){
      v.slice(0, 12).forEach(i => wrap.appendChild(lineNode([(i && i.naziv ? i.naziv : '?') + (i && i.cena != null && i.cena !== '' ? ': ' + i.cena : '')])));
      if(v.length > 12) wrap.appendChild(lineNode(['… i još ' + (v.length - 12)]));
      return wrap;
    }
    if(Array.isArray(v)){ wrap.appendChild(document.createTextNode(v.map(x => typeof x === 'string' ? x : JSON.stringify(x)).join(', '))); return wrap; }
    if(typeof v === 'string'){ wrap.appendChild(document.createTextNode(v)); return wrap; }
    const j = JSON.stringify(v);
    wrap.appendChild(document.createTextNode(j.length > 300 ? j.slice(0, 300) + '…' : j));
    return wrap;
  }
  function editRow(label, valueNode){
    return el('div', {class:'oe-row'}, [el('span', {class:'oe-label'}, label), valueNode]);
  }
  async function ownerEditsSection(){
    const out = [el('h2', {class:'adm-h2', style:'margin:28px 0 6px;font-size:19px;'}, 'Izmene vlasnika (već objavljeno)'),
      el('p', {class:'adm-hint', style:'margin:0 0 12px;'}, 'Ovo su izmene koje je vlasnik već objavio. Dodirnite Poništi izmenu samo ako nešto nije u redu.')];
    const { data, error } = await sb.rpc('admin_list_owner_edits', {p_limit: 60});
    if(error){
      const missing = error.code === 'PGRST202' || /could not find the function/i.test(error.message || '');
      out.push(el('div', {class:'info-card'}, missing ? 'Istorija izmena nije dostupna dok se ne primeni migracija 130.' : errText(error)));
      return out;
    }
    if(!data.length){ out.push(el('div', {class:'info-card'}, 'Još nema izmena koje su vlasnici sami objavili.')); return out; }
    out.newCount = data.filter(e => !e.reverted_at && isNewItem('changes', e.changed_at)).length;
    data.forEach(e => {
      const info = clinicInfo(e.clinic_id);
      const fname = EDIT_FIELD[e.field] || e.field;
      const kids = [
        el('div', {class:'oe-head'}, [
          el('div', {class:'oe-title'}, [el('strong', {}, fname + ' — ' + info.name), el('div', {class:'oe-sub'}, info.address)]),
          e.reverted_at ? chip('Poništeno', 'chip-pending') : newChip('changes', e.changed_at)].filter(Boolean)),
        editRow('Nalog', document.createTextNode(e.email || '')), editRow('Vreme', document.createTextNode(fmtDate(e.changed_at))),
        editRow('Bilo', editValueNode(e.field, e.old_value)), editRow('Sada', editValueNode(e.field, e.new_value))
      ];
      if(e.can_revert){
        const box = el('div', {class:'oe-actions'});
        const showStart = () => {
          box.textContent = '';
          box.appendChild(actionBtn('Poništi izmenu', 'btn-outline-navy', async () => showConfirm()));
        };
        const showConfirm = () => {
          box.textContent = '';
          box.appendChild(el('p', {class:'oe-confirm', role:'alert'}, 'Da li ste sigurni? ' + fname + ' za „' + info.name + '“ se vraća na vrednost pre ove izmene.'));
          const btns = el('div', {class:'oe-confirm-btns'});
          btns.appendChild(actionBtn('Da, poništi', 'btn-primary', async () => {
            await run(() => sb.rpc('admin_revert_owner_edit', {p_id: e.id}), 'Poništeno: ' + fname + ' — ' + info.name + '.');
          }));
          btns.appendChild(actionBtn('Ne', 'btn-outline-navy', async () => showStart()));
          box.appendChild(btns);
        };
        showStart();
        kids.push(box);
      } else if(!e.reverted_at){
        kids.push(el('p', {class:'adm-hint', style:'margin:10px 0 0;'}, 'Postoji novija izmena ovog polja; prvo poništite nju.'));
      }
      const card = el('div', {class:'info-card oe-card'}, kids);
      out.push(card);
    });
    return out;
  }

  /* ------------------------------------------------------ Zameni logo (admin) */
  // Logo se otprema u bucket (admin ima pravo samo na putanju logoa), pa admin_replace_logo (migracija 140) odmah odobrava novi,
  // a stari ostaje sačuvan kao „zamenjen“ i može da se vrati. Sve provere uloge su u bazi.
  const LOGO_MAX = 512, LOGO_TARGET = 100 * 1024, LOGO_MAX_BYTES = 5 * 1024 * 1024;
  function sniffImage(b){
    if(b[0] === 0xFF && b[1] === 0xD8 && b[2] === 0xFF) return 'jpeg';
    if(b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4E && b[3] === 0x47) return 'png';
    if(b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'webp';
    return null;
  }
  function blobToDataUrl(blob){
    return new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(r.result); r.onerror = () => rej(new Error('Pregled nije dostupan.')); r.readAsDataURL(blob); });
  }
  // ista obrada kao pri otpremanju vlasnika: prazne margine se seku, najviše 512×512, WebP (ili JPEG), oko 100 KB
  async function prepareLogoFile(file){
    if(!file) throw new Error('Izaberite sliku.');
    if(file.size > LOGO_MAX_BYTES) throw new Error('Fajl je veći od 5 MB. Izaberite manju sliku.');
    if(!sniffImage(new Uint8Array(await file.slice(0, 16).arrayBuffer()))) throw new Error('Logo mora biti PNG, JPG ili WebP slika.');
    let bmp;
    try{ bmp = await createImageBitmap(file); }
    catch(e){
      const du = await blobToDataUrl(file);
      bmp = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = () => rej(new Error('Slika se ne može otvoriti. Izaberite drugu.')); im.src = du; });
    }
    const w0 = bmp.width || bmp.naturalWidth, h0 = bmp.height || bmp.naturalHeight;
    if(!w0 || !h0) throw new Error('Slika se ne može otvoriti. Izaberite drugu.');
    const crop = (typeof PF !== 'undefined' && PF.logoRect) ? PF.logoRect(bmp, w0, h0) : null;
    const sx = crop ? crop.x : 0, sy = crop ? crop.y : 0, sw = crop ? crop.w : w0, sh = crop ? crop.h : h0;
    const k = Math.min(1, LOGO_MAX / sw, LOGO_MAX / sh);
    const w = Math.max(1, Math.round(sw * k)), h = Math.max(1, Math.round(sh * k));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const ctx = cv.getContext('2d');
    const toBlob = (type, q) => new Promise(res => cv.toBlob(res, type, q));
    ctx.clearRect(0, 0, w, h); ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
    let blob = null, ext = 'webp', type = 'image/webp';
    for(const q of [0.85, 0.75, 0.62, 0.5]){
      blob = await toBlob('image/webp', q);
      if(blob && blob.type !== 'image/webp') blob = null;
      if(!blob) break;
      if(blob.size <= LOGO_TARGET) break;
    }
    if(!blob){
      ext = 'jpg'; type = 'image/jpeg';
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h); ctx.drawImage(bmp, sx, sy, sw, sh, 0, 0, w, h);
      for(const q of [0.85, 0.75, 0.62, 0.5]){ blob = await toBlob('image/jpeg', q); if(blob && blob.size <= LOGO_TARGET) break; }
    }
    if(!blob || blob.size > LOGO_MAX_BYTES) throw new Error('Slika se ne može obraditi. Izaberite drugu.');
    return {blob, ext, type, w, h, dataUrl: await blobToDataUrl(blob)};
  }
  function logoPreviewFrame(dataUrl, small){
    const f = el('div', {class:'logo-frame' + (small ? ' sm' : '')});
    if(dataUrl){ const im = el('img', {alt:'Pregled loga', width: small ? '44' : '96', height: small ? '44' : '96'}); im.src = dataUrl; f.appendChild(im); }
    else f.textContent = 'Nema slike';
    return f;
  }
  // Dijalog: izbor slike sa telefona, uživo pregled (isto kao na sajtu: velika pločica i mala na kartici), čuvanje.
  function replaceLogoDialog(clinicId, name, active){
    return new Promise(resolve => {
      let prepared = null;
      const file = el('input', {type:'file', accept:'image/png,image/jpeg,image/webp', id:'logoFile'});
      const err = el('p', {style:'color:var(--closed);font-size:13.5px;margin:6px 0 0;min-height:18px;', role:'alert'});
      const preview = el('div', {class:'logo-row', id:'logoPreview'}, [logoPreviewFrame(null, false)]);
      const hist = el('p', {class:'adm-hint', style:'margin:8px 0 0;'}, '');
      const ok = el('button', {type:'button', class:'btn btn-primary'}, 'Sačuvaj logo'); ok.disabled = true;
      const cancel = el('button', {type:'button', class:'btn btn-outline-navy'}, 'Otkaži');
      const kids = [
        el('h3', {id:'dlgTitle', style:'margin:0 0 8px;'}, 'Zameni logo'),
        el('p', {style:'margin:0 0 10px;'}, name + '. Novi logo se odmah objavljuje, a stari ostaje sačuvan i može da se vrati.')
      ];
      if(active === false) kids.push(el('p', {class:'nc-addr-warn', role:'status'}, 'Ordinacija trenutno nema aktivan (preuzet) profil, pa se logo na sajtu vidi tek kad ga dobije.'));
      kids.push(el('div', {class:'form-field'}, [el('label', {for:'logoFile'}, 'Slika (PNG, JPG ili WebP, do 5 MB)'), file]), preview, err, hist,
        el('div', {style:'display:flex;gap:10px;justify-content:flex-end;margin-top:12px;flex-wrap:wrap;'}, [cancel, ok]));
      const box = el('div', {class:'admin-dialog', role:'dialog', 'aria-modal':'true', 'aria-labelledby':'dlgTitle'}, kids);
      const overlay = el('div', {class:'admin-overlay'}, [box]);
      let busy = false;
      function close(v){ document.removeEventListener('keydown', onKey); overlay.remove(); resolve(v); }
      function onKey(e){ if(e.key === 'Escape' && !busy) close({ok:false}); }
      document.addEventListener('keydown', onKey);
      cancel.addEventListener('click', () => { if(!busy) close({ok:false}); });
      overlay.addEventListener('click', e => { if(e.target === overlay && !busy) close({ok:false}); });
      file.addEventListener('change', async () => {
        err.textContent = ''; prepared = null; ok.disabled = true;
        preview.replaceChildren(logoPreviewFrame(null, false));
        const f = file.files && file.files[0];
        if(!f) return;
        try{
          prepared = await prepareLogoFile(f);
          preview.replaceChildren(logoPreviewFrame(prepared.dataUrl, false), el('div', {class:'logo-meta'}, [el('span', {class:'hint'}, 'Ovako izgleda na kartici:'), logoPreviewFrame(prepared.dataUrl, true)]));
          ok.disabled = false;
        }catch(e){ err.textContent = e.message || 'Slika se ne može obraditi.'; }
      });
      ok.addEventListener('click', async () => {
        if(!prepared || busy) return;
        busy = true; ok.disabled = true; cancel.disabled = true; err.textContent = '';
        const rnd = Math.random().toString(36).slice(2, 8);
        const path = clinicId + '/logo-' + Date.now().toString(36) + rnd + '.' + prepared.ext;
        try{
          const up = await sb.storage.from(BUCKET).upload(path, prepared.blob, {contentType: prepared.type, upsert:false});
          if(up.error) throw up.error;
          const rpc = await sb.rpc('admin_replace_logo', {p_clinic_id: clinicId, p_storage_path: path});
          if(rpc.error){ await sb.storage.from(BUCKET).remove([path]); throw rpc.error; }
          const drop = Array.isArray(rpc.data) ? rpc.data.filter(x => typeof x === 'string') : [];
          let cleanup = true;
          if(drop.length){ const del = await sb.storage.from(BUCKET).remove(drop); cleanup = !del.error; }
          busy = false; close({ok:true, cleanup});
        }catch(e){
          busy = false; cancel.disabled = false; ok.disabled = false;
          err.textContent = 'Logo nije sačuvan: ' + errText(e);
        }
      });
      document.body.appendChild(overlay);
      file.focus();
      // ko i kada je poslednji put menjao (iz evidencije)
      sb.rpc('admin_logo_history', {p_clinic_id: clinicId}).then(r => {
        if(r.error || !Array.isArray(r.data) || !r.data.length) return;
        const cur = r.data.find(x => x.status === 'approved');
        if(cur) hist.textContent = 'Trenutni logo postavio: ' + (cur.by_email || 'nepoznat nalog') + ', ' + fmtDate(cur.at) + '.';
      }).catch(() => {});
    });
  }
  function replaceLogoBtn(clinicId, name, active){
    return actionBtn('Zameni logo', 'btn-outline-navy', async () => {
      const r = await replaceLogoDialog(clinicId, name, active);
      if(!r.ok) return;
      flash = {text: r.cleanup === false ? 'Logo je zamenjen. Brisanje starih fajlova nije uspelo (obrišite ih ručno u Storage-u).' : 'Logo je zamenjen i odmah objavljen. Prethodni je sačuvan.', ok: r.cleanup !== false};
      await render();
    });
  }
  function restoreLogoBtn(clinicId, name){
    return actionBtn('Vrati prethodni logo', 'btn-outline-navy', async () => {
      const r = await confirmDialog({title:'Vratiti prethodni logo?', text:'Za ordinaciju „' + name + '“ se vraća prethodni logo, a trenutni ostaje sačuvan (može se ponovo zameniti).', noteMode:'none', confirmLabel:'Vrati logo'});
      if(!r.ok) return;
      await run(() => sb.rpc('admin_restore_previous_logo', {p_clinic_id: clinicId}), 'Prethodni logo je vraćen.');
    });
  }
  // koje od datih ordinacija imaju logo koji može da se vrati (jedan poziv; ako funkcije još nema, vraća prazan skup)
  async function logoPreviousSet(ids){
    if(!ids.length) return new Set();
    const r = await sb.rpc('admin_logo_previous', {p_clinic_ids: ids});
    return new Set(!r.error && Array.isArray(r.data) ? r.data : []);
  }

  /* ------------------------------------------------------ Objavljeni profili */
  const openImages = {};   // clinic_id -> true (prikazane slike)
  async function approvedImagesBlock(clinicId, info){
    let { data, error } = await sb.from('clinic_images').select('storage_path, position, created_at, kind').eq('clinic_id', clinicId).eq('status', 'approved').order('position', {ascending:true}).order('created_at', {ascending:true});
    if(error) ({ data, error } = await sb.from('clinic_images').select('storage_path, position, created_at').eq('clinic_id', clinicId).eq('status', 'approved').order('position', {ascending:true}).order('created_at', {ascending:true}));   // pre migracije 70
    if(error) return el('p', {}, 'Slike nisu dostupne.');
    const logo = data.find(i => i.kind === 'logo');
    const cover = data.find(i => i.kind === 'cover');
    const photos = data.filter(i => i.kind !== 'logo' && i.kind !== 'cover');
    if(!data.length) return el('p', {style:'font-size:14px;color:var(--muted);'}, 'Nema odobrenih slika.');
    const ps = photos.map(i => i.storage_path);
    const { data: signed } = await sb.storage.from(BUCKET).createSignedUrls(ps.concat(logo ? [logo.storage_path] : [], cover ? [cover.storage_path] : []), 3600);
    const urls = {}; (signed || []).forEach(s => { if(s && s.signedUrl) urls[s.path] = s.signedUrl; });
    const removeImage = (path, what) => actionBtn('Ukloni', 'btn-outline-navy', async () => {
      const r = await confirmDialog({title:'Ukloniti ' + what + '?', text:what.charAt(0).toUpperCase() + what.slice(1) + ' se skida sa javnog prikaza ordinacije „' + info.name + '“, a fajl se briše iz skladišta.', noteMode:'none', confirmLabel:'Ukloni'});
      if(!r.ok) return;
      const rpc = await sb.rpc('admin_remove_image', {p_storage_path:path});
      if(rpc.error){ flash = {text: errText(rpc.error), ok:false}; return render(); }
      const del = await sb.storage.from(BUCKET).remove([path]);
      flash = del.error ? {text:'Uklonjeno sa prikaza, ali brisanje fajla nije uspelo (obriši ga ručno u Storage-u).', ok:false} : {text:'Uklonjeno.', ok:true};
      await render();
    });
    const out = [];
    if(logo){
      const f = el('div', {class:'logo-frame'});
      if(urls[logo.storage_path]){ const im = el('img', {alt:'Logo: ' + info.name, width:'96', height:'96'}); im.src = urls[logo.storage_path]; f.appendChild(im); } else f.textContent = 'Nedostupan';
      out.push(el('div', {class:'logo-row'}, [f, el('div', {class:'logo-meta'}, [el('strong', {}, 'Logo'), removeImage(logo.storage_path, 'logo')])]));
    }
    if(cover){
      const f = el('div', {class:'cover-frame card'});
      if(urls[cover.storage_path]){ const im = el('img', {alt:'Naslovna slika: ' + info.name, width:'300', height:'110'}); im.src = urls[cover.storage_path]; f.appendChild(im); } else f.textContent = 'Nedostupna';
      out.push(el('div', {class:'logo-row'}, [f, el('div', {class:'logo-meta'}, [el('strong', {}, 'Naslovna slika'), removeImage(cover.storage_path, 'naslovnu sliku')])]));
    }
    if(ps.length){
      out.push(el('div', {class:'owner-thumbs'}, ps.map(p => {
        const kids = [];
        if(urls[p]){ const im = el('img', {alt:'', loading:'lazy'}); im.src = urls[p]; kids.push(im); } else kids.push(el('div', {class:'owner-thumb-empty'}, 'Nedostupna'));
        kids.push(removeImage(p, 'sliku'));
        return el('div', {class:'owner-thumb'}, kids);
      })));
    }
    return el('div', {}, out);
  }
  // rok profila: filter i sortiranje (stanje se pamti dok je stranica otvorena)
  let profFilter = 'all', profSort = 'recent';
  const DAY_MS = 86400000;
  function daysLeft(exp){ return Math.ceil((new Date(exp).getTime() - Date.now()) / DAY_MS); }
  function expiryText(exp){
    if(!exp) return '— (nema verifikovanog zahteva)';
    const d = daysLeft(exp);
    return fmtDay(exp) + (d > 0 ? ' (za ' + d + (d === 1 ? ' dan)' : ' dana)') : ' (istekao pre ' + Math.max(1, -d) + (Math.max(1, -d) === 1 ? ' dan)' : ' dana)'));
  }
  const PLAN_LABEL = {'osnovni':'Osnovni', 'profil-plus':'Profil+'};
  async function takeoversSection(){
    const rows = await fetchTakeovers();
    if(!rows) return [];
    const fresh = rows.filter(t => isNewItem('profiles', t.at)).sort((a, b) => new Date(b.at) - new Date(a.at));
    if(!fresh.length) return [];
    // naziv i grad: uvezene ordinacije iz kataloga, nove (nova-…) iz admin_list_new_clinics
    let nc = {};
    if(fresh.some(t => /^nova-/.test(t.clinic_id || ''))){
      const r = await sb.rpc('admin_list_new_clinics');
      (r.data || []).forEach(n => { nc[n.clinic_id] = n; });
    }
    const out = [el('h2', {class:'adm-h2', style:'margin:0 0 6px;font-size:19px;'}, 'Nova preuzimanja (' + fresh.length + ')'),
      el('p', {class:'adm-hint', style:'margin:0 0 12px;'}, 'Profili koje je vlasnik preuzeo posle vašeg poslednjeg ulaska u ovaj tab.')];
    fresh.slice(0, 30).forEach(t => {
      const info = clinicInfo(t.clinic_id), n = nc[t.clinic_id];
      const name = (n && n.naziv) || info.name, city = (n && n.grad) || info.city || '';
      const plan = t.plan ? (PLAN_LABEL[t.plan] || t.plan) : (takeoversNoPlan ? '— (prikazuje se posle migracije 160)' : '—');
      out.push(el('div', {class:'info-card takeover-card'}, [
        el('div', {class:'oe-head'}, [el('div', {class:'oe-title'}, [el('strong', {}, name), el('div', {class:'oe-sub'}, city || info.address)]), chip('Novo', 'chip-new')]),
        row('Paket', plan), row('Preuzeto', fmtDate(t.at)), row('Vlasnik', t.email || ''),
        el('div', {style:'margin-top:10px;'}, [el('a', {class:'btn btn-outline-navy btn-sm', href:'ordinacija.html?id=' + encodeURIComponent(t.clinic_id), target:'_blank', rel:'noopener'}, 'Otvori profil')])
      ]));
    });
    return out;
  }
  async function viewProfiles(){
    const out = [];
    (await takeoversSection()).forEach(n => out.push(n));
    const { data, error } = await sb.rpc('admin_list_profiles');
    if(error){ out.push(el('div', {class:'info-card'}, errText(error))); return out; }
    if(!data.length){ out.push(el('div', {class:'info-card'}, 'Još nijedan profil nije objavljen.')); return out; }
    const mkSel = (id, label, cur, opts, set) => {
      const sel = el('select', {id, 'aria-label':label}, opts.map(([v, l]) => { const o = el('option', {value:v}, l); if(v === cur) o.selected = true; return o; }));
      sel.addEventListener('change', () => { set(sel.value); render(); });
      return sel;
    };
    out.push(el('div', {style:'display:flex;gap:10px;flex-wrap:wrap;margin-bottom:14px;'}, [
      mkSel('profFilter', 'Filter roka', profFilter, [['all','Svi profili'],['d30','Ističe u 30 dana'],['d7','Ističe u 7 dana'],['expired','Isteklo']], v => { profFilter = v; }),
      mkSel('profSort', 'Sortiranje', profSort, [['recent','Poslednja izmena'],['expiry','Najpre ističu (po isteku)']], v => { profSort = v; })
    ]));
    const now = Date.now();
    let list = data.slice();
    if(profFilter === 'd30') list = list.filter(p => p.expires_at && new Date(p.expires_at).getTime() > now && new Date(p.expires_at).getTime() <= now + 30 * DAY_MS);
    if(profFilter === 'd7') list = list.filter(p => p.expires_at && new Date(p.expires_at).getTime() > now && new Date(p.expires_at).getTime() <= now + 7 * DAY_MS);
    if(profFilter === 'expired') list = list.filter(p => p.expires_at && new Date(p.expires_at).getTime() <= now);
    if(profSort === 'expiry') list.sort((a, b) => (a.expires_at ? new Date(a.expires_at).getTime() : Infinity) - (b.expires_at ? new Date(b.expires_at).getTime() : Infinity));
    if(!list.length) out.push(el('div', {class:'info-card'}, 'Nema profila za izabrani filter.'));
    const prevLogo = await logoPreviousSet(list.map(p => p.clinic_id));
    for(const p of list){
      const info = clinicInfo(p.clinic_id);
      const published = p.status === 'published';
      const expired = !!p.expires_at && new Date(p.expires_at).getTime() <= now;
      const soon = !!p.expires_at && !expired && daysLeft(p.expires_at) <= 30;
      const kids = [
        el('div', {style:'display:flex;justify-content:space-between;gap:10px;align-items:flex-start;flex-wrap:wrap;'}, [
          el('div', {}, [el('strong', {}, p.name || info.name), el('div', {style:'color:var(--muted);font-size:14px;'}, p.address || info.address)]),
          el('div', {style:'display:flex;gap:6px;flex-wrap:wrap;'}, [
            chip(published ? 'Objavljen' : 'Sakriven', published ? 'chip-open' : 'chip-closed'),
            expired ? chip('Istekao', 'chip-closed') : (soon ? chip('Ističe uskoro', 'chip-pending') : null)].filter(Boolean))]),
        row('Vlasnik', p.owner_email || '— (nema verifikovanog)'),
        row('Ističe', expiryText(p.expires_at)),
        row('Besplatno do / plaćeno do', (p.valid_until ? fmtDay(p.valid_until) : '—') + ' / ' + (p.paid_until ? fmtDay(p.paid_until) : '—')),
        row('Odobrene slike', String(p.approved_images)), row('Poslednja izmena', fmtDate(p.updated_at))
      ];
      const btns = [
        actionBtn(published ? 'Sakrij' : 'Objavi', published ? 'btn-outline-navy' : 'btn-primary', async () => {
          const r = await confirmDialog({title: published ? 'Sakriti profil?' : 'Objaviti profil?', text: published ? 'Profil „' + info.name + '“ se skriva sa sajta (prikazuju se uvezeni podaci).' : 'Profil „' + info.name + '“ postaje javno vidljiv.', noteMode:'none', confirmLabel: published ? 'Sakrij' : 'Objavi'});
          if(r.ok) await run(() => sb.rpc('admin_set_profile_status', {p_clinic_id:p.clinic_id, p_status: published ? 'hidden' : 'published'}), published ? 'Profil je sakriven.' : 'Profil je objavljen.');
        })
      ];
      if(p.expires_at){
        btns.push(actionBtn('Označi plaćeno', 'btn-primary', async () => {
          const r = await confirmDialog({title:'Označiti kao plaćeno?', text:'Profil „' + info.name + '“ ostaje potpun do izabranog roka. Period se računa od trenutnog isteka (ili od danas ako je već istekao).',
            noteMode:'none', confirmLabel:'Označi plaćeno', choiceLabel:'Period', choices:[{value:'month', label:'Mesec dana'},{value:'year', label:'Godinu dana'}]});
          if(r.ok) await run(() => sb.rpc('admin_mark_paid', {p_clinic_id:p.clinic_id, p_period:r.choice === 'year' ? 'year' : 'month'}), 'Plaćanje je evidentirano.');
        }));
      }
      if(p.expires_at){
        const cp = el('button', {type:'button', class:'btn btn-outline-navy btn-sm'}, 'Kopiraj podsetnik');
        cp.addEventListener('click', async () => {
          const ok = await copyText(reminderText(p.name || info.name, p.expires_at));
          cp.textContent = ok ? 'Kopirano ✓' : 'Kopiranje nije uspelo';
          setTimeout(() => { cp.textContent = 'Kopiraj podsetnik'; }, 2200);
        });
        btns.push(cp);
      }
      btns.push(replaceLogoBtn(p.clinic_id, p.name || info.name, !!p.expires_at && !expired));
      if(prevLogo.has(p.clinic_id)) btns.push(restoreLogoBtn(p.clinic_id, p.name || info.name));
      btns.push(actionBtn(openImages[p.clinic_id] ? 'Sakrij slike' : 'Slike (' + p.approved_images + ')', 'btn-outline-navy', async () => { openImages[p.clinic_id] = !openImages[p.clinic_id]; await render(); }));
      kids.push(el('div', {style:'display:flex;gap:10px;flex-wrap:wrap;margin-top:12px;'}, btns));
      if(openImages[p.clinic_id]) kids.push(await approvedImagesBlock(p.clinic_id, info));
      out.push(el('div', {class:'info-card'}, kids));
    }
    return out;
  }

  /* ----------------------------------------------------------------- Kampanja */
  const OUT_STATUS = {nije_kontaktirana:'Nije kontaktirana', kontaktirana:'Kontaktirana', zainteresovana:'Zainteresovana', nema_odgovora:'Nema odgovora', odbila:'Odbila'};
  const OUT_ORDER = ['nije_kontaktirana','kontaktirana','zainteresovana','nema_odgovora','odbila'];
  const OUT_CHIP = {nije_kontaktirana:'chip-closed', kontaktirana:'chip-pending', zainteresovana:'chip-open', nema_odgovora:'chip-pending', odbila:'chip-closed'};
  const PAGE = 40;
  let campCity = '', campStatus = '', campLimit = PAGE, campQuery = '';

  // šabloni poruka ({naziv}, {grad}, {link_stranice})
  const MSG = {
    prvi: 'Poštovani,\n\n' +
      'javljamo se iz Nađi Zubara (nadjizubara.rs), imenika stomatoloških ordinacija u Srbiji. Vaša ordinacija, {naziv} ({grad}), već je upisana u imenik: {link_stranice}\n\n' +
      'Ako su podaci tačni, ne morate ništa da radite. Ako želite da ih sami ispravite i dopunite (radno vreme, usluge, opis, cenovnik, fotografije) i dobijete oznaku „Profil vodi ordinacija“, to možete na stranici ordinacije klikom na „Ovo je moja ordinacija“. ' +
      'Prvih 6 meseci je besplatno, a zatim 500 RSD mesečno ili 5.000 RSD godišnje; osnovni prikaz ordinacije je uvek besplatan.\n\n' +
      'Slobodno nam se javite ako imate pitanja.\n\nSrdačan pozdrav,\nNađi Zubara\ninfo@nadjizubara.rs',
    podsetnik: 'Poštovani,\n\n' +
      'samo kratak podsetnik u vezi sa vašom ordinacijom, {naziv} ({grad}), na Nađi Zubara: {link_stranice}\n\n' +
      'Ako vam odgovara, profil možete da potvrdite i dopunite za nekoliko minuta (dugme „Ovo je moja ordinacija“ na toj stranici). Prvih 6 meseci je besplatno. ' +
      'Ako vas ne zanima, nema potrebe da odgovarate: ordinacija ostaje u imeniku u osnovnom prikazu (naziv, adresa i telefon), a ako želite da bude uklonjena, javite nam.\n\n' +
      'Hvala vam i srdačan pozdrav,\nNađi Zubara\ninfo@nadjizubara.rs'
  };
  function fillMsg(tpl, c){
    return tpl.replace(/\{naziv\}/g, c.name).replace(/\{grad\}/g, c.city || '').replace(/\{link_stranice\}/g, 'https://nadjizubara.rs/ordinacija.html?id=' + encodeURIComponent(c.id));
  }
  // izvedeni status iz zahteva: Poslala zahtev / Potvrđena / Plaća
  function claimBadge(o){
    if(!o || !o.claim_status) return null;
    if(o.claim_status === 'pending') return ['Poslala zahtev', 'chip-pending'];
    if(o.claim_status === 'verified'){
      const now = Date.now();
      const paid = o.paid_until && new Date(o.paid_until).getTime() > now && (!o.valid_until || new Date(o.paid_until).getTime() > new Date(o.valid_until).getTime());
      if(paid) return ['Plaća (do ' + fmtDay(o.paid_until) + ')', 'chip-open'];
      const exp = o.paid_until && o.valid_until ? Math.max(new Date(o.paid_until), new Date(o.valid_until)) : (o.valid_until ? new Date(o.valid_until).getTime() : null);
      return exp && exp <= now ? ['Potvrđena (istekla)', 'chip-closed'] : ['Potvrđena' + (exp ? ' (do ' + fmtDay(exp) + ')' : ''), 'chip-open'];
    }
    return null;   // odbijen ili opozvan zahtev ne prikazuje se kao status
  }

  let campSort = 'next', campDate = '', campFrom = '', campTo = '';
  async function viewCampaign(){
    const out = [];
    const [res, chRes] = await Promise.all([sb.rpc('admin_list_outreach'), sb.from('clinic_outreach').select('clinic_id, last_channel')]);
    const { data, error } = res;
    if(error){ out.push(el('div', {class:'info-card'}, errText(error))); return out; }
    const byId = {}; (data || []).forEach(o => { byId[o.clinic_id] = o; });
    // kanal poslednjeg kontakta (kolona last_channel; pre migracije 100 upit ne uspe i kanal se ne prikazuje)
    if(!chRes.error) (chRes.data || []).forEach(r => { if(byId[r.clinic_id]) byId[r.clinic_id].last_channel = r.last_channel; else byId[r.clinic_id] = {clinic_id:r.clinic_id, status:'nije_kontaktirana', last_channel:r.last_channel}; });
    const all = (typeof getAllPublicListings === 'function' ? getAllPublicListings() : []).filter(c => c.city && c.city !== 'Nepoznato');
    const cities = Array.from(new Set(all.map(c => c.city))).sort((a, b) => a.localeCompare(b, 'sr'));
    const rowCache = {};
    const rowFor = c => rowCache[c.id] || (rowCache[c.id] = Object.assign({status:'nije_kontaktirana', note:null, next_contact_at:null, last_contact_at:null, last_channel:null}, byId[c.id] || {}));

    // brojači na vrhu (sve ordinacije sa evidencijom, ne zavise od filtera); osvežavaju se posle svake brze radnje
    const cNums = {};
    const counterEls = {};
    const counterBox = el('div', {class:'adm-counters'}, [['sent', 'Poslato'], ['answered', 'Odgovorilo'], ['declined', 'Odbilo'], ['due', 'Čeka podsetnik']].map(([k, l]) => {
      const b = el('b', {}, '0'); counterEls[k] = b;
      return el('div', {class:'adm-counter'}, [b, el('span', {}, l)]);
    }));
    const today = isoDay(new Date());
    function updateCounters(){
      const ids = Array.from(new Set(Object.keys(byId).concat(Object.keys(rowCache))));
      const rows = ids.map(id => rowCache[id] || byId[id]);
      cNums.sent = rows.filter(r => r.status && r.status !== 'nije_kontaktirana').length;
      cNums.answered = rows.filter(r => r.status === 'zainteresovana').length;
      cNums.declined = rows.filter(r => r.status === 'odbila').length;
      cNums.due = rows.filter(r => r.next_contact_at && r.next_contact_at <= today && r.status !== 'odbila').length;
      Object.keys(counterEls).forEach(k => { counterEls[k].textContent = String(cNums[k]); });
    }
    all.forEach(c => { if(byId[c.id]) rowCache[c.id] = rowFor(c); });
    updateCounters();
    out.push(counterBox);

    // brojači po statusu (za izabrani grad)
    const inCity = all.filter(c => !campCity || c.city === campCity);
    const cnt = {}; OUT_ORDER.forEach(k => { cnt[k] = 0; });
    inCity.forEach(c => { cnt[rowFor(c).status]++; });

    const citySel = el('select', {id:'campCity', 'aria-label':'Grad'}, [el('option', {value:''}, 'Svi gradovi (' + all.length + ')')].concat(cities.map(g => { const o = el('option', {value:g}, g); if(g === campCity) o.selected = true; return o; })));
    citySel.addEventListener('change', () => { campCity = citySel.value; campLimit = PAGE; render(); });
    const q = el('input', {type:'search', id:'campQ', placeholder:'Naziv ordinacije…', 'aria-label':'Pretraga po nazivu', value:campQuery, maxlength:'60'});
    q.addEventListener('keydown', e => { if(e.key === 'Enter'){ campQuery = q.value.trim(); campLimit = PAGE; render(); } });
    q.addEventListener('change', () => { campQuery = q.value.trim(); campLimit = PAGE; render(); });
    const sortSel = el('select', {id:'campSort', 'aria-label':'Redosled'}, [['next', 'Redosled: sledeći kontakt'], ['last', 'Redosled: poslednje kontaktirane prve'], ['name', 'Redosled: naziv']].map(([v, l]) => { const o = el('option', {value:v}, l); if(v === campSort) o.selected = true; return o; }));
    sortSel.addEventListener('change', () => { campSort = sortSel.value; campLimit = PAGE; render(); });
    const dateSel = el('select', {id:'campDate', 'aria-label':'Datum poslednjeg kontakta'}, [['', 'Datum kontakta: svi'], ['danas', 'Kontaktirane danas'], ['7', 'Kontaktirane u poslednjih 7 dana'], ['30', 'Kontaktirane u poslednjih 30 dana'], ['nikad', 'Nikad kontaktirane'], ['custom', 'Prilagođeno (od – do)']].map(([v, l]) => { const o = el('option', {value:v}, l); if(v === campDate) o.selected = true; return o; }));
    dateSel.addEventListener('change', () => { campDate = dateSel.value; if(campDate === 'custom' && !campFrom){ campTo = today; campFrom = isoDay(Date.now() - 29 * 86400000); } campLimit = PAGE; render(); });
    out.push(el('div', {class:'camp-filters'}, [citySel, q]));
    out.push(el('div', {class:'camp-filters'}, [sortSel, dateSel]));
    if(campDate === 'custom'){
      const f = el('input', {type:'date', 'aria-label':'Kontakt od', value:campFrom}), t = el('input', {type:'date', 'aria-label':'Kontakt do', value:campTo});
      const apply = () => { campFrom = f.value; campTo = t.value; campLimit = PAGE; render(); };
      f.addEventListener('change', apply); t.addEventListener('change', apply);
      out.push(el('div', {class:'camp-filters'}, [el('label', {class:'camp-fld'}, [el('span', {}, 'Kontakt od'), f]), el('label', {class:'camp-fld'}, [el('span', {}, 'Kontakt do'), t])]));
    }
    out.push(el('div', {class:'camp-chips', role:'group', 'aria-label':'Status'}, [['', 'Svi (' + inCity.length + ')']].concat(OUT_ORDER.map(k => [k, OUT_STATUS[k] + ' (' + cnt[k] + ')'])).map(([k, l]) => {
      const b = el('button', {type:'button', class:'camp-chip' + (campStatus === k ? ' active' : ''), 'aria-pressed': campStatus === k ? 'true' : 'false'}, l);
      b.addEventListener('click', () => { campStatus = k; campLimit = PAGE; render(); });
      return b;
    })));

    let list = inCity.filter(c => !campStatus || rowFor(c).status === campStatus);
    if(campQuery){ const nq = normalizeText(campQuery); list = list.filter(c => normalizeText(c.name).indexOf(nq) >= 0); }
    // filter po datumu poslednjeg kontakta (lokalni dan)
    if(campDate){
      const dayOf = c => { const l = rowFor(c).last_contact_at; return l ? isoDay(l) : null; };
      if(campDate === 'nikad') list = list.filter(c => !dayOf(c));
      else if(campDate === 'danas') list = list.filter(c => dayOf(c) === today);
      else if(campDate === '7' || campDate === '30'){ const from = isoDay(Date.now() - (Number(campDate) - 1) * 86400000); list = list.filter(c => { const d = dayOf(c); return d && d >= from; }); }
      else if(campDate === 'custom') list = list.filter(c => { const d = dayOf(c); return d && (!campFrom || d >= campFrom) && (!campTo || d <= campTo); });
    }
    const byName = (a, b) => a.name.localeCompare(b.name, 'sr');
    if(campSort === 'last') list.sort((a, b) => { const la = rowFor(a).last_contact_at || '', lb = rowFor(b).last_contact_at || ''; return la < lb ? 1 : la > lb ? -1 : byName(a, b); });
    else if(campSort === 'name') list.sort(byName);
    else list.sort((a, b) => { const da = rowFor(a).next_contact_at || '9999', db = rowFor(b).next_contact_at || '9999'; return da < db ? -1 : da > db ? 1 : byName(a, b); });
    const sortText = {next:'datumu sledećeg kontakta', last:'poslednjem kontaktu (najnovije prve)', name:'nazivu'}[campSort];
    out.push(el('p', {class:'adm-hint'}, 'Prikazano ' + Math.min(campLimit, list.length) + ' od ' + list.length + ' ordinacija, sortirano po ' + sortText + '.'));
    if(!list.length) out.push(el('div', {class:'info-card'}, 'Nema ordinacija za izabrane filtere.'));

    list.slice(0, campLimit).forEach(c => out.push(campCard(c, rowFor(c), byId[c.id], updateCounters)));
    if(list.length > campLimit){
      const more = el('button', {type:'button', class:'btn btn-outline-navy adm-wide'}, 'Prikaži još (' + (list.length - campLimit) + ')');
      more.addEventListener('click', () => { campLimit += PAGE; const y = window.scrollY; render().then(() => window.scrollTo(0, y)); });
      out.push(more);
    }
    return out;
  }

  /* ------------------------------------------------- brze radnje u kampanji (zajedničko za Kampanju i Posete) */
  const CHANNEL = {viber:'Viber', mejl:'Mejl', poziv:'Poziv'};
  function dmy(d){ const x = new Date(d); return String(x.getDate()).padStart(2, '0') + '.' + String(x.getMonth() + 1).padStart(2, '0') + '.'; }
  function dmyFull(d){ const x = new Date(d); return x.getDate() + '.' + (x.getMonth() + 1) + '.' + x.getFullYear() + '.'; }
  function isoDay(d){ const x = new Date(d); return x.getFullYear() + '-' + String(x.getMonth() + 1).padStart(2, '0') + '-' + String(x.getDate()).padStart(2, '0'); }
  // npr. „Kontaktirana 03.12. Viber“ ili „Nije kontaktirana“
  function contactText(o){
    const st = OUT_STATUS[(o && o.status) || 'nije_kontaktirana'];
    const last = o && o.last_contact_at ? ' ' + dmy(o.last_contact_at) : '';
    return st + last + (o && o.last_channel && CHANNEL[o.last_channel] ? ' ' + CHANNEL[o.last_channel] : '');
  }
  // Jedan dodir: Poslata poruka (Viber / Mejl / Poziv), Odgovorila, Nema odgovora, Odbila. state se menja na licu mesta
  // ({status, last_contact_at, last_channel}); onChange() osvežava prikaz kartice i brojače.
  function quickButtons(clinicId, state, onChange){
    const msg = el('span', {class:'camp-saved qa-msg', role:'status'});
    const btns = [];
    const mk = (label, action, channel, isOn) => {
      const b = el('button', {type:'button', class:'btn btn-outline-navy btn-sm qa-btn', 'data-qa':action + (channel ? ':' + channel : '')}, label);
      b.addEventListener('click', async () => {
        btns.forEach(x => { x.disabled = true; });
        msg.style.color = 'var(--muted)'; msg.textContent = 'Čuvanje…';
        const { error } = await sb.rpc('admin_outreach_action', {p_clinic_id: clinicId, p_action: action, p_channel: channel || null});
        btns.forEach(x => { x.disabled = false; });
        if(error){ msg.style.color = 'var(--closed)'; msg.textContent = errText(error); return; }
        const now = new Date().toISOString();
        state.status = {poslata:'kontaktirana', odgovorila:'zainteresovana', odbila:'odbila', nema_odgovora:'nema_odgovora'}[action];
        if(action !== 'nema_odgovora') state.last_contact_at = now;
        if(channel) state.last_channel = channel;
        msg.style.color = 'var(--open)'; msg.textContent = 'Sačuvano ✓';
        setTimeout(() => { msg.textContent = ''; }, 2500);
        refreshOn();
        if(onChange) onChange();
      });
      btns.push(b);
      return b;
    };
    const rows = [
      el('div', {class:'qa-row'}, [el('span', {class:'qa-lbl'}, 'Poslata poruka:')].concat(['viber', 'mejl', 'poziv'].map(k => mk(CHANNEL[k], 'poslata', k)))),
      el('div', {class:'qa-row'}, [mk('Odgovorila', 'odgovorila'), mk('Nema odgovora', 'nema_odgovora'), mk('Odbila', 'odbila')])
    ];
    // istakni trenutno stanje (status, a za „poslata“ i kanal)
    function refreshOn(){
      btns.forEach(b => {
        const [act, ch] = b.getAttribute('data-qa').split(':');
        const want = {poslata:'kontaktirana', odgovorila:'zainteresovana', odbila:'odbila', nema_odgovora:'nema_odgovora'}[act];
        const on = state.status === want && (act !== 'poslata' || state.last_channel === ch);
        b.classList.toggle('is-on', on); b.setAttribute('aria-pressed', on ? 'true' : 'false');
      });
    }
    refreshOn();
    return el('div', {class:'qa'}, rows.concat([msg]));
  }

  function campCard(c, row, joined, onChange){
    const st = {status: row.status, note: row.note || '', next: row.next_contact_at || ''};
    const tel = telHref(c.phone);
    const msg = el('span', {class:'camp-saved', role:'status'});
    let timer = null;
    async function save(){
      if(st.note.length > 1000){ msg.style.color = 'var(--closed)'; msg.textContent = ERRORS.outreach_note; return; }
      msg.style.color = 'var(--muted)'; msg.textContent = 'Čuvanje…';
      const { error } = await sb.from('clinic_outreach').upsert({clinic_id: c.id, status: st.status, note: st.note.trim() || null, next_contact_at: st.next || null}, {onConflict:'clinic_id'});
      if(error){ msg.style.color = 'var(--closed)'; msg.textContent = errText(error); return; }
      msg.style.color = 'var(--open)'; msg.textContent = 'Sačuvano ✓';
      clearTimeout(timer); timer = setTimeout(() => { msg.textContent = ''; }, 2500);
      row.status = st.status; row.note = st.note.trim() || null; row.next_contact_at = st.next || null;
      redraw();
      if(onChange) onChange();
    }
    const chipEl = el('span', {class:'chip ' + OUT_CHIP[st.status]}, OUT_STATUS[st.status]);
    const lastEl = el('div', {class:'camp-last'});
    // status, datum poslednjeg kontakta i kanal (isto stanje kao brza dugmad)
    function redraw(){
      chipEl.textContent = OUT_STATUS[row.status]; chipEl.className = 'chip ' + OUT_CHIP[row.status];
      lastEl.textContent = row.last_contact_at ? 'Poslednji kontakt: ' + dmyFull(row.last_contact_at) + (row.last_channel && CHANNEL[row.last_channel] ? ' · ' + CHANNEL[row.last_channel] : '') : 'Još nije kontaktirana.';
      if(sel) sel.value = row.status;
    }
    const sel = el('select', {'aria-label':'Status kontakta'}, OUT_ORDER.map(k => { const o = el('option', {value:k}, OUT_STATUS[k]); if(k === st.status) o.selected = true; return o; }));
    sel.addEventListener('change', () => { st.status = sel.value; save(); });
    const date = el('input', {type:'date', 'aria-label':'Datum sledećeg kontakta', value: st.next});
    date.addEventListener('change', () => { st.next = date.value; save(); });
    const note = el('textarea', {rows:'2', maxlength:'1000', placeholder:'Beleška (npr. „zvati posle 15h“)', 'aria-label':'Beleška'}); note.value = st.note;
    note.addEventListener('change', () => { st.note = note.value; save(); });
    const badge = claimBadge(joined);
    const head = el('div', {class:'camp-head'}, [
      el('div', {}, [el('strong', {}, c.name), el('div', {class:'camp-addr'}, c.address || c.city)]),
      el('div', {class:'camp-chips-row'}, [chipEl].concat(badge ? [chip(badge[0], badge[1])] : []))
    ]);
    const copy = which => {
      const b = el('button', {type:'button', class:'btn btn-outline-navy btn-sm'}, which === 'prvi' ? 'Kopiraj: prvi kontakt' : 'Kopiraj: podsetnik');
      b.addEventListener('click', async () => {
        const ok = await copyText(fillMsg(MSG[which], c));
        const old = b.textContent; b.textContent = ok ? 'Kopirano ✓' : 'Kopiranje nije uspelo';
        setTimeout(() => { b.textContent = old; }, 2200);
      });
      return b;
    };
    const quick = quickButtons(c.id, row, () => { st.status = row.status; redraw(); if(onChange) onChange(); });
    redraw();
    return el('div', {class:'info-card camp-card'}, [
      head,
      lastEl,
      tel ? el('a', {class:'btn btn-primary adm-call', href:tel}, '☎ Pozovi ' + c.phone) : el('p', {class:'adm-hint'}, 'Nema ispravnog broja telefona.'),
      quick,
      el('div', {class:'camp-grid'}, [
        el('label', {class:'camp-fld'}, [el('span', {}, 'Status'), sel]),
        el('label', {class:'camp-fld'}, [el('span', {}, 'Sledeći kontakt'), date])
      ]),
      el('label', {class:'camp-fld'}, [el('span', {}, 'Beleška'), note]),
      el('div', {class:'camp-actions'}, [copy('prvi'), copy('podsetnik'), msg])
    ]);
  }

  /* ---------------------------------------------------------- Nove ordinacije */
  const NC_STATUS = {pending:['Na čekanju','chip-pending'], published:['Objavljena','chip-open'], rejected:['Odbijena','chip-closed']};
  const NC_PAKET = {osnovni:'Osnovni', 'profil-plus':'Profil+'};
  async function viewNewClinics(){
    const out = [el('h2', {style:'margin:0 0 6px;font-size:20px;'}, 'Nove ordinacije')];
    const { data, error } = await sb.rpc('admin_list_new_clinics');
    if(error){ out.push(el('div', {class:'info-card'}, errText(error))); return out; }
    const all = Array.isArray(data) ? data : [];
    // stanje potvrde vlasnika (migracija 110); ako funkcije još nema, kartice prikazuju ostalo bez tog dela
    const osRes = await sb.rpc('admin_owner_status');
    const ownerById = {};
    if(!osRes.error && Array.isArray(osRes.data)) osRes.data.forEach(r => { ownerById[r.clinic_id] = r; });
    const ownerKnown = !osRes.error;
    const cnt = {pending:0, published:0, rejected:0}; all.forEach(n => { if(cnt[n.status] != null) cnt[n.status]++; });
    counts.newc = cnt.pending; updateBadges();
    out.push(el('div', {class:'camp-chips', role:'group', 'aria-label':'Status'}, [['pending','Na čekanju (' + cnt.pending + ')'], ['published','Objavljene (' + cnt.published + ')'], ['rejected','Odbijene (' + cnt.rejected + ')'], ['', 'Sve (' + all.length + ')']].map(([k, l]) => {
      const b = el('button', {type:'button', class:'camp-chip' + (newFilter === k ? ' active' : ''), 'aria-pressed': newFilter === k ? 'true' : 'false'}, l);
      b.addEventListener('click', () => { newFilter = k; render(); });
      return b;
    })));
    const list = all.filter(n => !newFilter || n.status === newFilter);
    out.push(el('p', {class:'adm-hint'}, 'Ništa se ne objavljuje bez vašeg klika na „Objavi“.'));
    if(!list.length) out.push(el('div', {class:'info-card'}, 'Nema ordinacija za izabrani filter.'));
    const prevLogo = await logoPreviousSet(list.filter(n => n.status === 'published').map(n => n.clinic_id));
    list.forEach(n => out.push(newClinicCard(n, ownerKnown ? (ownerById[n.clinic_id] || {}) : null, prevLogo.has(n.clinic_id))));
    return out;
  }

  // Koordinate kako ih kopira Google Maps (dugi pritisak na tačku) -> {lat, lng}. Prazan tekst = {empty:true} (koordinate se brišu).
  // Prihvata dva jasna oblika; sve ostalo se odbija umesto da se pogađa:
  //   decimalna tačka:  „45.2396, 19.8227“ (razdvojnik zarez, tačka-zarez ili razmak)
  //   decimalni zarez:  „43,3209, 21,8958“, „43,3209; 21,8958“, „43,3209 21,8958“ (telefon sa srpskim podešavanjem)
  // Srbija: lat 42–47, lng 18–23. Greška = {error:'poruka'}; converted:true kad je pretvoren decimalni zarez.
  const COORD_LAT = [42, 47], COORD_LNG = [18, 23];
  const COORD_EXAMPLE = 'Primeri: 45.2396, 19.8227 ili 43,3209, 21,8958 (prvo geografska širina, pa dužina; razdvojite brojeve razmakom, zarezom sa razmakom ili tačka-zarezom).';
  function parseCoords(text){
    const t = String(text == null ? '' : text).trim();
    if(!t) return {empty:true};
    let a = null, b = null, converted = false, m;
    if((m = t.match(/^(-?\d{1,3}),(\d+)\s*(?:;\s*|,\s+|\s+)(-?\d{1,3}),(\d+)$/))){
      // decimalni zarez: „43,3209, 21,8958“ (bez razmaka posle zareza između brojeva je dvosmisleno i ne prolazi)
      a = m[1] + '.' + m[2]; b = m[3] + '.' + m[4]; converted = true;
    } else if((m = t.match(/^(-?\d{1,3}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)$/)) && !/^-?\d+,\d+$/.test(t)){
      a = m[1]; b = m[2];
    }
    if(a == null) return {error:'Koordinate: oblik nije jasan, pa ga ne pogađam. Nalepite tačno dva broja. ' + COORD_EXAMPLE};
    const lat = Number(a), lng = Number(b);
    const inLat = v => v >= COORD_LAT[0] && v <= COORD_LAT[1], inLng = v => v >= COORD_LNG[0] && v <= COORD_LNG[1];
    if(!inLat(lat) || !inLng(lng)){
      if(inLat(lng) && inLng(lat)) return {error:'Koordinate: izgleda da je redosled zamenjen: prvo ide geografska širina (oko 45), pa dužina (oko 20).'};
      return {error:'Koordinate su van Srbije (širina mora biti između ' + COORD_LAT[0] + ' i ' + COORD_LAT[1] + ', dužina između ' + COORD_LNG[0] + ' i ' + COORD_LNG[1] + ').'};
    }
    return {lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, converted};
  }

  /* Automatsko određivanje lokacije (OpenStreetMap Nominatim). Jedan zahtev po akciji (najviše 1 u sekundi), bez masovnog korišćenja.
     Prihvata se samo rezultat tačnosti kuća (ima broj kuće) čiji je grad ili opština isti kao u prijavi i čije su koordinate u Srbiji;
     inače se ništa ne upisuje. Pregledač ne dozvoljava podešavanje User-Agent zaglavlja, pa Nominatim vidi sajt preko Referer-a. */
  const GEO_URL = 'https://nominatim.openstreetmap.org/search';
  const AUTOLOC_KEY = 'nz_admin_autoloc';
  const CYR = {'а':'a','б':'b','в':'v','г':'g','д':'d','ђ':'dj','е':'e','ж':'z','з':'z','и':'i','ј':'j','к':'k','л':'l','љ':'lj','м':'m','н':'n','њ':'nj','о':'o','п':'p','р':'r','с':'s','т':'t','ћ':'c','у':'u','ф':'f','х':'h','ц':'c','ч':'c','џ':'dz','ш':'s'};
  function geoNorm(x){
    return String(x == null ? '' : x).toLowerCase().replace(/[а-џ]/g, c => CYR[c] || c).replace(/đ/g, 'dj')
      .normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, ' ')
      .replace(/\b(opstina|opstine|grad|gradska|gradsko|naselje|okrug)\b/g, ' ').replace(/\s+/g, ' ').trim();
  }
  function geoCityMatches(addr, grad){
    const g = geoNorm(grad); if(!g) return false;
    const names = ['city', 'town', 'village', 'municipality', 'suburb', 'city_district', 'borough', 'county', 'state_district', 'hamlet']
      .map(k => geoNorm(addr[k])).filter(Boolean);
    const re = new RegExp('(^| )' + g.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( |$)');
    return names.some(nm => nm === g || re.test(nm) || new RegExp('(^| )' + nm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '( |$)').test(g));
  }
  // Čist izbor rezultata (bez mreže, da se može testirati): vraća {lat, lng, label} ili null
  function pickGeoResult(results, grad){
    for(const r of (Array.isArray(results) ? results : [])){
      const addr = r && r.address; if(!addr || !addr.house_number) continue;
      const house = r.addresstype === 'house' || r.addresstype === 'building' || r.type === 'house' || Number(r.place_rank) >= 30;
      if(!house || !geoCityMatches(addr, grad)) continue;
      const c = parseCoords(Number(r.lat) + ', ' + Number(r.lon));
      if(c.error || c.empty) continue;
      return {lat: c.lat, lng: c.lng, label: r.display_name || ''};
    }
    return null;
  }
  let lastGeoAt = 0;
  async function geocodeAddress(adresa, grad){
    const wait = lastGeoAt + 1100 - Date.now();
    if(wait > 0) await new Promise(res => setTimeout(res, wait));
    lastGeoAt = Date.now();
    const q = [String(adresa || '').trim(), String(grad || '').trim(), 'Srbija'].filter(Boolean).join(', ');
    const url = GEO_URL + '?format=jsonv2&addressdetails=1&limit=5&countrycodes=rs&accept-language=sr-Latn,sr&q=' + encodeURIComponent(q);
    try{
      const ctl = new AbortController(); const to = setTimeout(() => ctl.abort(), 12000);
      const res = await fetch(url, {signal: ctl.signal, headers:{'Accept':'application/json'}}); clearTimeout(to);
      if(!res.ok) return {ok:false, reason:'service'};
      const hit = pickGeoResult(await res.json(), grad);
      return hit ? Object.assign({ok:true}, hit) : {ok:false, reason:'none'};
    }catch(e){ return {ok:false, reason:'service'}; }
  }
  const autoLocLoad = () => { try{ return JSON.parse(localStorage.getItem(AUTOLOC_KEY) || '{}') || {}; }catch(e){ return {}; } };
  function autoLocSet(id, on){ const o = autoLocLoad(); if(on) o[id] = Date.now(); else delete o[id]; try{ localStorage.setItem(AUTOLOC_KEY, JSON.stringify(o)); }catch(e){} }
  // Određuje i upisuje lokaciju (ista validacija kao ručni unos); vraća {ok, lat, lng} ili {ok:false, reason}
  async function autoLocate(n){
    const g = await geocodeAddress(n.adresa, n.grad);
    if(!g.ok) return g;
    const { error } = await sb.rpc('admin_update_new_clinic', {p_id:n.id, p:{lat:g.lat, lng:g.lng}});
    if(error) return {ok:false, reason:'save', error};
    autoLocSet(n.id, true);
    return g;
  }
  const GEO_NONE_TEXT = 'Tačna adresa nije pronađena, pa lokacija nije upisana. Unesite koordinate ručno (Izmeni).';
  // adresa bez naziva grada na kraju („Petefi Šandor 18, Temerin“ → „Petefi Šandor 18“)
  function stripCityFromAddress(addr, city){
    const a = String(addr || '').trim();
    const c = String(city || '').trim();
    if(!c) return a;
    const m = a.match(/^(.*?)[\s,]+([^,]+)$/);
    if(m && normalizeText(m[2]).trim() === normalizeText(c).trim() && m[1].trim()) return m[1].trim().replace(/[,\s]+$/, '');
    return a;
  }
  // polje „Koordinate sa Google Maps“ u kartici odobrenja izmene adrese (isto parsiranje i validacija kao u formi Izmeni)
  function addressCoordsBlock(newAddr, city){
    const inp = el('input', {type:'text', maxlength:'40', autocomplete:'off', placeholder:'45.2396, 19.8227', 'aria-label':'Koordinate sa Google Maps'});
    const prev = el('div', {class:'nc-coords-prev', role:'status'});
    const link = el('a', {class:'btn btn-outline-navy btn-sm', href:mapsSearchUrl(newAddr, city), target:'_blank', rel:'noopener'}, 'Otvori novu adresu u Google Maps');
    const paint = () => {
      prev.textContent = '';
      const r = parseCoords(inp.value);
      if(r.empty){ prev.className = 'nc-coords-prev'; prev.appendChild(document.createTextNode('Bez koordinata: pin ostaje sakriven.')); return; }
      if(r.error){ prev.className = 'nc-coords-prev is-bad'; prev.appendChild(document.createTextNode(r.error)); return; }
      prev.className = 'nc-coords-prev is-ok';
      prev.appendChild(document.createTextNode('Geografska širina ' + r.lat + ', dužina ' + r.lng + (r.converted ? ' (zarez pretvoren u tačku)' : '') + '. '));
      prev.appendChild(el('a', {href:'https://www.google.com/maps/search/?api=1&query=' + r.lat + ',' + r.lng, target:'_blank', rel:'noopener'}, 'Proveri na mapi'));
    };
    inp.addEventListener('input', paint); paint();
    const node = el('div', {class:'nc-addr-coords'}, [
      el('div', {class:'nc-addr-warn', role:'status'}, 'Adresa je promenjena: unesite nove koordinate'),
      el('label', {style:'display:block;margin-top:8px;font-weight:600;'}, 'Koordinate sa Google Maps'), inp, link, prev
    ]);
    return {node, get: () => parseCoords(inp.value), focus: () => { try{ inp.focus(); }catch(e){} }};
  }
  function mapsSearchUrl(adresa, grad){
    return 'https://www.google.com/maps/search/?api=1&query=' + encodeURIComponent([adresa, grad, 'Srbija'].map(x => String(x || '').trim()).filter(Boolean).join(', '));
  }

  // usluge u pregledu: isti prikaz kao na stranici ordinacije (grupa sa ikonicom, ispod spisak sa crticama; „Ostale usluge“ za sopstvene)
  function servicesBlock(keys, custom){
    const groups = typeof groupServices === 'function' ? groupServices(keys) : [];
    const own = (Array.isArray(custom) ? custom : []).filter(x => typeof x === 'string' && x);
    if(!groups.length && !own.length) return null;
    const mk = (icoHtml, name, items) => {
      const ic = el('span', {class:'icon-wrap'}); ic.innerHTML = icoHtml;   // statična ilustracija iz kataloga
      const kids = [el('div', {class:'svc-head'}, [ic, el('span', {}, name)])];
      if(items.length) kids.push(el('ul', {class:'svc-items'}, items.map(t => el('li', {}, t))));
      return el('li', {class:'svc-group'}, kids);
    };
    const lis = groups.map(g => mk(serviceIcon(g.key), g.name, g.items));
    if(own.length) lis.push(mk(ICONS.tooth, 'Ostale usluge', own));
    return el('div', {class:'nc-kv nc-svc'}, [el('span', {}, 'Usluge'), el('ul', {class:'svc-groups'}, lis)]);
  }

  function newClinicCard(n, owner, hasPrevLogo){
    const tel = telHref(n.telefon);
    const link = location.origin + '/ordinacija.html?pregled=' + encodeURIComponent(n.preview_token);
    const st = NC_STATUS[n.status] || [n.status, 'chip-pending'];
    const kv = (k, v) => v ? el('div', {class:'nc-kv'}, [el('span', {}, k), el('b', {}, String(v))]) : null;
    const svc = servicesBlock(n.services, n.custom_services);
    const details = [
      kv('Kontakt osoba', n.contact_person), kv('E-adresa (ne prikazuje se javno)', n.contact_email),
      kv('Radno vreme', n.hours_text), kv('Opis', n.description), svc,
      kv('Sajt', n.website), kv('Mreže', n.socials_text), kv('Koordinate', (n.lat != null && n.lng != null) ? n.lat + ', ' + n.lng : ''), kv('Napomena admina', n.admin_note)
    ].filter(Boolean);
    const head = el('div', {class:'camp-head'}, [
      el('div', {}, [el('strong', {}, n.naziv), el('div', {class:'camp-addr'}, n.adresa + ', ' + n.grad), el('div', {class:'camp-last'}, 'Prijavljeno: ' + fmtDate(n.created_at))]),
      el('div', {class:'camp-chips-row'}, [newChip('newc', n.created_at), chip(st[0], st[1]), chip(NC_PAKET[n.paket] || n.paket, 'chip-open')].filter(Boolean))
    ]);
    const noLoc = (n.lat == null || n.lng == null) ? el('div', {class:'nc-warn', role:'status'}, '⚠ Nema lokacije na mapi')
      : (autoLocLoad()[n.id] ? el('div', {class:'nc-auto', role:'status'}, ['Lokacija određena automatski, proveri na mapi. ',
          el('a', {href:'https://www.google.com/maps/search/?api=1&query=' + n.lat + ',' + n.lng, target:'_blank', rel:'noopener'}, 'Otvori na mapi')]) : null);
    const msg = el('span', {class:'camp-saved', role:'status'});
    const flashMsg = (t, ok) => { msg.style.color = ok ? 'var(--open)' : 'var(--closed)'; msg.textContent = t; };
    const preview = el('a', {class:'btn btn-outline-navy btn-sm', href:link, target:'_blank', rel:'noopener'}, 'Pregled');
    const copy = el('button', {type:'button', class:'btn btn-outline-navy btn-sm'}, 'Kopiraj link za pregled');
    copy.addEventListener('click', async () => {
      const ok = await copyText(link);
      const old = copy.textContent; copy.textContent = ok ? 'Kopirano ✓' : 'Kopiranje nije uspelo';
      setTimeout(() => { copy.textContent = old; }, 2200);
    });
    const actions = [preview, copy];
    const editBox = el('div', {class:'nc-edit', hidden:''});
    const editBtn = el('button', {type:'button', class:'btn btn-outline-navy btn-sm'}, 'Izmeni');
    editBtn.addEventListener('click', () => { if(editBox.hidden){ buildNewEdit(editBox, n, flashMsg); } editBox.hidden = !editBox.hidden; });
    actions.push(editBtn);
    // potvrda vlasnika (samo objavljene nove ordinacije; uvezene se ovde ne prikazuju)
    let ownerLine = null;
    if(n.status === 'published' && owner){
      const ps = owner.preauth_status || null;
      const confirmed = owner.has_verified === true;
      let label = '', cls = 'chip-closed', note = '';
      if(confirmed){ label = 'Potvrđen vlasnik'; cls = 'chip-open'; note = ps === 'claimed' ? 'Povezan ' + fmtDate(owner.claimed_at) + '.' : 'Potvrđeno preko zahteva (tab Zahtevi).'; }
      else if(ps === 'active'){ label = 'Čeka prijavu vlasnika'; cls = 'chip-pending'; note = 'Odobrena e-adresa: ' + owner.email; }
      else if(ps === 'revoked'){ label = 'Pristup opozvan'; cls = 'chip-closed'; note = owner.revoked_at ? 'Opozvano ' + fmtDate(owner.revoked_at) + '.' : ''; }
      if(label) ownerLine = el('div', {class:'nc-owner'}, [chip(label, cls), note ? el('span', {class:'nc-owner-note'}, note) : null].filter(Boolean));
      if(!confirmed && ps !== 'active'){
        actions.push(actionBtn('Potvrdi vlasnika', 'btn-primary', async () => {
          const r = await confirmDialog({title:'Potvrditi vlasnika?', text:'Ko se u „Moj nalog“ prijavi e-adresom ' + n.contact_email + ' (iz prijave) odmah dobija pristup uređivanju profila ordinacije ' + n.naziv + ', bez koda i bez poziva. Besplatnih 6 meseci Profila+ počinje kad se vlasnik poveže.', confirmLabel:'Potvrdi vlasnika', noteMode:'none'});
          if(r.ok) await run(() => sb.rpc('admin_preauthorize_owner', {p_clinic_id:n.clinic_id}), 'Vlasnik je potvrđen. Čeka prijavu u „Moj nalog“ sa e-adresom ' + n.contact_email + '.');
        }));
      }
      if(ps === 'active' || (confirmed && ps === 'claimed')){
        actions.push(actionBtn('Opozovi pristup', 'btn-outline-navy', async () => {
          const r = await confirmDialog({title:'Opozvati pristup?', text: confirmed ? 'Vlasnik gubi pristup uređivanju profila ordinacije ' + n.naziv + ', a profil se sakriva.' : 'Odobrenje za e-adresu ' + owner.email + ' prestaje da važi; niko se neće moći povezati bez novog odobrenja.', confirmLabel:'Opozovi', noteMode:'none'});
          if(r.ok) await run(() => sb.rpc('admin_revoke_preauthorization', {p_clinic_id:n.clinic_id}), 'Pristup je opozvan.');
        }));
      }
    }
    if(n.status !== 'published'){
      actions.push(actionBtn('Objavi', 'btn-primary', async () => {
        const r = await confirmDialog({title:'Objaviti ordinaciju?', text: n.naziv + ' (' + n.grad + ') će postati javno vidljiva u pretrazi i na početnoj. Kontakt podaci podnosioca se ne objavljuju.', confirmLabel:'Objavi', noteMode:'none'});
        if(r.ok){
          let extra = '';
          if(n.lat == null || n.lng == null){
            flashMsg('Određujem lokaciju…', true);
            const g = await autoLocate(n);
            extra = g.ok ? ' Lokacija je određena automatski, proveri na mapi.' : ' ' + (g.reason === 'service' ? 'Lokacija nije određena (usluga nije odgovorila).' : 'Lokacija nije određena: tačna adresa nije pronađena.') + ' Unesite koordinate ručno (Izmeni).';
          }
          await run(() => sb.rpc('admin_set_new_clinic_status', {p_id:n.id, p_status:'published', p_note:null}), 'Ordinacija je objavljena.' + extra);
        }
      }));
    }
    if((n.lat == null || n.lng == null) && n.status !== 'rejected'){
      actions.push(actionBtn('Odredi lokaciju', 'btn-outline-navy', async () => {
        flashMsg('Određujem lokaciju…', true);
        const g = await autoLocate(n);
        if(g.ok){ flash = {text:'Lokacija je određena automatski, proveri na mapi: ' + n.naziv + '.', ok:true}; await render(); return; }
        flashMsg(g.reason === 'service' ? 'Usluga za određivanje lokacije trenutno ne odgovara. Pokušajte kasnije ili unesite koordinate ručno.' : g.reason === 'save' ? errText(g.error) : GEO_NONE_TEXT, false);
      }));
    }
    if(n.status === 'pending'){
      actions.push(actionBtn('Odbij', 'btn-outline-navy', async () => {
        const r = await confirmDialog({title:'Odbiti prijavu?', text:'Prijava za ' + n.naziv + ' će biti odbijena i neće se objaviti.', confirmLabel:'Odbij', noteMode:'required', notePlaceholder:'Razlog (vidi samo admin)'});
        if(r.ok) await run(() => sb.rpc('admin_set_new_clinic_status', {p_id:n.id, p_status:'rejected', p_note:r.note}), 'Prijava je odbijena.');
      }));
    }
    if(n.status === 'published'){
      actions.push(replaceLogoBtn(n.clinic_id, n.naziv, owner ? owner.has_verified === true : undefined));
      if(hasPrevLogo) actions.push(restoreLogoBtn(n.clinic_id, n.naziv));
      actions.push(actionBtn('Skini sa sajta', 'btn-outline-navy', async () => {
        const r = await confirmDialog({title:'Skinuti sa sajta?', text:n.naziv + ' više neće biti javno vidljiva (vraća se na čekanje).', confirmLabel:'Skini', noteMode:'optional'});
        if(r.ok) await run(() => sb.rpc('admin_set_new_clinic_status', {p_id:n.id, p_status:'pending', p_note:r.note}), 'Ordinacija je vraćena na čekanje.');
      }));
    }
    if(n.status === 'rejected'){
      actions.push(actionBtn('Vrati na čekanje', 'btn-outline-navy', async () => {
        await run(() => sb.rpc('admin_set_new_clinic_status', {p_id:n.id, p_status:'pending', p_note:null}), 'Prijava je vraćena na čekanje.');
      }));
    }
    return el('div', {class:'info-card camp-card nc-card'}, [head, noLoc, ownerLine,
      tel ? el('a', {class:'btn btn-primary adm-call', href:tel}, '☎ Pozovi ' + n.telefon) : el('p', {class:'adm-hint'}, 'Nema ispravnog broja telefona.'),
      el('div', {class:'nc-details'}, details),
      el('div', {class:'camp-actions'}, actions.concat([msg])), editBox].filter(Boolean));
  }

  function buildNewEdit(box, n, flashMsg){
    box.textContent = '';
    const fld = (label, node) => el('label', {class:'camp-fld'}, [el('span', {}, label), node]);
    const inp = (v, max, type) => { const i = el('input', {type: type || 'text', maxlength:String(max)}); i.value = v == null ? '' : v; return i; };
    const f = {
      naziv: inp(n.naziv, 120), grad: inp(n.grad, 80), adresa: inp(n.adresa, 160), telefon: inp(n.telefon, 40),
      hours_text: inp(n.hours_text, 200), website: inp(n.website, 300), socials_text: inp(n.socials_text, 200),
      coords: inp((n.lat != null && n.lng != null) ? n.lat + ', ' + n.lng : '', 40),
      custom: inp((n.custom_services || []).join(', '), 600)
    };
    f.coords.setAttribute('autocomplete', 'off'); f.coords.setAttribute('placeholder', '45.2396, 19.8227  ili  43,3209, 21,8958');
    const coordsPrev = el('div', {class:'nc-coords-prev', role:'status'});
    const mapLink = el('a', {class:'btn btn-outline-navy btn-sm', href:mapsSearchUrl(n.adresa, n.grad), target:'_blank', rel:'noopener'}, 'Otvori adresu u Google Maps');
    mapLink.addEventListener('click', () => { mapLink.href = mapsSearchUrl(f.adresa.value, f.grad.value); });   // uvek prema trenutno upisanoj adresi i gradu
    const paintCoords = () => {
      coordsPrev.textContent = '';
      const r = parseCoords(f.coords.value);
      if(r.empty){ coordsPrev.className = 'nc-coords-prev'; coordsPrev.appendChild(document.createTextNode('Bez koordinata: ordinacija neće imati pin na mapi.')); return; }
      if(r.error){ coordsPrev.className = 'nc-coords-prev is-bad'; coordsPrev.appendChild(document.createTextNode(r.error)); return; }
      coordsPrev.className = 'nc-coords-prev is-ok';
      coordsPrev.appendChild(document.createTextNode('Geografska širina ' + r.lat + ', dužina ' + r.lng + (r.converted ? ' (zarez pretvoren u tačku)' : '') + '. '));
      coordsPrev.appendChild(el('a', {href:'https://www.google.com/maps/search/?api=1&query=' + r.lat + ',' + r.lng, target:'_blank', rel:'noopener'}, 'Proveri na mapi'));
    };
    f.coords.addEventListener('input', paintCoords); paintCoords();
    const desc = el('textarea', {rows:'4', maxlength:'600'}); desc.value = n.description || '';
    const note = el('textarea', {rows:'2', maxlength:'500'}); note.value = n.admin_note || '';
    const plusOnly = n.paket === 'profil-plus';
    const groups = (typeof SERVICE_CATALOG !== 'undefined' ? SERVICE_CATALOG : []);
    const checks = groups.map(g => {
      const c = el('input', {type:'checkbox', value:g.key}); c.checked = (n.services || []).indexOf(g.key) >= 0;
      return [c, el('label', {class:'of-check'}, [c, el('span', {}, g.name)])];
    });
    const save = el('button', {type:'button', class:'btn btn-primary btn-sm'}, 'Sačuvaj izmene');
    save.addEventListener('click', async () => {
      const pc = parseCoords(f.coords.value);
      if(pc.error){ flashMsg(pc.error, false); return; }
      const lat = pc.empty ? null : pc.lat, lng = pc.empty ? null : pc.lng;
      const cs = f.custom.value.split(/[,;]+/).map(x => x.trim()).filter(Boolean);
      const p = {naziv:f.naziv.value, grad:f.grad.value, adresa:f.adresa.value, telefon:f.telefon.value, lat, lng, admin_note: note.value};
      if(plusOnly){
        Object.assign(p, {hours_text:f.hours_text.value, description:desc.value, website:f.website.value, socials_text:f.socials_text.value,
          services: checks.filter(c => c[0].checked).map(c => c[0].value), custom_services: cs});
      }
      save.disabled = true; flashMsg('Čuvanje…', true);
      const { error } = await sb.rpc('admin_update_new_clinic', {p_id:n.id, p});
      save.disabled = false;
      if(error){ flashMsg(errText(error), false); return; }
      if(lat !== n.lat || lng !== n.lng) autoLocSet(n.id, false);
      flash = {text:'Izmene su sačuvane.', ok:true}; render();
    });
    box.appendChild(el('div', {class:'nc-grid'}, [fld('Naziv', f.naziv), fld('Grad', f.grad), fld('Adresa', f.adresa), fld('Telefon', f.telefon)]));
    box.appendChild(fld('Koordinate sa Google Maps', f.coords));
    box.appendChild(el('p', {class:'adm-hint'}, 'U Google Maps dugo pritisnite tačku na mapi, kopirajte brojeve koji se pojave i nalepite ih ovde. Prazno polje briše koordinate.'));
    box.appendChild(coordsPrev);
    box.appendChild(el('div', {class:'camp-actions'}, [mapLink]));
    if(plusOnly){
      box.appendChild(fld('Radno vreme (tekst)', f.hours_text));
      box.appendChild(fld('Opis', desc));
      box.appendChild(el('div', {class:'of-grid2'}, checks.map(c => c[1])));
      box.appendChild(fld('Druge usluge (odvojene zarezom)', f.custom));
      box.appendChild(el('div', {class:'nc-grid'}, [fld('Sajt', f.website), fld('Društvene mreže (tekst)', f.socials_text)]));
    }
    box.appendChild(fld('Napomena admina (ne vidi se javno)', note));
    box.appendChild(el('div', {class:'camp-actions'}, [save]));
  }


  /* ------------------------------------------------- Najposećenije ordinacije (anonimna statistika) */
  const PROFILE_STATUS = {osnovni:['Osnovni', 'chip-closed'], na_cekanju:['Zahtev na čekanju', 'chip-pending'], profil_plus:['Profil+', 'chip-open'], istekao:['Profil+ istekao', 'chip-pending']};
  const STATS_PAGE = 30;
  // period: 'start' (od početka brojanja, podrazumevano), '7', '30', 'custom'; ostalo su filteri i sortiranje liste
  let statsRange = 'start', statsFrom = '', statsTo = '', statsQuery = '', statsSort = 'pregledi', statsCity = '', statsProfile = 'kandidati', statsCamp = '', statsReady = '', statsLimit = STATS_PAGE;
  function plural(n, one, few, many){
    const m10 = n % 10, m100 = n % 100;
    return n + ' ' + (m10 === 1 && m100 !== 11 ? one : (m10 >= 2 && m10 <= 4 && (m100 < 12 || m100 > 14) ? few : many));
  }
  // rečenica o periodu: „od 7.12.2026. do danas“ (do danas kad je kraj današnji dan)
  function periodPhrase(p){ return 'od ' + dmyFull(p.from) + ' ' + (p.to === isoDay(new Date()) ? 'do danas' : 'do ' + dmyFull(p.to)); }
  function periodWords(p){ return (p.kind === '7' || p.kind === '30' || p.kind === '90') ? 'u poslednjih ' + p.kind + ' dana' : 'u periodu ' + periodPhrase(p); }
  function statsMessage(it, per){
    const id = encodeURIComponent(it.id);
    return 'Poštovani,\n\n' +
      'javljamo se iz Nađi Zubara (nadjizubara.rs), imenika stomatoloških ordinacija u Srbiji. Stranica ordinacije ' + it.name + (it.city ? ' (' + it.city + ')' : '') +
      ' imala je ' + plural(it.views, 'pregled', 'pregleda', 'pregleda') + ' ' + periodWords(per) + ': https://nadjizubara.rs/ordinacija.html?id=' + id + '\n\n' +
      'Ako želite da sami ispravite i dopunite podatke (radno vreme, usluge, opis, cenovnik, fotografije) i dobijete oznaku „Profil vodi ordinacija“, profil možete da preuzmete ovde: https://nadjizubara.rs/preuzmi.html?id=' + id + '\n' +
      'Prvih 6 meseci je besplatno, a zatim 500 RSD mesečno ili 5.000 RSD godišnje; osnovni prikaz ordinacije je uvek besplatan.\n\n' +
      'Slobodno nam se javite ako imate pitanja.\n\nSrdačan pozdrav,\nNađi Zubara\ninfo@nadjizubara.rs';
  }
  function statsReport(it, per){
    return 'Poštovani,\n\n' +
      'izveštaj o poseti stranice ordinacije ' + it.name + (it.city ? ' (' + it.city + ')' : '') + ' na Nađi Zubara, za period ' + periodPhrase(per) + ':\n' +
      '• pregleda stranice: ' + it.views + '\n' +
      '• klikova na „Pozovi“: ' + it.calls + '\n' +
      '(u poslednjih 7 dana: ' + plural(it.v7, 'pregled', 'pregleda', 'pregleda') + ' i ' + plural(it.c7, 'klik', 'klika', 'klikova') + ' na „Pozovi“)\n\n' +
      'Stranica: https://nadjizubara.rs/ordinacija.html?id=' + encodeURIComponent(it.id) + '\n' +
      'Brojimo anonimno, jedan pregled po posetiocu dnevno, bez botova i bez pregleda samih ordinacija.\n\n' +
      'Srdačan pozdrav,\nNađi Zubara\ninfo@nadjizubara.rs';
  }
  function isReady(it){
    return (it.views >= READY_MIN_VIEWS || it.calls >= READY_MIN_CALLS) && (it.status === 'osnovni' || it.status === 'istekao') && it.out.status !== 'odbila';
  }
  function statsPeriod(since){
    const today = isoDay(new Date());
    if(statsRange === '7') return {kind:'7', from: isoDay(Date.now() - 6 * 86400000), to: today};
    if(statsRange === '30') return {kind:'30', from: isoDay(Date.now() - 29 * 86400000), to: today};
    if(statsRange === '90') return {kind:'90', from: isoDay(Date.now() - 89 * 86400000), to: today};
    if(statsRange === 'custom') return {kind:'custom', from: statsFrom, to: statsTo};
    return {kind:'start', from: since || today, to: today};
  }
  /* ------------------------------------------------- Grafikon poseta po danima (admin_stats_daily, migracija 150) */
  // Dva niza stubića (pregledi i pozivi, svaki sa svojom skalom) u jednom inline SVG-u, bez biblioteka. Dodir ili klik na dan prikazuje
  // brojeve za taj dan; današnji dan je nepotpun i svetliji. Isti prikaz za sve ordinacije i za jednu ordinaciju (clinicId).
  let statsChartDays = 30;
  function fmtDM(iso){ const p = String(iso).split('-'); return Number(p[2]) + '.' + Number(p[1]) + '.'; }
  function dailyChart(opts){
    const SVGNS = 'http://www.w3.org/2000/svg';
    const sv = (name, attrs, kids) => { const n = document.createElementNS(SVGNS, name); Object.keys(attrs || {}).forEach(k => n.setAttribute(k, attrs[k])); (kids || []).forEach(c => n.appendChild(c)); return n; };
    const W = 320, PH = 78, GAP = 30, TOP = 16, H = TOP + PH + GAP + TOP + PH + 18;
    let days = opts.days || 30, seq = 0;
    const box = el('div', {class:'sg-box'});
    const chipRow = el('div', {class:'camp-chips', role:'group', 'aria-label':'Broj dana u grafikonu'});
    const body = el('div', {class:'sg-body'});
    const paintChips = () => {
      chipRow.textContent = '';
      [7, 30, 90].forEach(d => {
        const b = el('button', {type:'button', class:'camp-chip' + (d === days ? ' active' : ''), 'aria-pressed': d === days ? 'true' : 'false'}, d + ' dana');
        b.addEventListener('click', () => { if(d === days) return; days = d; if(opts.onDays) opts.onDays(d); paintChips(); load(); });
        chipRow.appendChild(b);
      });
    };
    async function load(){
      const my = ++seq;
      body.textContent = '';
      body.appendChild(el('p', {class:'adm-hint', role:'status'}, 'Učitavam grafikon…'));
      const r = await sb.rpc('admin_stats_daily', {p_days: days, p_clinic_id: opts.clinicId || null});
      if(my !== seq) return;   // stigao je noviji zahtev (promena broja dana)
      body.textContent = '';
      if(r.error){
        const m = (r.error.message || '') + ' ' + (r.error.code || '');
        body.appendChild(el('p', {class:'adm-hint'}, /admin_stats_daily|PGRST202|42883/.test(m) ? 'Grafikon još nije dostupan (migracija 150 nije primenjena).' : errText(r.error)));
        return;
      }
      const rows = Array.isArray(r.data) ? r.data : [];
      const tv = rows.reduce((a, x) => a + (x.pregledi || 0), 0), tc = rows.reduce((a, x) => a + (x.pozivi || 0), 0);
      if(!rows.length || (tv === 0 && tc === 0)){
        body.appendChild(el('p', {class:'adm-hint sg-empty', role:'status'}, 'Nema poseta u izabranom periodu (poslednjih ' + days + ' dana).'));
        return;
      }
      draw(rows, tv, tc);
    }
    function draw(rows, tv, tc){
      const n = rows.length, colW = W / n, barW = Math.max(1.6, colW * 0.72);
      const maxV = Math.max(1, ...rows.map(x => x.pregledi)), maxC = Math.max(1, ...rows.map(x => x.pozivi));
      const svg = sv('svg', {viewBox:'0 0 ' + W + ' ' + H, class:'sg-svg', role:'img', tabindex:'0', preserveAspectRatio:'xMidYMid meet',
        'aria-label':'Grafikon poseta po danima: ' + plural(tv, 'pregled', 'pregleda', 'pregleda') + ' i ' + plural(tc, 'poziv', 'poziva', 'poziva') + ' u poslednjih ' + days + ' dana. Strelicama levo i desno birate dan.'});
      const panel = (y0, key, max, cls, title) => {
        const g = sv('g', {class:'sg-panel'});
        g.appendChild(sv('text', {x:'0', y:String(y0 - 5), class:'sg-lbl sg-ttl'}, [document.createTextNode(title)]));
        g.appendChild(sv('text', {x:String(W), y:String(y0 - 5), class:'sg-lbl', 'text-anchor':'end'}, [document.createTextNode('najviše ' + max)]));
        g.appendChild(sv('line', {x1:'0', y1:String(y0 + PH), x2:String(W), y2:String(y0 + PH), class:'sg-axis'}));
        rows.forEach((x, i) => {
          const v = x[key] || 0, h = v > 0 ? Math.max(2, Math.round(v / max * PH)) : 0;
          if(!h) return;
          g.appendChild(sv('rect', {x:String(+(i * colW + (colW - barW) / 2).toFixed(2)), y:String(y0 + PH - h), width:String(+barW.toFixed(2)), height:String(h), class:'sg-bar ' + cls + (i === n - 1 ? ' today' : '')}));
        });
        return g;
      };
      const yV = TOP, yC = TOP + PH + GAP + TOP - 6;
      const hl = sv('rect', {x:'0', y:'0', width:String(+colW.toFixed(2)), height:String(H - 16), class:'sg-sel', visibility:'hidden'});
      svg.appendChild(hl);
      svg.appendChild(panel(yV, 'pregledi', maxV, 'v', 'Pregledi'));
      svg.appendChild(panel(yC, 'pozivi', maxC, 'c', 'Pozivi'));
      const xl = (i, anchor) => sv('text', {x: anchor === 'start' ? '0' : anchor === 'end' ? String(W) : String(+((i + 0.5) * colW).toFixed(1)), y:String(H - 3), class:'sg-lbl', 'text-anchor':anchor}, [document.createTextNode(fmtDM(rows[i].dan))]);
      svg.appendChild(xl(0, 'start')); if(n > 6) svg.appendChild(xl(Math.floor((n - 1) / 2), 'middle')); svg.appendChild(xl(n - 1, 'end'));
      const info = el('p', {class:'sg-info', role:'status', 'aria-live':'polite'}, 'Dodirnite dan za pojedinosti.');
      let cur = -1;
      const select = i => {
        i = Math.max(0, Math.min(n - 1, i)); cur = i;
        const x = rows[i];
        hl.setAttribute('x', String(+(i * colW).toFixed(2))); hl.setAttribute('visibility', 'visible');
        info.textContent = fmtDM(x.dan) + ': ' + plural(x.pregledi, 'pregled', 'pregleda', 'pregleda') + ' · ' + plural(x.pozivi, 'poziv', 'poziva', 'poziva')
          + (!opts.clinicId ? ' · ' + plural(x.ordinacija, 'ordinacija', 'ordinacije', 'ordinacija') : '') + (i === n - 1 ? ' (danas, nepotpuno)' : '');
      };
      const at = e => { const r = svg.getBoundingClientRect(); return r.width ? Math.floor((e.clientX - r.left) / r.width * n) : 0; };
      let down = false;
      svg.addEventListener('pointerdown', e => { down = true; select(at(e)); });
      svg.addEventListener('pointermove', e => { if(down || e.pointerType === 'mouse') select(at(e)); });
      svg.addEventListener('pointerup', () => { down = false; });
      svg.addEventListener('pointercancel', () => { down = false; });
      svg.addEventListener('keydown', e => {
        if(e.key === 'ArrowLeft'){ e.preventDefault(); select(cur < 0 ? n - 1 : cur - 1); }
        else if(e.key === 'ArrowRight'){ e.preventDefault(); select(cur < 0 ? n - 1 : cur + 1); }
      });
      body.appendChild(svg);
      body.appendChild(info);
      body.appendChild(el('p', {class:'sg-note'}, 'Današnji dan je nepotpun (svetlija kolona).'));
      body.appendChild(el('p', {class:'sg-total'}, [el('strong', {}, 'Ukupno: ' + plural(tv, 'pregled', 'pregleda', 'pregleda') + ' · ' + plural(tc, 'poziv', 'poziva', 'poziva'))]));
    }
    paintChips();
    box.appendChild(chipRow); box.appendChild(body);
    load();
    return box;
  }
  async function viewStats(){
    const out = [el('h2', {style:'margin:0 0 6px;font-size:20px;'}, 'Najposećenije ordinacije')];
    const sinceRes = await sb.rpc('admin_stats_since');
    const since = (!sinceRes.error && sinceRes.data) ? sinceRes.data : null;
    if(statsRange === 'custom' && !statsFrom){ statsTo = isoDay(new Date()); statsFrom = isoDay(Date.now() - 29 * 86400000); }
    const per = statsPeriod(since);
    const bad = per.from > per.to;
    // grafikon poseta po danima (broj dana prati izbor perioda kad je 7, 30 ili 90)
    if(statsRange === '7' || statsRange === '30' || statsRange === '90') statsChartDays = Number(statsRange);
    out.push(dailyChart({days: statsChartDays, onDays: d => { statsChartDays = d; }}));
    // izbor perioda
    const rangeSel = el('select', {id:'statsRange', 'aria-label':'Period'}, [['start', since ? 'Od početka brojanja (' + dmyFull(since) + ')' : 'Od početka brojanja'], ['7', 'Poslednjih 7 dana'], ['30', 'Poslednjih 30 dana'], ['90', 'Poslednjih 90 dana'], ['custom', 'Prilagođeno (od – do)']].map(([v, l]) => { const o = el('option', {value:v}, l); if(v === statsRange) o.selected = true; return o; }));
    rangeSel.addEventListener('change', () => { statsRange = rangeSel.value; if(statsRange === '7' || statsRange === '30' || statsRange === '90') statsChartDays = Number(statsRange); statsLimit = STATS_PAGE; render(); });
    out.push(el('div', {class:'camp-filters'}, [rangeSel]));
    if(statsRange === 'custom'){
      const f = el('input', {type:'date', 'aria-label':'Od datuma', value:statsFrom}), t = el('input', {type:'date', 'aria-label':'Do datuma', value:statsTo});
      const apply = () => { statsFrom = f.value; statsTo = t.value; statsLimit = STATS_PAGE; render(); };
      f.addEventListener('change', apply); t.addEventListener('change', apply);
      out.push(el('div', {class:'camp-filters'}, [el('label', {class:'camp-fld'}, [el('span', {}, 'Od'), f]), el('label', {class:'camp-fld'}, [el('span', {}, 'Do'), t])]));
    }
    out.push(el('p', {class:'adm-hint adm-period', role:'status'}, bad ? 'Neispravan period: početak mora biti pre kraja.' : 'Prikazan period: ' + periodPhrase(per) + (/\.$/.test(periodPhrase(per)) ? '' : '.')));
    out.push(el('p', {class:'adm-hint'}, since
      ? 'Brojanje pregleda počinje od ' + dmyFull(since) + ' Jedan pregled po posetiocu po ordinaciji dnevno; botovi, admin i vlasnik ordinacije se ne računaju.'
      : 'Još nema podataka: brojanje počinje od prvog pregleda posle objave. Jedan pregled po posetiocu po ordinaciji dnevno; botovi, admin i vlasnik se ne računaju.'));
    if(bad) return out;
    const res = await sb.rpc('admin_clinic_stats_range', {p_from: per.from, p_to: per.to, p_city: null});
    if(res.error){ out.push(el('div', {class:'info-card'}, errText(res.error))); return out; }
    // naziv, grad i telefon uvezenih ordinacija su u statičkim podacima sajta; ostalo (status profila, kampanja) iz baze
    const all = (res.data || []).map(r => {
      const c = typeof getClinicById === 'function' ? getClinicById(r.clinic_id) : null;
      const name = (c && c.name) || r.naziv, city = (c && c.city) || r.grad || '', phone = (c && c.phone) || r.telefon || '';
      if(!name) return null;   // id koji sajt ne poznaje (npr. izmišljen) se ignoriše
      return {id: r.clinic_id, name, city, address: (c && c.address) || '', phone, views: r.pregledi, calls: r.pozivi, v7: r.pregledi_7, c7: r.pozivi_7,
        status: r.status_profila, out: {status: r.outreach_status || 'nije_kontaktirana', last_contact_at: r.last_contact_at, last_channel: r.last_channel}, next: r.next_contact_at};
    }).filter(Boolean);
    const cities = Array.from(new Set(all.map(i => i.city).filter(Boolean))).sort((a, b) => a.localeCompare(b, 'sr'));
    const sel = (id, label, cur, opts, set) => {
      const x = el('select', {id, 'aria-label':label}, opts.map(([v, l]) => { const o = el('option', {value:v}, l); if(v === cur) o.selected = true; return o; }));
      x.addEventListener('change', () => { set(x.value); statsLimit = STATS_PAGE; render(); });
      return x;
    };
    const q = el('input', {type:'search', id:'statsQ', placeholder:'Naziv ordinacije…', 'aria-label':'Pretraga po nazivu', value:statsQuery, maxlength:'60'});
    q.addEventListener('keydown', e => { if(e.key === 'Enter'){ statsQuery = q.value.trim(); statsLimit = STATS_PAGE; render(); } });
    q.addEventListener('change', () => { statsQuery = q.value.trim(); statsLimit = STATS_PAGE; render(); });
    out.push(el('div', {class:'camp-filters'}, [q, sel('statsSort', 'Sortiranje', statsSort, [['spremnost', 'Sortiranje: po spremnosti'], ['pregledi', 'Sortiranje: po pregledima'], ['pozivi', 'Sortiranje: po pozivima'], ['naziv', 'Sortiranje: po nazivu']], v => { statsSort = v; })]));
    out.push(el('div', {class:'camp-filters'}, [
      sel('statsCity', 'Grad', statsCity, [['', 'Svi gradovi']].concat(cities.map(g => [g, g])), v => { statsCity = v; }),
      sel('statsProfile', 'Status profila', statsProfile, [['', 'Svi profili'], ['kandidati', 'Bez potvrđenog profila (kandidati)'], ['osnovni', 'Osnovni'], ['na_cekanju', 'Zahtev na čekanju'], ['profil_plus', 'Profil+'], ['istekao', 'Profil+ istekao']], v => { statsProfile = v; })]));
    out.push(el('div', {class:'camp-filters'}, [
      sel('statsCamp', 'Status kampanje', statsCamp, [['', 'Svi statusi kampanje']].concat(OUT_ORDER.map(k => [k, OUT_STATUS[k]])), v => { statsCamp = v; }),
      sel('statsReady', 'Spremne za kontakt', statsReady, [['', 'Sve ordinacije'], ['spremne', 'Samo spremne za kontakt']], v => { statsReady = v; })]));
    let items = all;
    if(statsQuery){ const nq = normalizeText(statsQuery); items = items.filter(i => normalizeText(i.name).indexOf(nq) >= 0); }
    if(statsCity) items = items.filter(i => i.city === statsCity);
    if(statsProfile === 'kandidati') items = items.filter(i => i.status !== 'profil_plus');
    else if(statsProfile) items = items.filter(i => i.status === statsProfile);
    if(statsCamp) items = items.filter(i => i.out.status === statsCamp);
    const readyCount = el('strong', {}, '');   // brojač nad ordinacijama koje prolaze ostale filtere
    const pool = items;
    const updateReady = () => { readyCount.textContent = String(pool.filter(isReady).length); };
    updateReady();
    if(statsReady === 'spremne') items = items.filter(isReady);
    const byName = (a, b) => a.name.localeCompare(b.name, 'sr');
    items.sort(statsSort === 'spremnost' ? (a, b) => (isReady(b) - isReady(a)) || b.calls - a.calls || b.views - a.views || byName(a, b) : statsSort === 'naziv' ? byName : statsSort === 'pozivi' ? (a, b) => b.calls - a.calls || b.views - a.views || byName(a, b) : (a, b) => b.views - a.views || b.calls - a.calls || byName(a, b));
    out.push(el('p', {class:'adm-ready-count', role:'status'}, ['Spremno za kontakt: ', readyCount]));
    out.push(el('p', {class:'adm-hint'}, 'Prikazano ' + Math.min(statsLimit, items.length) + ' od ' + items.length + ' ordinacija.'));
    if(!items.length) out.push(el('div', {class:'info-card'}, 'Nema ordinacija sa pregledima za izabrane filtere i period.'));
    items.slice(0, statsLimit).forEach(it => out.push(statsCard(it, per, updateReady)));
    if(items.length > statsLimit){
      const more = el('button', {type:'button', class:'btn btn-outline-navy adm-wide'}, 'Prikaži još (' + (items.length - statsLimit) + ')');
      more.addEventListener('click', () => { statsLimit += STATS_PAGE; const y = window.scrollY; render().then(() => window.scrollTo(0, y)); });
      out.push(more);
    }
    return out;
  }
  function statsCard(it, per, onReadyChange){
    const tel = telHref(it.phone);
    const st = PROFILE_STATUS[it.status] || [it.status, 'chip-closed'];
    const chips = [chip(st[0], st[1])];
    const campEl = el('span', {class:'chip ' + OUT_CHIP[it.out.status]}, contactText(it.out));
    chips.push(campEl);
    const copyBtn = (label, text) => {
      const b = el('button', {type:'button', class:'btn btn-outline-navy btn-sm'}, label);
      b.addEventListener('click', async () => {
        const ok = await copyText(text());
        const old = b.textContent; b.textContent = ok ? 'Kopirano ✓' : 'Kopiranje nije uspelo';
        setTimeout(() => { b.textContent = old; }, 2200);
      });
      return b;
    };
    // grafikon samo za ovu ordinaciju: otvara se u kartici (bez novog ekrana), učitava se pri prvom otvaranju
    const chartHolder = el('div', {class:'sg-holder'}); chartHolder.hidden = true;
    const chartBtn = el('button', {type:'button', class:'btn btn-outline-navy btn-sm', 'aria-expanded':'false'}, 'Grafikon');
    let chartBox = null;
    chartBtn.addEventListener('click', () => {
      if(!chartBox){ chartBox = dailyChart({clinicId: it.id, days: 30}); chartHolder.appendChild(chartBox); }
      chartHolder.hidden = !chartHolder.hidden;
      chartBtn.textContent = chartHolder.hidden ? 'Grafikon' : 'Sakrij grafikon';
      chartBtn.setAttribute('aria-expanded', chartHolder.hidden ? 'false' : 'true');
    });
    // oznaka „Spremna za kontakt“: razlog (broj poziva i/ili „15+ pregleda“) i, ako je već kontaktirana, datum poslednjeg kontakta
    const readyBox = el('div', {class:'ready-box'});
    const paintReady = () => {
      readyBox.textContent = '';
      readyBox.hidden = !isReady(it);
      if(readyBox.hidden) return;
      readyBox.appendChild(chip('Spremna za kontakt', 'chip-open'));
      const why = [];   // zašto je spremna: dostignut prag poziva i/ili pregleda
      if(it.calls >= READY_MIN_CALLS) why.push(plural(it.calls, 'poziv', 'poziva', 'poziva'));
      if(it.views >= READY_MIN_VIEWS) why.push(READY_MIN_VIEWS + '+ pregleda');
      if(why.length) readyBox.appendChild(el('div', {class:'ready-why'}, why.join(' i ')));
      if(it.out.status === 'kontaktirana' || it.out.status === 'zainteresovana'){
        readyBox.appendChild(el('div', {class:'ready-last'}, it.out.last_contact_at
          ? 'Već kontaktirana, poslednji kontakt: ' + dmyFull(it.out.last_contact_at) + (it.out.last_channel && CHANNEL[it.out.last_channel] ? ' (' + CHANNEL[it.out.last_channel] + ')' : '')
          : 'Već kontaktirana (datum kontakta nije upisan)'));
      }
    };
    paintReady();
    const quick = quickButtons(it.id, it.out, () => { campEl.textContent = contactText(it.out); campEl.className = 'chip ' + OUT_CHIP[it.out.status]; paintReady(); if(onReadyChange) onReadyChange(); });
    return el('div', {class:'info-card camp-card'}, [
      el('div', {class:'camp-head'}, [
        el('div', {}, [el('strong', {}, it.name), el('div', {class:'camp-addr'}, it.address || it.city)]),
        el('div', {class:'camp-chips-row'}, chips)]),
      readyBox,
      el('div', {class:'nc-kv'}, [el('span', {}, 'Pregledi i pozivi (' + periodPhrase(per) + ')'), el('b', {}, plural(it.views, 'pregled', 'pregleda', 'pregleda') + ' · ' + plural(it.calls, 'poziv', 'poziva', 'poziva'))]),
      el('div', {class:'camp-last'}, 'Poslednjih 7 dana: ' + plural(it.v7, 'pregled', 'pregleda', 'pregleda') + ' · ' + plural(it.c7, 'poziv', 'poziva', 'poziva')),
      tel ? el('a', {class:'btn btn-primary adm-call', href:tel}, '☎ Pozovi ' + it.phone) : el('p', {class:'adm-hint'}, 'Nema ispravnog broja telefona.'),
      quick,
      el('div', {class:'camp-actions'}, [
        el('a', {class:'btn btn-outline-navy btn-sm', href:'ordinacija.html?id=' + encodeURIComponent(it.id), target:'_blank', rel:'noopener'}, 'Otvori stranicu'),
        copyBtn('Kopiraj poruku', () => statsMessage(it, per)), copyBtn('Kopiraj izveštaj', () => statsReport(it, per)), chartBtn]),
      chartHolder
    ]);
  }

  /* --------------------------------------------------------- podsetnik za mejl */
  function reminderText(naziv, isteka){
    const d = new Date(isteka);
    const datum = d.toLocaleDateString('sr-Latn-RS', {day:'numeric', month:'long', year:'numeric'}).replace(/\.$/, '');
    const istekao = d.getTime() <= Date.now();
    const uvod = istekao
      ? 'Besplatni period profila ordinacije ' + naziv + ' istekao je ' + datum + '.'
      : 'Besplatni period profila ordinacije ' + naziv + ' ističe ' + datum + '.';
    return 'Poštovani,\n\n' +
      'javljamo se iz Nađi Zubara u vezi sa profilom ordinacije ' + naziv + '. ' + uvod + '\n\n' +
      'Ako želite da nastavite sa Profilom+ (dopunjeni podaci, cenovnik, fotografije i oznaka „Profil vodi ordinacija“), cena je 500 RSD mesečno ili 5.000 RSD godišnje. ' +
      'Kad nam odgovorite, poslaćemo vam uputstvo za uplatu; naplata nije automatska.\n\n' +
      'Ako ne želite da nastavite, ne morate ništa da radite: profil se vraća na osnovni prikaz (naziv, adresa i telefon), a podaci koje ste uneli ostaju sačuvani.\n\n' +
      'Hvala vam i srdačan pozdrav,\nNađi Zubara\ninfo@nadjizubara.rs';
  }
  async function copyText(t){
    try{
      if(navigator.clipboard && navigator.clipboard.writeText){ await navigator.clipboard.writeText(t); return true; }
    }catch(e){}
    try{
      const ta = el('textarea', {style:'position:fixed;left:-9999px;top:0;'}); ta.value = t;
      document.body.appendChild(ta); ta.select(); const ok = document.execCommand('copy'); ta.remove(); return ok;
    }catch(e){ return false; }
  }

  /* ------------------------------------------------- brojači, naslov i osvežavanje */
  const NAV = [['overview','Pregled','target'],['claims','Zahtevi','phone'],['changes','Izmene','info'],['profiles','Profili','building'],['campaign','Kampanja','flag'],['newc','Nove','pin'],['stats','Posete','list']];
  /* "Novo": stavka koja je stigla posle mog poslednjeg ulaska u taj tab (pamti se u ovom pregledaču). Osnova se postavlja pri
     ulasku u tab i ne menja se dok sam u njemu (filter, radnja), pa oznake ostaju do izlaska. Prvi ulazak: ništa nije "Novo". */
  // Znak administratora u ovom pregledaču (id naloga, ništa tajno): javne stranice (kartice ordinacija) ga koriste da ne šalju
  // nikakav upit dok nije prijavljen admin. Bezbednost ne zavisi od njega: brojke vraća samo funkcija koja proverava is_admin().
  function setAdminHint(uid){
    try{ if(uid) localStorage.setItem('nz_adm_v1', String(uid)); else localStorage.removeItem('nz_adm_v1'); }catch(e){}
  }
  const SEEN_KEY = 'nz_admin_seen';
  const seenBase = {};
  let lastTab = null;
  function enterTab(k){
    let seen = {};
    try{ seen = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; }catch(e){}
    const now = Date.now();
    seenBase[k] = typeof seen[k] === 'number' ? seen[k] : now;
    seen[k] = now;
    try{ localStorage.setItem(SEEN_KEY, JSON.stringify(seen)); }catch(e){}
  }
  // Osnova za značke: vreme poslednjeg ulaska u tab. Dok tab nikad nije otvoren, osnova je prvo učitavanje admina (ništa nije „novo“).
  function seenAt(k){
    try{ const o = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; return typeof o[k] === 'number' ? o[k] : null; }catch(e){ return null; }
  }
  function ensureSeenBaseline(){
    let o = {};
    try{ o = JSON.parse(localStorage.getItem(SEEN_KEY) || '{}') || {}; }catch(e){}
    let ch = false;
    ['profiles', 'changes'].forEach(k => { if(typeof o[k] !== 'number'){ o[k] = Date.now(); ch = true; } });
    if(ch){ try{ localStorage.setItem(SEEN_KEY, JSON.stringify(o)); }catch(e){} }
  }
  // preuzimanja profila (verified): nova funkcija admin_list_takeovers (migracija 160, sa paketom); bez nje admin_list_claims('verified'), bez paketa
  let takeoversNoPlan = false;
  async function fetchTakeovers(){
    let r = await sb.rpc('admin_list_takeovers', {p_limit: 100});
    if(!r.error && Array.isArray(r.data)){ takeoversNoPlan = false; return r.data.map(t => ({clinic_id:t.clinic_id, email:t.email, plan:t.plan, at:t.taken_at, valid_until:t.valid_until})); }
    const m = (r.error && ((r.error.message || '') + ' ' + (r.error.code || ''))) || '';
    if(!/admin_list_takeovers|PGRST202|42883/.test(m)) return null;
    r = await sb.rpc('admin_list_claims', {p_status:'verified'});
    if(r.error || !Array.isArray(r.data)) return null;
    takeoversNoPlan = true;
    return r.data.map(t => ({clinic_id:t.clinic_id, email:t.email, plan:null, at:t.claimed_at || t.decided_at || t.requested_at, valid_until:null}));
  }
  function isNewItem(k, when){
    const t = when ? new Date(when).getTime() : NaN;
    return !!(seenBase[k] && t && t > seenBase[k]);
  }
  function newChip(k, when){ return isNewItem(k, when) ? el('span', {class:'chip chip-new'}, 'Novo') : null; }
  function pendingTotal(){ return counts.claims + counts.changes + (counts.newc || 0); }
  function updateTitle(){ document.title = pendingTotal() > 0 ? '(' + pendingTotal() + ') Admin' : 'Admin'; }
  function badgeFor(k){ return k === 'claims' ? counts.claims : k === 'changes' ? counts.changes : k === 'profiles' ? counts.expiring : k === 'campaign' ? (counts.due || 0) : k === 'newc' ? (counts.newc || 0) : 0; }
  function updateBadges(){
    document.querySelectorAll('.adm-nav [data-tab]').forEach(b => {
      const n = badgeFor(b.getAttribute('data-tab'));
      const bd = b.querySelector('.adm-badge');
      if(bd){ bd.textContent = n > 99 ? '99+' : String(n); bd.hidden = !(n > 0); }
      // posebna značka za novo od poslednjeg ulaska: Profili = nova preuzimanja, Izmene = nove izmene vlasnika
      const k = b.getAttribute('data-tab');
      const nn = k === 'profiles' ? counts.newTakeovers : k === 'changes' ? counts.newEdits : 0;
      const nb = b.querySelector('.adm-badge-new');
      if(nb){
        nb.textContent = nn > 99 ? '99+' : String(nn); nb.hidden = !(nn > 0);
        nb.setAttribute('aria-label', (k === 'profiles' ? 'Novih preuzimanja: ' : 'Novih izmena vlasnika: ') + nn);
      }
    });
    const big = document.querySelectorAll('.adm-big b');
    if(big.length === 3){ big[0].textContent = counts.claims; big[1].textContent = counts.changes; big[2].textContent = counts.expiring; }
    updateTitle();
  }
  async function loadCounts(){
    if(!sb) return;
    ensureSeenBaseline();
    const [c, ch, pr, ou, nc, oe, tk] = await Promise.all([sb.rpc('admin_list_claims', {p_status:'pending'}), sb.rpc('admin_list_changes'), sb.rpc('admin_list_profiles'), sb.rpc('admin_list_outreach'), sb.rpc('admin_list_new_clinics'),
      sb.rpc('admin_list_owner_edits', {p_limit: 300}), fetchTakeovers()]);
    // nove stavke od poslednjeg otvaranja taba (ulaskom u tab osnova se pomera na „sada“)
    const sInch = seenAt('changes'), sPro = seenAt('profiles');
    if(!oe.error && Array.isArray(oe.data) && sInch) counts.newEdits = oe.data.filter(e => !e.reverted_at && new Date(e.changed_at).getTime() > sInch).length;
    if(Array.isArray(tk) && sPro) counts.newTakeovers = tk.filter(t => t.at && new Date(t.at).getTime() > sPro).length;
    if(!nc.error && Array.isArray(nc.data)) counts.newc = nc.data.filter(n => n.status === 'pending').length;
    if(c.error && ch.error && pr.error) return;
    if(!ou.error && ou.data){ const today = new Date().toISOString().slice(0, 10); counts.due = ou.data.filter(o => o.next_contact_at && o.next_contact_at <= today && o.status !== 'odbila').length; }
    const now = Date.now();
    if(!c.error && c.data) counts.claims = c.data.length;
    if(!ch.error && ch.data) counts.changes = ch.data.length;
    if(!pr.error && pr.data){
      counts.expiring = pr.data.filter(p => p.expires_at && new Date(p.expires_at).getTime() > now && new Date(p.expires_at).getTime() <= now + 30 * 86400000).length;
      counts.expired = pr.data.filter(p => p.expires_at && new Date(p.expires_at).getTime() <= now).length;
    }
    counts.loaded = true;
    updateBadges();
  }
  let refreshTimer = null, adminShown = false;
  function startAutoRefresh(){
    adminShown = true;
    if(refreshTimer) return;
    refreshTimer = setInterval(() => { if(document.visibilityState === 'visible' && adminShown) loadCounts(); }, 60000);
    document.addEventListener('visibilitychange', () => {
      if(document.visibilityState !== 'visible' || !adminShown) return;
      if(tab === 'overview'){ if(!(ovImp && ovImp.picking)) render(); } else loadCounts();   // dok je izbor fajla otvoren ne iscrtava se ništa; uvoz (polje, pregled, poruka) preživljava svako iscrtavanje   // Pregled se iscrtava iznova (brojke i grafikon); ostali tabovi osvežavaju samo značke
    });
  }

  /* ------------------------------------------------------------------ Pregled (dashboard) */
  // Jedan poziv za brojke (admin_overview) + admin_stats_daily i admin_gsc_daily za grafikon, sve paralelno.
  // Boje po značenju: zeleno = pozivi i rast, plavo = pregledi, narandžasto = čeka vašu odluku (i Google), crveno = pad/upozorenje.
  const OV_MARK = '2026-12-17';   // od ovog dana se pregledi broje samo posle stvarne interakcije posetioca
  let ovDays = 30, ovOpen = '';   // broj dana u grafikonu i otvorena lista ('cand' | 'views'); pamte se između osvežavanja
  const SVGNS = 'http://www.w3.org/2000/svg';
  const sv = (name, attrs, kids) => { const n = document.createElementNS(SVGNS, name); Object.keys(attrs || {}).forEach(k => n.setAttribute(k, attrs[k])); (kids || []).forEach(c => n.appendChild(c)); return n; };
  const fmtN = n => Number(n || 0).toLocaleString('sr-Latn-RS');
  const ovDM = iso => { const p = String(iso).split('-'); return +p[2] + '.' + +p[1] + '.'; };
  const ovDMY = iso => { const p = String(iso).split('-'); return +p[2] + '.' + +p[1] + '.' + p[0]; };
  const ovPct = x => { const r = Math.round(x * 10) / 10; if(x > 0 && r === 0) return '<0,1%'; return (Number.isInteger(r) ? String(r) : r.toFixed(1).replace('.', ',')) + '%'; };
  const isMissingFn = e => !!e && /PGRST202|42883|could not find the function|schema cache|does not exist/i.test((e.message || '') + ' ' + (e.code || ''));

  // promena u odnosu na prethodni period: {txt, cls}
  function trend(cur, prev){
    cur = Number(cur) || 0; prev = Number(prev) || 0;
    if(cur === prev) return {txt: '— bez promene', cls: 'flat'};
    if(prev === 0) return {txt: '▲ novo', cls: 'up'};
    const p = Math.round((cur - prev) / prev * 100);
    return cur > prev ? {txt: '▲ +' + p + '%', cls: 'up'} : {txt: '▼ ' + p + '%', cls: 'down'};
  }
  function sparkline(values, color){
    const W = 84, H = 26, n = values.length, mx = Math.max.apply(null, values.concat([1]));
    if(n < 2) return el('span');
    const pts = values.map((v, i) => (i * (W - 2) / (n - 1) + 1).toFixed(1) + ',' + (H - 2 - v / mx * (H - 5)).toFixed(1)).join(' ');
    const s = sv('svg', {viewBox:'0 0 ' + W + ' ' + H, class:'ov-spark', 'aria-hidden':'true', focusable:'false'}, [sv('polyline', {points:pts, fill:'none', stroke:color, 'stroke-width':'2', 'stroke-linecap':'round', 'stroke-linejoin':'round'})]);
    return s;
  }

  async function viewOverview(){
    const [, ov, dd, gg] = await Promise.all([loadCounts(), sb.rpc('admin_overview', {p_days: 30}), sb.rpc('admin_stats_daily', {p_days: 90, p_clinic_id: null}), sb.rpc('admin_gsc_daily', {p_days: 90})]);
    const go = k => { tab = k; flash = null; render(); };
    if(ov.error || isMissingFn(gg.error)){
      const waiting = isMissingFn(ov.error) || isMissingFn(gg.error);
      return [el('div', {class:'info-card ov-wait', role:'status'}, [el('h3', {style:'margin:0 0 6px;'}, waiting ? 'Dashboard čeka migraciju' : 'Dashboard trenutno nije dostupan'),
        el('p', {style:'margin:0;color:var(--muted);'}, waiting ? 'Pregled će se pojaviti čim se primeni migracija 180. Ostali tabovi rade kao i ranije.' : 'Podaci se nisu učitali. Pokušajte ponovo za nekoliko trenutaka.')])].concat(viewOverviewBasic());
    }
    const o = ov.data || {};
    const daily = (!dd.error && Array.isArray(dd.data)) ? dd.data : [];
    const gsc = (!gg.error && Array.isArray(gg.data)) ? gg.data : [];
    const out = [];

    /* 1) Vredi pogledati danas */
    out.push(el('h2', {class:'ov-h'}, 'Vredi pogledati danas'));
    const mkCard = (cls, icon, title, n, text, onClick, open) => {
      const ico = el('span', {class:'ov-ico', 'aria-hidden':'true'}); ico.innerHTML = ICONS[icon] || '';
      const attrs = {type:'button', class:'ov-card ov-' + cls + (n > 0 ? '' : ' ov-zero') + (open ? ' ov-open' : ''), 'aria-label': title + ': ' + n};
      if(open !== undefined) attrs['aria-expanded'] = String(!!open);
      const b = el('button', attrs, [ico, el('span', {class:'ov-ct'}, title), el('b', {class:'ov-n'}, String(n)), el('span', {class:'ov-tx'}, text)]);
      b.addEventListener('click', onClick);
      return b;
    };
    const cands = Array.isArray(o.candidates) ? o.candidates : [], vnc = Array.isArray(o.views_no_calls) ? o.views_no_calls : [];
    const nCand = Number(o.candidates_total) || 0, nVnc = Number(o.views_no_calls_total) || 0, minV = Number(o.min_views) || 10;
    const toggle = k => () => { ovOpen = ovOpen === k ? '' : k; render(); };
    out.push(el('div', {class:'ov-cards'}, [
      mkCard('good', 'checkCircle', 'Nova preuzimanja', counts.newTakeovers, counts.newTakeovers ? 'Vlasnici su preuzeli profil od vaše poslednje posete.' : 'Nema novih preuzimanja.', () => go('profiles')),
      mkCard('wait', 'info', 'Izmene na odobrenju', counts.changes, counts.changes ? 'Čekaju vašu odluku.' : 'Ništa ne čeka.', () => go('changes')),
      mkCard('call', 'phone', 'Kandidati za ponudu', nCand, nCand ? 'Posetioci su ih zvali, a nemaju vlasnika (' + (o.days || 30) + ' dana).' : 'Nema ordinacija sa pozivima bez vlasnika.', toggle('cand'), ovOpen === 'cand'),
      mkCard('view', 'search', 'Pregledi bez poziva', nVnc, nVnc ? minV + '+ pregleda, nijedan poziv, nemaju vlasnika.' : 'Nema takvih ordinacija.', toggle('views'), ovOpen === 'views')
    ]));
    const extra = [];
    if(counts.claims) { const b = el('button', {type:'button', class:'ov-chip ov-chip-wait'}, 'Zahtevi na čekanju: ' + counts.claims); b.addEventListener('click', () => go('claims')); extra.push(b); }
    if(counts.expiring || counts.expired){
      const b = el('button', {type:'button', class:'ov-chip ov-chip-alert'}, 'Profili ističu u 30 dana: ' + counts.expiring + (counts.expired ? ' · istekli: ' + counts.expired : ''));
      b.addEventListener('click', () => go('profiles')); extra.push(b);
    }
    if(extra.length) out.push(el('div', {class:'ov-chips'}, extra));
    if(ovOpen){
      const list = ovOpen === 'cand' ? cands : vnc, total = ovOpen === 'cand' ? nCand : nVnc;
      const items = list.slice(0, 100).map(x => {
        const ci = clinicInfo(x.clinic_id);
        const a = el('a', {class:'ov-li-link', href:'/ordinacija.html?id=' + encodeURIComponent(x.clinic_id), target:'_blank', rel:'noopener'}, 'Otvori');
        return el('li', {class:'ov-li'}, [el('div', {class:'ov-li-main'}, [el('strong', {}, ci.name), el('span', {class:'ov-li-city'}, ci.city || '')]),
          el('div', {class:'ov-li-nums'}, [el('span', {class:'ov-calls'}, '📞 ' + fmtN(x.pozivi)), el('span', {class:'ov-views'}, '👁 ' + fmtN(x.pregledi)), a])]);
      });
      out.push(el('div', {class:'info-card ov-list', role:'region', 'aria-label': ovOpen === 'cand' ? 'Kandidati za ponudu' : 'Pregledi bez poziva'}, [
        el('h3', {style:'margin:0 0 4px;'}, ovOpen === 'cand' ? 'Kandidati za ponudu' : 'Mnogo pregleda, nijedan poziv'),
        el('p', {class:'adm-hint', style:'margin:0 0 8px;'}, (ovOpen === 'cand' ? 'Bar jedan poziv u poslednjih ' + (o.days || 30) + ' dana, bez vlasnika. ' : minV + '+ pregleda i 0 poziva u poslednjih ' + (o.days || 30) + ' dana, bez vlasnika. ') + (total > list.length ? 'Prikazano prvih ' + Math.min(list.length, 100) + ' od ' + total + '.' : 'Ukupno: ' + total + '.')),
        el('ul', {class:'ov-ul'}, items)]));
    }

    /* 2) Četiri velike brojke */
    const D = o.days || 30;
    out.push(el('h2', {class:'ov-h'}, ['Poslednjih ' + D + ' dana ', el('small', {}, 'prema prethodnih ' + D)]));
    const last = daily.slice(-D);
    const kpi = (cls, title, cur, prev, series, color, sub) => {
      const t = trend(cur, prev);
      return el('div', {class:'ov-kpi ov-' + cls}, [el('span', {class:'ov-kt'}, title), el('b', {class:'ov-kn'}, fmtN(cur)),
        el('span', {class:'ov-trend ov-' + t.cls}, t.txt), series ? sparkline(series, color) : el('span'), el('span', {class:'ov-ks'}, sub)]);
    };
    out.push(el('div', {class:'ov-kpis'}, [
      kpi('call', 'Pozivi', o.calls, o.calls_prev, last.map(r => r.pozivi), '#16A34A', 'prethodno: ' + fmtN(o.calls_prev)),
      kpi('view', 'Pregledi', o.views, o.views_prev, last.map(r => r.pregledi), '#2563EB', 'prethodno: ' + fmtN(o.views_prev)),
      kpi('call', 'Aktivni Profil+', o.plus, o.plus_prev, null, '', 'pre ' + D + ' dana: ' + fmtN(o.plus_prev)),
      kpi('own', 'Ordinacije sa vlasnikom', o.owners, o.owners_prev, null, '', 'pre ' + D + ' dana: ' + fmtN(o.owners_prev))
    ]));

    /* 3) Grafikon po danima */
    out.push(el('h2', {class:'ov-h'}, 'Pregledi i pozivi po danima'));
    out.push(overviewChart(daily, gsc));
    out.push(gscImportBox(gsc));

    /* 4) Krug: ko ima vlasnika */
    out.push(el('h2', {class:'ov-h'}, 'Ko vodi svoj profil'));
    out.push(ownersDonut(o));
    out.push(el('p', {class:'adm-hint'}, 'Brojevi se osvežavaju čim se vratite u aplikaciju.'));
    out.push(el('p', {class:'adm-hint adm-version', id:'admVersion'}));
    return out;
  }

  // stara tri brojača (rezerva dok migracija 180 nije primenjena)
  function viewOverviewBasic(){
    const go = k => { tab = k; flash = null; render(); };
    const card = (n, label, k, hint) => {
      const b = el('button', {type:'button', class:'adm-big-card', 'aria-label':label + ': ' + n}, [
        el('b', {}, String(n)), el('span', {class:'adm-big-label'}, label), el('span', {class:'adm-big-hint'}, hint)]);
      b.addEventListener('click', () => go(k));
      return b;
    };
    const out = [el('div', {class:'adm-big'}, [
      card(counts.claims, 'Zahtevi na čekanju', 'claims', 'Pozovite i verifikujte'),
      card(counts.changes, 'Izmene na čekanju', 'changes', 'Odobrite ili odbijte'),
      card(counts.expiring, 'Profili koji ističu u 30 dana', 'profiles', counts.expired ? 'Istekla: ' + counts.expired : 'Podsetite vlasnike')
    ])];
    out.push(el('p', {class:'adm-hint'}, 'Brojevi se sami osvežavaju na svakih 60 sekundi dok je aplikacija otvorena, i čim se vratite u nju.'));
    out.push(el('p', {class:'adm-hint adm-version', id:'admVersion'}));
    return out;
  }

  // linijski grafikon: pregledi (plavo), pozivi (zeleno), Google klikovi (narandžasto, ako su uvezeni). Svaka linija ima svoju razmeru.
  function overviewChart(daily, gsc){
    const W = 320, H = 190, L = 6, R = 6, T = 14, B = 24;
    const box = el('div', {class:'info-card ov-chart'});
    const chips = el('div', {class:'camp-chips', role:'group', 'aria-label':'Broj dana u grafikonu'});
    const holder = el('div', {class:'ov-svgwrap'});
    const info = el('p', {class:'ov-info', role:'status'}, 'Dodirnite dan za brojke.');
    const legend = el('div', {class:'ov-legend'});
    const note = el('p', {class:'adm-hint ov-note'});
    const gnote = el('p', {class:'adm-hint ov-note'});
    const gmap = {}; gsc.forEach(r => { gmap[r.dan] = r; });
    function paint(){
      chips.textContent = '';
      [7, 30, 90].forEach(d => {
        const b = el('button', {type:'button', class:'camp-chip' + (d === ovDays ? ' active' : ''), 'aria-pressed': d === ovDays ? 'true' : 'false'}, d + ' dana');
        b.addEventListener('click', () => { if(d === ovDays) return; ovDays = d; paint(); });
        chips.appendChild(b);
      });
      holder.textContent = ''; legend.textContent = '';
      const rows = daily.slice(-ovDays);
      if(!rows.length){ holder.appendChild(el('p', {class:'adm-hint'}, 'Nema podataka o posetama za izabrani period.')); info.textContent = ''; note.textContent = ''; gnote.textContent = ''; return; }
      const gvals = rows.map(r => gmap[r.dan] ? gmap[r.dan].klikovi : null);
      const hasG = gvals.some(v => v != null);
      const series = [
        {key:'views', name:'Pregledi', color:'#2563EB', vals: rows.map(r => r.pregledi)},
        {key:'calls', name:'Pozivi', color:'#16A34A', vals: rows.map(r => r.pozivi)}
      ];
      if(hasG) series.push({key:'g', name:'Google klikovi', color:'#F59E0B', vals: gvals});
      series.forEach(s => { s.max = Math.max.apply(null, s.vals.map(v => v || 0).concat([1])); });
      const n = rows.length, X = i => n === 1 ? W / 2 : L + i * (W - L - R) / (n - 1), Y = (v, mx) => T + (H - T - B) * (1 - v / mx);
      const svg = sv('svg', {viewBox:'0 0 ' + W + ' ' + H, class:'ov-svg', role:'img', 'aria-label':'Grafikon poseta po danima', preserveAspectRatio:'xMidYMid meet'});
      [0, .5, 1].forEach(f => svg.appendChild(sv('line', {x1:L, x2:W - R, y1:(T + (H - T - B) * f).toFixed(1), y2:(T + (H - T - B) * f).toFixed(1), stroke:'#E6EBF0', 'stroke-width':'1'})));
      const mi = rows.findIndex(r => r.dan === OV_MARK);
      if(mi >= 0){
        svg.appendChild(sv('line', {x1:X(mi).toFixed(1), x2:X(mi).toFixed(1), y1:T - 6, y2:H - B, stroke:'#6B7280', 'stroke-width':'1.2', 'stroke-dasharray':'3 3'}));
        const tx = sv('text', {x:(X(mi) + (mi > n * 0.75 ? -3 : 3)).toFixed(1), y:T - 3, 'font-size':'9', fill:'#4B5563', 'text-anchor': mi > n * 0.75 ? 'end' : 'start', 'font-weight':'700'}); tx.textContent = '17.12.';
        svg.appendChild(tx);
      }
      series.forEach(s => {
        let d = '', pen = false;
        s.vals.forEach((v, i) => { if(v == null){ pen = false; return; } d += (pen ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(v, s.max).toFixed(1) + ' '; pen = true; });
        svg.appendChild(sv('path', {d: d.trim(), fill:'none', stroke:s.color, 'stroke-width':'2.2', 'stroke-linejoin':'round', 'stroke-linecap':'round'}));
        const lv = s.vals[n - 1];
        if(lv != null) svg.appendChild(sv('circle', {cx:X(n - 1).toFixed(1), cy:Y(lv, s.max).toFixed(1), r:'3.4', fill:'#fff', stroke:s.color, 'stroke-width':'2'}));   // današnji dan (nepotpun)
      });
      [[0, 'start'], [Math.floor((n - 1) / 2), 'middle'], [n - 1, 'end']].forEach(a => {
        if(n < 3 && a[0] === Math.floor((n - 1) / 2) && a[1] === 'middle') return;
        const t = sv('text', {x:X(a[0]).toFixed(1), y:H - 8, 'font-size':'10', fill:'#5B6676', 'text-anchor':a[1]}); t.textContent = ovDM(rows[a[0]].dan); svg.appendChild(t);
      });
      const cross = sv('line', {x1:0, x2:0, y1:T - 6, y2:H - B, stroke:'#0B2545', 'stroke-width':'1', opacity:'0'});
      const dots = series.map(s => sv('circle', {r:'4', fill:s.color, stroke:'#fff', 'stroke-width':'1.5', opacity:'0'}));
      svg.appendChild(cross); dots.forEach(c => svg.appendChild(c));
      const pick = ev => {
        const rect = svg.getBoundingClientRect(); if(!rect.width) return;
        const x = (ev.clientX - rect.left) / rect.width * W;
        const i = Math.max(0, Math.min(n - 1, Math.round((x - L) / ((W - L - R) / Math.max(n - 1, 1)))));
        cross.setAttribute('x1', X(i).toFixed(1)); cross.setAttribute('x2', X(i).toFixed(1)); cross.setAttribute('opacity', '.5');
        series.forEach((s, k) => { const v = s.vals[i]; if(v == null){ dots[k].setAttribute('opacity', '0'); } else { dots[k].setAttribute('cx', X(i).toFixed(1)); dots[k].setAttribute('cy', Y(v, s.max).toFixed(1)); dots[k].setAttribute('opacity', '1'); } });
        const r = rows[i];
        info.textContent = ovDM(r.dan) + (i === n - 1 ? ' (danas, nepotpuno)' : '') + ': ' + fmtN(r.pregledi) + ' pregleda · ' + fmtN(r.pozivi) + ' poziva' + (hasG ? ' · ' + (gvals[i] == null ? 'Google: nema podataka' : fmtN(gvals[i]) + ' Google klikova') : '');
      };
      svg.addEventListener('pointerdown', pick); svg.addEventListener('pointermove', ev => { if(ev.pointerType === 'mouse' || ev.buttons) pick(ev); });
      holder.appendChild(svg);
      series.forEach(s => legend.appendChild(el('span', {class:'ov-lg'}, [el('i', {style:'background:' + s.color}), s.name + ' (najviše ' + fmtN(s.max) + ')'])));
      const first = rows[0].dan;
      note.textContent = first <= OV_MARK
        ? 'Isprekidana linija 17.12.2026: od ovog dana se pregledi broje samo posle stvarne interakcije posetioca (strože), pa pad u odnosu na ranije dane ne znači manje posetilaca. Dani 14. i 15.12. su poznata anomalija (neuobičajeno mnogo pregleda).'
        : '';
      const gl = gsc.length ? gsc[gsc.length - 1].dan : null;
      gnote.textContent = gl ? 'Google podaci uvezeni do: ' + ovDMY(gl) + '. Google dani su po pacifičkom vremenu, a brojač po beogradskom, pa se mogu razlikovati.' : 'Google podaci još nisu uvezeni.';
      info.textContent = 'Dodirnite dan za brojke. Svaka linija ima svoju razmeru.';
    }
    paint();
    box.appendChild(chips); box.appendChild(holder); box.appendChild(info); box.appendChild(legend); box.appendChild(note); box.appendChild(gnote);
    return box;
  }

  // ručni uvoz Google podataka (CSV iz Search Console-a): čita se u pregledaču, šalje tek posle potvrde pregleda.
  // Ceo deo za uvoz (polje za fajl, pregled, poruka) pravi se JEDNOM i čuva van sadržaja koji se iscrtava iznova: kad se Pregled osveži
  // (povratak u aplikaciju posle izbora fajla na telefonu), isti čvor se samo ponovo ubaci, pa izabrani fajl, pregled i poruka ne nestaju.
  let ovImp = null;
  const ovImpBusy = () => !!ovImp && (ovImp.picking || ovImp.parsing || !!ovImp.pre.firstChild);
  function ovImpReset(){ if(!ovImp) return; ovImp.pre.textContent = ''; ovImp.msg.textContent = ''; ovImp.msg.style.color = ''; ovImp.parsing = false; }
  function ovImpMsg(text, bad){ ovImp.msg.style.color = bad ? 'var(--closed)' : ''; ovImp.msg.textContent = text; }
  function readText(f){
    if(typeof f.text === 'function') return f.text();
    return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result || '')); fr.onerror = () => rej(fr.error); fr.readAsText(f); });
  }
  function gscImportBox(gsc){
    if(!ovImp){
      const box = el('div', {class:'info-card ov-import'});
      const file = el('input', {type:'file', accept:'.csv,text/csv,text/plain,application/vnd.ms-excel,text/comma-separated-values', class:'ov-file', 'aria-label':'CSV fajl iz Search Console-a'});
      const pick = el('button', {type:'button', class:'btn btn-outline-navy btn-sm'}, 'Uvezi Google podatke');
      const hint = el('span', {class:'adm-hint', style:'margin:0;'});
      const msg = el('p', {class:'adm-hint', role:'status', style:'margin:8px 0 0;'});
      const pre = el('div', {class:'ov-pre'});
      ovImp = {box, file, hint, msg, pre, picking:false, parsing:false, timer:0};
      const donePicking = () => { ovImp.picking = false; clearTimeout(ovImp.timer); };
      pick.addEventListener('click', () => {
        ovImp.picking = true; clearTimeout(ovImp.timer); ovImp.timer = setTimeout(donePicking, 60000);   // sigurnosni rok ako se izbor otkaže bez događaja
        file.click();
      });
      file.addEventListener('cancel', donePicking);
      // obrada počinje odmah, u samom change događaju, pre ikakvog osvežavanja; rezultat ide u čvorove koji se ne iscrtavaju iznova
      file.addEventListener('change', () => {
        donePicking();
        const f = file.files && file.files[0];
        ovImpReset();
        if(!f){ ovImpMsg('Fajl nije izabran.', true); return; }
        ovImp.parsing = true; ovImpMsg('Čitam fajl…');
        handleGscFile(f).catch(e => { ovImpMsg('Fajl se ne može obraditi: ' + ((e && e.message) || 'nepoznata greška') + '. Pokušajte ponovo.', true); }).then(() => { ovImp.parsing = false; });
        try{ file.value = ''; }catch(e){}   // dozvoljava ponovni izbor istog fajla; File objekat je već uzet
      });
      box.appendChild(el('div', {class:'ov-import-row'}, [pick, hint]));
      box.appendChild(file); box.appendChild(pre); box.appendChild(msg);
    }
    ovImp.hint.textContent = gsc.length ? 'Poslednji dan u bazi: ' + ovDMY(gsc[gsc.length - 1].dan) : 'Izvezite „Dijagram“ iz Search Console-a (Performance) i uvezite ga ovde.';
    return ovImp.box;
  }
  async function handleGscFile(f){
    if(f.size > 2 * 1024 * 1024){ ovImpMsg('Fajl je prevelik (najviše 2 MB).', true); return; }
    let text = '';
    try{ text = await readText(f); }catch(e){ ovImpMsg('Fajl se ne može pročitati.', true); return; }
    const r = window.GscParse ? window.GscParse.parseGsc(text) : {ok:false, error:'Čitač fajla nije učitan. Osvežite stranicu.'};
    if(!r.ok){ ovImpMsg(r.error || 'Fajl nije u očekivanom obliku.', true); return; }
    const sum = r.rows.reduce((a, x) => a + x.klikovi, 0);
    const ok = el('button', {type:'button', class:'btn btn-primary btn-sm'}, 'Potvrdi uvoz');
    const cancel = el('button', {type:'button', class:'btn btn-outline-navy btn-sm'}, 'Otkaži');
    cancel.addEventListener('click', () => ovImpReset());
    ok.addEventListener('click', async () => {
      ok.disabled = true; cancel.disabled = true; ovImpMsg('Uvozim…');
      let done = 0;
      for(let i = 0; i < r.rows.length; i += 1000){
        const res = await sb.rpc('admin_import_gsc', {p_rows: r.rows.slice(i, i + 1000)});
        if(res.error){
          ok.disabled = false; cancel.disabled = false;
          ovImpMsg(isMissingFn(res.error) ? 'Uvoz čeka migraciju 180.' : /not_admin/.test(res.error.message || '') ? 'Nemate pravo na uvoz.' : /invalid_row/.test(res.error.message || '') ? 'Neki red u fajlu nije ispravan, pa ništa nije uvezeno iz tog dela.' : 'Uvoz nije uspeo. Pokušajte ponovo.', true);
          return;
        }
        done += Number(res.data) || 0;
      }
      ovImpReset();
      flash = {text:'Uvezeno: ' + plural(done, 'dan', 'dana', 'dana') + ' Google podataka (' + ovDMY(r.from) + ' do ' + ovDMY(r.to) + ').', ok:true};
      render();
    });
    ovImp.pre.textContent = '';
    ovImp.msg.textContent = '';
    ovImp.pre.appendChild(el('div', {class:'ov-prebox'}, [
      el('p', {style:'margin:0 0 4px;font-weight:700;color:var(--navy);'}, 'Pregled uvoza'),
      el('p', {style:'margin:0 0 4px;'}, plural(r.rows.length, 'dan', 'dana', 'dana') + ' (od ' + ovDMY(r.from) + ' do ' + ovDMY(r.to) + '), ukupno ' + fmtN(sum) + ' klikova.'),
      el('p', {class:'adm-hint', style:'margin:0 0 10px;'}, 'Dani koji već postoje biće zamenjeni novim vrednostima.' + (r.dup ? ' Datum se ponavlja ' + plural(r.dup, 'put', 'puta', 'puta') + ': uzet je poslednji red.' : '') + (r.rows.every(x => x.prikazi === 0) ? ' U fajlu nema prikaza: upisuje se 0.' : '') + (r.rows.every(x => x.pozicija == null) ? ' U fajlu nema pozicije: ostaje prazna.' : '')),
      el('div', {style:'display:flex;gap:10px;flex-wrap:wrap;'}, [ok, cancel])]));
  }

  // krug: Profil+ / Osnovni (ima vlasnika) / bez vlasnika, u sredini procenat sa vlasnikom
  function ownersDonut(o){
    const plus = Number(o.owners_plus) || 0, basic = Number(o.owners_basic) || 0, owners = plus + basic;
    let total = 0;
    try{ total = typeof getAllPublicListings === 'function' ? getAllPublicListings().length : 0; }catch(e){}
    total = Math.max(total, owners);
    const none = total - owners;
    const parts = [
      {name:'Profil+ (aktivan)', n:plus, color:'#16A34A'},
      {name:'Osnovni (ima vlasnika)', n:basic, color:'#2563EB'},
      {name:'Bez vlasnika', n:none, color:'#CBD5E1'}
    ];
    const R = 15.9155, svg = sv('svg', {viewBox:'0 0 42 42', class:'ov-donut', role:'img', 'aria-label':'Raspodela ordinacija po vlasništvu'});
    svg.appendChild(sv('circle', {cx:21, cy:21, r:R, fill:'none', stroke:'#EEF2F6', 'stroke-width':'6'}));
    let acc = 0;
    if(total > 0) parts.forEach(p => {
      if(p.n <= 0) return;
      const len = p.n / total * 100;
      svg.appendChild(sv('circle', {cx:21, cy:21, r:R, fill:'none', stroke:p.color, 'stroke-width':'6', 'stroke-dasharray':len.toFixed(3) + ' ' + (100 - len).toFixed(3), 'stroke-dashoffset':(25 - acc).toFixed(3)}));
      acc += len;
    });
    const share = total ? owners / total * 100 : 0;
    const t1 = sv('text', {x:21, y:21.6, 'text-anchor':'middle', 'font-size':'7.2', 'font-weight':'800', fill:'#0B2545'}); t1.textContent = ovPct(share);
    const t2 = sv('text', {x:21, y:27, 'text-anchor':'middle', 'font-size':'3.1', fill:'#5B6676'}); t2.textContent = 'sa vlasnikom';
    svg.appendChild(t1); svg.appendChild(t2);
    const legend = el('ul', {class:'ov-dl'}, parts.map(p => el('li', {}, [el('i', {style:'background:' + p.color}), el('span', {class:'ov-dn'}, p.name), el('b', {}, fmtN(p.n)), el('span', {class:'ov-dp'}, total ? ovPct(p.n / total * 100) : '')])));
    return el('div', {class:'info-card ov-owners'}, [svg, el('div', {}, [legend, el('p', {class:'adm-hint', style:'margin:8px 0 0;'}, 'Ukupno ordinacija na sajtu: ' + fmtN(total) + '.')])]);
  }

  /* ----------------------------------------------------------- prijava admina */
  function renderAdminLogin(box){
    box.textContent = '';
    const email = el('input', {type:'email', id:'admEmail', autocomplete:'username', maxlength:'254', required:'', placeholder:'admin@adresa.com'});
    const pw = el('input', {type:'password', id:'admPw', autocomplete:'current-password', maxlength:'200', required:''});
    const msg = el('p', {class:'adm-hint', role:'status', style:'margin:12px 0 0;'});
    const btn = el('button', {type:'submit', class:'btn btn-primary adm-wide'}, 'Prijavi se');
    const alt = el('button', {type:'button', class:'btn btn-outline-navy adm-wide'}, 'Prijava kodom iz e-pošte');
    const capBox = el('div', {class:'ts-wrap'});
    const cap = mountCaptcha(capBox);   // Turnstile (samo ako je uključen u Supabase-u i upisan site key); inače bez widget-a
    async function captchaOpt(){ try{ const t = await cap.token(); return t ? {captchaToken:t} : {}; }catch(e){ return null; } }
    const form = el('form', {novalidate:''}, [
      el('div', {class:'form-field'}, [el('label', {for:'admEmail'}, 'E-adresa'), email]),
      el('div', {class:'form-field'}, [el('label', {for:'admPw'}, 'Lozinka'), pw]),
      capBox,
      el('div', {style:'margin-top:14px;'}, [btn]), msg
    ]);
    box.appendChild(form);
    box.appendChild(el('div', {style:'margin-top:12px;'}, [alt]));
    const forgot = el('button', {type:'button', class:'adm-linkbtn'}, 'Zaboravili ste lozinku?');
    box.appendChild(el('div', {style:'margin-top:12px;text-align:center;'}, [forgot]));
    if(linkExpired){ msg.style.color = 'var(--closed)'; msg.textContent = 'Link je istekao ili je već iskorišćen. Zatražite novi: upišite e-adresu i izaberite „Zaboravili ste lozinku?“.'; }
    forgot.addEventListener('click', async () => {
      msg.style.color = 'var(--closed)';
      const em = email.value.trim();
      if(!isValidEmailFormat(em)){ msg.textContent = 'Upišite e-adresu u polje iznad, pa ponovo izaberite „Zaboravili ste lozinku?“.'; email.focus(); return; }
      forgot.disabled = true;
      const co = await captchaOpt();
      if(co === null){ forgot.disabled = false; msg.textContent = 'Provera da niste robot nije uspela. Osvežite stranicu i pokušajte ponovo.'; return; }
      const { error } = await sb.auth.resetPasswordForEmail(em, Object.assign({redirectTo: location.origin + '/admin.html'}, co));
      cap.reset();
      forgot.disabled = false;
      if(error && (error.status === 429 || /rate|limit|too many/i.test(error.message || ''))){ msg.textContent = 'Previše pokušaja. Sačekajte malo pa pokušajte ponovo.'; return; }
      if(error && !error.status){ msg.textContent = 'Nema veze sa serverom. Pokušajte ponovo.'; return; }
      // isti odgovor bez obzira da li nalog postoji
      msg.style.color = 'var(--open)'; msg.textContent = 'Poslali smo link na vašu e-adresu.';
    });
    alt.addEventListener('click', () => ownerLoginFlow(box, {redirectPath:'admin.html', intro:'Poslaćemo vam kod (i link) na e-adresu administratora.'}));
    form.addEventListener('submit', async e => {
      e.preventDefault();
      msg.style.color = 'var(--closed)';
      const em = email.value.trim();
      if(!isValidEmailFormat(em) || !pw.value){ msg.textContent = 'Unesite e-adresu i lozinku.'; return; }
      btn.disabled = true;
      const co = await captchaOpt();
      if(co === null){ btn.disabled = false; msg.textContent = 'Provera da niste robot nije uspela. Osvežite stranicu i pokušajte ponovo.'; return; }
      const { error } = await sb.auth.signInWithPassword(co.captchaToken ? {email: em, password: pw.value, options: co} : {email: em, password: pw.value});
      cap.reset();
      btn.disabled = false;
      if(error){
        msg.textContent = (error.status === 429 || /rate|limit|too many/i.test(error.message || ''))
          ? 'Previše pokušaja. Sačekajte malo pa pokušajte ponovo.'
          : 'Pogrešna e-adresa ili lozinka.';
        return;
      }
      pw.value = '';
      msg.style.color = 'var(--open)'; msg.textContent = 'Prijavljeni ste…';
      // dalje preuzima onAuthStateChange (SIGNED_IN) -> render()
    });
  }


  /* ------------------------------------------------- nova lozinka (link za oporavak) */
  function renderSetPassword(){
    app.textContent = '';
    const pw1 = el('input', {type:'password', id:'newPw', autocomplete:'new-password', maxlength:'200', required:'', 'aria-describedby':'newPwRules'});
    const pw2 = el('input', {type:'password', id:'newPw2', autocomplete:'new-password', maxlength:'200', required:''});
    const msg = el('p', {class:'adm-hint', role:'alert', style:'margin:12px 0 0;color:var(--closed);'});
    const btn = el('button', {type:'submit', class:'btn btn-primary adm-wide'}, 'Postavi lozinku');
    const form = el('form', {novalidate:''}, [
      el('div', {class:'form-field'}, [el('label', {for:'newPw'}, 'Nova lozinka'), pw1]),
      el('div', {class:'form-field'}, [el('label', {for:'newPw2'}, 'Ponovite lozinku'), pw2]),
      el('p', {class:'adm-hint', id:'newPwRules'}, 'Najmanje 10 znakova, sa slovima i brojevima.'),
      el('div', {style:'margin-top:14px;'}, [btn]), msg
    ]);
    app.appendChild(el('div', {class:'info-card adm-login'}, [el('h3', {}, 'Postavite novu lozinku'), form]));
    pw1.focus();
    form.addEventListener('submit', async e => {
      e.preventDefault();
      msg.style.color = 'var(--closed)'; msg.textContent = '';
      const a = pw1.value, b = pw2.value;
      if(a.length < 10){ msg.textContent = 'Lozinka mora imati najmanje 10 znakova.'; pw1.focus(); return; }
      if(!/\p{L}/u.test(a) || !/\d/.test(a)){ msg.textContent = 'Lozinka mora sadržati i slova i brojeve.'; pw1.focus(); return; }
      if(a !== b){ msg.textContent = 'Lozinke se ne poklapaju.'; pw2.focus(); return; }
      btn.disabled = true;
      const { error } = await sb.auth.updateUser({password: a});
      btn.disabled = false;
      if(error){
        const m = (error.message || '') + ' ' + (error.code || '');
        msg.textContent = /same_password|different from the old/i.test(m) ? 'Nova lozinka mora biti različita od stare.'
          : /weak|pwned|short|characters/i.test(m) ? 'Lozinka je preslaba. Izaberite dužu i manje uobičajenu lozinku.'
          : /session|jwt|not authenticated|expired/i.test(m) ? 'Link je istekao. Zatražite novi na ekranu za prijavu („Zaboravili ste lozinku?“).'
          : (error.status === 429 ? 'Previše pokušaja. Sačekajte malo pa pokušajte ponovo.' : 'Lozinka nije postavljena. Pokušajte ponovo.');
        return;
      }
      pw1.value = ''; pw2.value = '';
      recovery = false;
      try{ history.replaceState(null, '', location.pathname + location.search); }catch(e){}   // briše token iz adrese
      flash = {text:'Lozinka je postavljena.', ok:true};
      render();   // nastavlja normalno, uz is_admin proveru
    });
  }

  /* ------------------------------------------------------------------ okvir */
  // render() se može pozvati istovremeno više puta (odmah i ponovo na SIGNED_IN pri povratku sa magic linka):
  // stariji pozivi se posle svakog čekanja odbacuju, pa se prikaz ne duplira.
  let renderSeq = 0;
  async function render(){
    const seq = ++renderSeq;
    app.textContent = '';
    if(!sb){ app.appendChild(el('div', {class:'info-card'}, 'Nedostupno.')); return; }
    const user = await getOwnerUser();
    if(seq !== renderSeq) return;
    if(recovery && user){ adminShown = false; renderSetPassword(); return; }
    if(recovery && !user){ recovery = false; }   // link nije važio (istekao ili već iskorišćen)
    if(!user) setAdminHint('');
    if(!user){
      adminShown = false;
      const box = el('div', {class:'info-card adm-login'}, [el('h3', {}, 'Prijava administratora'), el('div', {id:'loginBox'})]);
      app.appendChild(box);
      renderAdminLogin(box.querySelector('#loginBox'));
      return;
    }
    const { data: isAdmin, error } = await sb.rpc('is_admin');
    if(seq !== renderSeq) return;
    if(error || isAdmin !== true){
      // nije admin: odjava i poruka (bez ponovnog crtanja)
      setAdminHint('');
      adminShown = false;
      await ownerSignOut();
      app.appendChild(el('div', {class:'info-card'}, [el('h3', {}, 'Nemate pristup'),
        el('p', {style:'margin:0 0 12px;'}, 'Ovaj nalog nije administratorski. Odjavljeni ste.'),
        (function(){ const b = el('button', {type:'button', class:'btn btn-primary'}, 'Nazad na prijavu'); b.addEventListener('click', render); return b; })()]));
      return;
    }
    setAdminHint(user.id);   // javne stranice tek tada proveravaju admina i prikazuju brojke na karticama
    startAutoRefresh();
    const out = el('button', {type:'button', class:'btn btn-outline-navy btn-sm'}, 'Odjavi se');
    out.addEventListener('click', async () => { adminShown = false; setAdminHint(''); await ownerSignOut(); render(); });
    // "Otvori sajt": javni sajt kakav vide posetioci (u običnom pregledaču, van aplikacije); prijava admina važi i tamo
    const site = el('a', {class:'btn btn-outline-navy btn-sm', href:'/', target:'_blank', rel:'noopener'}, 'Otvori sajt');
    app.appendChild(el('div', {class:'adm-top'}, [el('div', {class:'adm-who'}, ['Prijavljeni ste kao ', el('strong', {}, user.email || '')]), el('div', {class:'adm-top-btns'}, [site, out])]));
    if(flash){
      app.appendChild(el('div', {class:'info-card', role:'status', style:'padding:12px 16px;color:' + (flash.ok ? 'var(--open)' : 'var(--closed)') + ';font-weight:600;'}, flash.text));
      flash = null;
    }
    app.appendChild(content);
    content.textContent = 'Učitavanje…';
    // donja traka sa tabovima i značkama
    const nav = el('nav', {class:'adm-nav', 'aria-label':'Administracija'}, NAV.map(([k, l, ic]) => {
      const badge = el('span', {class:'adm-badge', hidden:''}, '0');
      const newBadge = el('span', {class:'adm-badge adm-badge-new', hidden:''}, '0');
      const ico = el('span', {class:'adm-ico', 'aria-hidden':'true'}); ico.innerHTML = ICONS[ic] || '';
      const b = el('button', {type:'button', class:'adm-navbtn' + (tab === k ? ' active' : ''), 'data-tab':k, 'aria-current': tab === k ? 'page' : 'false'}, [ico, el('span', {class:'adm-lbl'}, l), badge, newBadge]);
      b.addEventListener('click', () => { tab = k; flash = null; render(); });
      return b;
    }));
    app.appendChild(nav);
    updateBadges();
    if(lastTab !== tab){ enterTab(tab); lastTab = tab; }
    const view = tab === 'overview' ? viewOverview : tab === 'claims' ? viewClaims : tab === 'changes' ? viewChanges : tab === 'campaign' ? viewCampaign : tab === 'newc' ? viewNewClinics : tab === 'stats' ? viewStats : viewProfiles;
    const nodes = await view();
    if(seq !== renderSeq) return;
    content.textContent = '';
    nodes.forEach(n => content.appendChild(n));
    if(window.admShowVersion) window.admShowVersion();
    if(tab !== 'overview') loadCounts();
    window.scrollTo(0, 0);
  }

  // SIGNED_IN stiže i pri povratku u karticu; ako je admin već prikazan, ne crta se ponovo (čuva se stanje ekrana)
  if(sb) sb.auth.onAuthStateChange(evt => {
    if(evt === 'PASSWORD_RECOVERY'){ recovery = true; adminShown = false; setTimeout(render, 0); return; }
    if(evt === 'SIGNED_IN' && !adminShown && !recovery) setTimeout(render, 0);
  });

  /* ------------------------------------------- service worker i obaveštenje o novoj verziji */
  // Worker samo kešira statične fajlove (ne dira Supabase pozive). Aplikacija na telefonu se često samo vraća u prvi
  // plan bez novog učitavanja, pa se provera nove verzije radi pri učitavanju i pri svakom povratku u prvi plan
  // (najviše jednom u 5 minuta). Nova verzija se nikad ne primenjuje sama: prikaže se traka, a osvežavanje je na klik.
  const UPDATE_MIN_MS = 5 * 60 * 1000;
  let swReg = null, lastUpdateCheck = 0, updateBarShown = false, userClickedRefresh = false, reloaded = false;
  const hadController = !!(navigator.serviceWorker && navigator.serviceWorker.controller);

  function reloadOnce(){ if(reloaded) return; reloaded = true; location.reload(); }
  function showUpdateBar(){
    if(updateBarShown) return;
    updateBarShown = true;
    const btn = el('button', {type:'button', class:'btn btn-primary adm-upd-btn'}, 'Osveži');
    btn.addEventListener('click', () => {
      btn.disabled = true; userClickedRefresh = true;
      const waiting = swReg && swReg.waiting;
      if(waiting){ waiting.postMessage({type:'SKIP_WAITING'}); setTimeout(reloadOnce, 1500); }   // controllerchange učitava; rezerva ako ne stigne
      else reloadOnce();                                                                          // nova verzija je već aktivna
    });
    const bar = el('div', {class:'adm-upd', role:'status'}, [el('span', {}, 'Dostupna je nova verzija.'), btn]);
    document.body.insertBefore(bar, document.body.firstChild);
    const sync = () => document.documentElement.style.setProperty('--adm-upd-h', bar.offsetHeight + 'px');   // zaglavlje sajta se spušta ispod trake
    sync(); window.addEventListener('resize', sync);
  }
  function checkForUpdate(force){
    if(!swReg) return;
    const now = Date.now();
    if(!force && now - lastUpdateCheck < UPDATE_MIN_MS) return;
    lastUpdateCheck = now;
    swReg.update().catch(() => {});
  }
  function watchWorker(w){
    if(!w) return;
    w.addEventListener('statechange', () => { if(w.state === 'installed' && navigator.serviceWorker.controller) showUpdateBar(); });
  }
  let appVersion = '';
  function paintVersion(){
    const node = document.getElementById('admVersion');
    if(node) node.textContent = appVersion ? 'Verzija aplikacije: ' + appVersion : '';
  }
  function showAppVersion(){
    paintVersion();
    if(appVersion) return;
    const set = c => { const m = /^nz-admin-(v\d+)$/.exec(c || ''); if(m){ appVersion = m[1]; paintVersion(); } };
    // verzija = naziv keša aktivnog workera (jedno mesto: CACHE u admin-sw.js); ako worker ne odgovori, čita se iz keševa
    const fromCaches = () => { if(!appVersion && window.caches) caches.keys().then(keys => set(keys.filter(k => /^nz-admin-v\d+$/.test(k)).sort().pop())).catch(() => {}); };
    if(navigator.serviceWorker && navigator.serviceWorker.controller){
      const onMsg = e => { if(e.data && e.data.type === 'VERSION'){ navigator.serviceWorker.removeEventListener('message', onMsg); set(e.data.cache); } };
      navigator.serviceWorker.addEventListener('message', onMsg);
      navigator.serviceWorker.controller.postMessage({type:'GET_VERSION'});
      setTimeout(fromCaches, 800);
    } else fromCaches();
  }
  window.admShowVersion = showAppVersion;

  if('serviceWorker' in navigator){
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/admin-sw.js', {scope:'/admin.html', updateViaCache:'none'}).then(reg => {
        swReg = reg;
        lastUpdateCheck = Date.now();
        reg.update().catch(() => {});
        if(reg.waiting && navigator.serviceWorker.controller) showUpdateBar();
        watchWorker(reg.installing);
        reg.addEventListener('updatefound', () => watchWorker(reg.installing));
        showAppVersion();
      }).catch(() => {});
    });
    // novi worker preuzima kontrolu: na klik na "Osveži" učitaj novu verziju; inače samo prikaži traku (stranica ostaje kakva jeste)
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if(userClickedRefresh) reloadOnce();
      else if(hadController) showUpdateBar();
    });
    document.addEventListener('visibilitychange', () => { if(document.visibilityState === 'visible') checkForUpdate(false); });
  }
  render();
})();
