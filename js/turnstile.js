/* Cloudflare Turnstile (besplatan CAPTCHA) za prijavu i registraciju.
   Koristi se SAMO javni site key (TURNSTILE_SITE_KEY u js/supabase-config.js). Token ne proveravamo mi: šalje se Supabase Auth-u
   (opcija captchaToken), a on ga proverava tajnim ključem koji stoji samo u Supabase panelu. Bez site key-a widget se ne prikazuje. appearance 'interaction-only': widget je nevidljiv dok Cloudflare ne zatraži radnju korisnika.
   Zavisi od: safe.js (el). */
const TS = (function(){
  const SRC = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';
  let loading = null;

  function enabled(){ return typeof TURNSTILE_SITE_KEY === 'string' && TURNSTILE_SITE_KEY.length > 0; }

  function load(){
    if(window.turnstile) return Promise.resolve();
    if(loading) return loading;
    loading = new Promise((res, rej) => {
      const s = document.createElement('script');
      s.src = SRC; s.async = true; s.defer = true;
      s.onload = () => res();
      s.onerror = () => { loading = null; rej(new Error('turnstile_load')); };
      document.head.appendChild(s);
    });
    return loading;
  }

  // mount(container) -> {enabled, token(): Promise<string|undefined>, reset()}
  // token(): bez site key-a vraća undefined; inače čeka da korisnik prođe proveru (najviše 25 s) ili odbija sa Error('captcha_timeout').
  function mount(container){
    if(!enabled()) return {enabled:false, token: () => Promise.resolve(undefined), reset(){}};
    const box = el('div', {class:'ts-box'});
    container.appendChild(box);
    let tok = null, id = null, failed = false;
    const waiters = [];
    function flush(err){ waiters.splice(0).forEach(w => err ? w.rej(err) : w.res(tok)); }
    load().then(() => {
      id = window.turnstile.render(box, {
        sitekey: TURNSTILE_SITE_KEY, size:'flexible', theme:'light', appearance:'interaction-only', 'refresh-expired':'auto',
        callback: t => { tok = t; failed = false; flush(); },
        'expired-callback': () => { tok = null; },
        'error-callback': () => { tok = null; failed = true; flush(new Error('captcha_error')); }
      });
    }).catch(() => { failed = true; flush(new Error('captcha_error')); });
    return {
      enabled:true,
      token(){
        if(tok) return Promise.resolve(tok);
        if(failed) return Promise.reject(new Error('captcha_error'));
        return new Promise((res, rej) => {
          const w = {res, rej}; waiters.push(w);
          setTimeout(() => { const i = waiters.indexOf(w); if(i >= 0){ waiters.splice(i, 1); rej(new Error('captcha_timeout')); } }, 25000);
        });
      },
      reset(){ tok = null; failed = false; if(id !== null && window.turnstile) try{ window.turnstile.reset(id); }catch(e){} }
    };
  }

  function errorText(e){
    return 'Provera da niste robot nije uspela. Osvežite stranicu i pokušajte ponovo.';
  }
  return {enabled, mount, errorText};
})();
