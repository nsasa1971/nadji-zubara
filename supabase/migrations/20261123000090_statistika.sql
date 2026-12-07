-- Anonimna statistika pregleda i poziva po ordinaciji (samo admin vidi). NIJE PRIMENJENO. Pokreće se posle migracija
-- 1-9, 10, 20, 30, 40, 50, 60, 70 i 80, ručno u Supabase SQL editoru, na pregled. Ne koristi se nikakav tajni ključ u klijentu.
--
-- Šta se pravi:
--   1) public.clinic_stats_daily (clinic_id, dan, pregledi, pozivi): jedan red po ordinaciji i danu. Bez ličnih podataka,
--      bez IP adresa, bez identifikatora posetioca. RLS uključen, svi izvori prava oduzeti: nema direktnog čitanja ni upisa
--      (ni za anon, ni za authenticated); čita se samo preko admin_clinic_stats, a piše samo preko dve funkcije ispod.
--   2) public.clinic_stats_rl: pomoćna tabela za ograničenje učestalosti (brojač po minutu, bez ikakvih podataka o posetiocu).
--   3) record_clinic_view(p_clinic_id) i record_clinic_call(p_clinic_id): security definer, dostupne anon i authenticated.
--      Proveravaju oblik id-ja, postojanje (vidi napomenu), ograničenje učestalosti, i uvećavaju brojač za današnji dan.
--      Ne vraćaju ništa i ne javljaju grešku za nepoznat id ili prekoračen limit (nema šta da se otkrije klijentu).
--   4) admin_clinic_stats(p_period, p_city) i admin_stats_since(): samo is_admin().
--
-- NAPOMENA O "id POSTOJI": uvezene ordinacije (id 'imp-...') nisu u bazi, nego u statičkim podacima sajta, pa se za njih proverava
-- samo strogi oblik id-ja ('imp-' + a-z 0-9 crtice). Za 'nova-...' ordinacije proverava se da postoji objavljena u new_clinics.
-- Zloupotreba je ograničena: (a) limit po minutu globalno i po ordinaciji, (b) najviše 4000 različitih ordinacija po danu,
-- (c) admin lista prikazuje samo id-jeve koje poznaje iz statičkih podataka sajta (ostalo se ignoriše).
-- Ako želiš strožu proveru, spisak od 2.560 id-jeva može da se unese u posebnu tabelu (oko 150 KB SQL-a).
--
-- NAPOMENA O statusu profila: u bazi "potvrđen profil" i "Profil+" su isto stanje (verifikovan zahtev čiji je rok aktivan).
-- Zato admin_clinic_stats vraća: 'osnovni' (nema verifikovanog zahteva), 'na_cekanju' (zahtev čeka), 'profil_plus' (potvrđen i aktivan),
-- 'istekao' (potvrđen, ali je rok istekao pa se javno prikazuje osnovni profil).
-- Naziv, grad i telefon uvezenih ordinacija nisu u bazi (vraćaju se kao NULL); admin aplikacija ih spaja iz statičkih podataka,
-- isto kao u tabu Kampanja. Za 'nova-...' ordinacije vraćaju se iz new_clinics.

-- ---------------------------------------------------------------- tabele
create table public.clinic_stats_daily (
  clinic_id text not null check (char_length(clinic_id) between 5 and 200),
  dan       date not null,
  pregledi  int  not null default 0 check (pregledi >= 0),
  pozivi    int  not null default 0 check (pozivi >= 0),
  primary key (clinic_id, dan)
);
create index clinic_stats_daily_dan_idx on public.clinic_stats_daily (dan);
comment on table public.clinic_stats_daily is 'Anonimni dnevni brojači pregleda i poziva po ordinaciji. Bez ličnih podataka; samo admin (preko RPC).';
alter table public.clinic_stats_daily enable row level security;
revoke all on public.clinic_stats_daily from public, anon, authenticated;

create table public.clinic_stats_rl (
  kind      text        not null check (kind in ('view', 'call')),
  clinic_id text        not null,      -- '*' = globalni brojač
  minute    timestamptz not null,
  n         int         not null default 0,
  primary key (kind, clinic_id, minute)
);
alter table public.clinic_stats_rl enable row level security;
revoke all on public.clinic_stats_rl from public, anon, authenticated;

