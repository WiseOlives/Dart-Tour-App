create extension if not exists pgcrypto with schema extensions;

-- Private-style config table (no direct anon SELECT on pin_hash)
create table if not exists public.app_config (
  id int primary key default 1 check (id = 1),
  pin_hash text not null,
  updated_at timestamptz not null default now()
);

-- Seed initial PIN "2468" (change after first login)
insert into public.app_config (id, pin_hash)
values (1, extensions.crypt('2468', extensions.gen_salt('bf')))
on conflict (id) do nothing;

-- Global player registry (shared across all tournaments)
create table if not exists public.players (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  nickname text default '',
  avg_3dart numeric(5,2),
  highest_checkout int,
  doubles_pct numeric(5,2),
  max_180s int,
  form_rating numeric(4,2), -- e.g. 1.0 to 10.0, null = unknown
  h2h jsonb not null default '{}'::jsonb, -- { "<opponent_uuid>": { "w": 2, "l": 1 } }
  updated_at timestamptz not null default now()
);

-- Multi-tournament hub
create table if not exists public.tournaments (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique,
  name text not null,
  status text not null default 'draft', -- draft | groups | knockout | completed
  settings jsonb not null default '{
    "legsToWinGroup": 3,
    "legsToWinKo": 4,
    "legsToWinFinal": 5,
    "thirdPlaceMatch": true,
    "oddGroupRule": "balanced",
    "oddsEnabled": true,
    "syncStatsToGlobal": true,
    "oddsWeights": {
      "avg3": 1.0,
      "h2h": 1.0,
      "checkout": 0.6,
      "doubles": 0.7,
      "max180": 0.4,
      "form": 0.6,
      "liveTour": 0.8
    }
  }'::jsonb,
  groups jsonb not null default '[]'::jsonb,
  bracket jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Players enrolled in a specific tournament
create table if not exists public.tournament_players (
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  player_id uuid not null references public.players(id) on delete cascade,
  seed_group text,
  primary key (tournament_id, player_id)
);

-- Matches (group & knockout)
create table if not exists public.matches (
  id uuid primary key default gen_random_uuid(),
  tournament_id uuid not null references public.tournaments(id) on delete cascade,
  stage text not null, -- group | qf | sf | third | final
  group_name text,
  round_order int not null default 1,
  player_a_id uuid references public.players(id) on delete set null,
  player_b_id uuid references public.players(id) on delete set null,
  legs_a int not null default 0,
  legs_b int not null default 0,
  completed boolean not null default false,
  stats jsonb not null default '{}'::jsonb, -- optional match stats (avgA, avgB, coA, coB, m180A, m180B, dblA, dblB)
  updated_at timestamptz not null default now()
);

-- Enable RLS on all tables
alter table public.app_config enable row level security;
alter table public.players enable row level security;
alter table public.tournaments enable row level security;
alter table public.tournament_players enable row level security;
alter table public.matches enable row level security;

-- Lock down direct table grants, then allow read-only SELECT for public viewers
revoke all on table public.app_config, public.players, public.tournaments, public.tournament_players, public.matches from anon, authenticated;
grant select on table public.players, public.tournaments, public.tournament_players, public.matches to anon, authenticated;

create policy "Public read players" on public.players for select to anon, authenticated using (true);
create policy "Public read tournaments" on public.tournaments for select to anon, authenticated using (true);
create policy "Public read tournament_players" on public.tournament_players for select to anon, authenticated using (true);
create policy "Public read matches" on public.matches for select to anon, authenticated using (true);

