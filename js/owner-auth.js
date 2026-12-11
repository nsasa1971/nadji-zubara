/* Prijava vlasnika ordinacije kodom iz e-pošte (Supabase Auth); link iz poruke ostaje kao rezerva. */

const OWNER_CONSENT_VERSION = 'nacrt-2026-11-20'; // verzija nacrta uslova/privatnosti koju korisnik prihvata
const MAGIC_LINK_COOLDOWN_S = 60;

function isValidEmailFormat(s){
  return typeof s === 'string' && s.length <= 254 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(s);
}

async function getOwnerUser(){
  if(!sb) return null;
  const { data } = await sb.auth.getSession();
  return data && data.session ? data.session.user : null;
}

async function ownerSignOut(){
  if(sb) await sb.auth.signOut();
}

/* ---------------------------------------------------------------- prijava kodom
   Tok: e-adresa -> kod iz e-pošte (6 cifara) -> potvrda (verifyOtp) bez napuštanja stranice. Link iz iste poruke i dalje
   radi kao rezerva (otvara se u istom ili drugom pregledaču). Sesija se pamti (persistSession), pa se kod ne traži ponovo.
   Napomena: kod se vidi u poruci samo ako šablon "Magic Link" u Supabase-u sadrži {{ .Token }}. */
const OTP_MAX_WRONG = 5;

function mountCaptcha(parent){
  return (typeof TS !== 'undefined') ? TS.mount(parent) : {enabled:false, token: () => Promise.resolve(undefined), reset(){}};
}
function otpSendErrorText(error){
  if(error && (error.captcha || /captcha/i.test(error.message || ''))) return 'Provera da niste robot nije uspela. Osvežite stranicu i pokušajte ponovo.';
  return (error && (error.status === 429 || /rate|limit|too many/i.test(error.message || '')))
    ? 'Previše pokušaja. Sačekajte malo pa pokušajte ponovo.'
    : 'Slanje nije uspelo. Pokušajte ponovo za nekoliko minuta.';
}
function otpVerifyErrorText(error, wrongCount){
  if(error && (error.status === 429 || /rate|limit|too many/i.test(error.message || ''))) return 'Previše pokušaja. Zatražite novi kod i pokušajte ponovo.';
  if(wrongCount >= OTP_MAX_WRONG) return 'Previše pogrešnih pokušaja. Zatražite novi kod.';
  if(error && /expired/i.test(error.message || '') && !/invalid/i.test(error.message || '')) return 'Kod je istekao. Zatražite novi kod.';
  return 'Kod nije ispravan ili je istekao. Proverite kod u poruci ili zatražite novi.';
}

