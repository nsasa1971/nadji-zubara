-- Admin menja logo ordinacije (dugmad "Zameni logo" i "Vrati prethodni logo"). NIJE PRIMENJENO.
-- Pokreće se posle migracija 70 (logo), 80 i 130, ručno u Supabase SQL editoru, na pregled.
-- Ne koristi se nikakav tajni ključ u klijentu: admin aplikacija radi sa običnim ključem i svojom prijavom,
-- a svaka funkcija u bazi na početku proverava is_admin().
--
-- Šta se menja:
--   1) clinic_images.replaced_at (kada je logo zamenjen), potrebno da bi se znalo koji je "prethodni".
--   2) Storage politika: admin sme da otpremi fajl u bucket clinic-images SAMO na putanju logoa
--      (<clinic_id>/logo-<ime>.jpg|png|webp). Čitanje i brisanje za admina već postoje (migracija 9).
--   3) admin_replace_logo(clinic_id, storage_path) -> text[]:
--        - samo is_admin(); ordinacija mora biti objavljena nova ordinacija ili imati profil (profile_overrides);
--        - fajl mora već da postoji u bucketu (klijent ga prvo otpremi) i putanja mora pripadati toj ordinaciji;
--        - stari odobreni logo postaje 'replaced' (fajl se NE briše, može da se vrati), novi je odmah 'approved';
--        - čuva se najviše 3 zamenjena loga po ordinaciji; stariji prelaze u 'removed' i funkcija vraća njihove
--          putanje da ih admin aplikacija obriše iz bucketa;
--        - zapis u audit_log: ko (actor = auth.uid()), kada (at), koja ordinacija, nova i prethodna putanja.
--        - logo koji je vlasnik poslao na odobrenje (pending) se ne dira.
--   4) admin_restore_previous_logo(clinic_id): najskoriji zamenjeni logo čiji fajl još postoji postaje 'approved',
--      a trenutni prelazi u 'replaced' (pa se može opet vratiti). Zapis u audit_log.
--   5) admin_logo_previous(clinic_ids text[]) -> text[]: koje od datih ordinacija imaju logo koji može da se vrati
--      (jedan poziv za celu listu, da se kartice ne opterećuju).
--   6) admin_logo_history(clinic_id): spisak (trenutni i zamenjeni logo) sa naloga koji je postavio i vremenom.
--   Javno čitanje se NE menja: važe iste politike kao za logo vlasnika (approved + aktivan profil).
--
-- Napomena: logo se javno vidi samo dok ordinacija ima aktivan (preuzet) profil, kao i svaki logo.

-- ---------------------------------------------------------------- 1) kolona
alter table public.clinic_images add column if not exists replaced_at timestamptz;

-- ---------------------------------------------------------------- 2) storage: admin otprema logo
drop policy if exists "clinic-images: admin insert logo" on storage.objects;
create policy "clinic-images: admin insert logo" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'clinic-images'
    and public.is_admin()
    and name ~ '^[A-Za-z0-9._-]+/logo-[A-Za-z0-9._-]+\.(jpe?g|png|webp)$'
  );

-- ---------------------------------------------------------------- pomoćna provera ordinacije
create or replace function public.admin_logo_clinic_ok(p_clinic_id text)
returns boolean
language sql stable security definer
set search_path = public
as $$
  select p_clinic_id is not null and p_clinic_id ~ '^[A-Za-z0-9._-]{1,200}$'
     and (exists (select 1 from public.new_clinics n where n.clinic_id = p_clinic_id and n.status = 'published')
          or exists (select 1 from public.profile_overrides po where po.clinic_id = p_clinic_id));
$$;
revoke all on function public.admin_logo_clinic_ok(text) from public, anon, authenticated;

