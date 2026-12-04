-- Planning du jour sur le Discord de la compagnie (#planning-du-jour).
-- Les vols du programme Les Ailes Tricolores qui restent à faire aujourd'hui (départ après l'heure actuelle, UTC),
-- dans l'ordre des départs ; les vols déjà faits par un pilote sont retirés. La liste se remet à jour toute seule :
--   • toutes les 15 minutes (pg_cron) : les vols déjà partis disparaissent, et le soir ceux du lendemain s'affichent ;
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

-- messages à poster, dans l'ordre : Discord reçoit un message à la fois (le suivant part quand le précédent est arrivé)
create table if not exists public.discord_planning_queue (
  seq int primary key,
  body jsonb not null
);
alter table public.discord_planning_queue enable row level security;

-- envoie le message suivant de la file, si le précédent est bien arrivé chez Discord
create or replace function public.discord_planning_pump() returns int
language plpgsql security definer set search_path = public, extensions as $$
declare hook text; q record; rid bigint;
begin
  select url into hook from public.discord_webhooks where kind = 'planning';
  if hook is null then return 0; end if;
  -- on garde l'identifiant de chaque message posté (les réponses de pg_net ne restent que quelques heures)
  update public.discord_planning_msgs p set msg_id = r.content::jsonb ->> 'id'
    from net._http_response r where r.id = p.request_id and p.msg_id is null and r.status_code between 200 and 299;
  -- un envoi encore en route (pas de réponse depuis moins de 2 minutes) : on attend
  if exists (select 1 from public.discord_planning_msgs p left join net._http_response r on r.id = p.request_id
             where r.id is null and p.posted_at > now() - interval '2 minutes') then return 0; end if;
  select * into q from public.discord_planning_queue order by seq limit 1;
  if q.seq is null then return 0; end if;
  rid := net.http_post(url := hook || '?wait=true', headers := '{"Content-Type": "application/json"}'::jsonb, body := q.body);
  insert into public.discord_planning_msgs (request_id) values (rid);
  delete from public.discord_planning_queue where seq = q.seq;
  return 1;
end $$;
revoke all on function public.discord_planning_pump() from public, anon, authenticated;

create or replace function public.discord_planning_refresh(p_force boolean default false) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  hook text; m record; f record; d date := (now() at time zone 'utc')::date; dow int := extract(isodow from (now() at time zone 'utc'))::int;
  jours text[] := array['lundi','mardi','mercredi','jeudi','vendredi','samedi','dimanche'];
  mois text[] := array['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
  line text; chunk text := ''; chunks text[] := '{}'; total int := 0; done int := 0; embeds jsonb := '[]';
  title text; i int; n int; k int; prev text := ''; seq int := 0; head text; tomorrow boolean := false;
begin
  select url into hook from public.discord_webhooks where kind = 'planning';
  if hook is null then return 0; end if;
  if not p_force and exists (select 1 from public.discord_planning_state where refreshed_at > now() - interval '3 minutes') then return 0; end if;
  update public.discord_planning_state set refreshed_at = now() where id = 1;

  -- 1. supprimer la liste précédente (et ce qui restait à poster)
  delete from public.discord_planning_queue;
  for m in select p.request_id, coalesce(p.msg_id, r.content::jsonb ->> 'id') as mid
           from public.discord_planning_msgs p left join net._http_response r on r.id = p.request_id loop
    if m.mid is not null then perform net.http_delete(url := hook || '/messages/' || m.mid); end if;
    delete from public.discord_planning_msgs where request_id = m.request_id;
  end loop;

  -- 2. les vols qui restent à faire aujourd'hui (départ après l'heure actuelle), dans l'ordre des départs,
  --    groupés par heure ; plus aucun vol aujourd'hui : ceux de demain
  done := (select count(distinct upper(l.flight_number)) from public.company_flight_log l
           join public.company_flights c on upper(c.number) = upper(l.flight_number)
           where (l.flown_at at time zone 'utc')::date = d);
  for k in 0 .. 1 loop
    for f in
      select c.number, c.dep_airport, c.arr_airport, c.dep_utc, c.block_min, c.aircraft_type
      from public.company_flights c
      where coalesce(c.active, true)
        and (c.days is null or cardinality(c.days) = 0 or ((dow + k - 1) % 7) + 1 = any(c.days))
        and (k = 1 or c.dep_utc > to_char(now() at time zone 'utc', 'HH24:MI'))
        and not exists (select 1 from public.company_flight_log l
                        where upper(l.flight_number) = upper(c.number) and (l.flown_at at time zone 'utc')::date = d + k)
      order by c.dep_utc, c.dep_airport, c.number
    loop
      total := total + 1;
      if left(f.dep_utc, 2) <> prev then line := E'\n**🕒 ' || left(f.dep_utc, 2) || E' h UTC**\n'; prev := left(f.dep_utc, 2); else line := ''; end if;
      line := line || '`' || f.dep_utc || 'Z` **' || f.number || '** ' || f.dep_airport || ' → ' || f.arr_airport || ' · ' || discord_hm(f.block_min) || ' · ' || f.aircraft_type || E'\n';
      if char_length(chunk) + char_length(line) > 1800 then chunks := chunks || chunk; chunk := ''; end if;
      chunk := chunk || line;
    end loop;
    exit when total > 0;
    tomorrow := true;
  end loop;
  if chunk <> '' then chunks := chunks || chunk; end if;
  if total = 0 then chunks := array[E'Aucun vol au programme.']; end if;
  n := array_length(chunks, 1);

  title := '🗓️ ' || case when tomorrow then 'Vols de demain' else 'Vols à faire aujourd''hui' end || ' · ' || jours[case when tomorrow then (dow % 7) + 1 else dow end] || ' '
    || extract(day from d + tomorrow::int)::int || ' ' || mois[extract(month from d + tomorrow::int)::int];
  head := case when tomorrow then total || E' vols au programme demain (plus aucun vol aujourd\'hui) · heures UTC\n'
    else total || ' vols restent à faire · ' || done || E' déjà faits aujourd\'hui · liste à ' || to_char(now() at time zone 'utc', 'HH24:MI') || E' UTC\n' end;

  -- 3. préparer les messages (3 blocs au plus par message, pour rester sous la limite de Discord)
  for i in 1 .. n loop
    embeds := embeds || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'title', case when i = 1 then title end,
      'description', case when i = 1 then head else '' end || chunks[i],
      'color', 660042,
      'footer', case when i = n then jsonb_build_object('text', 'Choisis ton vol dans le tracker › Planning du jour · mis à jour toutes les 15 minutes') end,
      'timestamp', case when i = n then to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end)));
    if jsonb_array_length(embeds) = 3 or i = n then
      seq := seq + 1;
      insert into public.discord_planning_queue (seq, body) values (seq, jsonb_build_object('username', 'Les Ailes Tricolores',
        'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb), 'embeds', embeds));
      embeds := '[]';
    end if;
  end loop;

  -- 4. premier message tout de suite, les suivants à la minute (dans l'ordre)
  return public.discord_planning_pump();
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

-- toutes les 15 minutes : la liste suit l'heure actuelle
select cron.unschedule(jobid) from cron.job where jobname in ('discord-planning', 'discord-planning-pump');
select cron.schedule('discord-planning', '*/15 * * * *', $$select public.discord_planning_refresh(true)$$);
-- chaque minute : message suivant de la liste (quand elle tient en plusieurs messages)
select cron.schedule('discord-planning-pump', '* * * * *', $$select public.discord_planning_pump()$$);
