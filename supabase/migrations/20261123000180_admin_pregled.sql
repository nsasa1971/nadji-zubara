-- Migracija 180: admin Pregled (dashboard). NIJEDNA STAVKA NIJE PRIMENJENA. Pokreće se ručno u Supabase SQL editoru, na pregled,
-- posle migracija 90 (statistika), 10 (istek profila) i 150 (admin_stats_daily). Nikakav tajni ključ se ne koristi u klijentu.
-- Postojeće funkcije i tabele se NE menjaju. Sve se računa agregatima (bez petlji po ordinacijama), osim uvoza (petlja po redovima fajla, najviše 1000).
--
-- Šta se pravi:
--   1) tabela gsc_daily(dan, klikovi, prikazi, pozicija, uvezeno): dnevni Google podaci (Search Console) koje admin ručno uveze iz CSV-a.
--      RLS je uključen, bez ijedne politike, pa nikome osim funkcija ispod nema pristupa (revoke all za public, anon, authenticated).
--   2) admin_import_gsc(p_rows jsonb): upsert po danu; najviše 1000 redova; validacija tipova i datuma; vraća broj upisanih redova.
--   3) admin_gsc_daily(p_days int default 90): dani i klikovi/prikazi za poslednjih p_days (1 do 365).
--   4) admin_overview(p_days int default 30): jedan poziv za kartice i velike brojke Pregleda, jsonb.
-- Sve funkcije: samo is_admin(), SECURITY DEFINER, search_path = public, execute samo za authenticated (revoke za public i anon).
--
-- Definicije koje se koriste (iste kao u migraciji 10 i 160):
--   vlasnik            = ordinacija sa claims.status = 'verified' (najviše jedan po ordinaciji);
--   Profil+ aktivan    = now() < greatest(valid_until, paid_until) (isto kao profile_is_active);
--   Osnovni sa vlasnikom = verifikovan zahtev čiji je rok istekao.
--   Vreme preuzimanja  = coalesce(claimed_at, decided_at, requested_at) (isto kao admin_list_takeovers).
--   Period "poslednjih p_days dana" = p_days dana zaključno sa danas, dan po Europe/Belgrade (isto kao admin_stats_daily i admin_clinic_stats_bulk);
--   prethodni period = p_days dana pre toga.
--   Vlasnici i Profil+ "pre p_days dana" se računaju iz istih zahteva: vlasnik je postojao ako je preuzet do tog trenutka; Profil+ je bio
--   aktivan ako je tada važio rok. Približno: kasnije ručne izmene roka (paid_until) se ne vide unazad.

-- ------------------------------------------------------------------------------------------------ 1) tabela
create table public.gsc_daily (
  dan      date primary key,
  klikovi  int not null check (klikovi >= 0),
  prikazi  int not null check (prikazi >= 0),
  pozicija numeric check (pozicija is null or (pozicija >= 0 and pozicija <= 1000)),
  uvezeno  timestamptz not null default now()
);
comment on table public.gsc_daily is 'Dnevni Google podaci (klikovi, prikazi, prosečna pozicija) uvezeni ručno iz Search Console CSV-a. Google dani su po pacifičkom vremenu.';
alter table public.gsc_daily enable row level security;
revoke all on public.gsc_daily from public, anon, authenticated;

-- ------------------------------------------------------------------------------------------------ 2) uvoz
create or replace function public.admin_import_gsc(p_rows jsonb)
returns int
language plpgsql security definer
set search_path = public
as $$
declare
  r jsonb;
  v_n int := 0;
  v_dan date;
  v_kl numeric;
  v_pr numeric;
  v_po numeric;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_rows is null or jsonb_typeof(p_rows) <> 'array' then raise exception 'invalid_rows' using errcode = 'P0001'; end if;
  if jsonb_array_length(p_rows) > 1000 then raise exception 'too_many_rows' using errcode = 'P0001'; end if;
  for r in select * from jsonb_array_elements(p_rows) loop
    if jsonb_typeof(r) is distinct from 'object'
       or jsonb_typeof(r->'dan') is distinct from 'string' or coalesce((r->>'dan') !~ '^\d{4}-\d{2}-\d{2}$', true)
       or jsonb_typeof(r->'klikovi') is distinct from 'number' or jsonb_typeof(r->'prikazi') is distinct from 'number'
       or (r ? 'pozicija' and jsonb_typeof(r->'pozicija') not in ('number', 'null')) then
      raise exception 'invalid_row' using errcode = 'P0001';
    end if;
    begin
      v_dan := (r->>'dan')::date;     -- odbija nepostojeće datume (npr. 2026-02-31)
    exception when others then
      raise exception 'invalid_row' using errcode = 'P0001';
    end;
    v_kl := (r->>'klikovi')::numeric;
    v_pr := (r->>'prikazi')::numeric;
    v_po := case when jsonb_typeof(r->'pozicija') = 'number' then (r->>'pozicija')::numeric else null end;
    if v_dan < date '2015-01-01' or v_dan > (now() at time zone 'Europe/Belgrade')::date + 1
       or v_kl <> floor(v_kl) or v_kl < 0 or v_kl > 100000000
       or v_pr <> floor(v_pr) or v_pr < 0 or v_pr > 1000000000
       or (v_po is not null and (v_po < 0 or v_po > 1000)) then
      raise exception 'invalid_row' using errcode = 'P0001';
    end if;
    insert into public.gsc_daily as g (dan, klikovi, prikazi, pozicija, uvezeno)
      values (v_dan, v_kl::int, v_pr::int, v_po, now())
      on conflict (dan) do update
        set klikovi = excluded.klikovi, prikazi = excluded.prikazi, pozicija = excluded.pozicija, uvezeno = now();
    v_n := v_n + 1;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.admin_import_gsc(jsonb) from public, anon, authenticated;