-- ---------------------------------------------------------------- 3) zameni logo
create or replace function public.admin_replace_logo(p_clinic_id text, p_storage_path text)
returns text[]
language plpgsql security definer
set search_path = public
as $$
declare
  v_prev text;
  v_drop text[] := '{}';
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if not public.admin_logo_clinic_ok(p_clinic_id) then raise exception 'not_found' using errcode = 'P0001'; end if;
  if p_storage_path is null
     or p_storage_path !~ '^[A-Za-z0-9._-]+/logo-[A-Za-z0-9._-]+\.(jpe?g|png|webp)$'
     or split_part(p_storage_path, '/', 1) <> p_clinic_id then
    raise exception 'invalid_input' using errcode = 'P0001';
  end if;
  if not exists (select 1 from storage.objects where bucket_id = 'clinic-images' and name = p_storage_path) then
    raise exception 'file_not_found' using errcode = 'P0001';
  end if;
  if exists (select 1 from public.clinic_images where storage_path = p_storage_path) then
    raise exception 'invalid_input' using errcode = 'P0001';    -- putanja je već iskorišćena
  end if;

  perform pg_advisory_xact_lock(hashtext('logo:' || p_clinic_id));

  select storage_path into v_prev from public.clinic_images
   where clinic_id = p_clinic_id and kind = 'logo' and status = 'approved';

  update public.clinic_images set status = 'replaced', replaced_at = now()
   where clinic_id = p_clinic_id and kind = 'logo' and status = 'approved';

  insert into public.clinic_images (clinic_id, uploaded_by, storage_path, position, status, kind)
  values (p_clinic_id, auth.uid(), p_storage_path, 0, 'approved', 'logo');

  -- čuva se najviše 3 zamenjena loga; stariji se uklanjaju (fajlove briše admin aplikacija)
  with extra as (
    select id, storage_path from public.clinic_images
     where clinic_id = p_clinic_id and kind = 'logo' and status = 'replaced'
     order by coalesce(replaced_at, created_at) desc
     offset 3
  ), gone as (
    update public.clinic_images ci set status = 'removed'
      from extra where ci.id = extra.id
    returning ci.storage_path
  )
  select coalesce(array_agg(storage_path), '{}') into v_drop from gone;

  insert into public.audit_log (actor, action, table_name, clinic_id, details)
  values (auth.uid(), 'ADMIN_REPLACE_LOGO', 'clinic_images', p_clinic_id,
          jsonb_build_object('new_path', p_storage_path, 'previous_path', v_prev));
  return v_drop;
end;
$$;
revoke all on function public.admin_replace_logo(text, text) from public, anon, authenticated;
grant execute on function public.admin_replace_logo(text, text) to authenticated;

-- ---------------------------------------------------------------- 4) vrati prethodni logo
create or replace function public.admin_restore_previous_logo(p_clinic_id text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_prev public.clinic_images%rowtype;
  v_cur text;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if not public.admin_logo_clinic_ok(p_clinic_id) then raise exception 'not_found' using errcode = 'P0001'; end if;

  perform pg_advisory_xact_lock(hashtext('logo:' || p_clinic_id));

  select ci.* into v_prev from public.clinic_images ci
   where ci.clinic_id = p_clinic_id and ci.kind = 'logo' and ci.status = 'replaced'
     and exists (select 1 from storage.objects o where o.bucket_id = 'clinic-images' and o.name = ci.storage_path)
   order by coalesce(ci.replaced_at, ci.created_at) desc
   limit 1
   for update;
  if not found then raise exception 'no_previous_logo' using errcode = 'P0001'; end if;

  select storage_path into v_cur from public.clinic_images
   where clinic_id = p_clinic_id and kind = 'logo' and status = 'approved';

  update public.clinic_images set status = 'replaced', replaced_at = now()
   where clinic_id = p_clinic_id and kind = 'logo' and status = 'approved';
  update public.clinic_images set status = 'approved', replaced_at = null where id = v_prev.id;

  insert into public.audit_log (actor, action, table_name, clinic_id, details)
  values (auth.uid(), 'ADMIN_RESTORE_LOGO', 'clinic_images', p_clinic_id,
          jsonb_build_object('restored_path', v_prev.storage_path, 'replaced_path', v_cur));
end;
$$;
revoke all on function public.admin_restore_previous_logo(text) from public, anon, authenticated;
grant execute on function public.admin_restore_previous_logo(text) to authenticated;

-- ---------------------------------------------------------------- 5) koje ordinacije imaju logo koji može da se vrati
create or replace function public.admin_logo_previous(p_clinic_ids text[])
returns text[]
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_clinic_ids is null or cardinality(p_clinic_ids) > 2000 then raise exception 'invalid_input' using errcode = 'P0001'; end if;
  return coalesce((
    select array_agg(distinct ci.clinic_id)
      from public.clinic_images ci
     where ci.clinic_id = any (p_clinic_ids) and ci.kind = 'logo' and ci.status = 'replaced'
       and exists (select 1 from storage.objects o where o.bucket_id = 'clinic-images' and o.name = ci.storage_path)
  ), '{}');
