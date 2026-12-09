-- Registracija vlasnika BEZ provere vlasništva (odluka vlasnika sajta) + istorija izmena sa vraćanjem.
-- NIJE PRIMENJENO. Pokreće se posle migracija 1-9, 10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 110 i 120,
-- ručno u Supabase SQL editoru, na pregled. Bez begin/commit. Ne koristi se nikakav tajni ključ u klijentu.
-- Ne menja se: claim_preauthorized_clinics(), provera email_confirmed_at, admin tok objave (submit_new_clinic,
-- admin_set_new_clinic_status), raniji tok preuzmi.html -> claims -> admin_set_claim_status.
--
-- Šta se menja u pravilima (i zašto je to svesna odluka):
--   Ko se registruje za ordinaciju i potvrdi e-adresu, odmah postaje vlasnik (claim 'verified', 6 meseci Profila+ od
--   registracije, jer isti okidač claims_before_update postavlja claimed_at i valid_until). Nema poziva ni koda.
--   Posledica: svako sa potvrđenom e-adresom može da preuzme ma koju JOŠ NEPREUZETU uvezenu ordinaciju. Zato postoje:
--   (1) obavezna izjava o ovlašćenju (p_attested) koja se čuva uz verziju saglasnosti,
--   (2) Cloudflare Turnstile na prijavi i registraciji (proverava ga Supabase Auth, tajni ključ je u Supabase panelu),
--   (3) limiti po nalogu: najviše 5 zahteva u 24 h i najviše 5 potvrđenih ordinacija (postojeći okidači),
--   (4) tab "Izmene vlasnika" u adminu sa dugmetom "Vrati" (tabela owner_edit_log ispod),
--   (5) postojeće opozivanje u adminu (admin_set_claim_status -> 'revoked' sakriva profil).
--
-- Funkcije:
--   claim_clinic_now(p_clinic_id, p_plan, p_consent_version, p_attested)  authenticated; tok B ("Ovo je moja ordinacija")
--   claim_new_clinics_by_email()                                          authenticated; tok A (nova ordinacija)
--   admin_list_owner_edits(p_limit)                                       admin
--   admin_revert_owner_edit(p_id)                                         admin

-- ---------------------------------------------------------------- 1) claims: paket, izjava, način
alter table public.claims
  add column plan        text check (plan is null or plan in ('osnovni', 'profil-plus')),
  add column attested_at timestamptz;
comment on column public.claims.plan is 'Paket koji je vlasnik izabrao pri preuzimanju (informativno; plaćanje se ne vrši).';
comment on column public.claims.attested_at is 'Kad je vlasnik potvrdio izjavu "ovlašćen sam da zastupam ovu ordinaciju"; verzija je u consent_version.';

alter table public.claims drop constraint if exists claims_method_check;
alter table public.claims add constraint claims_method_check
  check (method in ('email', 'phone', 'document', 'manual', 'self'));

-- ---------------------------------------------------------------- 2) tok B: preuzimanje stranice ordinacije
create or replace function public.claim_clinic_now(
  p_clinic_id text, p_plan text, p_consent_version text, p_attested boolean)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_uid   uuid := auth.uid();
  v_owner uuid;
  v_claim uuid;
  v_row   public.claims%rowtype;