grant execute on function public.admin_import_gsc(jsonb) to authenticated;

-- ------------------------------------------------------------------------------------------------ 3) čitanje Google podataka
create or replace function public.admin_gsc_daily(p_days int default 90)
returns table (dan date, klikovi int, prikazi int, pozicija numeric)
language plpgsql security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Belgrade')::date;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_days is null or p_days < 1 or p_days > 365 then raise exception 'invalid_period' using errcode = 'P0001'; end if;
  return query
    select g.dan, g.klikovi, g.prikazi, g.pozicija
      from public.gsc_daily g
     where g.dan > v_today - p_days and g.dan <= v_today
     order by g.dan;
end;
$$;
revoke all on function public.admin_gsc_daily(int) from public, anon, authenticated;
grant execute on function public.admin_gsc_daily(int) to authenticated;

-- ------------------------------------------------------------------------------------------------ 4) brojke za Pregled
-- Vraća jsonb:
--   days, from, to                       period (od-do, zaključno)
--   views, views_prev, calls, calls_prev   zbirovi za period i za prethodni period iste dužine
--   owners, owners_prev                  ordinacije sa vlasnikom sada i pre p_days dana
--   plus, plus_prev                      aktivan Profil+ sada i pre p_days dana
--   owners_plus, owners_basic            vlasnici sa aktivnim Profil+ / sa isteklim (Osnovni); owners_plus + owners_basic = owners
--   candidates_total, candidates[]       ordinacije sa bar 1 pozivom u periodu a bez vlasnika (najviše 200, najviše poziva prvo)
--   views_no_calls_total, views_no_calls[]  ordinacije sa >= min_views pregleda i 0 poziva u periodu, bez vlasnika (najviše 200)
--   min_views                            prag za prethodnu listu (10)
-- Ukupan broj ordinacija ovde se NE zna (uvezene su u fajlovima sajta), pa raspodelu "bez vlasnika" računa klijent.
create or replace function public.admin_overview(p_days int default 30)
returns jsonb
language plpgsql security definer
set search_path = public
as $$
declare
  c_min_views constant int := 10;
  v_today date := (now() at time zone 'Europe/Belgrade')::date;
  v_from date;
  v_pfrom date;
  v_now timestamptz := now();
  v_then timestamptz;
  v_views bigint; v_calls bigint; v_pviews bigint; v_pcalls bigint;
  v_owners int; v_owners_prev int; v_plus int; v_plus_prev int;
  v_cand jsonb; v_cand_n int; v_vnc jsonb; v_vnc_n int;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_days is null or p_days < 1 or p_days > 365 then raise exception 'invalid_period' using errcode = 'P0001'; end if;
  v_from := v_today - p_days + 1;
  v_pfrom := v_from - p_days;
  v_then := v_now - make_interval(days => p_days);

  select coalesce(sum(pregledi) filter (where dan >= v_from), 0), coalesce(sum(pozivi) filter (where dan >= v_from), 0),
         coalesce(sum(pregledi) filter (where dan < v_from), 0),  coalesce(sum(pozivi) filter (where dan < v_from), 0)
    into v_views, v_calls, v_pviews, v_pcalls
    from public.clinic_stats_daily
   where dan >= v_pfrom and dan <= v_today;

  select count(*)::int,
         (count(*) filter (where v.until > v_now))::int,
         (count(*) filter (where v.t <= v_then))::int,
         (count(*) filter (where v.t <= v_then and v.until > v_then))::int
    into v_owners, v_plus, v_owners_prev, v_plus_prev
    from (select coalesce(c.claimed_at, c.decided_at, c.requested_at) as t, greatest(c.valid_until, c.paid_until) as until
            from public.claims c where c.status = 'verified') v;

  with cur as (
    select s.clinic_id, sum(s.pregledi)::bigint as v, sum(s.pozivi)::bigint as c
      from public.clinic_stats_daily s
     where s.dan >= v_from and s.dan <= v_today
     group by s.clinic_id
  ), free as (
    select cur.clinic_id, cur.v, cur.c from cur
     where not exists (select 1 from public.claims cl where cl.clinic_id = cur.clinic_id and cl.status = 'verified')
  )
  select
    (select count(*) from free where c >= 1)::int,
    (select coalesce(jsonb_agg(jsonb_build_object('clinic_id', x.clinic_id, 'pregledi', x.v, 'pozivi', x.c) order by x.c desc, x.v desc, x.clinic_id), '[]'::jsonb)
       from (select * from free where c >= 1 order by c desc, v desc, clinic_id limit 200) x),
    (select count(*) from free where c = 0 and v >= c_min_views)::int,
    (select coalesce(jsonb_agg(jsonb_build_object('clinic_id', x.clinic_id, 'pregledi', x.v, 'pozivi', x.c) order by x.v desc, x.clinic_id), '[]'::jsonb)
       from (select * from free where c = 0 and v >= c_min_views order by v desc, clinic_id limit 200) x)
    into v_cand_n, v_cand, v_vnc_n, v_vnc;

  return jsonb_build_object(
    'days', p_days, 'from', v_from, 'to', v_today,
    'views', v_views, 'views_prev', v_pviews, 'calls', v_calls, 'calls_prev', v_pcalls,
    'owners', v_owners, 'owners_prev', v_owners_prev, 'plus', v_plus, 'plus_prev', v_plus_prev,
    'owners_plus', v_plus, 'owners_basic', v_owners - v_plus,
    'candidates_total', v_cand_n, 'candidates', v_cand,
    'views_no_calls_total', v_vnc_n, 'views_no_calls', v_vnc,
    'min_views', c_min_views
  );
