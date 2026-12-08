-- Dorada admin aplikacije: kanal poslednjeg kontakta, brze radnje u kampanji i statistika po proizvoljnom periodu.
-- NIJE PRIMENJENO. Pokreće se posle migracija 1-9, 10, 20, 30, 40, 50, 60, 70, 80 i 90, ručno u Supabase SQL editoru, na pregled.
-- Ne koristi se nikakav tajni ključ u klijentu. Postojeće funkcije (admin_clinic_stats, admin_stats_since, admin_list_outreach, ...) se NE menjaju.
--
-- Šta se menja:
--   1) clinic_outreach.last_channel ('viber' | 'mejl' | 'poziv'): kanal poslednjeg kontakta. Postojeći redovi dobijaju NULL.
--      (Čita se direktno iz tabele, koju admin već čita preko RLS-a; admin_list_outreach ostaje isti.)
--   2) admin_outreach_action(p_clinic_id, p_action, p_channel): brze radnje sa kartice, samo is_admin():
--        'poslata'       -> status 'kontaktirana', kanal obavezan, last_contact_at = sada
--        'odgovorila'    -> status 'zainteresovana',                last_contact_at = sada (kanal se čuva ako je poslat)
--        'odbila'        -> status 'odbila',                        last_contact_at = sada
--        'nema_odgovora' -> status 'nema_odgovora',                 last_contact_at ostaje kakav je bio (to nije novi kontakt)
--      Ne dira belešku ni datum sledećeg kontakta. Okidač clinic_outreach_touch ostaje isti.
--   3) admin_clinic_stats_range(p_from, p_to, p_city): pregledi i pozivi u opsegu [p_from, p_to] (oba kraja uključena), plus pregledi i
--      pozivi u poslednjih 7 dana (trend), status profila, javni telefon i naziv/grad novih ordinacija, i status kampanje
--      (status, datum sledećeg kontakta, datum i kanal poslednjeg kontakta). p_from NULL = od prvog dana brojanja, p_to NULL = danas.
--      Vraća samo ordinacije sa bar jednim pregledom ili pozivom u opsegu. Podaci u clinic_stats_daily se nikada ne brišu ovde ni nigde.
-- Naziv, grad i telefon uvezenih ordinacija nisu u bazi (NULL); admin aplikacija ih spaja iz statičkih podataka, kao i do sada.

-- ---------------------------------------------------------------- 1) kanal
alter table public.clinic_outreach
  add column last_channel text check (last_channel is null or last_channel in ('viber', 'mejl', 'poziv'));

-- ---------------------------------------------------------------- 2) brze radnje u kampanji
create or replace function public.admin_outreach_action(p_clinic_id text, p_action text, p_channel text default null)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_status text;
  v_prev   timestamptz;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_clinic_id is null or p_clinic_id !~ '^(imp|nova)-[a-z0-9-]{3,190}$' then raise exception 'invalid_clinic' using errcode = 'P0001'; end if;
  v_status := case p_action
                when 'poslata' then 'kontaktirana'
                when 'odgovorila' then 'zainteresovana'
                when 'odbila' then 'odbila'
                when 'nema_odgovora' then 'nema_odgovora'
                else null end;
  if v_status is null then raise exception 'invalid_action' using errcode = 'P0001'; end if;
  if p_channel is not null and p_channel not in ('viber', 'mejl', 'poziv') then raise exception 'invalid_channel' using errcode = 'P0001'; end if;
  if p_action = 'poslata' and p_channel is null then raise exception 'invalid_channel' using errcode = 'P0001'; end if;

  select o.last_contact_at into v_prev from public.clinic_outreach o where o.clinic_id = p_clinic_id;

  insert into public.clinic_outreach(clinic_id, status, last_channel)
    values (p_clinic_id, v_status, p_channel)
    on conflict (clinic_id) do update
      set status = excluded.status,
          last_channel = coalesce(excluded.last_channel, public.clinic_outreach.last_channel);

  -- okidač je (kad se status promeni) postavio last_contact_at = sada; ovde se to ispravlja prema radnji
  if p_action in ('poslata', 'odgovorila', 'odbila') then
    update public.clinic_outreach set last_contact_at = now() where clinic_id = p_clinic_id;
  else
    update public.clinic_outreach set last_contact_at = v_prev where clinic_id = p_clinic_id;
  end if;
end;
$$;
revoke all on function public.admin_outreach_action(text, text, text) from public, anon, authenticated;
grant execute on function public.admin_outreach_action(text, text, text) to authenticated;

