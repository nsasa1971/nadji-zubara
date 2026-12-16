-- Migracija 160: admin_list_takeovers() — preuzimanja profila (claims, status verified) sa izabranim paketom.
--
-- ZAŠTO: admin treba da vidi nova preuzimanja (naziv, grad, paket, vreme) i značku „Novo“ na tabu Profili.
-- admin_list_claims() ne vraća claims.plan (paket koji je vlasnik izabrao pri preuzimanju), a menjanje
-- postojeće funkcije bi menjalo tip povratne vrednosti. Zato nova, mala, samo-za-čitanje funkcija.
-- Aplikacija radi i bez nje (koristi admin_list_claims('verified'), samo bez paketa).
--
-- Ne menja postojeće funkcije ni tabele.

create or replace function public.admin_list_takeovers(p_limit int default 50)
returns table (
  claim_id uuid, clinic_id text, email text, plan text, method text,
  taken_at timestamptz, valid_until timestamptz
)
language plpgsql security definer
set search_path = public
as $$
begin
  if not public.is_admin() then raise exception 'not_admin' using errcode = 'P0001'; end if;
  return query
    select c.id, c.clinic_id, u.email::text, c.plan, c.method,
           coalesce(c.claimed_at, c.decided_at, c.requested_at), c.valid_until
      from public.claims c
      left join auth.users u on u.id = c.user_id
     where c.status = 'verified'
     order by coalesce(c.claimed_at, c.decided_at, c.requested_at) desc
     limit least(greatest(coalesce(p_limit, 50), 1), 200);
end;
$$;

revoke all on function public.admin_list_takeovers(int) from public, anon, authenticated;
grant execute on function public.admin_list_takeovers(int) to authenticated;

-- ============================================================ TEST PLAN
--  1) običan korisnik (nije admin)                 => not_admin
--  2) anon                                         => permission denied (nema execute)
--  3) admin, bez claim-ova                         => prazan rezultat
--  4) admin, verified + pending + revoked claim    => samo verified, najnoviji prvi
--  5) p_limit: null, 0, -5, 1000                   => 50, 1, 1, 200 redova (najviše)
--  6) claim bez claimed_at                         => taken_at = decided_at ili requested_at
--  7) plan u rezultatu                             => 'osnovni' / 'profil-plus' / null (stari claim-ovi)