// Crta prijavu u kontejner. opts: {redirectPath (gde vodi link iz poruke), intro, requireConsent, consentNode,
// onVerified(user), sendLabel}. Bez onVerified, stranice prate promenu prijave preko onAuthStateChange.
function ownerLoginFlow(container, opts){
  opts = opts || {};
  container.textContent = '';
  const redirectPath = opts.redirectPath || location.pathname + location.search;
  const emailIn = el('input', {type:'email', id:'ownerEmail', placeholder:'vasa@adresa.com', autocomplete:'email', maxlength:'254', required:''});
  const consent = opts.requireConsent ? el('input', {type:'checkbox', id:'ownerConsent'}) : null;
  const sendBtn = el('button', {type:'submit', class:'btn btn-primary'}, opts.sendLabel || 'Pošalji kod');
  const msg = el('p', {class:'hint', id:'ownerLoginMsg', role:'status', style:'margin:12px 0 0;font-size:14px;'});
  const rows = [
    el('div', {class:'form-field'}, [el('label', {for:'ownerEmail'}, 'E-adresa'), emailIn])
  ];
  if(consent){
    rows.push(el('label', {style:'display:flex;gap:10px;align-items:flex-start;margin:14px 0 4px;font-size:14px;'}, [
      consent,
      el('span', {}, ['Slažem se sa ', el('a', {href:'uslovi.html', target:'_blank', rel:'noopener'}, 'uslovima korišćenja'), ' i ',
        el('a', {href:'privatnost.html', target:'_blank', rel:'noopener'}, 'obaveštenjem o privatnosti'), ' (nacrt).'])
    ]));
  }
  const capBox = el('div', {class:'ts-wrap'});
  const cap = mountCaptcha(capBox);
  rows.push(capBox, el('div', {style:'margin-top:14px;'}, [sendBtn]), msg);
  const form = el('form', {novalidate:''}, rows);
  if(opts.intro) container.appendChild(el('p', {style:'margin:0 0 14px;color:var(--muted);'}, opts.intro));
  container.appendChild(form);

  let timer = null;
  const bad = t => { msg.style.color = 'var(--closed)'; msg.textContent = t; };

  async function sendCode(email, capw){
    let captchaToken;
    try{ captchaToken = await capw.token(); }catch(e){ return {captcha:true, message:'captcha'}; }
    const options = { emailRedirectTo: new URL(redirectPath, location.href).href, shouldCreateUser:true };
    if(captchaToken) options.captchaToken = captchaToken;
    const { error } = await sb.auth.signInWithOtp({ email, options });
    capw.reset();
    return error;
  }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const email = emailIn.value.trim();
    msg.style.color = '';
    if(!isValidEmailFormat(email)){ bad('Unesite ispravnu e-adresu.'); return; }
    if(consent && !consent.checked){ bad('Morate prihvatiti uslove i obaveštenje o privatnosti.'); return; }
    if(!sb){ bad('Prijava trenutno nije dostupna.'); return; }
    sendBtn.disabled = true;
    const error = await sendCode(email, cap);
    if(error){ bad(otpSendErrorText(error)); sendBtn.disabled = false; return; }
    showCodeStep(email);
  });

  function showCodeStep(email){
    container.textContent = '';
    let wrong = 0, left = 60;
    const codeIn = el('input', {type:'text', id:'ownerCode', inputmode:'numeric', autocomplete:'one-time-code', pattern:'[0-9]*', maxlength:'8',
      placeholder:'••••••', 'aria-label':'Kod iz e-pošte', style:'letter-spacing:.4em;font-size:22px;text-align:center;font-weight:700;'});
    const okBtn = el('button', {type:'submit', class:'btn btn-primary'}, 'Potvrdi kod');
    const resend = el('button', {type:'button', class:'btn btn-outline-navy'}, 'Pošalji novi kod (60 s)');
    const change = el('button', {type:'button', class:'link-reset', style:'background:none;border:0;padding:6px 0;color:var(--primary-dark);text-decoration:underline;cursor:pointer;font:inherit;font-size:14px;'}, 'Promeni e-adresu');
    const m2 = el('p', {class:'hint', role:'status', style:'margin:12px 0 0;font-size:14px;'});
    const capBox2 = el('div', {class:'ts-wrap'});
    const cap2 = mountCaptcha(capBox2);
    const f2 = el('form', {novalidate:''}, [
      el('p', {style:'margin:0 0 12px;'}, ['Poslali smo kod na ', el('strong', {}, email), '. Unesite ga ovde (važi kratko). Ako vam je lakše, možete umesto toga da otvorite link iz iste poruke.']),
      el('div', {class:'form-field'}, [el('label', {for:'ownerCode'}, 'Kod iz e-pošte (6 cifara)'), codeIn]),
      capBox2,
      el('div', {style:'display:flex;gap:10px;flex-wrap:wrap;margin-top:14px;'}, [okBtn, resend]),
      m2, el('div', {style:'margin-top:6px;'}, [change])
    ]);
    container.appendChild(f2);
    // samo cifre (i nalepljen kod sa razmacima); dužina koda se podešava u Supabase panelu: prihvata se 6 do 8 cifara, očekuje se 6
    codeIn.addEventListener('input', () => { const v = codeIn.value.replace(/\D/g, '').slice(0, 8); if(v !== codeIn.value) codeIn.value = v; });
    codeIn.focus();
    const badM = t => { m2.style.color = 'var(--closed)'; m2.textContent = t; };

    function tick(){
      resend.disabled = true; left = 60; resend.textContent = 'Pošalji novi kod (' + left + ' s)';
      clearInterval(timer);
      timer = setInterval(() => {
        left--;
        if(left <= 0){ clearInterval(timer); resend.disabled = false; resend.textContent = 'Pošalji novi kod'; }
        else resend.textContent = 'Pošalji novi kod (' + left + ' s)';
      }, 1000);
    }
    tick();

    resend.addEventListener('click', async () => {
      m2.style.color = ''; m2.textContent = '';
      resend.disabled = true;
      const error = await sendCode(email, cap2);
      if(error){ badM(otpSendErrorText(error)); resend.disabled = false; return; }
      wrong = 0; okBtn.disabled = false; codeIn.value = ''; codeIn.focus();
      m2.style.color = 'var(--open)'; m2.textContent = 'Poslali smo novi kod.';
      tick();
    });
    change.addEventListener('click', () => { clearInterval(timer); ownerLoginFlow(container, opts); });

    f2.addEventListener('submit', async e => {
      e.preventDefault();
      m2.style.color = '';
      const code = codeIn.value.replace(/\s+/g, '');
      if(!/^[0-9]{6,8}$/.test(code)){ badM('Unesite kod iz poruke (samo cifre, obično 6).'); return; }
      if(wrong >= OTP_MAX_WRONG){ badM(otpVerifyErrorText(null, wrong)); return; }
      okBtn.disabled = true;
      const { data, error } = await sb.auth.verifyOtp({email, token: code, type:'email'});
      if(error || !(data && data.session)){
        wrong++;
        badM(otpVerifyErrorText(error, wrong));
        okBtn.disabled = wrong >= OTP_MAX_WRONG;
        codeIn.select();
        return;
      }
      clearInterval(timer);
      m2.style.color = 'var(--open)'; m2.textContent = 'Prijavljeni ste.';
      if(typeof opts.onVerified === 'function') opts.onVerified(data.session.user);
    });
  }
}

