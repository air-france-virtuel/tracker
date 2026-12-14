\set ON_ERROR_STOP on
create role anon;
create role authenticated;
create schema auth;
create table auth.users (id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$
  select nullif(current_setting('app.test_uid', true), '')::uuid
$$;
grant usage on schema auth to authenticated;
grant execute on function auth.uid() to authenticated;
create publication supabase_realtime;
\ir ../supabase/chat.sql

insert into auth.users (id)
values ('00000000-0000-0000-0000-000000000001'),
       ('00000000-0000-0000-0000-000000000002'),
       ('00000000-0000-0000-0000-000000000003');
insert into public.pilots (id, pseudo, is_admin, created_at)
values ('00000000-0000-0000-0000-000000000001', 'Direction', true, '2026-01-01'),
       ('00000000-0000-0000-0000-000000000002', 'Pilote existant', false, '2026-02-01');
\ir ../supabase/tracker-pilots.sql

set role authenticated;
set app.test_uid = '00000000-0000-0000-0000-000000000002';
do $$
begin
  if (select state from public.tracker_my_access()) is distinct from 'pending' then
    raise exception 'Le pilote existant doit être en attente';
  end if;
  if (select matricule from public.tracker_my_access()) is distinct from 'LAT002' then
    raise exception 'Matricule existant invalide';
  end if;
  begin
    perform public.tracker_access_set('LAT002', true);
    raise exception 'Un pilote a pu s’activer';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.tracker_access_list();
    raise exception 'Un pilote a pu lister les accès';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.tracker_pilots set state = 'active';
    raise exception 'Un pilote a pu écrire dans la table des accès';
  exception when insufficient_privilege then null;
  end;
end;
$$;

set app.test_uid = '00000000-0000-0000-0000-000000000003';
insert into public.pilots (id,pseudo) values (auth.uid(),'Nouveau pilote');
do $$
begin
  if (select state from public.tracker_my_access()) is distinct from 'pending' then
    raise exception 'Le nouveau pilote doit être en attente';
  end if;
  if (select matricule from public.tracker_my_access()) is distinct from 'LAT003' then
    raise exception 'Les vérifications récurrentes ne doivent pas consommer de matricule';
  end if;
end;
$$;

set app.test_uid = '00000000-0000-0000-0000-000000000001';
do $$
begin
  if (select state from public.tracker_my_access()) is distinct from 'active' then
    raise exception 'La Direction doit pouvoir ouvrir le Tracker';
  end if;
  if (select count(*) from public.tracker_access_list()) <> 2 then
    raise exception 'La Direction doit voir les deux pilotes';
  end if;
  if public.tracker_access_set('LAT001', false) then
    raise exception 'Le compte Direction ne doit pas pouvoir être suspendu';
  end if;
  if not public.tracker_access_set('LAT002', true) then
    raise exception 'Activation échouée';
  end if;
end;
$$;

set app.test_uid = '00000000-0000-0000-0000-000000000002';
do $$
begin
  if (select state from public.tracker_my_access()) is distinct from 'active' then
    raise exception 'Le pilote a été activé';
  end if;
end;
$$;
set app.test_uid = '00000000-0000-0000-0000-000000000001';
select public.tracker_access_set('LAT002', false);
reset role;
\ir ../supabase/tracker-pilots.sql
set role authenticated;
set app.test_uid = '00000000-0000-0000-0000-000000000002';
do $$
begin
  if (select state from public.tracker_my_access()) is distinct from 'suspended' then
    raise exception 'La suspension doit survivre à la migration';
  end if;
end;
$$;
set app.test_uid = '00000000-0000-0000-0000-000000000001';
select public.tracker_access_set('LAT002', true);
set app.test_uid = '00000000-0000-0000-0000-000000000002';
do $$
begin
  if (select state from public.tracker_my_access()) is distinct from 'active' or
     (select matricule from public.tracker_my_access()) is distinct from 'LAT002' then
    raise exception 'Réactivation ou conservation du matricule échouée';
  end if;
end;
$$;
set role anon;
do $$
begin
  begin
    perform public.tracker_my_access();
    raise exception 'Un visiteur a pu appeler la fonction';
  exception when insufficient_privilege then null;
  end;
end;
$$;
