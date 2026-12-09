-- Pojednostavljena potvrda vlasnika za nove ordinacije (prijavljene kroz formu "Dodajte ordinaciju").
-- NIJE PRIMENJENO. Pokreće se posle migracija 1-9, 10, 20, 30, 40, 50, 60, 70, 80, 90 i 100, ručno u Supabase SQL editoru, na pregled.
-- Ne koristi se nikakav tajni ključ u klijentu. Postojeći tok (preuzmi.html -> claims -> admin_set_claim_status) se NE menja.
--
-- Tok:
--   1) Admin na kartici objavljene nove ordinacije klikne "Potvrdi vlasnika" -> admin_preauthorize_owner(clinic_id).
--      Beleži se da je admin odobrio vlasništvo za e-adresu iz prijave (new_clinics.contact_email, malim slovima, kakva je bila
--      u trenutku odobrenja). Nikakav kod se ne šalje i ne unosi.
--   2) Kad se vlasnik prijavi e-mail kodom u "Moj nalog" sa TAČNO tom e-adresom, stranica pozove claim_preauthorized_clinics().
--      Funkcija pravi claim sa statusom 'verified' (isti put kao admin_set_claim_status: red se pravi kao 'pending' pa prelazi
--      u 'verified', pa okidač claims_before_update postavlja claimed_at i valid_until = +6 meseci i primenjuje limit od 5
--      potvrđenih ordinacija po nalogu).
--   3) Opoziv: admin_revoke_preauthorization(clinic_id). Ako je vlasnik već povezan, njegov claim prelazi u 'revoked'
--      (okidač claims_after_revoke sakriva profil), a ako nije, odobrenje samo prestaje da važi.
--
-- Zaštite:
--   * claim se pravi samo za (a) ordinaciju koja je u new_clinics sa statusom 'published', (b) nalog čija je e-adresa
--     potvrđena (auth.users.email_confirmed_at) i jednaka sačuvanoj e-adresi (poređenje malim slovima, bez razmaka na krajevima;
--     bez izjednačavanja "tačaka" i "+oznaka"), (c) odobrenje u stanju 'active'.
--   * Admin nema način da odobri vlasništvo za uvezenu (imp-) ordinaciju, neobjavljenu ili nepostojeću ordinaciju.
--   * Tabela clinic_owner_preauth ima RLS bez ijedne politike i bez grantova: pristup samo kroz funkcije ispod.
--   * Sve funkcije su security definer sa search_path = public. Admin funkcije proveravaju is_admin().
--     claim_preauthorized_clinics() radi samo nad nalogom pozivaoca (auth.uid()) i idempotentna je; nema podatka koji se može
--     pogoditi (ne prima nikakav parametar), pa dodatni rate-limit nije potreban.
--   * Svaka radnja se beleži u audit_log (odobrenje, opoziv, iskorišćeno odobrenje).
-- Napomena: kad se claim opozove, okidač postavlja profile_overrides.status = 'hidden'. Pri ponovnom odobrenju to se, kao i kod
-- obične verifikacije, vraća ručno (admin_set_profile_status).

-- ---------------------------------------------------------------- tabela
create table public.clinic_owner_preauth (
  clinic_id    text primary key references public.new_clinics (clinic_id) on delete cascade,
  email        text not null check (email = lower(email) and char_length(email) <= 160),
  status       text not null default 'active' check (status in ('active', 'claimed', 'revoked')),
  approved_by  uuid,
  approved_at  timestamptz not null default now(),
  claim_id     uuid references public.claims (id) on delete set null,
  claimed_at   timestamptz,
  revoked_by   uuid,
  revoked_at   timestamptz
);
create index clinic_owner_preauth_email_idx on public.clinic_owner_preauth (email) where status = 'active';
alter table public.clinic_owner_preauth enable row level security;
revoke all on public.clinic_owner_preauth from public, anon, authenticated;

