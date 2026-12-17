-- Machines, dated scans and tickets. Every row belongs to one person, enforced here and not in the page.
create table public.machines (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  name text not null check (length(trim(name)) between 1 and 200),
  note text,
  address text,
  lat double precision check (lat between -90 and 90),
  lng double precision check (lng between -180 and 180),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, owner)
);

create table public.scans (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  machine_id uuid not null,
  scanned_at timestamptz not null,
  whole_screen boolean not null default true,
  photo_count integer not null default 0 check (photo_count >= 0),
  updated_at timestamptz not null default now(),
  unique (id, owner),
  foreign key (machine_id, owner) references public.machines (id, owner) on delete cascade
);

-- One row per tile on the screen, even when a game fills several.
create table public.scan_tiles (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  scan_id uuid not null,
  game_num integer, -- null when the tile matched no known game
  name text not null,
  price numeric(10, 2),
  status text not null check (status in ('available', 'sold_out', 'error')),
  tickets_left integer check (tickets_left >= 0),
  source text not null default 'photo' check (source in ('photo', 'typed')),
  photo_index integer,
  updated_at timestamptz not null default now(),
  foreign key (scan_id, owner) references public.scans (id, owner) on delete cascade
);

create table public.tickets (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  machine_id uuid,
  game_num integer,
  name text not null,
  price numeric(10, 2) not null check (price >= 0), -- the printed price
  was_free boolean not null default false,          -- claimed from an earlier free-ticket win, so it cost nothing
  bought_at timestamptz not null,
  pack text,
  ticket_no text,
  result text not null default 'waiting' check (result in ('waiting', 'lost', 'won')),
  won_amount numeric(12, 2) not null default 0 check (won_amount >= 0),
  won_free_ticket boolean not null default false,
  result_at timestamptz,
  game_snapshot jsonb, -- prize table and top-prize counts at purchase
  updated_at timestamptz not null default now(),
  check (result = 'won' or (won_amount = 0 and not won_free_ticket)),
  check (result <> 'won' or won_amount > 0 or won_free_ticket),
  foreign key (machine_id, owner) references public.machines (id, owner) on delete set null (machine_id)
);

create unique index tickets_once on public.tickets (owner, game_num, pack, ticket_no);
create index machines_owner on public.machines (owner);
create index scans_machine on public.scans (machine_id, owner);
create index scans_owner on public.scans (owner);
create index scan_tiles_scan on public.scan_tiles (scan_id, owner);
create index scan_tiles_owner on public.scan_tiles (owner);
create index tickets_machine on public.tickets (machine_id, owner);

-- A change made earlier but sent later must not undo a newer one.
create function public.keep_newest() returns trigger language plpgsql set search_path = '' as $$
begin
  if new.updated_at < old.updated_at then return null; end if;
  return new;
end $$;

do $$
declare t text;
begin
  foreach t in array array['machines', 'scans', 'scan_tiles', 'tickets'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
    execute format('create policy own_rows on public.%I for all to authenticated using (owner = (select auth.uid())) with check (owner = (select auth.uid()))', t);
    execute format('create trigger keep_newest before update on public.%I for each row execute function public.keep_newest()', t);
  end loop;
end $$;

-- A harmless read for the scheduled job, so an idle free-plan database is not paused.
create function public.ping() returns boolean language sql stable set search_path = '' as 'select true';
revoke all on function public.ping() from public;
grant execute on function public.ping() to anon, authenticated;