-- ---------------------------------------------------------------- unutrašnja funkcija (nije dostupna klijentu)
create or replace function public.clinic_stats_record(p_clinic_id text, p_kind text)
returns void
language plpgsql security definer
set search_path = public
as $$
declare
  v_day   date := (now() at time zone 'Europe/Belgrade')::date;
  v_min   timestamptz := date_trunc('minute', now());
  v_n     int;
  v_glob  int := case p_kind when 'view' then 600 else 300 end;     -- po minutu, ukupno
  v_per   int := case p_kind when 'view' then 40  else 15  end;     -- po minutu, po ordinaciji
begin
  if p_kind not in ('view', 'call') or p_clinic_id is null then return; end if;
  -- oblik id-ja
  if p_clinic_id !~ '^(imp|nova)-[a-z0-9-]{3,190}$' then return; end if;
  -- nova ordinacija mora da postoji i da bude objavljena
  if p_clinic_id like 'nova-%'
     and not exists (select 1 from public.new_clinics n where n.clinic_id = p_clinic_id and n.status = 'published') then
    return;
  end if;

  -- ograničenje učestalosti: globalno pa po ordinaciji (brojač se uvećava i kad je prekoračen)
  insert into public.clinic_stats_rl(kind, clinic_id, minute, n) values (p_kind, '*', v_min, 1)
    on conflict (kind, clinic_id, minute) do update set n = public.clinic_stats_rl.n + 1
    returning n into v_n;
  if v_n > v_glob then return; end if;
  insert into public.clinic_stats_rl(kind, clinic_id, minute, n) values (p_kind, p_clinic_id, v_min, 1)
    on conflict (kind, clinic_id, minute) do update set n = public.clinic_stats_rl.n + 1
    returning n into v_n;
  if v_n > v_per then return; end if;

  -- nov red za današnji dan samo dok različitih ordinacija nema previše (zaštita od izmišljenih id-jeva)
  if not exists (select 1 from public.clinic_stats_daily where clinic_id = p_clinic_id and dan = v_day)
     and (select count(*) from public.clinic_stats_daily where dan = v_day) >= 4000 then
    return;
  end if;

  insert into public.clinic_stats_daily(clinic_id, dan, pregledi, pozivi)
    values (p_clinic_id, v_day, case when p_kind = 'view' then 1 else 0 end, case when p_kind = 'call' then 1 else 0 end)
    on conflict (clinic_id, dan) do update
      set pregledi = public.clinic_stats_daily.pregledi + case when p_kind = 'view' then 1 else 0 end,
          pozivi   = public.clinic_stats_daily.pozivi   + case when p_kind = 'call' then 1 else 0 end;

  -- povremeno čišćenje starih brojača ograničenja (ne čuvaju se duže od sat vremena)
  if random() < 0.02 then
    delete from public.clinic_stats_rl where minute < now() - interval '1 hour';
  end if;
