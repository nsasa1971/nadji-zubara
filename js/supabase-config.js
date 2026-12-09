/* Supabase konfiguracija (javni podaci — publishable ključ je predviđen da bude u klijentskom kodu;
   zaštitu obezbeđuje Row Level Security u supabase/migrations/).
   Cloudflare Turnstile: SITE KEY je javan (kao i publishable ključ). Tajni ključ (secret key) se NE stavlja ovde, nego samo u
   Supabase panelu (Authentication > Attack Protection > CAPTCHA), gde ga proverava Supabase Auth. Dok je prazan, CAPTCHA se ne
   prikazuje (ne uključujte CAPTCHA u Supabase-u pre nego što se ovde upiše ključ i objavi sajt). */
const SUPABASE_URL = 'https://iyyythycaulhdjzhmqzo.supabase.co';
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_0bLcLq9q5t5h3oPOvLjM4Q_IkUylYbw';
const TURNSTILE_SITE_KEY = '0x4AAAAAAGoJBeyq3iFk-8OE';   // npr. '0x4AAAAAAA...' (javni site key iz Cloudflare Turnstile widget-a)