// Stari pozivi (moj-nalog, izmena profila): prijava e-adresom i lozinkom ili Google nalogom; (kod iz e-pošte ostaje samo za admin).
// Registracija nije ovde: nov nalog se pravi uz konkretnu ordinaciju (Ovo je moja ordinacija / Nova ordinacija).
function renderLoginForm(container, redirectPath, intro){
  if(typeof ownerAccountFlow === 'function') ownerAccountFlow(container, {mode:'login', allowRegister:false, redirectPath, intro});
  else container.textContent = 'Prijava trenutno nije dostupna.';
}

/* ================================================================ lozinka i Google nalog
   Prijava: e-adresa + lozinka (min. 8 znakova) ili Google nalog; kod iz e-pošte (ownerLoginFlow) koristi samo admin.
   Registracija e-adresom šalje link za potvrdu; Supabase ne daje sesiju dok e-adresa nije potvrđena, a baza dodatno
   odbija preuzimanje ordinacije za nalog bez email_confirmed_at. Google nalog je već potvrđen. Tajnih ključeva nema u klijentu;
   Turnstile token se prosleđuje Supabase Auth-u (captchaToken). */
const OWNER_MIN_PASSWORD = 8;
const OWNER_ATTEST_TEXT = 'Potvrđujem da sam ovlašćen da zastupam ovu ordinaciju i da su podaci tačni.';
// sitna napomena uz izjavu o ovlašćenju
function ownerPlusNote(){ return el('p', {class:'oa-note'}, ['Profil+ je besplatan 6 meseci od preuzimanja. ', el('a', {href:'cenovnik.html', target:'_blank', rel:'noopener'}, 'Detalji u cenovniku'), '.']); }
const OWNER_ATTEST_SUFFIX = '-ovl';   // consent_version prijave nove ordinacije koja je poslata sa izjavom o ovlašćenju
const OWNER_INTENT_KEY = 'nz_owner_intent';