end;
$$;
revoke all on function public.admin_overview(int) from public, anon, authenticated;
grant execute on function public.admin_overview(int) to authenticated;

-- ================================================================ TEST PLAN (posle primene)
-- Uloge: anon, običan prijavljen korisnik, vlasnik, admin. Pripremiti (kao admin/SQL editor):
--   clinic_stats_daily: ('imp-a', danas, 20, 3), ('imp-a', danas-5, 10, 0), ('imp-b', danas-2, 12, 0), ('imp-c', danas-40, 50, 5),
--                       ('imp-d', danas-35, 8, 1), ('imp-v', danas, 7, 2)   [imp-c je van oba perioda za 30; imp-d je u prethodnom periodu]
--   claims: verifikovan zahtev za 'imp-v' (claimed_at pre 10 dana, valid_until za 5 meseci); verifikovan za 'imp-o' (claimed_at pre 45 dana,
--           valid_until pre 10 dana, paid_until null) => owners=2, plus=1 (imp-v), owners_basic=1, owners_prev=1 (imp-o), plus_prev=1 (imp-o je tada bio aktivan).
--  1) Prava: anon => permission denied za sve tri funkcije; običan korisnik i vlasnik => 'not_admin'. gsc_daily se ne može čitati ni
--     pisati direktno (anon, authenticated => permission denied for table).
--  2) admin_overview(30): period je danas-29 ... danas: views = 20+10+12+7 = 49, calls = 3+0+0+2 = 5.
--     Prethodni period je danas-59 ... danas-30: views_prev = 50+8 = 58, calls_prev = 5+1 = 6 (imp-c i imp-d). Periodi se ne preklapaju.
--  3) candidates (bez vlasnika, bar 1 poziv u periodu): imp-a (3 poziva, 30 pregleda). imp-v ima vlasnika, pa ga nema. candidates_total = 1.
--  4) views_no_calls (>= 10 pregleda i 0 poziva, bez vlasnika): imp-b (12). imp-a nije (ima pozive). views_no_calls_total = 1; min_views = 10.
--  5) Sortiranje listi: candidates po pozivima pa pregledima opadajuće; views_no_calls po pregledima opadajuće. Najviše 200 stavki po listi,
--     a *_total broji sve.
--  6) p_days: 0, 366, -1, null => 'invalid_period'; 1 i 365 prolaze. p_days = 7 daje period od tačno 7 dana (danas-6 ... danas).
--  7) Dan je po Europe/Belgrade: oko ponoći (22:30 UTC) "danas" je već sledeći dan po beogradskom vremenu.
--  8) admin_import_gsc: [{"dan":"2026-12-10","klikovi":120,"prikazi":4000,"pozicija":11.2}] => 1; ponovni poziv sa drugim brojevima menja
--     red (upsert, uvezeno se osvežava), count(*) ostaje 1. Redovi: "pozicija": null prolazi, bez "pozicija" prolazi.
--     Odbijaju se ('invalid_row'): izostavljen "dan" ili "klikovi", "dan":"10.12.2026", "dan":"2026-02-31", "klikovi":-1, "klikovi":1.5, "klikovi":"12", "prikazi" izostavljen,
--     pozicija 1001, dan pre 2015 ili posle sutrašnjeg. Ceo poziv se poništava (nijedan red iz neispravnog poziva se ne upisuje).
--     Niz od 1001 reda => 'too_many_rows'; tačno 1000 prolazi; nije niz (objekat, null) => 'invalid_rows'.
--  9) admin_gsc_daily(90): vraća samo dane iz poslednjih 90 dana, rastuće; admin_gsc_daily(0), (366), (null) => 'invalid_period'.
-- 10) Postojeće funkcije i tabele su netaknute: admin_stats_daily(30), admin_clinic_stats_bulk, admin_list_takeovers rade isto.
