/* Stranica "Za ordinacije": prijavljen korisnik odmah ide na "Moja ordinacija" (jedna ordinacija → izmena profila,
   više → Moj nalog). Neprijavljen vidi dva velika dugmeta. Supabase se ne učitava ako nema sačuvane sesije. */
document.addEventListener('DOMContentLoaded', async () => {
  const A = window.NZAcct;
  if(!A || !A.isLoggedIn()) return;
  const msg = document.getElementById('zoMsg');
  if(msg){ msg.hidden = false; msg.textContent = 'Provera prijave…'; }
  const r = await A.resolveClinics();
  if(r.state === 'ok'){
    if(r.ids.length === 1){ location.replace('/izmena-profila.html?id=' + encodeURIComponent(r.ids[0])); return; }
    if(r.ids.length > 1){ location.replace('/moj-nalog.html'); return; }
  }
  if(msg){
    if(r.state === 'ok') msg.textContent = 'Prijavljeni ste, ali nijedna ordinacija još nije na vašem nalogu. Izaberite jednu od opcija iznad.';
    else if(r.state === 'nosession') msg.hidden = true;
    else msg.textContent = 'Podaci trenutno nisu dostupni. Pokušajte ponovo kasnije.';
  }
});