-- Helper: verify PIN server-side
create or replace function public._check_admin_pin(p_pin text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_hash text;
begin
  if p_pin is null or length(p_pin) < 4 then
    return false;
  end if;
  select pin_hash into v_hash from public.app_config where id = 1;
  if v_hash is null then
    return false;
  end if;
  return extensions.crypt(p_pin, v_hash) = v_hash;
end;
$$;

revoke all on function public._check_admin_pin(text) from public, anon, authenticated;

-- Public-callable PIN check for UI unlock
create or replace function public.admin_verify_pin(p_pin text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select public._check_admin_pin(p_pin);
$$;

-- Rotate admin PIN
create or replace function public.admin_set_pin(p_current_pin text, p_new_pin text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public._check_admin_pin(p_current_pin) then
    raise exception 'Invalid current PIN';
  end if;
  if p_new_pin is null or length(p_new_pin) < 4 then
    raise exception 'New PIN must be at least 4 characters';
  end if;
  update public.app_config
     set pin_hash = extensions.crypt(p_new_pin, extensions.gen_salt('bf')),
         updated_at = now()
   where id = 1;
  return true;
end;
$$;

-- Upsert global player
create or replace function public.admin_upsert_player(p_pin text, p_player jsonb)
returns public.players
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_row public.players;
begin
  if not public._check_admin_pin(p_pin) then
    raise exception 'Unauthorized';
  end if;
  v_id := coalesce(nullif(p_player->>'id', '')::uuid, gen_random_uuid());

  insert into public.players (
    id, name, nickname, avg_3dart, highest_checkout, doubles_pct, max_180s, form_rating, h2h, updated_at
  )
  values (
    v_id,
    trim(p_player->>'name'),
    coalesce(trim(p_player->>'nickname'), ''),
    nullif(p_player->>'avg_3dart', '')::numeric,
    nullif(p_player->>'highest_checkout', '')::int,
    nullif(p_player->>'doubles_pct', '')::numeric,
    nullif(p_player->>'max_180s', '')::int,
    nullif(p_player->>'form_rating', '')::numeric,
    coalesce(p_player->'h2h', '{}'::jsonb),
    now()
  )
  on conflict (id) do update set
    name = excluded.name,
    nickname = excluded.nickname,
    avg_3dart = excluded.avg_3dart,
    highest_checkout = excluded.highest_checkout,
    doubles_pct = excluded.doubles_pct,
    max_180s = excluded.max_180s,
    form_rating = excluded.form_rating,
    h2h = excluded.h2h,
    updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

-- Delete global player
create or replace function public.admin_delete_player(p_pin text, p_player_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public._check_admin_pin(p_pin) then
    raise exception 'Unauthorized';
  end if;
  delete from public.players where id = p_player_id;
  return true;
end;
$$;

-- Create/update tournament
create or replace function public.admin_upsert_tournament(p_pin text, p_tournament jsonb)
returns public.tournaments
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_id uuid;
  v_row public.tournaments;
begin
  if not public._check_admin_pin(p_pin) then
    raise exception 'Unauthorized';
  end if;
  v_id := coalesce(nullif(p_tournament->>'id', '')::uuid, gen_random_uuid());

  insert into public.tournaments (
    id, slug, name, status, settings, groups, bracket, updated_at
  )
  values (
    v_id,
    trim(p_tournament->>'slug'),
    trim(p_tournament->>'name'),
    coalesce(p_tournament->>'status', 'draft'),
    coalesce(p_tournament->'settings', '{}'::jsonb),
    coalesce(p_tournament->'groups', '[]'::jsonb),
    coalesce(p_tournament->'bracket', '{}'::jsonb),
    now()
  )
  on conflict (id) do update set
    slug = excluded.slug,
    name = excluded.name,
    status = excluded.status,
    settings = excluded.settings,
    groups = excluded.groups,
    bracket = excluded.bracket,
    updated_at = now()
  returning * into v_row;

  return v_row;
end;
$$;

-- Delete tournament (cascades tournament_players & matches)
create or replace function public.admin_delete_tournament(p_pin text, p_tournament_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public._check_admin_pin(p_pin) then
    raise exception 'Unauthorized';
  end if;
  delete from public.tournaments where id = p_tournament_id;
  return true;
end;
$$;

-- Replace roster of a tournament
create or replace function public.admin_set_tournament_players(
  p_pin text,
  p_tournament_id uuid,
  p_entries jsonb -- [{"player_id":"...","seed_group":"A"}]
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public._check_admin_pin(p_pin) then
    raise exception 'Unauthorized';
  end if;
  delete from public.tournament_players where tournament_id = p_tournament_id;
  insert into public.tournament_players (tournament_id, player_id, seed_group)
  select
    p_tournament_id,
    (elem->>'player_id')::uuid,
    elem->>'seed_group'
  from jsonb_array_elements(coalesce(p_entries, '[]'::jsonb)) as elem;
  return true;
end;
$$;

-- Save match & optionally replace tournament matches
create or replace function public.admin_replace_matches(
  p_pin text,
  p_tournament_id uuid,
  p_matches jsonb
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public._check_admin_pin(p_pin) then
    raise exception 'Unauthorized';
  end if;
  delete from public.matches where tournament_id = p_tournament_id;
  insert into public.matches (
    id, tournament_id, stage, group_name, round_order,
    player_a_id, player_b_id, legs_a, legs_b, completed, stats, updated_at
  )
  select
    coalesce(nullif(m->>'id', '')::uuid, gen_random_uuid()),
    p_tournament_id,
    m->>'stage',
    m->>'group_name',
    coalesce((m->>'round_order')::int, 1),
    nullif(m->>'player_a_id', '')::uuid,
    nullif(m->>'player_b_id', '')::uuid,
    coalesce((m->>'legs_a')::int, 0),
    coalesce((m->>'legs_b')::int, 0),
    coalesce((m->>'completed')::boolean, false),
    coalesce(m->'stats', '{}'::jsonb),
    now()
  from jsonb_array_elements(coalesce(p_matches, '[]'::jsonb)) as m;
  return true;
end;
$$;

grant execute on function public.admin_verify_pin(text) to anon, authenticated;
grant execute on function public.admin_set_pin(text, text) to anon, authenticated;
grant execute on function public.admin_upsert_player(text, jsonb) to anon, authenticated;
grant execute on function public.admin_delete_player(text, uuid) to anon, authenticated;
grant execute on function public.admin_upsert_tournament(text, jsonb) to anon, authenticated;
grant execute on function public.admin_delete_tournament(text, uuid) to anon, authenticated;
grant execute on function public.admin_set_tournament_players(text, uuid, jsonb) to anon, authenticated;
grant execute on function public.admin_replace_matches(text, uuid, jsonb) to anon, authenticated;

-- Enable Realtime
alter publication supabase_realtime add table public.tournaments;
alter publication supabase_realtime add table public.tournament_players;
alter publication supabase_realtime add table public.matches;
alter publication supabase_realtime add table public.players;