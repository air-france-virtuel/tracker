-- Planning du jour sur le Discord de la compagnie (#planning-du-jour).
-- Les vols du programme Les Ailes Tricolores prévus aujourd'hui (UTC), comme dans le Planning du jour du tracker,
-- avec ✅ et le pilote pour les vols déjà faits. La liste se remet à jour toute seule :
--   • toutes les heures (pg_cron), donc aussi au changement de jour ;
--   • quand la direction modifie le programme ;
--   • quand un pilote termine un vol (au plus une fois toutes les 3 minutes).
-- À chaque mise à jour, les anciens messages sont supprimés et la nouvelle liste est postée.
--
-- Prérequis : discord.sql déjà exécuté. Ensuite, UNE FOIS :
--   1. Discord › #planning-du-jour › Modifier le salon › Intégrations › Webhooks › Nouveau webhook › Copier l'URL
--   2. Supabase › SQL Editor :
--        insert into public.discord_webhooks (kind, url) values ('planning', 'COLLE_ICI_L_URL')
--        on conflict (kind) do update set url = excluded.url;
--        select public.discord_planning_refresh(true);
-- Pour arrêter : delete from public.discord_webhooks where kind = 'planning';

create extension if not exists pg_cron;

alter table public.discord_webhooks drop constraint if exists discord_webhooks_kind_check;
alter table public.discord_webhooks add constraint discord_webhooks_kind_check check (kind in ('vols', 'rapports', 'planning'));

-- messages actuellement affichés dans #planning-du-jour (pour pouvoir les supprimer à la mise à jour)
create table if not exists public.discord_planning_msgs (
  request_id bigint primary key,   -- demande pg_net (la réponse de Discord donne l'identifiant du message)
  msg_id text,
  posted_at timestamptz not null default now()
);
alter table public.discord_planning_msgs enable row level security;

create table if not exists public.discord_planning_state (
  id int primary key default 1 check (id = 1),
  refreshed_at timestamptz
);
alter table public.discord_planning_state enable row level security;
insert into public.discord_planning_state (id) values (1) on conflict do nothing;

create or replace function public.discord_planning_refresh(p_force boolean default false) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  hook text; m record; f record; d date := (now() at time zone 'utc')::date; dow int := extract(isodow from (now() at time zone 'utc'))::int;
  jours text[] := array['lundi','mardi','mercredi','jeudi','vendredi','samedi','dimanche'];
  mois text[] := array['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
  line text; chunk text := ''; chunks text[] := '{}'; total int := 0; done int := 0; embeds jsonb := '[]'; msg_len int := 0; posted int := 0;
  title text; i int; rid bigint; prev text := '';
begin
  select url into hook from public.discord_webhooks where kind = 'planning';
  if hook is null then return 0; end if;
  if not p_force and exists (select 1 from public.discord_planning_state where refreshed_at > now() - interval '3 minutes') then return 0; end if;
  update public.discord_planning_state set refreshed_at = now() where id = 1;

  -- 1. supprimer la liste précédente
  for m in select p.request_id, coalesce(p.msg_id, r.content::jsonb ->> 'id') as mid
           from public.discord_planning_msgs p left join net._http_response r on r.id = p.request_id loop
    if m.mid is not null then perform net.http_delete(url := hook || '/messages/' || m.mid); end if;
    delete from public.discord_planning_msgs where request_id = m.request_id;
  end loop;

  -- 2. les vols du jour, groupés par aéroport de départ
  for f in
    select c.number, c.dep_airport, c.arr_airport, c.dep_utc, c.block_min, c.aircraft_type,
           (select l.pseudo from public.company_flight_log l
             where upper(l.flight_number) = upper(c.number) and (l.flown_at at time zone 'utc')::date = d
             order by l.flown_at limit 1) as by_pilot
    from public.company_flights c
    where coalesce(c.active, true) and (c.days is null or cardinality(c.days) = 0 or dow = any(c.days))
    order by c.dep_airport, c.dep_utc, c.number
  loop
    total := total + 1;
    if f.dep_airport <> prev then
      line := E'\n**🛫 ' || f.dep_airport || E'**\n';
      prev := f.dep_airport;
    else line := ''; end if;
    if f.by_pilot is not null then
      done := done + 1;
      line := line || '✅ ~~`' || f.dep_utc || 'Z` ' || f.number || ' → ' || f.arr_airport || '~~ · ' || discord_clean(f.by_pilot, 24) || E'\n';
    else
      line := line || '`' || f.dep_utc || 'Z` **' || f.number || '** → ' || f.arr_airport || ' · ' || discord_hm(f.block_min) || ' · ' || f.aircraft_type || E'\n';
    end if;
    if char_length(chunk) + char_length(line) > 3800 then chunks := chunks || chunk; chunk := ''; end if;
    chunk := chunk || line;
  end loop;
  if chunk <> '' then chunks := chunks || chunk; end if;

  title := '🗓️ Planning du jour · ' || jours[dow] || ' ' || extract(day from d)::int || ' ' || mois[extract(month from d)::int] || ' ' || extract(year from d)::int;
  if total = 0 then chunks := array[E'Aucun vol au programme aujourd\'hui.']; end if;

  -- 3. poster (10 blocs et 5 500 caractères au plus par message Discord)
  for i in 1 .. coalesce(array_length(chunks, 1), 0) loop
    if jsonb_array_length(embeds) >= 10 or msg_len + char_length(chunks[i]) > 5500 then
      rid := net.http_post(url := hook || '?wait=true', headers := '{"Content-Type": "application/json"}'::jsonb,
        body := jsonb_build_object('username', 'Les Ailes Tricolores', 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb), 'embeds', embeds));
      insert into public.discord_planning_msgs (request_id) values (rid);
      posted := posted + 1; embeds := '[]'; msg_len := 0;
    end if;
    embeds := embeds || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'title', case when i = 1 then title else null end,
      'description', case when i = 1 then total || ' vols au programme · ' || done || E' déjà faits · heures UTC\n' else '' end || chunks[i],
      'color', 660042,
      'footer', case when i = coalesce(array_length(chunks, 1), 1) then jsonb_build_object('text', 'Choisis ton vol dans le tracker › Planning du jour · mis à jour toutes les heures') else null end,
      'timestamp', case when i = coalesce(array_length(chunks, 1), 1) then to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') else null end)));
    msg_len := msg_len + char_length(chunks[i]) + 120;
  end loop;
  if jsonb_array_length(embeds) > 0 then
    rid := net.http_post(url := hook || '?wait=true', headers := '{"Content-Type": "application/json"}'::jsonb,
      body := jsonb_build_object('username', 'Les Ailes Tricolores', 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb),
        'embeds', embeds));
    insert into public.discord_planning_msgs (request_id) values (rid);
    posted := posted + 1;
  end if;
  return posted;
end $$;
revoke all on function public.discord_planning_refresh(boolean) from public, anon, authenticated;

-- la direction modifie le programme, ou un pilote termine un vol : nouvelle liste
create or replace function public.discord_planning_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform public.discord_planning_refresh(false);
  return null;
exception when others then
  return null; -- un souci avec Discord ne doit jamais bloquer le programme ni l'enregistrement d'un vol
end $$;

drop trigger if exists company_flights_discord_planning on public.company_flights;
create trigger company_flights_discord_planning after insert or update or delete on public.company_flights
  for each statement execute function public.discord_planning_trigger();
drop trigger if exists company_flight_log_discord_planning on public.company_flight_log;
create trigger company_flight_log_discord_planning after insert on public.company_flight_log
  for each statement execute function public.discord_planning_trigger();

-- toutes les heures (minute 2) : nouvelle journée et rattrapage
select cron.unschedule(jobid) from cron.job where jobname = 'discord-planning';
select cron.schedule('discord-planning', '2 * * * *', $$select public.discord_planning_refresh(true)$$);