// Namera (šta korisnik radi) preživljava preusmerenje na Google ili klik na link iz e-pošte. Ističe posle 24 h.
function ownerIntentSave(obj){ try{ localStorage.setItem(OWNER_INTENT_KEY, JSON.stringify(Object.assign({ts: Date.now()}, obj))); }catch(e){} }
function ownerIntentLoad(){
  try{
    const o = JSON.parse(localStorage.getItem(OWNER_INTENT_KEY) || 'null');
    if(o && typeof o === 'object' && Date.now() - (o.ts || 0) < 24 * 3600 * 1000) return o;
  }catch(e){}
  return null;
}
function ownerIntentClear(){ try{ localStorage.removeItem(OWNER_INTENT_KEY); }catch(e){} }

function scrollToEl(n, block){ try{ if(n && n.scrollIntoView) n.scrollIntoView({behavior:'smooth', block: block || 'start'}); }catch(e){ try{ n.scrollIntoView(); }catch(e2){} } }

const OwnerAuth = (function(){
  const abs = path => new URL(path, location.href).href;

  function errText(error, ctx){
    const m = ((error && error.message) || '') + ' ' + ((error && (error.code || error.error_code)) || '');
    if(error && (error.captcha || /captcha/i.test(m))) return 'Provera da niste robot nije uspela. Osvežite stranicu i pokušajte ponovo.';
    if(error && (error.status === 429 || /rate.?limit|too many|over_.*_rate/i.test(m))) return 'Previše pokušaja. Sačekajte malo pa pokušajte ponovo.';
    if(/email.?not.?confirmed|not confirmed/i.test(m)) return 'E-adresa još nije potvrđena. Otvorite link iz poruke koju smo vam poslali (proverite i neželjenu poštu).';
    if(/invalid.?login|invalid_credentials|invalid.?credentials/i.test(m)) return 'Pogrešna e-adresa ili lozinka.';
    if(/at least|should be at least|password.*short/i.test(m)) return 'Lozinka mora imati najmanje ' + OWNER_MIN_PASSWORD + ' znakova.';
    if(/weak.?password|pwned|leaked|easy to guess/i.test(m)) return 'Ova lozinka je previše slaba ili je poznata iz curenja podataka. Izaberite drugu.';
    if(/already.?registered|user_already_exists|already been registered/i.test(m)) return 'Ova e-adresa je već registrovana. Prijavite se ili zatražite novu lozinku.';
    if(/signup.?disabled|signups not allowed/i.test(m)) return 'Registracija trenutno nije dostupna.';
    if(/same.?password|different from the old/i.test(m)) return 'Nova lozinka mora da se razlikuje od stare.';
    return ctx === 'signup' ? 'Registracija nije uspela. Pokušajte ponovo za nekoliko minuta.' : 'Nešto nije u redu. Pokušajte ponovo za nekoliko minuta.';
  }
  const unconfirmed = e => /email.?not.?confirmed|not confirmed/i.test(((e && e.message) || '') + ' ' + ((e && e.code) || ''));

  async function token(cap){
    if(!cap) return {};
    try{ const t = await cap.token(); return t ? {captchaToken: t} : {}; }catch(e){ return {fail:true}; }
  }

  // -> {ok, needsConfirm, exists, error}
  async function signUp(email, password, redirectPath, cap){
    const t = await token(cap);
    if(t.fail) return {ok:false, error: TS.errorText()};
    const options = {emailRedirectTo: abs(redirectPath)};
    if(t.captchaToken) options.captchaToken = t.captchaToken;
    const { data, error } = await sb.auth.signUp({email, password, options});
    if(cap) cap.reset();
    if(error) return {ok:false, error: errText(error, 'signup')};
    // Supabase za već registrovanu e-adresu ne javlja grešku, nego vraća korisnika bez identiteta (zaštita od nagađanja naloga)
    if(data && data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0){
      return {ok:false, exists:true, error:'Ova e-adresa je već registrovana. Prijavite se, zatražite novu lozinku ili (ako ste se ranije prijavljivali preko Google naloga) nastavite sa Google nalogom.'};
    }
    return {ok:true, needsConfirm: !(data && data.session)};
  }

  // -> {ok, user, error, unconfirmed}
  async function signIn(email, password, cap){
    const t = await token(cap);
    if(t.fail) return {ok:false, error: TS.errorText()};
    const creds = {email, password};
    if(t.captchaToken) creds.options = {captchaToken: t.captchaToken};
    const { data, error } = await sb.auth.signInWithPassword(creds);
    if(cap) cap.reset();
    if(error) return {ok:false, error: errText(error, 'signin'), unconfirmed: unconfirmed(error)};
    return {ok:true, user: data.user};
  }

  async function resendConfirm(email, redirectPath, cap){
    const t = await token(cap);
    if(t.fail) return {ok:false, error: TS.errorText()};
    const options = {emailRedirectTo: abs(redirectPath)};
    if(t.captchaToken) options.captchaToken = t.captchaToken;
    const { error } = await sb.auth.resend({type:'signup', email, options});
    if(cap) cap.reset();
    return error ? {ok:false, error: errText(error)} : {ok:true};
  }

  async function resetPassword(email, cap){
    const t = await token(cap);
    if(t.fail) return {ok:false, error: TS.errorText()};
    const opts = {redirectTo: abs('moj-nalog.html')};
    if(t.captchaToken) opts.captchaToken = t.captchaToken;
    const { error } = await sb.auth.resetPasswordForEmail(email, opts);
    if(cap) cap.reset();
    return error ? {ok:false, error: errText(error)} : {ok:true};
  }

  // Google: preusmerava stranicu; vraća tekst greške samo ako nije uspelo da krene
  async function google(redirectPath){
    const { error } = await sb.auth.signInWithOAuth({provider:'google', options:{redirectTo: abs(redirectPath), queryParams:{prompt:'select_account'}}});
    return error ? 'Prijava preko Google naloga trenutno nije dostupna.' : null;
  }

  async function setPassword(password){
    const { error } = await sb.auth.updateUser({password});
    return error ? {ok:false, error: errText(error)} : {ok:true};
  }

  return {signUp, signIn, resendConfirm, resetPassword, google, setPassword, errText};
})();

