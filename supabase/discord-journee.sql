-- Planning du jour sur Discord (#planning-du-jour) : seulement les vols de « Ma journée » du tracker.
-- Le tracker envoie la journée du pilote (journée ou vol choisi dans Planning du jour) quand elle change :
-- choisie, vol terminé, journée annulée. La liste Discord montre les vols qui restent à faire, dans l'ordre.
-- Les vols déjà faits disparaissent ; une journée de plus de 24 heures n'est plus affichée.
--
-- Prérequis : discord.sql et discord-planning.sql déjà exécutés (webhook « planning » en place).
-- À exécuter UNE FOIS dans Supabase › SQL Editor (remplace la liste du programme de la compagnie).

create table if not exists public.discord_pilot_days (
  pilot_id uuid primary key references public.pilots(id) on delete cascade,
  flights jsonb not null default '[]',   -- [{ number, dep, arr, dep_ms, block, type, reg }] : vols restant à faire
  updated_at timestamptz not null default now()
);
alter table public.discord_pilot_days add column if not exists label text; -- « Ma journée · Moyen-courrier », « Vols proposés (au choix) · Court-courrier »…
alter table public.discord_pilot_days enable row level security;
alter table public.discord_planning_state add column if not exists last_error text; -- dernière erreur en envoyant la liste -- lu et écrit seulement par les fonctions ci-dessous

-- le tracker du pilote envoie sa journée, ou les vols proposés pour la catégorie choisie (liste vide = plus rien à faire)
drop function if exists public.discord_set_day(jsonb);
create or replace function public.discord_set_day(p_flights jsonb, p_label text default null) returns boolean
language plpgsql security definer set search_path = public as $$
declare me public.pilots; f jsonb; out jsonb := '[]'; n int := 0;
begin
  select * into me from public.pilots where id = auth.uid();
  if me.id is null or coalesce(me.banned, false) then return false; end if;
  if jsonb_typeof(p_flights) = 'array' then
    for f in select * from jsonb_array_elements(p_flights) loop
      exit when n >= 40;
      if upper(discord_clean(f ->> 'dep', 4)) ~ '^[A-Z0-9]{3,4}$' and upper(discord_clean(f ->> 'arr', 4)) ~ '^[A-Z0-9]{3,4}$' then
        out := out || jsonb_build_array(jsonb_build_object(
          'grp', nullif(discord_clean(f ->> 'grp', 40), ''), 'number', upper(discord_clean(f ->> 'number', 10)), 'dep', upper(discord_clean(f ->> 'dep', 4)), 'arr', upper(discord_clean(f ->> 'arr', 4)),
          'dep_ms', case when (f ->> 'dep_ms') ~ '^\d{12,14}$' then (f ->> 'dep_ms')::bigint end,
          'block', case when (f ->> 'block') ~ '^\d{1,4}$' then least((f ->> 'block')::int, 1440) end,
          'type', upper(discord_clean(f ->> 'type', 12)), 'reg', upper(discord_clean(f ->> 'reg', 10))));
        n := n + 1;
      end if;
    end loop;
  end if;
  if n = 0 then delete from public.discord_pilot_days where pilot_id = me.id;
  else insert into public.discord_pilot_days (pilot_id, flights, label, updated_at) values (me.id, out, nullif(discord_clean(p_label, 60), ''), now())
    on conflict (pilot_id) do update set flights = excluded.flights, label = excluded.label, updated_at = now(); end if;
  begin
    update public.discord_planning_state set refreshed_at = null where id = 1; -- nouvelle liste tout de suite
    perform public.discord_planning_refresh(false);
    update public.discord_planning_state set last_error = null where id = 1;
  exception when others then -- un souci avec Discord ne doit jamais gêner le tracker (l'erreur est gardée pour la direction)
    update public.discord_planning_state set last_error = now()::text || ' ' || sqlerrm where id = 1;
  end;
  return true;
end $$;
revoke all on function public.discord_set_day(jsonb, text) from public, anon;
grant execute on function public.discord_set_day(jsonb, text) to authenticated;

-- nouvelle liste : les vols de « Ma journée » de chaque pilote (un seul pilote : sa liste, sans son nom en titre)
create or replace function public.discord_planning_refresh(p_force boolean default false) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  hook text; m record; p record; f jsonb; d date := (now() at time zone 'Europe/Paris')::date; dow int := extract(isodow from (now() at time zone 'Europe/Paris'))::int;
  jours text[] := array['lundi','mardi','mercredi','jeudi','vendredi','samedi','dimanche'];
  mois text[] := array['janvier','février','mars','avril','mai','juin','juillet','août','septembre','octobre','novembre','décembre'];
  line text; chunk text := ''; chunks text[] := '{}'; total int := 0; pilots int; embeds jsonb := '[]';
  title text; head text; i int; n int; seq int := 0; t timestamptz; lab text; grp text;
begin
  select url into hook from public.discord_webhooks where kind = 'planning';
  if hook is null then return 0; end if;
  if not p_force and exists (select 1 from public.discord_planning_state where refreshed_at > now() - interval '20 seconds') then return 0; end if;
  update public.discord_planning_state set refreshed_at = now() where id = 1;

  -- 1. supprimer la liste précédente (et ce qui restait à poster)
  delete from public.discord_planning_queue where true; -- « where » obligatoire quand la fonction est appelée par le tracker (pg_safeupdate)
  for m in select q.request_id, coalesce(q.msg_id, r.content::jsonb ->> 'id') as mid
           from public.discord_planning_msgs q left join net._http_response r on r.id = q.request_id loop
    if m.mid is not null then perform net.http_delete(url := hook || '/messages/' || m.mid); end if;
    delete from public.discord_planning_msgs where request_id = m.request_id;
  end loop;

  -- 2. les vols qui restent dans « Ma journée » (journées envoyées depuis moins de 24 heures)
  select count(*) into pilots from public.discord_pilot_days where updated_at > now() - interval '24 hours' and jsonb_array_length(flights) > 0;
  for p in select x.flights, x.label, pl.pseudo from public.discord_pilot_days x join public.pilots pl on pl.id = x.pilot_id
           where x.updated_at > now() - interval '24 hours' and jsonb_array_length(x.flights) > 0 order by pl.pseudo loop
    lab := coalesce(p.label, 'Ma journée');
    line := case when pilots > 1 then E'\n**👨‍✈️ ' || discord_clean(p.pseudo, 32) || ' · ' || lab || E'**\n' else '' end;
    grp := '';
    for f in select * from jsonb_array_elements(p.flights) loop
      total := total + 1;
      -- vols proposés : un titre par catégorie (Court-courrier, Moyen-courrier)
      if coalesce(f ->> 'grp', '') <> grp then grp := coalesce(f ->> 'grp', ''); if grp <> '' then line := line || E'\n✈️ **' || grp || E'**\n'; end if; end if;
      t := case when f ? 'dep_ms' and f ->> 'dep_ms' is not null then to_timestamp((f ->> 'dep_ms')::bigint / 1000.0) end;
      line := line || '`' || coalesce(to_char(t at time zone 'utc', 'HH24:MI') || 'Z', '--:--') || '` **' || coalesce(nullif(f ->> 'number', ''), 'Vol') || '** '
        || (f ->> 'dep') || ' → ' || (f ->> 'arr')
        || coalesce(' · ' || case when f ->> 'block' is not null then discord_hm((f ->> 'block')::int) end, '') || coalesce(' · ' || nullif(f ->> 'type', ''), '') || case when coalesce(f ->> 'grp', '') = '' then coalesce(' · ' || nullif(f ->> 'reg', ''), '') else '' end
        || coalesce(' · départ ' || to_char(t at time zone 'Europe/Paris', 'HH24"h"MI') || ' heure de Paris', '') || E'\n';
      if char_length(chunk) + char_length(line) > 1800 then chunks := chunks || chunk; chunk := ''; end if;
      chunk := chunk || line; line := '';
    end loop;
  end loop;
  if chunk <> '' then chunks := chunks || chunk; end if;
  if total = 0 then chunks := array[E'Aucun vol prévu pour le moment. Choisis ta journée dans le tracker › Planning du jour.']; end if;
  n := array_length(chunks, 1);

  title := '🗓️ ' || case when pilots = 1 then lab else 'Planning du jour' end || ' · ' || jours[dow] || ' ' || extract(day from d)::int || ' ' || mois[extract(month from d)::int];
  head := case when total = 0 then '' when lab = 'Rotations du jour' then total || E' vols · la rotation du jour de chaque avion (court ou moyen-courrier selon l’avion) · heures UTC\n'
    when lab like 'Vols proposés%' or lab like 'Journées proposées%' then total || E' vols proposés par le tracker · choisis ta journée dans Planning du jour · heures UTC\n'
    else total || case when total > 1 then ' vols restent à faire' else ' vol reste à faire' end || ' · heures UTC' || E'\n' end;

  -- 3. préparer les messages (3 blocs au plus par message, pour rester sous la limite de Discord)
  for i in 1 .. n loop
    embeds := embeds || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'title', case when i = 1 then title end,
      'description', case when i = 1 then head else '' end || chunks[i],
      'color', 660042,
      'footer', case when i = n then jsonb_build_object('text', 'Vols de « Ma journée » dans le tracker · mis à jour à chaque vol terminé') end,
      'timestamp', case when i = n then to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') end)));
    if jsonb_array_length(embeds) = 3 or i = n then
      seq := seq + 1;
      insert into public.discord_planning_queue (seq, body) values (seq, jsonb_build_object('username', 'Les Ailes Tricolores',
        'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb), 'embeds', embeds));
      embeds := '[]';
    end if;
  end loop;
  return public.discord_planning_pump();
end $$;
revoke all on function public.discord_planning_refresh(boolean) from public, anon, authenticated;

-- le programme de la compagnie n'est plus affiché : ses changements ne refont plus la liste
drop trigger if exists company_flights_discord_planning on public.company_flights;
drop trigger if exists company_flight_log_discord_planning on public.company_flight_log;
-- toutes les heures (et non plus toutes les 15 minutes) : une journée de plus de 24 heures disparaît
select cron.unschedule(jobid) from cron.job where jobname = 'discord-planning';
select cron.schedule('discord-planning', '7 * * * *', $$select public.discord_planning_refresh(true)$$);

select public.discord_planning_refresh(true);