-- ---------------------------------------------------------------- 1) odobrenje (admin)
create or replace function public.admin_preauthorize_owner(p_clinic_id text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  n   public.new_clinics%rowtype;
  v_email text;
  cur public.clinic_owner_preauth%rowtype;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_clinic_id is null or p_clinic_id !~ '^nova-[a-z0-9-]{1,200}$' then raise exception 'invalid_clinic' using errcode = 'P0001'; end if;

  select * into n from public.new_clinics where clinic_id = p_clinic_id and status = 'published' for share;
  if not found then raise exception 'clinic_not_published' using errcode = 'P0001'; end if;
  if exists (select 1 from public.claims c where c.clinic_id = p_clinic_id and c.status = 'verified') then
    raise exception 'already_verified' using errcode = 'P0001';
  end if;

  v_email := lower(btrim(n.contact_email));
  select * into cur from public.clinic_owner_preauth where clinic_id = p_clinic_id for update;
  if found and cur.status = 'active' and cur.email = v_email then
    return;   -- već odobreno (npr. dvostruki klik): ništa se ne menja i ne beleži dvaput
  end if;

  insert into public.clinic_owner_preauth (clinic_id, email, status, approved_by, approved_at)
    values (p_clinic_id, v_email, 'active', auth.uid(), now())
    on conflict (clinic_id) do update
      set email = excluded.email, status = 'active', approved_by = excluded.approved_by, approved_at = excluded.approved_at,
          claim_id = null, claimed_at = null, revoked_by = null, revoked_at = null;

  insert into public.audit_log (actor, action, table_name, clinic_id, details)
    values (auth.uid(), 'owner_preauthorized', 'clinic_owner_preauth', p_clinic_id, jsonb_build_object('email', v_email));
end;
$$;
revoke all on function public.admin_preauthorize_owner(text) from public, anon, authenticated;
grant execute on function public.admin_preauthorize_owner(text) to authenticated;

-- ---------------------------------------------------------------- 2) opoziv (admin)
create or replace function public.admin_revoke_preauthorization(p_clinic_id text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  cur public.clinic_owner_preauth%rowtype;
  v_claim_revoked boolean := false;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_clinic_id is null or p_clinic_id !~ '^nova-[a-z0-9-]{1,200}$' then raise exception 'invalid_clinic' using errcode = 'P0001'; end if;

  select * into cur from public.clinic_owner_preauth where clinic_id = p_clinic_id for update;
  if not found then raise exception 'preauth_not_found' using errcode = 'P0001'; end if;
  if cur.status = 'revoked' then return; end if;   -- dvostruki klik: već opozvano

  if cur.status = 'claimed' and cur.claim_id is not null then
    update public.claims
       set status = 'revoked', admin_note = 'Pristup opozvan (potvrda vlasnika iz admina)'
     where id = cur.claim_id and status = 'verified';
    v_claim_revoked := found;
  end if;

  update public.clinic_owner_preauth
     set status = 'revoked', revoked_by = auth.uid(), revoked_at = now()
   where clinic_id = p_clinic_id;

  insert into public.audit_log (actor, action, table_name, clinic_id, details)
    values (auth.uid(), 'owner_preauthorization_revoked', 'clinic_owner_preauth', p_clinic_id,
            jsonb_build_object('email', cur.email, 'claim_revoked', v_claim_revoked));
end;
$$;
revoke all on function public.admin_revoke_preauthorization(text) from public, anon, authenticated;
grant execute on function public.admin_revoke_preauthorization(text) to authenticated;

-- ---------------------------------------------------------------- 3) spajanje pri prijavi (vlasnik)
create or replace function public.claim_preauthorized_clinics()
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_email   text;
  p         record;
  v_claim   uuid;
  v_claimed text[] := '{}';
  v_blocked int := 0;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = 'P0001'; end if;

  select lower(btrim(u.email)) into v_email from auth.users u
   where u.id = v_uid and u.email_confirmed_at is not null;
  if v_email is null or v_email = '' then
    return jsonb_build_object('claimed', '[]'::jsonb, 'blocked', 0);
  end if;

  for p in
    select o.clinic_id, n.consent_version
      from public.clinic_owner_preauth o
      join public.new_clinics n on n.clinic_id = o.clinic_id and n.status = 'published'
     where o.status = 'active' and o.email = v_email
     order by o.approved_at
     limit 10
       for update of o
  loop
    begin
      -- već postoji otvoren zahtev ovog naloga za ovu ordinaciju (preko preuzmi.html): potvrđuje se on
      select c.id into v_claim from public.claims c
       where c.clinic_id = p.clinic_id and c.user_id = v_uid and c.status = 'pending';
      if not found then
        insert into public.claims (clinic_id, user_id, status, method, consent_version)
          values (p.clinic_id, v_uid, 'pending', 'email', coalesce(p.consent_version, '2026-11'))
          returning id into v_claim;
      end if;
      -- okidač claims_before_update: decided_at, claimed_at, valid_until (+6 meseci) i limit od 5 potvrđenih po nalogu
      update public.claims set status = 'verified', method = 'email',
             admin_note = 'Automatski: e-adresa iz prijave je odobrena u adminu'
       where id = v_claim;
      update public.clinic_owner_preauth set status = 'claimed', claim_id = v_claim, claimed_at = now()
       where clinic_id = p.clinic_id;
      insert into public.audit_log (actor, action, table_name, clinic_id, details)
        values (v_uid, 'owner_preauthorization_used', 'clinic_owner_preauth', p.clinic_id, jsonb_build_object('claim_id', v_claim));
      v_claimed := v_claimed || p.clinic_id;
    exception when raise_exception or unique_violation then
      -- npr. claim_limit_24h, claim_rejected_wait, claim_limit_verified ili je ordinacija u međuvremenu potvrđena preko drugog naloga;
      -- ceo blok se poništava, odobrenje ostaje 'active', a admin vidi da vlasnik još nije povezan
      v_blocked := v_blocked + 1;
    end;
  end loop;

  return jsonb_build_object('claimed', to_jsonb(v_claimed), 'blocked', v_blocked);
