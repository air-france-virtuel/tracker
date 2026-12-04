-- Vols des pilotes Les Ailes Tricolores sur le serveur Discord de la compagnie.
--  • au décollage : un message dans #vols-en-cours (fonction discord_takeoff appelée par le tracker)
--  • à la fin du vol : le rapport dans #rapports-de-vol (automatique, à chaque vol ajouté dans company_flight_log)
-- Les adresses des webhooks Discord restent sur le serveur Supabase : le tracker ne les connaît jamais,
-- donc personne ne peut les récupérer pour écrire n'importe quoi sur le Discord.
--
-- À FAIRE UNE FOIS, après avoir exécuté ce fichier dans Supabase (SQL Editor) :
--   1. Discord › #vols-en-cours › Modifier le salon › Intégrations › Webhooks › Nouveau webhook › Copier l'URL
--   2. Pareil pour #rapports-de-vol
--   3. Dans Supabase (SQL Editor), remplace les deux adresses puis exécute :
--        insert into public.discord_webhooks (kind, url) values
--          ('vols', 'https://discord.com/api/webhooks/...'),
--          ('rapports', 'https://discord.com/api/webhooks/...')
--        on conflict (kind) do update set url = excluded.url;
-- Pour couper les messages : delete from public.discord_webhooks where kind = 'vols';  (ou 'rapports')

create extension if not exists pg_net with schema extensions;