const GOOGLE_G = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true"><path fill="#4285F4" d="M23 12.3c0-.8-.1-1.5-.2-2.2H12v4.2h6.2a5.3 5.3 0 0 1-2.3 3.5v2.9h3.7c2.2-2 3.4-5 3.4-8.4Z"/><path fill="#34A853" d="M12 24c3.1 0 5.7-1 7.6-2.8l-3.7-2.9c-1 .7-2.3 1.1-3.9 1.1-3 0-5.5-2-6.4-4.7H1.8v3C3.7 21.5 7.5 24 12 24Z"/><path fill="#FBBC05" d="M5.6 14.7a7.2 7.2 0 0 1 0-4.6v-3H1.8a12 12 0 0 0 0 10.6l3.8-3Z"/><path fill="#EA4335" d="M12 4.8c1.7 0 3.2.6 4.4 1.7l3.3-3.3A12 12 0 0 0 1.8 7.1l3.8 3C6.5 6.8 9 4.8 12 4.8Z"/></svg>';

/* Obrazac naloga. opts: {mode:'login'|'register', allowRegister, redirectPath, intro,
     requireAttest (izjava + uslovi: potrebni za registraciju, Google i prijavu kad se preuzima ordinacija),
     saveIntent() (poziva se pre odlaska na Google ili slanja linka), onSignedIn(user)} */