begin
  if v_uid is null then raise exception 'not_authenticated' using errcode = 'P0001'; end if;
  if coalesce(p_attested, false) is not true then raise exception 'attestation_required' using errcode = 'P0001'; end if;
  if p_plan is null or p_plan not in ('osnovni', 'profil-plus') then raise exception 'invalid_plan' using errcode = 'P0001'; end if;
  if p_consent_version is null or char_length(p_consent_version) not between 1 and 40 then
    raise exception 'invalid_consent' using errcode = 'P0001';
  end if;

  -- nalog sa nepotvrđenom e-adresom ne sme da preuzme nijednu ordinaciju
  if not exists (select 1 from auth.users u where u.id = v_uid and u.email_confirmed_at is not null) then
    raise exception 'email_not_confirmed' using errcode = 'P0001';
  end if;

  -- samo poznate ordinacije: uvezena (imp-) ili objavljena nova (nova-)
  if p_clinic_id is null or char_length(p_clinic_id) > 200 then raise exception 'invalid_clinic' using errcode = 'P0001'; end if;
  if p_clinic_id ~ '^imp-[a-z0-9-]+$' then
    null;
  elsif p_clinic_id ~ '^nova-[a-z0-9-]+$' then
    if not exists (select 1 from public.new_clinics n where n.clinic_id = p_clinic_id and n.status = 'published') then
      raise exception 'invalid_clinic' using errcode = 'P0001';
    end if;
  else
    raise exception 'invalid_clinic' using errcode = 'P0001';
  end if;

  -- nalog kome je pristup ovoj ordinaciji opozvan ne može sam da je ponovo preuzme (odlučuje admin)
  if exists (select 1 from public.claims c where c.clinic_id = p_clinic_id and c.user_id = v_uid and c.status = 'revoked') then
    raise exception 'access_revoked' using errcode = 'P0001';
  end if;

  -- već preuzeta? (isti nalog: vraća se postojeće stanje; drugi nalog: odbija se)
  select c.user_id into v_owner from public.claims c where c.clinic_id = p_clinic_id and c.status = 'verified' limit 1;
  if v_owner is not null then
    if v_owner = v_uid then
      return jsonb_build_object('status', 'verified', 'already', true);
    end if;
    raise exception 'clinic_already_claimed' using errcode = 'P0001';
  end if;

  begin
    -- otvoren zahtev ovog naloga (stari tok) se potvrđuje; inače se pravi novi. Limiti (5 u 24 h, 30 dana posle odbijanja)
    -- važe preko okidača claims_before_insert.
    select c.id into v_claim from public.claims c
     where c.clinic_id = p_clinic_id and c.user_id = v_uid and c.status = 'pending';
    if not found then
      insert into public.claims (clinic_id, user_id, status, method, consent_version, plan, attested_at)
        values (p_clinic_id, v_uid, 'pending', 'self', p_consent_version, p_plan, now())
        returning id into v_claim;
    else
      update public.claims set method = 'self', consent_version = p_consent_version, plan = p_plan, attested_at = now()
       where id = v_claim;
    end if;
    -- okidač claims_before_update: decided_at, claimed_at, valid_until (+6 meseci) i limit od 5 potvrđenih po nalogu
    update public.claims
       set status = 'verified',
           admin_note = 'Automatski: preuzeto registracijom (vlasništvo nije proveravano)'
     where id = v_claim
    returning * into v_row;
  exception when unique_violation then
    raise exception 'clinic_already_claimed' using errcode = 'P0001';   -- druga prijava je bila brža
  end;

  insert into public.audit_log (actor, action, table_name, clinic_id, details)
    values (v_uid, 'owner_self_claim', 'claims', p_clinic_id,
            jsonb_build_object('claim_id', v_claim, 'plan', p_plan, 'consent_version', p_consent_version));

  return jsonb_build_object('status', 'verified', 'valid_until', v_row.valid_until, 'plan', p_plan);
end;
$$;
revoke all on function public.claim_clinic_now(text, text, text, boolean) from public, anon, authenticated;
grant execute on function public.claim_clinic_now(text, text, text, boolean) to authenticated;

-- ---------------------------------------------------------------- 3) tok A: nova ordinacija posle objave
-- Pri prijavi (Moj nalog) vlasnik dobija svoje objavljene nove ordinacije čiji je contact_email jednak potvrđenoj e-adresi
-- naloga i čija je prijava poslata sa izjavom o ovlašćenju (consent_version se završava na '-ovl'; to postavlja forma).
-- Admin i dalje sam pregleda i objavljuje: dok ordinacija nije 'published', ništa se ne povezuje.
-- Ne dira ordinacije koje već imaju potvrđenog vlasnika ni one čiji je pristup ranije opozvan.
create or replace function public.claim_new_clinics_by_email()
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_email   text;
  n         record;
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

  for n in
    select c.clinic_id, c.paket, c.consent_version
      from public.new_clinics c
     where c.status = 'published'
       and lower(btrim(c.contact_email)) = v_email
       and c.consent_version like '%-ovl'
       and not exists (select 1 from public.claims k where k.clinic_id = c.clinic_id and k.status in ('verified', 'revoked'))
     order by c.published_at nulls last
     limit 10
  loop
    begin
      select k.id into v_claim from public.claims k
       where k.clinic_id = n.clinic_id and k.user_id = v_uid and k.status = 'pending';
      if not found then
        insert into public.claims (clinic_id, user_id, status, method, consent_version, plan, attested_at)
          values (n.clinic_id, v_uid, 'pending', 'self', n.consent_version, n.paket, now())
          returning id into v_claim;
      end if;
      update public.claims
         set status = 'verified', method = 'self',
             admin_note = 'Automatski: nova ordinacija objavljena, e-adresa iz prijave je potvrđena'
       where id = v_claim;
      insert into public.audit_log (actor, action, table_name, clinic_id, details)
        values (v_uid, 'owner_self_claim_new', 'claims', n.clinic_id, jsonb_build_object('claim_id', v_claim));
      v_claimed := v_claimed || n.clinic_id;
    exception when raise_exception or unique_violation then
      v_blocked := v_blocked + 1;   -- npr. limit od 5 potvrđenih ordinacija; ceo blok se poništava
    end;
  end loop;

  return jsonb_build_object('claimed', to_jsonb(v_claimed), 'blocked', v_blocked);
