-- Grafikon poseta po danima (admin, tab Posete). NIJE PRIMENJENO. Pokreće se posle migracije 90 (statistika), ručno u Supabase
-- SQL editoru, na pregled. Ne koristi se nikakav tajni ključ u klijentu. Postojeće funkcije i tabele se NE menjaju.
--
-- Šta se pravi:
--   admin_stats_daily(p_days int default 30, p_clinic_id text default null) -> jedan red po danu:
--     dan date, pregledi int, pozivi int, ordinacija int (broj različitih ordinacija sa aktivnošću tog dana).
--   - Samo is_admin() (isto kao admin_clinic_stats), SECURITY DEFINER, search_path = public.
--   - p_days samo 7, 30 ili 90: poslednjih p_days dana zaključno sa danas (dan u Europe/Belgrade, kao u admin_clinic_stats).
--   - Dani bez poseta se vraćaju sa nulama (niz dana se pravi generate_series, pa se spaja sa clinic_stats_daily).
--   - Ako je p_clinic_id zadat, računa se samo ta ordinacija (ordinacija je tada 0 ili 1).
--   - Današnji dan je nepotpun (broji se do sada); to prikazuje admin aplikacija.
--   - Izvršavanje samo za authenticated; revoke za public i anon.

create or replace function public.admin_stats_daily(p_days int default 30, p_clinic_id text default null)
returns table (dan date, pregledi int, pozivi int, ordinacija int)
language plpgsql security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Belgrade')::date;
  v_clinic text := nullif(btrim(coalesce(p_clinic_id, '')), '');
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_days is null or p_days not in (7, 30, 90) then raise exception 'invalid_period' using errcode = 'P0001'; end if;
  if v_clinic is not null and char_length(v_clinic) not between 5 and 200 then
    raise exception 'invalid_clinic' using errcode = 'P0001';
  end if;
  return query
    select days.d,
           coalesce(sum(s.pregledi), 0)::int,
           coalesce(sum(s.pozivi), 0)::int,
           (count(distinct s.clinic_id) filter (where s.pregledi + s.pozivi > 0))::int
      from (select v_today - g.i as d from generate_series(0, p_days - 1) as g(i)) days
      left join public.clinic_stats_daily s
        on s.dan = days.d and (v_clinic is null or s.clinic_id = v_clinic)
     group by days.d
     order by days.d;
end;
$$;
revoke all on function public.admin_stats_daily(int, text) from public, anon, authenticated;
grant execute on function public.admin_stats_daily(int, text) to authenticated;

-- ================================================================ TEST PLAN (posle primene)
-- Uloge: anon, običan prijavljen korisnik, vlasnik, admin. U clinic_stats_daily upisati (kao admin/SQL editor):
--   ('imp-primer-ada', danas, 5, 1), ('imp-primer-ada', danas-2, 3, 0), ('imp-drugi-sid', danas-2, 4, 2), ('imp-drugi-sid', danas-40, 9, 9).
--  1) anon: select admin_stats_daily(30) => permission denied. Običan korisnik i vlasnik => 'not_admin'.
--  2) Admin: admin_stats_daily(7) => tačno 7 redova (danas-6 ... danas), poredani po danu rastuće; admin_stats_daily(30) => 30 redova;
--     admin_stats_daily(90) => 90 redova. Pozivi sa 1, 14, 0, null, -7 => 'invalid_period'. Podrazumevano (bez argumenata) => 30 redova.
--  3) Dani bez upisa imaju pregledi 0, pozivi 0, ordinacija 0 (nema "rupa" u nizu dana).
--  4) danas: pregledi 5, pozivi 1, ordinacija 1. danas-2: pregledi 7, pozivi 2, ordinacija 2. Red za danas-40 postoji samo u (90), ne u (30).
--  5) p_clinic_id = 'imp-primer-ada': danas-2 => pregledi 3, pozivi 0, ordinacija 1; danas => 5, 1, 1; ostali dani nule.
--     p_clinic_id sa nepostojećim id-jem => svi redovi nule (bez greške). p_clinic_id = 'abc' (prekratak) => 'invalid_clinic'.
--     Prazan tekst ili samo razmaci => isto kao bez filtera.
--  6) Zbir pregleda i poziva svih redova (30) = zbir iz clinic_stats_daily za poslednjih 30 dana (kao admin_clinic_stats: pregledi_30).
--  7) Dan je po Europe/Belgrade: oko ponoći (22:30 UTC) poslednji red je već sledeći dan po beogradskom vremenu.
--  8) Postojeće funkcije i tabele su netaknute: admin_clinic_stats(30, null) i dalje radi isto.