function ownerAccountFlow(container, opts){
  opts = opts || {};
  container.textContent = '';
  const redirectPath = opts.redirectPath || location.pathname + location.search;
  let mode = opts.mode === 'register' && opts.allowRegister ? 'register' : 'login';

  const root = el('div', {class:'oa'});
  container.appendChild(root);
  if(opts.intro) root.appendChild(el('p', {class:'oa-intro'}, opts.intro));

  // izjava i uslovi (zajednički za sve načine)
  let attest = null, terms = null;
  if(opts.requireAttest){
    attest = el('input', {type:'checkbox', id:'oaAttest'});
    terms = el('input', {type:'checkbox', id:'oaTerms'});
    root.appendChild(el('div', {class:'oa-checks'}, [
      el('label', {class:'oa-check'}, [attest, el('span', {}, OWNER_ATTEST_TEXT)]),
      el('label', {class:'oa-check'}, [terms, el('span', {}, ['Slažem se sa ', el('a', {href:'uslovi.html', target:'_blank', rel:'noopener'}, 'uslovima korišćenja'), ' i ',
        el('a', {href:'privatnost.html', target:'_blank', rel:'noopener'}, 'obaveštenjem o privatnosti'), ' (nacrt).'])])
    ]));
    root.appendChild(ownerPlusNote());
  }

  const tabs = el('div', {class:'oa-tabs', role:'tablist'});
  const tabReg = el('button', {type:'button', role:'tab', class:'oa-tab'}, 'Nov nalog');
  const tabLog = el('button', {type:'button', role:'tab', class:'oa-tab'}, 'Imam nalog');
  if(opts.allowRegister){ tabs.appendChild(tabReg); tabs.appendChild(tabLog); root.appendChild(tabs); }

  const msg = el('p', {class:'oa-msg', role:'status'});
  const bad = t => { msg.className = 'oa-msg oa-err'; msg.textContent = t; };
  const good = t => { msg.className = 'oa-msg oa-ok'; msg.textContent = t; };
  const clear = () => { msg.className = 'oa-msg'; msg.textContent = ''; };

  const gBtn = el('button', {type:'button', class:'oa-google'}, [el('span', {class:'oa-g', 'aria-hidden':'true'}), el('span', {}, 'Nastavi sa Google nalogom')]);
  gBtn.firstChild.innerHTML = GOOGLE_G;
  const emailIn = el('input', {type:'email', id:'oaEmail', autocomplete:'email', maxlength:'254', placeholder:'vasa@adresa.com', required:''});
  const passIn = el('input', {type:'password', id:'oaPass', maxlength:'72', required:''});
  const passHint = el('span', {class:'hint'});
  const submitBtn = el('button', {type:'submit', class:'btn btn-primary btn-block'});
  const forgot = el('button', {type:'button', class:'oa-link'}, 'Zaboravljena lozinka?');
  const capBox = el('div', {class:'ts-wrap'});
  const cap = mountCaptcha(capBox);

  const form = el('form', {class:'oa-form', novalidate:''}, [
    el('div', {class:'form-field'}, [el('label', {for:'oaEmail'}, 'E-adresa'), emailIn]),
    el('div', {class:'form-field'}, [el('label', {for:'oaPass'}, 'Lozinka'), passIn, passHint]),
    capBox, submitBtn
  ]);
  root.appendChild(gBtn);
  root.appendChild(el('div', {class:'oa-or'}, el('span', {}, 'ili')));
  root.appendChild(form);
  root.appendChild(msg);
  root.appendChild(el('div', {class:'oa-links'}, [forgot]));

  function applyMode(){
    const reg = mode === 'register';
    tabReg.setAttribute('aria-selected', reg ? 'true' : 'false'); tabLog.setAttribute('aria-selected', reg ? 'false' : 'true');
    tabReg.classList.toggle('active', reg); tabLog.classList.toggle('active', !reg);
    passIn.setAttribute('autocomplete', reg ? 'new-password' : 'current-password');
    passHint.textContent = reg ? 'Najmanje ' + OWNER_MIN_PASSWORD + ' znakova.' : '';
    submitBtn.textContent = reg ? 'Napravi nalog' : 'Prijavi se';
    forgot.hidden = reg;
    clear();
  }
  tabReg.addEventListener('click', () => { mode = 'register'; applyMode(); });
  tabLog.addEventListener('click', () => { mode = 'login'; applyMode(); });
  applyMode();

  function checksOk(){
    if(!opts.requireAttest) return true;
    if(!attest.checked){ bad('Potvrdite izjavu da ste ovlašćeni da zastupate ordinaciju.'); return false; }
    if(!terms.checked){ bad('Morate prihvatiti uslove i obaveštenje o privatnosti.'); return false; }
    return true;
  }
  const noSb = () => { if(!sb){ bad('Prijava trenutno nije dostupna.'); return true; } return false; };
  function save(){ if(typeof opts.saveIntent === 'function') opts.saveIntent(); }

  gBtn.addEventListener('click', async () => {
    clear();
    if(noSb() || !checksOk()) return;
    if(typeof opts.beforeAuth === 'function' && opts.beforeAuth() === false) return;
    save();
    gBtn.disabled = true;
    const err = await OwnerAuth.google(redirectPath);
    if(err){ bad(err); gBtn.disabled = false; }
  });

  // Zaboravljena lozinka: ista poruka bez obzira da li nalog postoji; dugme 60 s zaključano uz odbrojavanje; ekran skroluje na poruku
  const FORGOT_LABEL = 'Zaboravljena lozinka?';
  let forgotTimer = null;
  function showMsg(fn, t){ fn(t); scrollToEl(msg, 'center'); }
  function forgotCooldown(){
    let left = 60; forgot.disabled = true; clearInterval(forgotTimer);
    forgot.textContent = FORGOT_LABEL + ' (' + left + ' s)';
    forgotTimer = setInterval(() => {
      left--;
      if(left <= 0){ clearInterval(forgotTimer); forgot.disabled = false; forgot.textContent = FORGOT_LABEL; }
      else forgot.textContent = FORGOT_LABEL + ' (' + left + ' s)';
    }, 1000);
  }
  forgot.addEventListener('click', async () => {
    if(forgot.disabled) return;
    clear();
    const email = emailIn.value.trim();
    if(!isValidEmailFormat(email)){ showMsg(bad, 'Upišite e-adresu, pa kliknite „Zaboravljena lozinka“.'); emailIn.focus({preventScroll:true}); return; }
    if(noSb()) { scrollToEl(msg, 'center'); return; }
    forgot.disabled = true;
    msg.className = 'oa-msg'; msg.textContent = 'Šaljemo…'; scrollToEl(msg, 'center');
    const r = await OwnerAuth.resetPassword(email, cap);
    if(!r.ok){ forgot.disabled = false; showMsg(bad, r.error); return; }
    showMsg(good, 'Ako nalog sa tom e-adresom postoji, poslali smo link za postavljanje nove lozinke. Proverite i neželjenu poštu.');
    forgotCooldown();
  });

  function confirmSent(email){
    root.textContent = '';
    let left = 0, timer = null;
    const resend = el('button', {type:'button', class:'btn btn-outline-navy'}, 'Pošalji link ponovo');
    const m2 = el('p', {class:'oa-msg', role:'status'});
    const capBox2 = el('div', {class:'ts-wrap'});
    const cap2 = mountCaptcha(capBox2);
    const change = el('button', {type:'button', class:'oa-link'}, 'Promeni e-adresu');
    root.appendChild(el('div', {class:'oa-sent', role:'status'}, [
      el('h3', {}, 'Poslali smo vam link za potvrdu e-adrese'),
      el('p', {}, ['Otvorite poruku koju smo poslali na ', el('strong', {}, email), ' i kliknite na link. Proverite i neželjenu poštu. Dok e-adresu ne potvrdite, nalog ne može da preuzme ordinaciju.'])
    ]));
    root.appendChild(capBox2);
    root.appendChild(el('div', {class:'oa-links'}, [resend, change]));
    root.appendChild(m2);
    function cool(){ left = 60; resend.disabled = true; clearInterval(timer);
      timer = setInterval(() => { left--; if(left <= 0){ clearInterval(timer); resend.disabled = false; resend.textContent = 'Pošalji link ponovo'; } else resend.textContent = 'Pošalji link ponovo (' + left + ' s)'; }, 1000);
      resend.textContent = 'Pošalji link ponovo (60 s)'; }
    cool();
    scrollToEl(root.firstChild);
    resend.addEventListener('click', async () => {
      resend.disabled = true; m2.className = 'oa-msg'; m2.textContent = '';
      const r = await OwnerAuth.resendConfirm(email, redirectPath, cap2);
      if(!r.ok){ m2.className = 'oa-msg oa-err'; m2.textContent = r.error; resend.disabled = false; return; }
      m2.className = 'oa-msg oa-ok'; m2.textContent = 'Poslali smo novi link.'; cool();
    });
    change.addEventListener('click', () => { clearInterval(timer); ownerAccountFlow(container, opts); });
  }

  form.addEventListener('submit', async e => {
    e.preventDefault();
    clear();
    const email = emailIn.value.trim(), pw = passIn.value;
    if(!isValidEmailFormat(email)){ bad('Unesite ispravnu e-adresu.'); emailIn.focus(); return; }
    if(mode === 'register' && pw.length < OWNER_MIN_PASSWORD){ bad('Lozinka mora imati najmanje ' + OWNER_MIN_PASSWORD + ' znakova.'); passIn.focus(); return; }
    if(mode === 'login' && !pw){ bad('Unesite lozinku.'); passIn.focus(); return; }
    if(noSb() || !checksOk()) return;
    if(typeof opts.beforeAuth === 'function' && opts.beforeAuth() === false) return;
    submitBtn.disabled = true;
    if(mode === 'register'){
      save();
      const r = await OwnerAuth.signUp(email, pw, redirectPath, cap);
      submitBtn.disabled = false;
      if(!r.ok){ bad(r.error); if(r.exists){ mode = 'login'; applyMode(); bad(r.error); } return; }
      if(r.needsConfirm) confirmSent(email);
      else { const u = await getOwnerUser(); if(typeof opts.onSignedIn === 'function' && u) opts.onSignedIn(u); }
      return;
    }
    save();
    const r = await OwnerAuth.signIn(email, pw, cap);
    submitBtn.disabled = false;
    if(!r.ok){
      bad(r.error);
      if(r.unconfirmed){
        const rs = el('button', {type:'button', class:'oa-link'}, 'Pošalji link za potvrdu ponovo');
        rs.addEventListener('click', async () => { rs.disabled = true; const x = await OwnerAuth.resendConfirm(email, redirectPath, cap); x.ok ? good('Poslali smo novi link za potvrdu.') : bad(x.error); });
        msg.appendChild(document.createTextNode(' ')); msg.appendChild(rs);
      }
      return;
    }
    if(typeof opts.onSignedIn === 'function') opts.onSignedIn(r.user);
  });
}