-- ---------------------------------------------------------------- 3) statistika po periodu
create or replace function public.admin_clinic_stats_range(p_from date default null, p_to date default null, p_city text default null)
returns table (
  clinic_id text, naziv text, grad text, telefon text,
  pregledi int, pozivi int, pregledi_7 int, pozivi_7 int,
  status_profila text, outreach_status text, next_contact_at date, last_contact_at timestamptz, last_channel text
)
language plpgsql security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Belgrade')::date;
  v_from  date;
  v_to    date;
  v_slug  text := case when p_city is null or btrim(p_city) = '' then null else public.new_clinic_slug(p_city) end;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  v_to   := coalesce(p_to, v_today);
  v_from := coalesce(p_from, (select min(s.dan) from public.clinic_stats_daily s), v_today);
  if v_from > v_to or v_to - v_from > 3660 then raise exception 'invalid_range' using errcode = 'P0001'; end if;
  return query
    with agg as (
      select s.clinic_id,
             coalesce(sum(s.pregledi) filter (where s.dan between v_from and v_to), 0)::int as pr,
             coalesce(sum(s.pozivi)   filter (where s.dan between v_from and v_to), 0)::int as po,
             coalesce(sum(s.pregledi) filter (where s.dan > v_today - 7), 0)::int           as pr7,
             coalesce(sum(s.pozivi)   filter (where s.dan > v_today - 7), 0)::int           as po7
        from public.clinic_stats_daily s
       where s.dan between least(v_from, v_today - 7) and greatest(v_to, v_today)
       group by s.clinic_id)
    select a.clinic_id, n.naziv, n.grad, n.telefon,
           a.pr, a.po, a.pr7, a.po7,
           case when exists (select 1 from public.claims c where c.clinic_id = a.clinic_id and c.status = 'verified')
                  then case when public.profile_is_active(a.clinic_id) then 'profil_plus' else 'istekao' end
                when exists (select 1 from public.claims c where c.clinic_id = a.clinic_id and c.status = 'pending')
                  then 'na_cekanju'
                else 'osnovni' end,
           o.status, o.next_contact_at, o.last_contact_at, o.last_channel
      from agg a
      left join public.new_clinics n on n.clinic_id = a.clinic_id and n.status = 'published'
      left join public.clinic_outreach o on o.clinic_id = a.clinic_id
     where (a.pr > 0 or a.po > 0)
       and (v_slug is null
            or lower(n.grad) = lower(p_city)
            or (n.clinic_id is null and a.clinic_id ~ ('-' || v_slug || '(-[0-9]+)?$')))
     order by a.pr desc, a.po desc, a.clinic_id
     limit 5000;
end;
$$;
revoke all on function public.admin_clinic_stats_range(date, date, text) from public, anon, authenticated;
grant execute on function public.admin_clinic_stats_range(date, date, text) to authenticated;

-- ================================================================ TEST PLAN (posle primene)
-- Uloge: anon, običan authenticated, admin (u admin_users).
--  1) clinic_outreach.last_channel postoji; ranije redovi imaju NULL; vrednost van ('viber','mejl','poziv') => CHECK greška.
--  2) admin_outreach_action (admin):
--       ('imp-primer-ada','poslata','viber')   => status 'kontaktirana', last_channel 'viber', last_contact_at = sada (i kad je status već bio kontaktirana).
--       ('imp-primer-ada','poslata', null)      => 'invalid_channel';  ('...','poslata','sms') => 'invalid_channel';  ('...','nesto') => 'invalid_action'.
--       ('imp-primer-ada','odgovorila')         => 'zainteresovana', last_contact_at = sada, kanal ostaje 'viber'.
--       ('imp-primer-ada','nema_odgovora')      => status 'nema_odgovora', last_contact_at NEPROMENJEN, kanal ostaje.
--       ('imp-primer-ada','odbila')             => 'odbila', last_contact_at = sada.
--       Na ordinaciji bez reda u clinic_outreach: 'poslata' pravi red; 'nema_odgovora' pravi red sa last_contact_at NULL.
--       Beleška i next_contact_at se ne menjaju. Neispravan id ('abc') => 'invalid_clinic'. Neadmin/anon => 'not_admin' / permission denied.
--  3) admin_clinic_stats_range(null, null, null) => sve ordinacije sa aktivnošću od prvog dana brojanja do danas.
--       Ograničen opseg (p_from/p_to) računa samo dane unutar opsega (oba kraja uključena); pregledi_7/pozivi_7 su uvek poslednjih 7 dana.
--       p_from > p_to ili opseg duži od 3660 dana => 'invalid_range'. Neadmin/anon => odbijeno.
--       Ordinacija bez aktivnosti u opsegu se ne vraća. status_profila, outreach_status, next_contact_at, last_contact_at, last_channel su popunjeni.
--       p_city kao u admin_clinic_stats (nove po gradu iz baze, uvezene po završetku id-ja; admin aplikacija dodatno filtrira).
--  4) Postojeće funkcije rade kao ranije (admin_clinic_stats, admin_stats_since, admin_list_outreach); clinic_stats_daily nema nikakvo brisanje.
--  5) get_advisors (security i performance) posle primene: nema novih upozorenja.