end;
$$;
revoke all on function public.clinic_stats_record(text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------- javne funkcije (anon)
create or replace function public.record_clinic_view(p_clinic_id text)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  perform public.clinic_stats_record(p_clinic_id, 'view');
end;
$$;
revoke all on function public.record_clinic_view(text) from public, anon, authenticated;
grant execute on function public.record_clinic_view(text) to anon, authenticated;

create or replace function public.record_clinic_call(p_clinic_id text)
returns void
language plpgsql security definer
set search_path = public
as $$
begin
  perform public.clinic_stats_record(p_clinic_id, 'call');
end;
$$;
revoke all on function public.record_clinic_call(text) from public, anon, authenticated;
grant execute on function public.record_clinic_call(text) to anon, authenticated;

-- ---------------------------------------------------------------- admin
-- Po ordinaciji (samo sa aktivnošću u poslednjih 30 dana): pregledi i pozivi za 7 i 30 dana, status profila, javni telefon i
-- naziv/grad (samo nove ordinacije), status u kampanji. p_period (7 ili 30) određuje redosled (najposećenije prvo).
-- p_city (opciono) je grubi filter: nove ordinacije po gradu iz baze, uvezene po završetku id-ja ('...-<slug grada>[-N]');
-- admin aplikacija dodatno filtrira po tačnom gradu iz statičkih podataka.
create or replace function public.admin_clinic_stats(p_period int default 30, p_city text default null)
returns table (
  clinic_id text, naziv text, grad text, telefon text,
  pregledi_7 int, pregledi_30 int, pozivi_7 int, pozivi_30 int,
  status_profila text, outreach_status text, next_contact_at date
)
language plpgsql security definer
set search_path = public
as $$
declare
  v_today date := (now() at time zone 'Europe/Belgrade')::date;
  v_slug  text := case when p_city is null or btrim(p_city) = '' then null else public.new_clinic_slug(p_city) end;
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  if p_period is null or p_period not in (7, 30) then raise exception 'invalid_period' using errcode = 'P0001'; end if;
  return query
    with agg as (
      select s.clinic_id,
             coalesce(sum(s.pregledi) filter (where s.dan > v_today - 7), 0)::int  as p7,
             coalesce(sum(s.pregledi), 0)::int                                      as p30,
             coalesce(sum(s.pozivi)   filter (where s.dan > v_today - 7), 0)::int  as c7,
             coalesce(sum(s.pozivi), 0)::int                                        as c30
        from public.clinic_stats_daily s
       where s.dan > v_today - 30
       group by s.clinic_id)
    select a.clinic_id, n.naziv, n.grad, n.telefon,
           a.p7, a.p30, a.c7, a.c30,
           case when exists (select 1 from public.claims c where c.clinic_id = a.clinic_id and c.status = 'verified')
                  then case when public.profile_is_active(a.clinic_id) then 'profil_plus' else 'istekao' end
                when exists (select 1 from public.claims c where c.clinic_id = a.clinic_id and c.status = 'pending')
                  then 'na_cekanju'
                else 'osnovni' end,
           o.status, o.next_contact_at
      from agg a
      left join public.new_clinics n on n.clinic_id = a.clinic_id and n.status = 'published'
      left join public.clinic_outreach o on o.clinic_id = a.clinic_id
     where v_slug is null
        or lower(n.grad) = lower(p_city)
        or (n.clinic_id is null and a.clinic_id ~ ('-' || v_slug || '(-[0-9]+)?$'))
     order by (case when p_period = 7 then a.p7 else a.p30 end) desc, a.c30 desc, a.clinic_id
     limit 3000;
end;
$$;
revoke all on function public.admin_clinic_stats(int, text) from public, anon, authenticated;
grant execute on function public.admin_clinic_stats(int, text) to authenticated;

-- Od kog dana se broji (prvi dan sa upisom); NULL dok nema nijednog upisa.
create or replace function public.admin_stats_since()
returns date
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  return (select min(dan) from public.clinic_stats_daily);
end;
$$;
revoke all on function public.admin_stats_since() from public, anon, authenticated;
grant execute on function public.admin_stats_since() to authenticated;

-- ================================================================ TEST PLAN (posle primene)
-- Uloge: anon (publishable ključ), običan authenticated, admin (u admin_users). Probne ordinacije: imp-primer-ada (uvezena), nova-... (objavljena).
--  1) Direktan pristup: anon i authenticated: select/insert/update/delete nad clinic_stats_daily i clinic_stats_rl => permission denied
--     (anon) odnosno prazno/odbijeno (authenticated). Admin takođe nema direktan pristup (samo preko RPC).
--  2) anon: rpc/record_clinic_view {"p_clinic_id":"imp-primer-ada"} => 204, red (imp-primer-ada, danas) pregledi = 1; ponovo => 2.
--     record_clinic_call => pozivi raste. Odgovor je prazan (void).
--  3) Neispravan id ('abc', 'imp-', 'IMP-X', id sa razmakom/navodnicima, 'nova-nepostojeca-1234', nova- u status pending) => 204, ali NEMA novog reda.
--  4) Ograničenje: 41. poziv record_clinic_view za isti id u istom minutu se ne broji (pregledi ostaje 40); globalno 601. u minutu isto.
--  5) admin_clinic_stats(30, null) kao admin => red za imp-primer-ada sa pregledi_7/30 i pozivi_7/30, status_profila 'osnovni'; posle verifikovanog
--     zahteva (aktivan rok) 'profil_plus'; posle isteka roka 'istekao'; sa zahtevom na čekanju 'na_cekanju'. outreach_status iz clinic_outreach.
--     Za nova- ordinaciju naziv/grad/telefon iz new_clinics. p_period 5 => 'invalid_period'. Kao neadmin/anon => 'not_admin' / permission denied.
--     p_city='Ada' vraća samo ordinacije čiji id se završava na '-ada' (ili nove iz tog grada).
--  6) admin_stats_since() => datum prvog upisa; NULL na praznoj tabeli; neadmin => 'not_admin'.
--  7) Provera da ništa lično ne ulazi: \d clinic_stats_daily i clinic_stats_rl imaju samo kolone iz opisa; nema IP-a, user_id, user-agent-a.
--  8) get_advisors (security i performance) posle primene: nema novih upozorenja za ove tabele/funkcije osim očekivanog "RLS enabled, no policy"
--     (namerno: pristup samo preko security definer funkcija).
