/* Dodajte ordinaciju: izbor paketa, polja po paketu, provera pre slanja, naslov mejla. */
(function () {
  var form = document.getElementById('addForm');
  if (!form) return;
  var $ = function (id) { return document.getElementById(id); };
  var plus = $('plusFields'), subj = $('f-subject'), naziv = $('f-naziv'), err = $('formErr'), opis = $('f-opis'), cnt = $('opisCount');
  var radios = form.querySelectorAll('input[name=paket]');
  /* Nalog (migracija 130): e-adresa + lozinka ili Google. Prijava se šalje sa izjavom o ovlašćenju (consent_version se završava na '-ovl'),
     pa se posle objave ordinacija sama povezuje sa potvrđenom e-adresom (claim_new_clinics_by_email). Lozinka se NE šalje u Netlify obrazac:
     polje nema atribut name. Bez Supabase biblioteke (ili bez owner-auth.js) forma radi kao ranije, bez naloga. */
  var ACCOUNTS = typeof sb !== 'undefined' && sb && typeof OwnerAuth !== 'undefined' && typeof TS !== 'undefined';
  var CONSENT = 'nacrt-2026-11-20' + (ACCOUNTS ? (typeof OWNER_ATTEST_SUFFIX === 'string' ? OWNER_ATTEST_SUFFIX : '-ovl') : '');
  var DRAFT_KEY = 'nz_new_clinic_draft';
  var signedUser = null;            // prijavljen i potvrđen nalog (npr. povratak sa Google naloga)
  var cap = ACCOUNTS ? TS.mount($('tsBox')) : null;

  function pkg() { var r = form.querySelector('input[name=paket]:checked'); return r ? r.value : 'profil-plus'; }
  function label(p) { return p === 'osnovni' ? 'Osnovni' : 'Profil+'; }

  function apply() {
    var p = pkg(), isPlus = p === 'profil-plus';
    plus.hidden = !isPlus;
    // polja koja ne pripadaju izabranom paketu su onemogućena, pa se ne šalju
    form.querySelectorAll('[data-p=plus]').forEach(function (el) { el.disabled = !isPlus; });
    var n = naziv.value.trim().replace(/\s+/g, ' ').slice(0, 80);
    subj.value = 'Nova ordinacija (' + label(p) + ')' + (n ? ': ' + n : '');
    err.hidden = true;
    try { sessionStorage.setItem('nz_paket', p); } catch (e) {}
  }

  // ?paket=osnovni|profil-plus (podrazumevano Profil+)
  var q = new URLSearchParams(location.search).get('paket');
  if (q === 'osnovni') $('pk-osn').checked = true; else $('pk-plus').checked = true;
  // Izabrana kartica se označava klasom (ne samo :has(), koje stariji telefoni ne podržavaju); klik bilo gde na kartici bira paket
  function markCards() { form.querySelectorAll('.pkg-card').forEach(function (c) { var r = c.querySelector('input[name=paket]'); c.classList.toggle('is-selected', !!(r && r.checked)); }); }
  radios.forEach(function (r) {
    r.addEventListener('change', function () { markCards(); apply(); });
    var card = r.closest('.pkg-card');
    if (card) card.addEventListener('click', function (e) { if (e.target !== r && !r.checked) { r.checked = true; r.dispatchEvent(new Event('change', {bubbles: true})); } });
  });
  naziv.addEventListener('input', apply);
  markCards();
  opis.addEventListener('input', function () { cnt.textContent = opis.value.length + ' / 600'; });
  apply();

  var LINK = /(https?:\/\/|www\.|\b[a-z0-9-]+\.(com|rs|net|org|info|me)\b)/i;
  function bad(el, msg) { err.textContent = msg; err.hidden = false; try { el.focus(); } catch (e) {} return false; }


  function acctEmail(){ return (signedUser && signedUser.email ? signedUser.email : $('f-email').value).trim().toLowerCase(); }
  var EMAIL_OK = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
  function list(v){ return v.split(/[,;\n]+/).map(function(x){ return x.trim(); }).filter(Boolean); }
  function buildPayload(p){
    var v = function(id){ return $(id).value.trim(); };
    var plus = p === 'profil-plus';
    var d = {paket:p, naziv:v('f-naziv'), grad:v('f-grad'), adresa:v('f-adresa'), telefon:v('f-telefon'),
      contact_email:acctEmail(), contact_person:v('f-osoba'), consent_version:CONSENT};
    if(!/^[0-9 +()\/-]+$/.test(d.telefon)) return {error:'Telefon sme da sadrži samo cifre, razmake i znakove + - / ( ).', el:$('f-telefon')};
    if(!NEWC.cleanText(d.naziv)) return {error:'Naziv ne sme sadržati link, e-adresu ni broj telefona.', el:$('f-naziv')};
    if(!NEWC.cleanText(d.grad)) return {error:'Grad ne sme sadržati link, e-adresu ni broj telefona.', el:$('f-grad')};
    if(!NEWC.cleanFreeText(d.adresa)) return {error:'Adresa ne sme sadržati link ni e-adresu.', el:$('f-adresa')};
    if(!NEWC.cleanText(d.contact_person)) return {error:'Ime osobe za kontakt ne sme sadržati link, e-adresu ni broj telefona.', el:$('f-osoba')};
    if(plus){
      d.hours_text = v('f-radno'); d.description = v('f-opis'); d.website = v('f-sajt'); d.socials_text = v('f-mreze');
      d.services = Array.prototype.map.call(form.querySelectorAll('input[name=usluge]:checked'), function(i){ return i.value; });
      var cs = list($('f-druge').value);
      if(cs.length > 10) return {error:'Druge usluge: najviše 10, odvojenih zarezom.', el:$('f-druge')};
      for(var i = 0; i < cs.length; i++){
        if(cs[i].length > 60) return {error:'Svaka druga usluga može imati najviše 60 znakova.', el:$('f-druge')};
        if(!NEWC.cleanText(cs[i])) return {error:'Druge usluge ne smeju sadržati link, e-adresu ni broj telefona.', el:$('f-druge')};
      }
      d.custom_services = cs;
      if(d.hours_text && (LINK.test(d.hours_text) || d.hours_text.indexOf('@') >= 0)) return {error:'Radno vreme ne sme sadržati link ni e-adresu.', el:$('f-radno')};
      if(d.description && !NEWC.cleanFreeText(d.description)) return {error:'Opis ne sme sadržati linkove, e-adrese ni brojeve telefona. Sajt upišite u polje „Sajt“.', el:$('f-opis')};
      if(d.socials_text && d.socials_text.indexOf('@') >= 0) return {error:'Društvene mreže upišite kao adresu profila (bez znaka @).', el:$('f-mreze')};
    }
    return {data:d};
  }
  function notifyNetlify(){
    try{
      fetch('/', {method:'POST', headers:{'Content-Type':'application/x-www-form-urlencoded'}, body:new URLSearchParams(new FormData(form)).toString()}).catch(function(){});
    }catch(e){}
  }
  function showResult(p, token){
    var url = NEWC.previewUrl(token);
    $('resOpen').href = url; $('resLink').value = url;
    $('resPlus').hidden = p !== 'profil-plus';
    form.hidden = true;
    var note = document.querySelector('.form-note'); if(note) note.hidden = true;
    var box = $('addResult'); box.hidden = false; box.focus();
    window.scrollTo(0, 0);
    $('resCopy').addEventListener('click', function(){
      var b = $('resCopy'), old = b.textContent;
      function ok(){ b.textContent = 'Kopirano ✓'; setTimeout(function(){ b.textContent = old; }, 2200); }
      function fallback(){ var i = $('resLink'); i.focus(); i.select(); try{ document.execCommand('copy') ? ok() : (b.textContent = 'Označeno: pritisnite Ctrl+C'); }catch(e){ b.textContent = 'Označeno: pritisnite Ctrl+C'; } }
      if(navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(ok, fallback); else fallback();
    });
  }

  // poruka o nalogu u rezultatu: tekst + opciono dugme
  function acctMsg(text, isErr, btnLabel, onBtn){
    var box = $('resAcct'); box.textContent = '';
    var p = document.createElement('p'); p.textContent = text; if(isErr) p.className = 'oa-err'; p.style.margin = '0 0 8px';
    box.appendChild(p);
    if(btnLabel){
      var b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-outline-navy'; b.textContent = btnLabel;
      b.addEventListener('click', onBtn); box.appendChild(b);
    }
    try{ box.scrollIntoView({behavior:'smooth', block:'start'}); }catch(e){}
    return box;
  }

  // poruka "Poslali smo vam link" + Pošalji link ponovo (nova provera, razmak 60 s)
  function sentMsg(email, pw){
    var box = acctMsg('Poslali smo vam link za potvrdu e-adrese na ' + email + '. Dok je ne potvrdite, nalog ne može da preuzme ordinaciju. Proverite i neželjenu poštu.', false);
    var h = document.createElement('p'); h.textContent = 'Poslali smo vam link za potvrdu e-adrese'; h.style.cssText = 'font-weight:700;margin:0 0 6px;'; box.insertBefore(h, box.firstChild);
    var holder = document.createElement('div'); holder.className = 'ts-wrap'; box.appendChild(holder);
    var capw = TS.mount(holder);
    var b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-outline-navy'; box.appendChild(b);
    var note = document.createElement('p'); note.setAttribute('role', 'status'); note.style.margin = '8px 0 0'; box.appendChild(note);
    var left = 60, t = null;
    function cool(){ left = 60; b.disabled = true; clearInterval(t); b.textContent = 'Pošalji link ponovo (60 s)';
      t = setInterval(function(){ left--; if(left <= 0){ clearInterval(t); b.disabled = false; b.textContent = 'Pošalji link ponovo'; } else b.textContent = 'Pošalji link ponovo (' + left + ' s)'; }, 1000); }
    cool();
    b.addEventListener('click', function(){
      b.disabled = true; note.className = ''; note.textContent = '';
      OwnerAuth.resendConfirm(email, 'moj-nalog.html', capw).then(function(r){
        if(!r.ok){ note.className = 'oa-err'; note.textContent = r.error; b.disabled = false; return; }
        note.textContent = 'Poslali smo novi link.'; cool();
      });
    });
  }

  // pravi nalog posle uspešnog slanja zahteva; capw = objekat sa token()/reset() (prvi put: token dobijen pre slanja)
  function createAccount(email, pw, capw){
    acctMsg('Pravimo nalog…', false);
    OwnerAuth.signUp(email, pw, 'moj-nalog.html', capw).then(function(r){
      if(r.ok){
        sentMsg(email, pw); return;
      }
      if(r.exists){
        acctMsg('Ova e-adresa već ima nalog. Kada ordinaciju dodamo, prijavite se u Moj nalog i ona će biti na vašem nalogu.', false); return;
      }
      var box = acctMsg('Zahtev je poslat, ali nalog nije napravljen: ' + r.error, true, 'Pokušaj ponovo', function(){
        var holder = document.createElement('div'); holder.className = 'ts-wrap'; box.appendChild(holder);
        createAccount(email, pw, TS.mount(holder));
      });
    });
  }

  function validEmailPw(needPw){
    if(signedUser) return true;
    if(!EMAIL_OK.test($('f-email').value.trim())) return bad($('f-email'), 'Unesite ispravnu e-adresu.');
    if(needPw && $('f-lozinka').value.length < 8) return bad($('f-lozinka'), 'Lozinka mora imati najmanje 8 znakova.');
    return true;
  }

  // zajednička provera polja (bez e-adrese i lozinke); vraća true ili poziva bad()
  function validateClinic(p, v){
    if (v('f-naziv').length < 2) return bad($('f-naziv'), 'Unesite naziv ordinacije (najmanje 2 znaka).');
    if (v('f-grad').length < 2) return bad($('f-grad'), 'Unesite grad.');
    if (v('f-adresa').length < 3) return bad($('f-adresa'), 'Unesite adresu (ulica i broj).');
    if (v('f-telefon').replace(/\D/g, '').length < 6) return bad($('f-telefon'), 'Unesite ispravan broj telefona ordinacije.');
    if (v('f-osoba').length < 2) return bad($('f-osoba'), 'Unesite ime i prezime osobe za kontakt.');
    if (p === 'profil-plus' && v('f-opis').length > 600) return bad($('f-opis'), 'Opis može imati najviše 600 znakova.');
    if (p === 'profil-plus' && v('f-sajt') && !/^https?:\/\/[^\s.]+\.[^\s]+$/i.test(v('f-sajt'))) return bad($('f-sajt'), 'Sajt unesite u obliku https://primer.rs');
    if (!$('f-ovlascen').checked) return bad($('f-ovlascen'), 'Potvrdite izjavu da ste ovlašćeni da zastupate ordinaciju.');
    if (!form.elements.saglasnost.checked) return bad(form.elements.saglasnost, 'Potrebna je saglasnost da bismo obradili zahtev.');
    return true;
  }

  // slanje u bazu (RPC); Netlify obrazac ostaje rezerva i obaveštenje adminu na mejl. after() se zove posle uspeha.
  function doSubmit(data, after){
    var btn = form.querySelector('button[type=submit]');
    btn.disabled = true; err.hidden = true;
    return NEWC.submit(data).then(function(res){
      if(res.ok){ notifyNetlify(); showResult(data.paket, res.token); if(after) after(); return; }
      btn.disabled = false;
      if(res.network || res.code === 'config'){ form.submit(); return; }   // baza nedostupna: obični Netlify obrazac (stranica "hvala")
      err.textContent = res.message; err.hidden = false;
    });
  }

  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var p = pkg(), v = function (id) { return $(id).value.trim(); };
    if (!validateClinic(p, v)) return;
    if (!validEmailPw(ACCOUNTS)) return;
    apply();
    var payload = buildPayload(p);
    if(payload.error){ bad(payload.el, payload.error); return; }
    var data = payload.data;
    // ulogovan nalog (Google ili ranija prijava): bez lozinke, zahtev ide pod njegovom e-adresom
    if(signedUser || !ACCOUNTS){
      doSubmit(data, function(){
        if(signedUser) acctMsg('Prijavljeni ste kao ' + signedUser.email + '. Kada ordinaciju dodamo, otvorite Moj nalog i ona je odmah vaša za uređivanje.', false);
      });
      return;
    }
    // e-adresa i lozinka: prvo provera da niste robot (dok je forma još vidljiva), pa zahtev, pa nalog
    var email = data.contact_email, pw = $('f-lozinka').value;
    var btn = form.querySelector('button[type=submit]');
    btn.disabled = true; err.hidden = true;
    cap.token().then(function(tok){
      var used = {token:function(){ return Promise.resolve(tok); }, reset:function(){}};
      doSubmit(data, function(){ createAccount(email, pw, used); });
    }, function(){
      btn.disabled = false; err.textContent = TS.errorText(); err.hidden = false; cap.reset();
    });
  });

  // Google: provera polja, čuvanje nacrta zahteva (preživljava odlazak na Google), pa preusmerenje
  var gBtn = $('gBtn');
  if(gBtn){
    if(!ACCOUNTS){
      gBtn.hidden = true; var sepEl = document.querySelector('#acctNew .oa-or'); if(sepEl) sepEl.hidden = true;
      $('f-lozinka').closest('.form-field').hidden = true; $('tsBox').hidden = true;
    } else {
      $('gIco').innerHTML = typeof GOOGLE_G === 'string' ? GOOGLE_G : '';
      gBtn.addEventListener('click', function(){
        var p = pkg(), v = function (id) { return $(id).value.trim(); };
        if (!validateClinic(p, v)) return;
        apply();
        var payload = buildPayload(p);
        if(payload.error){ bad(payload.el, payload.error); return; }
        delete payload.data.contact_email;
        try{ localStorage.setItem(DRAFT_KEY, JSON.stringify({data: payload.data, ts: Date.now()})); }catch(e){ bad(gBtn, 'Čuvanje podataka nije moguće u ovom pregledaču. Koristite e-adresu i lozinku.'); return; }
        gBtn.disabled = true;
        OwnerAuth.google('dodaj-ordinaciju.html').then(function(msg){ if(msg){ bad(gBtn, msg); gBtn.disabled = false; } });
      });
    }
  }

  // ponovo popuni formu iz nacrta (kad slanje posle Google prijave ne uspe)
  function restoreDraft(d){
    var set = function(id, val){ var n = $(id); if(n && val != null) n.value = val; };
    set('f-naziv', d.naziv); set('f-grad', d.grad); set('f-adresa', d.adresa); set('f-telefon', d.telefon); set('f-osoba', d.contact_person);
    if(d.paket === 'osnovni') $('pk-osn').checked = true; else $('pk-plus').checked = true;
    set('f-radno', d.hours_text); set('f-opis', d.description); set('f-sajt', d.website); set('f-mreze', d.socials_text);
    set('f-druge', (d.custom_services || []).join(', '));
    form.querySelectorAll('input[name=usluge]').forEach(function(i){ i.checked = (d.services || []).indexOf(i.value) >= 0; });
    apply();
  }

  // pri učitavanju: prijavljen nalog (povratak sa Google naloga) i eventualni sačuvani nacrt
  if(ACCOUNTS){
    getOwnerUser().then(function(u){
      if(!u || !u.email_confirmed_at) return;
      signedUser = u;
      $('acctNew').hidden = true;
      var sg = $('acctSigned'); sg.hidden = false; sg.textContent = 'Prijavljeni ste kao ' + u.email + '. ';
      var out = document.createElement('button'); out.type = 'button'; out.className = 'oa-link'; out.textContent = 'Odjavi se';
      out.addEventListener('click', function(){ ownerSignOut().then(function(){ location.reload(); }); });
      sg.appendChild(out);
      var draft = null;
      try{ draft = JSON.parse(localStorage.getItem(DRAFT_KEY) || 'null'); }catch(e){}
      try{ localStorage.removeItem(DRAFT_KEY); }catch(e){}
      if(draft && draft.data && Date.now() - (draft.ts || 0) < 24 * 3600 * 1000){
        var d = draft.data; d.contact_email = u.email.toLowerCase(); d.consent_version = CONSENT;
        restoreDraft(d);
        doSubmit(d, function(){ acctMsg('Prijavljeni ste kao ' + u.email + '. Kada ordinaciju dodamo, otvorite Moj nalog i ona je odmah vaša za uređivanje.', false); });
      }
    });
  }
})();