// Postavljanje nove lozinke posle linka „Zaboravljena lozinka“ (sesija iz linka je već aktivna). onDone() posle uspeha.
function ownerSetPasswordForm(container, onDone){
  container.textContent = '';
  const p1 = el('input', {type:'password', id:'npPass', autocomplete:'new-password', maxlength:'72', required:''});
  const p2 = el('input', {type:'password', id:'npPass2', autocomplete:'new-password', maxlength:'72', required:''});
  const msg = el('p', {class:'oa-msg', role:'status'});
  const btn = el('button', {type:'submit', class:'btn btn-primary btn-block'}, 'Sačuvaj novu lozinku');
  const form = el('form', {class:'oa-form', novalidate:''}, [
    el('p', {style:'margin:0 0 12px;'}, 'Izaberite novu lozinku za svoj nalog.'),
    el('div', {class:'form-field'}, [el('label', {for:'npPass'}, 'Nova lozinka'), p1, el('span', {class:'hint'}, 'Najmanje ' + OWNER_MIN_PASSWORD + ' znakova.')]),
    el('div', {class:'form-field'}, [el('label', {for:'npPass2'}, 'Ponovite lozinku'), p2]),
    btn, msg
  ]);
  container.appendChild(form);
  form.addEventListener('submit', async e => {
    e.preventDefault();
    msg.className = 'oa-msg oa-err';
    if(p1.value.length < OWNER_MIN_PASSWORD){ msg.textContent = 'Lozinka mora imati najmanje ' + OWNER_MIN_PASSWORD + ' znakova.'; return; }
    if(p1.value !== p2.value){ msg.textContent = 'Lozinke se ne poklapaju.'; return; }
    btn.disabled = true;
    const r = await OwnerAuth.setPassword(p1.value);
    if(!r.ok){ msg.textContent = r.error; btn.disabled = false; return; }
    msg.className = 'oa-msg oa-ok'; msg.textContent = 'Lozinka je promenjena.';
    if(typeof onDone === 'function') onDone();
  });
}
