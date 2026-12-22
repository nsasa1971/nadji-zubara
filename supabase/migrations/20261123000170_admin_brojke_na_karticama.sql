-- Migracija 170: admin_clinic_stats_bulk(p_clinic_ids text[], p_days int default 30)
-- NIJE PRIMENJENO. Pokreće se ručno u Supabase SQL editoru, na pregled, posle migracije 90 (statistika).
-- Ne koristi se nikakav tajni ključ u klijentu. Postojeće funkcije i tabele se NE menjaju.
--
-- ZAŠTO: kad je admin prijavljen, kartice ordinacija (pretraga, stranice gradova i opština) prikazuju broj pregleda i poziva
-- za poslednjih 30 dana. Jedan poziv za sve kartice na ekranu (ne po jedan za svaku).
--
-- Šta radi:
--   - vraća (clinic_id, pregledi, pozivi) = zbir iz clinic_stats_daily za poslednjih p_days dana, samo za prosleđene id-jeve;
--   - poslednjih p_days dana zaključno sa danas, dan po Europe/Belgrade (isto kao admin_stats_daily i admin_clinic_stats);
--   - ordinacije bez redova u tabeli se ne vraćaju (klijent to tumači kao 0 i 0);
--   - samo is_admin(); SECURITY DEFINER; search_path = public; najviše 200 id-jeva; p_days od 1 do 365;
--   - izvršavanje samo za authenticated, revoke za public i anon.

create or replace function public.admin_clinic_stats_bulk(p_clinic_ids text[], p_days int default 30)
returns table (clinic_id text, pregledi bigint, pozivi bigint)
language plpgsql security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Belgrade')::date;
  v_ids text[];
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_days is null or p_days < 1 or p_days > 365 then raise exception 'invalid_period' using errcode = 'P0001'; end if;
  if p_clinic_ids is null then return; end if;
  if coalesce(array_length(p_clinic_ids, 1), 0) > 200 then raise exception 'too_many_ids' using errcode = 'P0001'; end if;
  select coalesce(array_agg(distinct x), '{}') into v_ids from unnest(p_clinic_ids) as t(x) where x is not null;
  if coalesce(array_length(v_ids, 1), 0) = 0 then return; end if;
  return query
    select s.clinic_id, sum(s.pregledi)::bigint, sum(s.pozivi)::bigint
      from public.clinic_stats_daily s
     where s.clinic_id = any (v_ids)
       and s.dan > v_today - p_days
       and s.dan <= v_today
     group by s.clinic_id;
end;
$$;
revoke all on function public.admin_clinic_stats_bulk(text[], int) from public, anon, authenticated;
grant execute on function public.admin_clinic_stats_bulk(text[], int) to authenticated;

-- ================================================================ TEST PLAN (posle primene)
-- U clinic_stats_daily upisati (kao admin/SQL editor):
--   ('imp-primer-ada', danas, 5, 1), ('imp-primer-ada', danas-2, 3, 0), ('imp-drugi-sid', danas-2, 4, 2), ('imp-drugi-sid', danas-40, 9, 9).
--  1) anon: select admin_clinic_stats_bulk(array['imp-primer-ada']) => permission denied. Običan korisnik i vlasnik => 'not_admin'.
--  2) Admin: bulk(array['imp-primer-ada','imp-drugi-sid'], 30) => imp-primer-ada 8 pregleda i 1 poziv, imp-drugi-sid 4 i 2
--     (red od pre 40 dana se ne računa). Sa p_days = 90 => imp-drugi-sid 13 i 11.
--  3) Ordinacija bez redova (npr. 'imp-nema-redova') ne dolazi u rezultat (nema greške).
--  4) Granica: p_days = 1 => samo današnji dan; red od pre 29 dana ulazi u 30, a od pre 30 dana ne ulazi.
--  5) p_days: 0, 366, -1, null => 'invalid_period'; 1 i 365 prolaze.
--  6) Ulaz: null => prazan rezultat; '{}' => prazan rezultat; 201 id-jeva => 'too_many_ids'; tačno 200 prolazi; duplikati i null u nizu
--     ne smetaju (jedan red po ordinaciji).
--  7) Dan je po Europe/Belgrade: oko ponoći (22:30 UTC) „danas“ je već sledeći dan po beogradskom vremenu.
--  8) Zbir svih redova za sve ordinacije (30 dana) = zbir pregledi_30 iz admin_clinic_stats(30, null).
--  9) Postojeće funkcije i tabele su netaknute.