end;
$$;
revoke all on function public.claim_new_clinics_by_email() from public, anon, authenticated;
grant execute on function public.claim_new_clinics_by_email() to authenticated;

-- ---------------------------------------------------------------- 4) istorija izmena vlasnika
-- Beleži se samo ono što vlasnik menja sam i odmah (telefoni, sajt, opis, usluge, sopstvene usluge, radno vreme, mreže,
-- cenovnik). Naziv, adresa, tim, fotografije, logo i naslovna idu kroz odobrenje i ovde se ne beleže.
create table public.owner_edit_log (
  id          uuid primary key default gen_random_uuid(),
  clinic_id   text not null,
  user_id     uuid,
  field       text not null check (field in ('phones', 'website', 'description', 'services', 'custom_services', 'hours', 'socials', 'price_list')),
  old_value   jsonb,
  new_value   jsonb,
  changed_at  timestamptz not null default now(),
  reverted_at timestamptz,
  reverted_by uuid
);
create index owner_edit_log_recent_idx on public.owner_edit_log (changed_at desc);
create index owner_edit_log_field_idx  on public.owner_edit_log (clinic_id, field, changed_at desc);
alter table public.owner_edit_log enable row level security;
revoke all on public.owner_edit_log from public, anon, authenticated;

create or replace function public.profile_overrides_log_edit()
returns trigger
language plpgsql security definer
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_old jsonb;
  v_new jsonb;
  f     text;
begin
  -- admin (vraćanje, ispravke) i SQL editor se ne beleže
  if coalesce(current_setting('nadji.skip_edit_log', true), '') = '1' then return new; end if;
  if v_uid is null or public.is_admin() then return new; end if;

  v_new := jsonb_build_object('phones', to_jsonb(new.phones), 'website', to_jsonb(new.website),
    'description', to_jsonb(new.description), 'services', to_jsonb(new.services),
    'custom_services', new.custom_services, 'hours', new.hours, 'socials', new.socials, 'price_list', new.price_list);
  if tg_op = 'INSERT' then
    v_old := jsonb_build_object('phones', '[]'::jsonb, 'website', null, 'description', null, 'services', '[]'::jsonb,
      'custom_services', '[]'::jsonb, 'hours', null, 'socials', null, 'price_list', '[]'::jsonb);
  else
    v_old := jsonb_build_object('phones', to_jsonb(old.phones), 'website', to_jsonb(old.website),
      'description', to_jsonb(old.description), 'services', to_jsonb(old.services),
      'custom_services', old.custom_services, 'hours', old.hours, 'socials', old.socials, 'price_list', old.price_list);
  end if;

  for f in select jsonb_object_keys(v_new) loop
    if (v_old -> f) is distinct from (v_new -> f) then
      insert into public.owner_edit_log (clinic_id, user_id, field, old_value, new_value)
        values (new.clinic_id, v_uid, f,
                case when jsonb_typeof(v_old -> f) = 'null' then null else v_old -> f end,
                case when jsonb_typeof(v_new -> f) = 'null' then null else v_new -> f end);
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function public.profile_overrides_log_edit() from public, anon, authenticated;
create trigger profile_overrides_log_edit after insert or update on public.profile_overrides
  for each row execute function public.profile_overrides_log_edit();

-- lista za admina (najnovije prvo); can_revert = nema novije neponišteno izmene istog polja iste ordinacije
create or replace function public.admin_list_owner_edits(p_limit int default 100)
returns table (
  id uuid, clinic_id text, user_id uuid, email text, field text,
  old_value jsonb, new_value jsonb, changed_at timestamptz, reverted_at timestamptz, can_revert boolean
)
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  return query
    select l.id, l.clinic_id, l.user_id, u.email::text, l.field, l.old_value, l.new_value, l.changed_at, l.reverted_at,
           (l.reverted_at is null and not exists (
              select 1 from public.owner_edit_log x
               where x.clinic_id = l.clinic_id and x.field = l.field and x.reverted_at is null and x.changed_at > l.changed_at))
      from public.owner_edit_log l
      left join auth.users u on u.id = l.user_id
     order by l.changed_at desc
     limit least(greatest(coalesce(p_limit, 100), 1), 300);
end;
$$;
revoke all on function public.admin_list_owner_edits(int) from public, anon, authenticated;
grant execute on function public.admin_list_owner_edits(int) to authenticated;

