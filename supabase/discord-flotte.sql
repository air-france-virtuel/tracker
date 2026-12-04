-- Flotte et hangar sur le Discord de la compagnie (#flotte-et-hangar).
--  • messages automatiques : avion pris par un pilote, maintenance, atterrissage dur, grande visite,
--    avion ajouté / retiré / remis en service / déplacé par la direction, maintenance terminée ;
--  • « État de la flotte » : un message qui se renouvelle quand quelque chose change (vérifié toutes les 5 minutes).
--
-- Prérequis : discord.sql et hangar.sql déjà exécutés. Ensuite, UNE FOIS :
--   1. Discord › #flotte-et-hangar › Modifier le salon › Intégrations › Webhooks › Nouveau webhook › Copier l'URL
--   2. Supabase › SQL Editor :
--        insert into public.discord_webhooks (kind, url) values ('flotte', 'COLLE_ICI_L_URL')
--        on conflict (kind) do update set url = excluded.url;
--        select public.discord_flotte_refresh(true);
-- Pour arrêter : delete from public.discord_webhooks where kind = 'flotte';

alter table public.discord_webhooks drop constraint if exists discord_webhooks_kind_check;
alter table public.discord_webhooks add constraint discord_webhooks_kind_check check (kind in ('vols', 'rapports', 'planning', 'flotte'));

-- message « État de la flotte » affiché (pour le remplacer) et dernier contenu (pour ne reposter que s'il change)
create table if not exists public.discord_flotte_state (
  id int primary key default 1 check (id = 1),
  request_id bigint,
  msg_id text,
  content_hash text,
  maint_seen jsonb not null default '{}'   -- avions vus en maintenance (pour annoncer la fin)
);
alter table public.discord_flotte_state enable row level security;
insert into public.discord_flotte_state (id) values (1) on conflict do nothing;

create or replace function public.discord_type_label(t text) returns text
language sql immutable as $$
  select case upper(coalesce(t, '')) when 'B77W' then 'Boeing 777-300ER' when 'A320' then 'Airbus A320' else coalesce(t, '') end
$$;

-- ---------- messages automatiques ----------
create or replace function public.discord_flotte_event(p_title text, p_desc text, p_color int) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform public.discord_send('flotte', jsonb_build_object('title', p_title, 'description', p_desc, 'color', p_color,
    'timestamp', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
end $$;
revoke all on function public.discord_flotte_event(text, text, int) from public, anon, authenticated;

-- un pilote prend un avion
create or replace function public.discord_flotte_booking() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.aircraft_state;
begin
  if new.kind <> 'vol' then return new; end if;
  if tg_op = 'UPDATE' and old.kind = 'vol' and old.user_id = new.user_id then return new; end if; -- simple prolongation
  select * into s from public.aircraft_state where reg = new.reg;
  perform public.discord_flotte_event('🔑 ' || new.reg || ' pris par ' || discord_clean(new.pseudo, 32),
    discord_type_label(s.type) || coalesce(' · à ' || nullif(s.location, ''), '') || ' · réservé jusqu''à ' ||
    to_char(new.until at time zone 'utc', 'HH24:MI') || ' UTC', 660042);
  return new;
exception when others then return new;
end $$;
drop trigger if exists aircraft_bookings_discord on public.aircraft_bookings;
create trigger aircraft_bookings_discord after insert or update on public.aircraft_bookings
  for each row execute function public.discord_flotte_booking();

-- journal du hangar : maintenance, atterrissage dur, décisions de la direction
create or replace function public.discord_flotte_log() returns trigger
language plpgsql security definer set search_path = public as $$
declare s public.aircraft_state; act text := split_part(new.note, ' ', 1); val text := nullif(substr(new.note, length(split_part(new.note, ' ', 1)) + 2), '');
begin
  select * into s from public.aircraft_state where reg = new.reg;
  if new.kind = 'vol' and abs(coalesce(new.rate, 0)) > 600 then
    perform public.discord_flotte_event('⚠️ Atterrissage dur pour ' || new.reg,
      discord_clean(new.pilot, 32) || ' s''est posé à ' || coalesce(nullif(new.arr, ''), '?') || ' à ' || abs(new.rate) || ' ft/min. ' ||
      'Contrôle du train à la prochaine visite. État de l''avion : ' || round(coalesce(new.cond_after, s.condition)) || ' %.', 14684710);
  elsif new.kind = 'maintenance' then
    perform public.discord_flotte_event(
      case when new.note ilike 'Grande visite%' then '🛠️ Grande visite pour ' when new.note ilike 'Avion cloué%' then '⛔ ' || new.reg || ' cloué au sol · ' else '🔧 Maintenance pour ' end || new.reg,
      discord_clean(new.note, 200) || E'\n' || 'Au hangar de ' || coalesce(nullif(new.dep, ''), s.location) || ' pendant ' || discord_hm(new.minutes) ||
      ' (disponible vers ' || to_char((now() + make_interval(mins => new.minutes)) at time zone 'utc', 'HH24:MI') || ' UTC) · état ' ||
      round(coalesce(new.cond_before, 0)) || ' % → ' || round(coalesce(new.cond_after, 0)) || ' %', 15105570);
  elsif new.kind = 'direction' then
    if act = 'add' then
      perform public.discord_flotte_event('➕ Nouvel avion dans la flotte : ' || new.reg, discord_type_label(s.type) || coalesce(' · ' || nullif(s.label, ''), '') || ' · basé à ' || s.location, 2263842);
    elsif act = 'retire' then
      perform public.discord_flotte_event('📦 ' || new.reg || ' retiré de la flotte', 'Décision de la direction.', 9807270);
    elsif act = 'restore' then
      perform public.discord_flotte_event('↩️ ' || new.reg || ' remis en service', 'Décision de la direction · à ' || s.location || '.', 2263842);
    elsif act = 'end_maint' then
      perform public.discord_flotte_event('✅ ' || new.reg || ' sort de maintenance', 'Maintenance terminée par la direction · disponible à ' || s.location || '.', 2263842);
    elsif act = 'move' then
      perform public.discord_flotte_event('🚚 ' || new.reg || ' déplacé à ' || coalesce(val, s.location), 'Décision de la direction.', 660042);
    end if; -- les changements de livrée ne sont pas annoncés
  end if;
  return new;
exception when others then return new;
end $$;
drop trigger if exists aircraft_log_discord on public.aircraft_log;
create trigger aircraft_log_discord after insert on public.aircraft_log
  for each row execute function public.discord_flotte_log();

-- ---------- « État de la flotte » ----------
create or replace function public.discord_flotte_refresh(p_force boolean default false) returns int
language plpgsql security definer set search_path = public, extensions as $$
declare
  hook text; st public.discord_flotte_state; a record; lines text := ''; h text; mid text; rid bigint;
  maint jsonb := '{}'; k text; avail int := 0; nb int := 0;
begin
  select url into hook from public.discord_webhooks where kind = 'flotte';
  if hook is null then return 0; end if;
  select * into st from public.discord_flotte_state where id = 1 for update;

  for a in
    select s.*, b.kind as bkind, b.pseudo as bpilot, b.until as buntil
    from public.aircraft_state s left join public.aircraft_bookings b on b.reg = s.reg and b.until > now()
    where s.active order by s.type, s.reg
  loop
    nb := nb + 1;
    lines := lines || E'\n**' || a.reg || '** · ' || discord_type_label(a.type) || E'\n' ||
      case when a.bkind = 'maintenance' then '🔧 En maintenance à ' || a.location || ' jusqu''à ' || to_char(a.buntil at time zone 'utc', 'HH24:MI') || ' UTC'
           when a.bkind = 'vol' then '✈️ Avec ' || discord_clean(a.bpilot, 32) || ' · parti de ' || a.location
           when a.condition < 60 then '⛔ Cloué au sol à ' || a.location
           else '🟢 Disponible à ' || a.location end ||
      E'\n' || 'État ' || round(a.condition) || ' % · ' || round(a.minutes / 60.0) || ' h de vol · ' || a.cycles || ' vols · grande visite dans ' ||
      greatest(0, 150 - a.since_check / 60) || E' h\n';
    if a.bkind = 'maintenance' then maint := maint || jsonb_build_object(a.reg, a.location); end if;
    if a.bkind is null and a.condition >= 60 then avail := avail + 1; end if;
  end loop;
  if nb = 0 then lines := E'Aucun avion dans la flotte pour le moment.\n'; end if;

  -- maintenances terminées depuis la dernière vérification : on l'annonce
  for k in select jsonb_object_keys(st.maint_seen) loop
    if not maint ? k and exists (select 1 from public.aircraft_state where reg = k and active and condition >= 60)
       and not exists (select 1 from public.aircraft_bookings where reg = k and until > now()) then
      perform public.discord_flotte_event('✅ ' || k || ' de nouveau disponible', 'Maintenance terminée · à ' ||
        (select location from public.aircraft_state where reg = k) || '.', 2263842);
    end if;
  end loop;

  h := md5(lines);
  update public.discord_flotte_state set maint_seen = maint where id = 1;
  if not p_force and h = st.content_hash then return 0; end if;

  -- remplacer l'ancien message
  mid := coalesce(st.msg_id, (select content::jsonb ->> 'id' from net._http_response where id = st.request_id));
  if mid is not null then perform net.http_delete(url := hook || '/messages/' || mid); end if;
  rid := net.http_post(url := hook || '?wait=true', headers := '{"Content-Type": "application/json"}'::jsonb,
    body := jsonb_build_object('username', 'Les Ailes Tricolores', 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb),
      'embeds', jsonb_build_array(jsonb_build_object(
        'title', '🛩️ État de la flotte',
        'description', avail || ' avion' || case when avail > 1 then 's' else '' end || ' disponible' || case when avail > 1 then 's' else '' end ||
          ' sur ' || nb || E' · heures UTC\n' || left(lines, 3900),
        'color', 660042,
        'footer', jsonb_build_object('text', 'Hangar de la compagnie · prends un avion dans le tracker › Planning du jour'),
        'timestamp', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')))));
  update public.discord_flotte_state set request_id = rid, msg_id = null, content_hash = h where id = 1;
  return 1;
end $$;
revoke all on function public.discord_flotte_refresh(boolean) from public, anon, authenticated;

-- garder l'identifiant du message posté (les réponses de pg_net ne restent que quelques heures), puis vérifier
create or replace function public.discord_flotte_tick() returns int
language plpgsql security definer set search_path = public, extensions as $$
begin
  update public.discord_flotte_state f set msg_id = r.content::jsonb ->> 'id'
    from net._http_response r where f.id = 1 and r.id = f.request_id and f.msg_id is null and r.status_code between 200 and 299;
  return public.discord_flotte_refresh(false);
end $$;
revoke all on function public.discord_flotte_tick() from public, anon, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'discord-flotte';
select cron.schedule('discord-flotte', '*/5 * * * *', $$select public.discord_flotte_tick()$$);
