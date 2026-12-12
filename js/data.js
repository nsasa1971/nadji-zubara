/* =========================================================
   Nađi Zubara — demo podaci o ordinacijama
   (Zameniti stvarnim podacima kada budu dostupni.)
   ========================================================= */

// Katalog usluga (SERVICES, serviceName, serviceIcon, clinicHasService...) je u js/services.js,
// koji se učitava pre ovog fajla.

// Adresa stranice ordinacije: statična stranica (/grad/slug/) ako postoji (js/static-paths.js, generiše build_pages.py),
// inače dinamička ordinacija.html?id=... (ista adresa se i inače preusmerava 301 na statičnu, pa je ovo samo prečica).
function clinicHref(id){
  const v = (typeof STATIC_PATHS !== 'undefined' && STATIC_PATHS) ? STATIC_PATHS[id] : null;
  if(!v) return 'ordinacija.html?id=' + encodeURIComponent(id);
  if(v.indexOf('/') !== -1) return '/' + v + '/';
  let s = id.indexOf('imp-') === 0 ? id.slice(4) : id;
  const m = s.match(new RegExp('^(.*)-' + v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(-\\d+)?$'));
  if(m) s = m[1] + (m[2] || '');
  return '/' + v + '/' + s + '/';
}
function clinicUrl(id){ return 'https://nadjizubara.rs' + (clinicHref(id).charAt(0) === '/' ? '' : '/') + clinicHref(id); }

const CITIES = [
  { name:'Beograd', count:0, img:'img/city-beograd.webp' },
  { name:'Novi Sad', count:0, img:'img/city-novi-sad.webp' },
  { name:'Niš', count:0, img:'img/city-nis.webp' },
  { name:'Kragujevac', count:0, img:'img/city-kragujevac.webp' },
  { name:'Subotica', count:0, img:'img/city-subotica.webp' },
  { name:'Zrenjanin', count:0, img:'img/city-zrenjanin.webp' },
  { name:'Pančevo', count:0, img:'img/city-pancevo.webp' },
  { name:'Čačak', count:0, img:'img/city-cacak.webp' },
  { name:'Kraljevo', count:0, img:'img/city-kraljevo.webp' },
  { name:'Leskovac', count:0, img:'img/city-leskovac.webp' }
];

const AVATAR_COLORS = ['#0EA5A3','#0B857F','#2563EB','#7C3AED','#DB2777','#D97706','#059669','#0891B2'];

// Demo ordinacije su uklonjene. Pravi podaci dolaze iz js/imported-clinics.js (IMPORTED_CLINICS).
const CLINICS = [];
// Nove ordinacije objavljene u bazi (popunjava js/new-clinics.js pre prikaza; prazno ako baza nije dostupna).
const NEW_PUBLISHED = [];

// Izračunavanje broja ordinacija po gradu
// Broj ordinacija po gradu računa se iz uvezenih ordinacija (lazy getter, jer se
// js/imported-clinics.js učitava posle data.js).
CITIES.forEach(c => {
  Object.defineProperty(c, 'count', {
    enumerable: true,
    get(){ return getImportedClinics().concat(NEW_PUBLISHED).filter(cl => cl.city === c.name).length; }
  });
});

// Približne geografske koordinate centra svakog grada (za mapu i pretragu po blizini)
const CITY_CENTERS = {
  'Beograd': {lat:44.7866, lng:20.4489},
  'Novi Sad': {lat:45.2671, lng:19.8335},
  'Niš': {lat:43.3209, lng:21.8958},
  'Kragujevac': {lat:44.0128, lng:20.9114},
  'Subotica': {lat:46.1008, lng:19.6650}
};

// Dodeljivanje koordinata jednoj ordinaciji u okviru grada — deterministički
// na osnovu rednog broja, tako da svaka ordinacija dobije svoju tačku na mapi.
function assignCoordsForCity(city, n){
  const center = CITY_CENTERS[city] || CITY_CENTERS['Beograd'];
  const angle = (n * 137.508) * (Math.PI / 180);
  const radius = 0.008 + (n % 5) * 0.0055;
  return {
    lat: center.lat + radius * Math.cos(angle),
    lng: center.lng + (radius * Math.sin(angle)) / Math.cos(center.lat * Math.PI / 180)
  };
}

// Dodeljivanje koordinata svim ordinacijama iz glavnog imenika.
(function assignClinicCoordinates(){
  const cityCounters = {};
  CLINICS.forEach(c => {
    cityCounters[c.city] = (cityCounters[c.city] || 0) + 1;
    Object.assign(c, assignCoordsForCity(c.city, cityCounters[c.city]));
  });
})();

// Telefon se prikazuje samo ako je +381 sa 8 do 10 cifara posle pozivnog broja (isto pravilo kao
// u tools/build_pages.py za statične stranice).
function isValidPhone(phone){
  if(!phone || !phone.startsWith('+381')) return false;
  const digits = phone.replace(/\D/g, '').slice(3);
  return digits.length >= 8 && digits.length <= 10;
}

// Koordinata je "proverena" samo ako je eksplicitno označena (coordsVerified === true).
// Koordinate uvezenih ordinacija su generisane oko centra grada i NISU prave, pa se za njih
// ne prikazuju markeri na mapi ni udaljenost, i ne učestvuju u "Blizu mene".
function hasVerifiedCoords(c){
  return !!c && c.coordsVerified === true && Number.isFinite(c.lat) && Number.isFinite(c.lng);
}
function anyVerifiedCoords(){
  return getAllPublicListings().some(hasVerifiedCoords);
}

// Haversine formula — udaljenost u kilometrima između dve geografske tačke
function distanceKm(lat1, lng1, lat2, lng2){
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat/2)**2 +
    Math.cos(lat1 * Math.PI/180) * Math.cos(lat2 * Math.PI/180) * Math.sin(dLng/2)**2;
  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
  return R * c;
}

// Zajednička naslovna fotografija za sve ordinacije (dok vlasnici ne dodaju
// sopstvene fotografije). Parametar seed se čuva radi kompatibilnosti poziva.
function clinicImageUrl(seed, w=800, h=600){
  return 'img/ordinacija-cover.webp';
}

// Normalizacija za pretragu: mala slova, bez dijakritika (š→s, č/ć→c, ž→z, đ→dj),
// tako da "nis" nalazi "Niš", a "djordje" nalazi "Đorđe".
function normalizeText(str){
  return String(str == null ? '' : str)
    .toLowerCase()
    .replace(/đ/g, 'dj')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

// Ključ adrese za poređenje: mala slova, bez dijakritika i interpunkcije (zarezi, tačke), sažeti razmaci,
// bez „Srbija“ i bez naziva grada na kraju. „Petefi Šandor 18, Temerin“ i „petefi sandor 18“ imaju isti ključ.
function addressKey(addr, city){
  const flat = s => normalizeText(s).replace(/[^a-z0-9]+/g, ' ').trim();
  let k = flat(addr);
  const c = flat(city);
  k = k.replace(/ srbija$/, '');
  if(c && k.length > c.length && k.endsWith(' ' + c)) k = k.slice(0, -(c.length + 1)).trim();
  return k.replace(/ srbija$/, '').trim();
}
function sameAddress(a, b, city){
  const ka = addressKey(a, city);
  return ka !== '' && ka === addressKey(b, city);
}

function hashCode(str){
  let h = 0;
  for(let i=0; i<str.length; i++){ h = ((h<<5)-h) + str.charCodeAt(i); h |= 0; }
  return h;
}

// Svi javno vidljivi oglasi: glavni imenik + uvezene ordinacije.
// Uvezene ordinacije: koordinate iz js/imported-coords.js (geokodirane preko OpenStreetMap-a,
// preciznost "kuca" ili "ulica") se spajaju jednom, pri prvom pozivu. Samo ordinacije sa takvom
// koordinatom dobijaju coordsVerified = true (pin, udaljenost, "Blizu mene"); za ostale se
// generisane (procenjene) koordinate iz imported-clinics.js nikad ne koriste.
let importedCoordsMerged = false;
function getImportedClinics(){
  const list = (typeof IMPORTED_CLINICS !== 'undefined') ? IMPORTED_CLINICS : [];
  if(!importedCoordsMerged){
    importedCoordsMerged = true;
    const coords = (typeof IMPORTED_COORDS !== 'undefined') ? IMPORTED_COORDS : {};
    const importedServices = (typeof IMPORTED_SERVICES !== 'undefined') ? IMPORTED_SERVICES : {};
    const fixes = (typeof IMPORTED_FIXES !== 'undefined') ? IMPORTED_FIXES : {};   // trajne ispravke (js/imported-fixes.js)
    list.forEach(c => {
      const fx = fixes[c.id];
      if(fx){ ['phone','website','name','address'].forEach(k => { if(typeof fx[k] === 'string') c[k] = (k === 'website' && fx[k] === '') ? '#' : fx[k]; }); }
      // Usluge: uvezene ordinacije imaju usluge samo ako su izričito pomenute na njihovom sajtu
      // (js/imported-services.js: id -> {s: [ključevi kategorija], izvor, datum}). Stara vrednost
      // "opsta" iz uvoza je bila samo podrazumevana i ne koristi se.
      // Bez ispravnog izvora (http/https) usluge se ne prikazuju: svaka mora imati link ka sajtu.
      const sv = importedServices[c.id];
      const hasSource = !!(sv && /^https?:\/\//.test(sv.izvor || ''));
      c.services = hasSource ? knownServices(sv.s) : [];
      c.servicesSource = c.services.length ? sv.izvor : null;
      c.servicesDate = c.services.length ? (sv.datum || null) : null;
      const e = coords[c.id];
      if(e && Number.isFinite(e[0]) && Number.isFinite(e[1]) && (e[2] === 'kuca' || e[2] === 'ulica')){
        c.lat = e[0];
        c.lng = e[1];
        c.coordsPrecision = e[2];
        c.coordsVerified = true;
      } else {
        c.coordsVerified = false;
      }
    });
  }
  return list;
}

function getAllPublicListings(){
  return CLINICS.concat(getImportedClinics(), NEW_PUBLISHED);
}

// Broj ordinacija po usluzi (slug -> broj), iz svih javnih oglasa.
function getServiceCounts(){
  const counts = {};
  getAllPublicListings().forEach(c => {
    // broji se po ordinaciji jednom: svaka usluga i njena kategorija
    const keys = new Set();
    knownServices(c.services).forEach(k => { keys.add(k); keys.add(SERVICE_INDEX[k].category); });
    keys.forEach(k => { counts[k] = (counts[k] || 0) + 1; });
  });
  return counts;
}

function getClinicById(id){
  return CLINICS.find(c => c.id === id) || getImportedClinics().find(c => c.id === id) || NEW_PUBLISHED.find(c => c.id === id) || null;
}

// Sve gradove (imenik + uvezene ordinacije) — koristi se za popunjavanje
// padajućih lista za pretragu, umesto samo 5 "izlog" gradova iz CITIES.
function getAllCityNames(){
  const set = new Set();
  getAllPublicListings().forEach(c => { if(c.city && c.city !== 'Nepoznato') set.add(c.city); });
  return Array.from(set).sort((a,b) => a.localeCompare(b, 'sr'));
}

const DAY_KEYS = ['sun','mon','tue','wed','thu','fri','sat'];
const DAY_LABELS = {mon:'Ponedeljak',tue:'Utorak',wed:'Sreda',thu:'Četvrtak',fri:'Petak',sat:'Subota',sun:'Nedelja'};

// Radno vreme koje unosi vlasnik je slobodan tekst (do 60 znakova). Prepoznaje se samo oblik
// "HH:MM-HH:MM" (obična ili duga crtica); sve ostalo ("Zatvoreno", "po dogovoru") ima nepoznat status.
const HOURS_RANGE_RE = /^\s*(\d{1,2}):(\d{2})\s*[-–—]\s*(\d{1,2}):(\d{2})\s*$/;
function parseHoursRange(text){
  if(typeof text !== 'string') return null;
  const m = HOURS_RANGE_RE.exec(text);
  if(!m) return null;
  const sh = +m[1], sm = +m[2], eh = +m[3], em = +m[4];
  if(sh > 23 || eh > 24 || sm > 59 || em > 59) return null;
  return {start: sh*60+sm, end: eh*60+em};
}

// true / false = otvoreno / zatvoreno sada; null = nepoznato (nema podatka ili tekst koji se ne može protumačiti).
function openNowState(hours){
  if(!hours) return null;
  const now = new Date();
  const v = hours[DAY_KEYS[now.getDay()]];
  if(v === undefined) return null;          // dan koji vlasnik nije naveo
  if(!v) return false;                      // uvezeno/stari format: null = zatvoreno
  const r = parseHoursRange(v);
  if(!r){ return /zatvoren/i.test(v) ? false : null; }
  const nowMin = now.getHours()*60 + now.getMinutes();
  return r.end >= r.start ? (nowMin >= r.start && nowMin <= r.end) : (nowMin >= r.start || nowMin <= r.end);
}

function isOpenNow(hours){
  return openNowState(hours) === true;
}

function todayKey(){
  return DAY_KEYS[new Date().getDay()];
}

function priceLabel(n){
  return n ? '$'.repeat(n) : '';
}