-- vraća prethodnu vrednost jednim klikom; novija izmena istog polja mora prvo da se vrati (ili je vlasnik već ispravio)
create or replace function public.admin_revert_owner_edit(p_id uuid)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  l public.owner_edit_log%rowtype;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  select * into l from public.owner_edit_log where id = p_id for update;
  if not found then raise exception 'not_found' using errcode = 'P0001'; end if;
  if l.reverted_at is not null then return; end if;   -- dvostruki klik: već vraćeno
  if exists (select 1 from public.owner_edit_log x
              where x.clinic_id = l.clinic_id and x.field = l.field and x.reverted_at is null and x.changed_at > l.changed_at) then
    raise exception 'newer_edit_exists' using errcode = 'P0001';
  end if;
  if not exists (select 1 from public.profile_overrides where clinic_id = l.clinic_id) then
    raise exception 'no_profile' using errcode = 'P0001';
  end if;

  perform set_config('nadji.skip_edit_log', '1', true);   -- vraćanje se ne beleži kao nova izmena vlasnika
  begin
    update public.profile_overrides set
      phones          = case when l.field = 'phones' then coalesce(array(select jsonb_array_elements_text(l.old_value)), '{}') else phones end,
      services        = case when l.field = 'services' then coalesce(array(select jsonb_array_elements_text(l.old_value)), '{}') else services end,
      custom_services = case when l.field = 'custom_services' then coalesce(l.old_value, '[]'::jsonb) else custom_services end,
      price_list      = case when l.field = 'price_list' then coalesce(l.old_value, '[]'::jsonb) else price_list end,
      hours           = case when l.field = 'hours' then l.old_value else hours end,
      socials         = case when l.field = 'socials' then l.old_value else socials end,
      website         = case when l.field = 'website' then (l.old_value #>> '{}') else website end,
      description     = case when l.field = 'description' then (l.old_value #>> '{}') else description end
     where clinic_id = l.clinic_id;
  exception when check_violation then
    perform set_config('nadji.skip_edit_log', '', true);
    raise exception 'revert_invalid' using errcode = 'P0001';   -- prethodna vrednost više ne prolazi današnja pravila
  end;
  perform set_config('nadji.skip_edit_log', '', true);

  update public.owner_edit_log set reverted_at = now(), reverted_by = auth.uid() where id = l.id;
  insert into public.audit_log (actor, action, table_name, clinic_id, details)
    values (auth.uid(), 'owner_edit_reverted', 'profile_overrides', l.clinic_id, jsonb_build_object('field', l.field, 'log_id', l.id));
end;
$$;
revoke all on function public.admin_revert_owner_edit(uuid) from public, anon, authenticated;
grant execute on function public.admin_revert_owner_edit(uuid) to authenticated;

-- ================================================================ TEST PLAN (posle primene)
-- Pomoćno: nalozi u Supabase Authentication; "potvrđen" = Confirm email uključen i link otvoren (email_confirmed_at postavljen).
--  A) claim_clinic_now (prijavljen korisnik, preko stranice preuzmi.html ili rpc):
--   1) nepotvrđen nalog                                  => greška email_not_confirmed, claims bez novog reda
--   2) potvrđen nalog, p_attested = false                => attestation_required
--   3) nepoznat id ('xyz', 'imp-', neobjavljena 'nova-…') => invalid_clinic
--   4) potvrđen nalog, uvezena ordinacija, attested=true  => status verified, claims.valid_until = claimed_at + 6 meseci,
--                                                            claims.plan, consent_version i attested_at upisani, audit_log red
--   5) isti nalog ponovo                                  => already:true, bez novog reda
--   6) drugi nalog, ista ordinacija                       => clinic_already_claimed
--   7) 6. ordinacija istog naloga                         => claim_limit_verified (ili claim_limit_24h posle 5 zahteva)
--   8) nalog sa starim otvorenim (pending) zahtevom       => taj zahtev postaje verified (bez duplikata)
--   9) nalog kome je claim za tu ordinaciju opozvan (revoked) => access_revoked
--  B) claim_new_clinics_by_email:
--   1) nova ordinacija objavljena, contact_email = e-adresa potvrđenog naloga, consent_version '…-ovl' => claimed [id]
--   2) ista, ali consent_version bez '-ovl' (stara prijava)                                           => ništa (ide preko "Potvrdi vlasnika")
--   3) status pending/rejected u new_clinics                                                          => ništa
--   4) nepotvrđen nalog ili druga e-adresa                                                            => ništa
--   5) ordinacija sa ranije opozvanim (revoked) claim-om                                              => ništa
--  C) istorija izmena: kao vlasnik izmeni telefon, opis, usluge, cenovnik u izmena-profila.html
--   1) admin_list_owner_edits vraća po jedan red po izmenjenom polju, sa starom i novom vrednošću i e-adresom naloga
--   2) admin_revert_owner_edit(id) vraća staru vrednost u profile_overrides, red dobija reverted_at; ponovni poziv nema efekta
--   3) vraćanje starije izmene dok postoji novija neponištena istog polja => newer_edit_exists
--   4) vraćanje ne pravi novi red u owner_edit_log (skip flag)
--   5) obični korisnik ne može da pozove admin_* funkcije (not_admin) niti da čita owner_edit_log