end;
$$;
revoke all on function public.claim_preauthorized_clinics() from public, anon, authenticated;
grant execute on function public.claim_preauthorized_clinics() to authenticated;

-- ---------------------------------------------------------------- 4) stanje za admin karticu
-- Postojeći admin_list_new_clinics se ne menja; admin aplikacija spaja ovo po clinic_id.
create or replace function public.admin_owner_status()
returns table (clinic_id text, preauth_status text, email text, approved_at timestamptz, claimed_at timestamptz,
               revoked_at timestamptz, has_verified boolean)
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  return query
    select n.clinic_id, o.status, o.email, o.approved_at, o.claimed_at, o.revoked_at,
           exists (select 1 from public.claims c where c.clinic_id = n.clinic_id and c.status = 'verified')
      from public.new_clinics n
      left join public.clinic_owner_preauth o on o.clinic_id = n.clinic_id
     order by n.created_at desc
     limit 2000;
end;
$$;
revoke all on function public.admin_owner_status() from public, anon, authenticated;
grant execute on function public.admin_owner_status() to authenticated;

-- ================================================================ TEST PLAN (posle primene)
-- Uloge: anon, običan authenticated (npr. vlasnik@primer.rs), drugi authenticated (tudji@primer.rs), admin (u admin_users).
-- Pripremi: objavljena nova ordinacija 'nova-primer-ada-1' sa contact_email 'Vlasnik@Primer.rs' (new_clinics.status = 'published'),
-- jedna neobjavljena ('pending') 'nova-primer-ada-2' i jedna uvezena (id 'imp-...').
--  1) Neadmin/anon: admin_preauthorize_owner, admin_revoke_preauthorization, admin_owner_status => 'not_admin' / permission denied.
--     Direktan SELECT/INSERT nad public.clinic_owner_preauth kao authenticated/anon => permission denied.
--  2) Admin: admin_preauthorize_owner('nova-primer-ada-1') => red u clinic_owner_preauth: email 'vlasnik@primer.rs' (mala slova),
--     status 'active'; u audit_log red 'owner_preauthorized'. Poziv ponovo (dvostruki klik) => bez greške, bez drugog audit reda.
--  3) Neobjavljena ('nova-primer-ada-2'), nepostojeća ('nova-nema') ili uvezena ('imp-...') ordinacija => 'clinic_not_published' /
--     'invalid_clinic'; nijedan red se ne pravi. Ordinacija koja već ima verified claim => 'already_verified'.
--  4) Pogrešna e-adresa: prijavljen tudji@primer.rs, claim_preauthorized_clinics() => {"claimed":[],"blocked":0}; claims nema
--     novog reda; odobrenje i dalje 'active'. Slična adresa (vlasnik+x@primer.rs, vlasnik@primer.rs.evil) => isto, ništa.
--     Nalog sa tačnom adresom ali bez email_confirmed_at => ništa.
--  5) Tačna adresa (poređenje bez obzira na velika slova, npr. prijava kao Vlasnik@primer.rs):
--     claim_preauthorized_clinics() => {"claimed":["nova-primer-ada-1"],"blocked":0}; u claims red: status 'verified', method 'email',
--     claimed_at = sada, valid_until = claimed_at + 6 meseci, consent_version iz prijave; is_verified_owner('nova-primer-ada-1') = true;
--     clinic_owner_preauth: status 'claimed', claim_id, claimed_at; audit_log 'owner_preauthorization_used'.
--     Ponovni poziv => {"claimed":[],"blocked":0} (idempotentno, nema drugog claim-a).
--     Ako je isti nalog ranije poslao zahtev preko preuzmi.html (pending), isti red postaje verified (nema dupliranja).
--  6) Neobjavljena ordinacija: skini ordinaciju sa sajta pre prijave (admin_set_new_clinic_status -> 'pending'); poziv => ništa,
--     odobrenje ostaje 'active'. Vrati na 'published' pa ponovi poziv => povezuje.
--  7) Opoziv pre prijave: admin_revoke_preauthorization('nova-primer-ada-1') => status 'revoked'; poziv vlasnika => ništa.
--     Opoziv posle prijave => preauth 'revoked', claim 'revoked' (decided_at postavljen), profile_overrides.status 'hidden'
--     (ako red postoji), is_verified_owner => false; audit_log 'owner_preauthorization_revoked' sa claim_revoked = true.
--     Dvostruki opoziv => bez greške. Opoziv bez odobrenja => 'preauth_not_found'. Ponovno odobrenje posle opoziva => 'active', pa
--     vlasnik može ponovo da se poveže (novi claim).
--  8) Stanje 'blocked': nalog sa 5 već potvrđenih ordinacija => claim_preauthorized_clinics() vraća blocked = 1, claims nema novog
--     reda, odobrenje ostaje 'active' (poništen ceo blok).
--  9) admin_owner_status() (admin): po jedan red za svaku novu ordinaciju: preauth_status null/active/claimed/revoked, e-adresa,
--     datumi i has_verified (true i kad je potvrda stigla običnim tokom preko preuzmi.html).
-- 10) Postojeći tok: preuzmi.html -> insert u claims -> admin_set_claim_status('verified') radi kao pre (migracija ne menja
--     nijednu postojeću funkciju ni okidač).
-- 11) get_advisors (security i performance) posle primene: nove funkcije se pojavljuju samo kao očekivano
--     "authenticated može da izvrši SECURITY DEFINER" (sve proveravaju ulogu ili rade nad nalogom pozivaoca);
--     tabela clinic_owner_preauth: INFO "RLS bez politike" (namerno).