-- adresses des webhooks : lisibles par personne (aucune règle d'accès), seulement par les fonctions ci-dessous
create table if not exists public.discord_webhooks (
  kind text primary key check (kind in ('vols', 'rapports')),
  url text not null check (url ~ '^https://(discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)/api/webhooks/')
);
alter table public.discord_webhooks enable row level security;

-- anti-spam : on garde l'heure du dernier message de chaque pilote
create table if not exists public.discord_posts (
  user_id uuid not null,
  kind text not null,
  at timestamptz not null default now(),
  primary key (user_id, kind)
);
alter table public.discord_posts enable row level security;

-- le pilote peut refuser que ses vols terminés soient postés (Réglages du tracker)
alter table public.company_flight_log add column if not exists discord boolean not null default true;

-- texte propre pour Discord : pas de mentions @everyone, pas de caractères de contrôle
create or replace function public.discord_clean(t text, n int) returns text
language sql immutable as $$
  select left(regexp_replace(replace(coalesce(t, ''), '@', '@' || chr(8203)), '[\x00-\x1F\x7F]', '', 'g'), n)
$$;

create or replace function public.discord_hm(m int) returns text
language sql immutable as $$
  select case when m is null then '—' else (m / 60)::text || ' h ' || lpad((m % 60)::text, 2, '0') end
$$;

-- envoi d'un message (embed) sur le webhook demandé
create or replace function public.discord_send(p_kind text, p_embed jsonb) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare u text;
begin
  select url into u from public.discord_webhooks where kind = p_kind;
  if u is null then return; end if;
  perform net.http_post(
    url := u,
    body := jsonb_build_object('username', 'Les Ailes Tricolores', 'allowed_mentions', jsonb_build_object('parse', '[]'::jsonb), 'embeds', jsonb_build_array(p_embed)),
    headers := '{"Content-Type": "application/json"}'::jsonb
  );
end $$;
revoke all on function public.discord_send(text, jsonb) from public, anon, authenticated;

-- décollage : appelé par le tracker (une fois par vol, au plus un message toutes les 10 minutes par pilote)
create or replace function public.discord_takeoff(p_callsign text, p_dep text, p_arr text, p_aircraft text, p_reg text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare me public.pilots; dep text := upper(discord_clean(p_dep, 4)); arr text := upper(discord_clean(p_arr, 4)); cs text := upper(discord_clean(p_callsign, 10));
begin
  select * into me from public.pilots where id = auth.uid();
  if me.id is null or coalesce(me.banned, false) then return false; end if;
  if dep !~ '^[A-Z0-9]{3,4}$' or arr !~ '^[A-Z0-9]{3,4}$' then return false; end if;
  if exists (select 1 from public.discord_posts where user_id = me.id and kind = 'vols' and at > now() - interval '10 minutes') then return false; end if;
  insert into public.discord_posts (user_id, kind, at) values (me.id, 'vols', now())
    on conflict (user_id, kind) do update set at = excluded.at;
  perform public.discord_send('vols', jsonb_build_object(
    'title', '🛫 ' || coalesce(nullif(cs, ''), 'Vol') || ' · ' || dep || ' → ' || arr,
    'description', '**' || discord_clean(me.pseudo, 32) || '** vient de décoller de ' || dep || ' pour ' || arr || '.',
    'color', 660042, -- bleu marine #0A1E4A
    'fields', jsonb_build_array(
      jsonb_build_object('name', 'Avion', 'value', coalesce(nullif(discord_clean(p_aircraft, 12), ''), '—') || coalesce(nullif(' · ' || discord_clean(p_reg, 10), ' · '), ''), 'inline', true),
      jsonb_build_object('name', 'Pilote', 'value', discord_clean(me.pseudo, 32) || coalesce(nullif(' · ' || discord_clean(me.grade, 32), ' · '), ''), 'inline', true)),
    'footer', jsonb_build_object('text', 'Suivi en direct dans le tracker › Pilotes en vol'),
    'timestamp', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
  return true;
end $$;
revoke all on function public.discord_takeoff(text, text, text, text, text) from public, anon;
grant execute on function public.discord_takeoff(text, text, text, text, text) to authenticated;

-- vol terminé : rapport posté tout seul quand le tracker ajoute le vol dans le journal de la compagnie
create or replace function public.discord_report() returns trigger
language plpgsql security definer set search_path = public as $$
declare who public.pilots; rate text;
begin
  if not new.discord then return new; end if;
  select * into who from public.pilots where id = new.user_id;
  rate := case when new.landing_rate is null then '—'
    else abs(new.landing_rate)::text || ' ft/min' || case when abs(new.landing_rate) <= 100 then ' 🪶' when abs(new.landing_rate) >= 600 then ' ⚠️ dur' else '' end end;
  perform public.discord_send('rapports', jsonb_build_object(
    'title', '🛬 ' || coalesce(nullif(new.flight_number, ''), 'Vol') || ' · ' || new.dep || ' → ' || new.arr,
    'description', '**' || discord_clean(coalesce(who.pseudo, new.pseudo), 32) || '** est arrivé à ' || new.arr || '.',
    'color', case when new.on_time is false then 14684710 else 2263842 end, -- rouge #E01226 en retard, vert #228B22 sinon
    'fields', jsonb_build_array(
      jsonb_build_object('name', 'Avion', 'value', coalesce(nullif(new.aircraft_type, ''), '—'), 'inline', true),
      jsonb_build_object('name', 'Temps de bloc', 'value', discord_hm(new.block_min), 'inline', true),
      jsonb_build_object('name', 'Temps de vol', 'value', discord_hm(new.flight_min), 'inline', true),
      jsonb_build_object('name', 'Atterrissage', 'value', rate, 'inline', true),
      jsonb_build_object('name', 'Ponctualité', 'value', case when new.on_time is null then '—' when new.on_time then '✅ À l''heure'
        else '⏱️ En retard' || coalesce(' de ' || new.delay_min::text || ' min', '') end, 'inline', true)),
    'footer', jsonb_build_object('text', 'Les Ailes Tricolores · rapport de vol'),
    'timestamp', to_char(new.flown_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')));
  return new;
exception when others then
  return new; -- un souci avec Discord ne doit jamais empêcher d'enregistrer le vol
end $$;

drop trigger if exists company_flight_log_discord on public.company_flight_log;
create trigger company_flight_log_discord after insert on public.company_flight_log
  for each row execute function public.discord_report();
