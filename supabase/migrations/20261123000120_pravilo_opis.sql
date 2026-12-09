-- Pravilo za polje "Opis" profila ordinacije (profile_overrides.description). NIJE PRIMENJENO.
-- Pokreće se posle migracija 1-9, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100 i 110, ručno u Supabase SQL editoru, na pregled.
--
-- Pravilo: opis (do 1000 znakova, to ograničenje već postoji) ne sme sadržati web adresu (http:, https:, www., česte domene),
-- znak @ (e-adresa) ni broj telefona. Neispravan unos baza odbija greškom
--   new row for relation "profile_overrides" violates check constraint "profile_description_clean"
-- a forma izmena-profila.html je prevodi u poruku na srpskom (i proverava isto pravilo pre slanja).
--
-- ODSTUPANJE OD NACRTA (traži tvoju odluku): koristi se public.clean_free_text (migracije 50 i 60, ista funkcija kao za opis nove
-- ordinacije u new_clinics), a ne public.clean_text (naziv, usluge, cenovnik). Razlog: clean_text odbija svaki tekst sa 6 ili
-- više cifara UKUPNO, pa bi opis od 1000 znakova ("Radimo od 1998. godine, imamo 3 ordinacije i 2 sale...") bio odbijen bez
-- ikakvog telefona u njemu. clean_free_text ima ista pravila za linkove i @, a telefon prepoznaje kao niz od 7+ cifara
-- (sa razmacima, tačkama, crtama, zagradama), dok su godine, datumi i kućni brojevi dozvoljeni. Ako želiš baš clean_text, u
-- naredbi ispod zameni clean_free_text sa clean_text (isto ime pravila, ista poruka).
--
-- Postojeći opisi: provereno SELECT-om na projektu nadji-zubara pre pisanja ove migracije: profile_overrides ima 0 redova,
-- pa nijedan postojeći opis ne krši pravilo (ni po clean_free_text ni po clean_text). Ako bi između provere i primene neko
-- sačuvao opis koji krši pravilo, naredba ispod bi pala sa greškom i NIŠTA ne bi promenila (proveri pre primene, vidi TEST PLAN 1).
-- Ostali opisi (new_clinics.description, 600 znakova) već prolaze kroz isto pravilo (clean_free_text) i ne menjaju se.
--
-- Bez begin/commit. Ne menja nijednu funkciju ni okidač.

alter table public.profile_overrides
  add constraint profile_description_clean
  check (description is null or public.clean_free_text(description));

-- ================================================================ TEST PLAN (posle primene)
-- Uloge: verifikovan vlasnik ordinacije (authenticated), preko forme izmena-profila.html ili direktno:
--   update public.profile_overrides set description = '<tekst>' where clinic_id = '<ID>';
--  1) Pre primene (opciono, SQL editor): proveri da nijedan opis ne krši pravilo:
--       select clinic_id from public.profile_overrides where description is not null and not public.clean_free_text(description);
--     (mora vratiti 0 redova).
--  2) Prolazi (greške nema):
--       null; ''; 'Ordinacija radi od 1998. godine, imamo 3 ordinacije i 2 sale.'; 'Osnovani 12.03.1998; radimo 1998-2005 i od 2010.';
--       'Bulevar 23. oktobra 12/4, 21000 Novi Sad'; opis od tačno 1000 znakova bez linkova, @ i telefona.
--  3) Odbija se (greška profile_description_clean):
--       'Vidite nas na www.primer.rs'; 'Sajt: https://primer.rs'; 'primer.com/ordinacija'; 'pišite nam na info@primer.rs';
--       'Zovite 064 123 4567'; 'Tel 011/123-4567'; 'Broj 0641234567 posle 12.03.1998';
--     Opis od 1001 znaka se odbija već postojećim ograničenjem profile_description_len.
--  4) Forma izmena-profila.html: u polje "Kratak opis" upiši svaki primer iz tačke 3 => poruka na srpskom (link / e-adresa /
--     telefon) pre slanja u bazu; ispravan opis se čuva.
--  5) Ostala polja (telefoni, sajt, mreže, usluge, cenovnik) rade kao pre; admin_set_profile_status i admin_review_change ne menjaju opis.
--  6) get_advisors (security i performance) posle primene: nema novih upozorenja.
