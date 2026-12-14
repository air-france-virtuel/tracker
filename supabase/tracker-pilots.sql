-- À appliquer après chat.sql, avant de distribuer la version qui vérifie les accès.
begin;

create table if not exists public.tracker_pilots (
  pilot_id uuid primary key references public.pilots(id) on delete cascade,
  number bigint generated always as identity unique,
  state text not null default 'pending' check (state in ('pending', 'active', 'suspended'))
);

alter table public.tracker_pilots enable row level security;
revoke all on public.tracker_pilots from public, anon, authenticated;

-- Conserve le lien par UUID avec les vols, réservations et profils existants.
insert into public.tracker_pilots (pilot_id)
select p.id from public.pilots p
where not exists (select 1 from public.tracker_pilots t where t.pilot_id = p.id)
order by p.created_at, p.id
on conflict (pilot_id) do nothing;

create or replace function public.tracker_my_access()
returns table (matricule text, state text, admin boolean)
language plpgsql security definer set search_path = ''
as $$
declare
  pilot uuid := auth.uid();
begin
  if pilot is null or not exists (select 1 from public.pilots p where p.id = pilot) then
    raise exception 'Profil pilote requis' using errcode = '42501';
  end if;

  insert into public.tracker_pilots (pilot_id)
  select pilot where not exists (select 1 from public.tracker_pilots t where t.pilot_id = pilot)
  on conflict (pilot_id) do nothing;

  return query
    select 'LAT' || lpad(t.number::text, greatest(3, length(t.number::text)), '0'),
           case when p.is_admin then 'active' else t.state end, p.is_admin
    from public.tracker_pilots t join public.pilots p on p.id = t.pilot_id
    where t.pilot_id = pilot;
end;
$$;

create or replace function public.tracker_access_list()
returns table (matricule text, pseudo text, state text)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Réservé à la direction' using errcode = '42501';
  end if;

  return query
    select 'LAT' || lpad(t.number::text, greatest(3, length(t.number::text)), '0'), p.pseudo, t.state
    from public.tracker_pilots t join public.pilots p on p.id = t.pilot_id
    where not p.is_admin
    order by case t.state when 'pending' then 0 when 'active' then 1 else 2 end, t.number;
end;
$$;

create or replace function public.tracker_access_set(p_matricule text, p_active boolean)
returns boolean
language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_admin() then
    raise exception 'Réservé à la direction' using errcode = '42501';
  end if;
  if p_matricule is null or p_matricule !~ '^LAT[0-9]{3,19}$' or p_active is null then
    raise exception 'Matricule ou action invalide' using errcode = '22023';
  end if;

  update public.tracker_pilots t
  set state = case when p_active then 'active' else 'suspended' end
  from public.pilots p
  where t.pilot_id = p.id and not p.is_admin
    and 'LAT' || lpad(t.number::text, greatest(3, length(t.number::text)), '0') = p_matricule;
  return found;
end;
$$;

revoke all on function public.tracker_my_access(), public.tracker_access_list(), public.tracker_access_set(text, boolean) from public, anon, authenticated;
grant execute on function public.tracker_my_access(), public.tracker_access_list(), public.tracker_access_set(text, boolean) to authenticated;
commit;