end;
$$;
revoke all on function public.admin_logo_previous(text[]) from public, anon, authenticated;
grant execute on function public.admin_logo_previous(text[]) to authenticated;

-- ---------------------------------------------------------------- 6) istorija (ko i kada)
create or replace function public.admin_logo_history(p_clinic_id text)
returns table (storage_path text, status text, at timestamptz, by_email text, file_exists boolean)
language plpgsql stable security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  return query
    select ci.storage_path, ci.status,
           coalesce(ci.replaced_at, ci.created_at),
           u.email::text,
           exists (select 1 from storage.objects o where o.bucket_id = 'clinic-images' and o.name = ci.storage_path)
      from public.clinic_images ci
      left join auth.users u on u.id = ci.uploaded_by
     where ci.clinic_id = p_clinic_id and ci.kind = 'logo' and ci.status in ('approved','replaced')
     order by (ci.status = 'approved') desc, coalesce(ci.replaced_at, ci.created_at) desc
     limit 10;
end;
$$;
revoke all on function public.admin_logo_history(text) from public, anon, authenticated;
grant execute on function public.admin_logo_history(text) to authenticated;

-- ================================================================ TEST PLAN (posle primene)
-- Uloge: anon, običan prijavljen korisnik, vlasnik (verifikovan), admin.
--  1) Običan korisnik i vlasnik: admin_replace_logo / admin_restore_previous_logo / admin_logo_previous / admin_logo_history
--     => 'not_admin'. anon => permission denied. Upload u bucket na 'X/logo-1.webp' kao običan korisnik => odbijeno.
--  2) Admin: upload 'X/logo-a.webp' (X = objavljena nova ordinacija) uspeva; upload na 'X/slika.webp' (bez 'logo-') => odbijeno politikom.
--  3) admin_replace_logo('X','X/logo-a.webp') => {} ; red je kind logo, status approved, uploaded_by = admin; audit_log ima
--     ADMIN_REPLACE_LOGO sa actor = admin i vremenom. Nepostojeća ordinacija => 'not_found'. Putanja druge ordinacije
--     ('Y/logo-a.webp' za 'X') => 'invalid_input'. Putanja bez fajla u bucketu => 'file_not_found'. Ista putanja dvaput => 'invalid_input'.
--  4) Zamena: upload 'X/logo-b.webp', admin_replace_logo => {}; logo-a je 'replaced' (replaced_at popunjen), fajl logo-a i dalje postoji;
--     logo-b je 'approved'; javno (anon, aktivan profil) se vidi samo logo-b.
--  5) admin_logo_previous(array['X','Y']) => {X}. admin_restore_previous_logo('X') => logo-a 'approved', logo-b 'replaced'; audit ima
--     ADMIN_RESTORE_LOGO. Ponovo => vraća logo-b (može napred-nazad). Ordinacija bez zamenjenog loga => 'no_previous_logo'.
--  6) Ako je fajl zamenjenog loga obrisan iz bucketa, admin_logo_previous ga ne računa i restore ga preskače.
--  7) Limit: posle 4. zamene najstariji zamenjeni logo postaje 'removed' i njegova putanja je u rezultatu admin_replace_logo.
--  8) Logo vlasnika na čekanju (pending + pending_changes) ostaje netaknut posle admin zamene; admin_review_logo i dalje radi.
--  9) Istek profila: logo koji je admin postavio ne vidi se javno (isto pravilo kao za sve slike).
