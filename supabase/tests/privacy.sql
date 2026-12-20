-- Proves one person can never read or change another's rows. Everything is rolled back.
begin;
insert into auth.users (id, email) values
  ('00000000-0000-4000-8000-00000000000a', 'a@example.test'),
  ('00000000-0000-4000-8000-00000000000b', 'b@example.test');

set local role authenticated;
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}';
insert into public.machines (id, name) values ('10000000-0000-4000-8000-000000000001', 'A machine');
insert into public.scans (id, machine_id, scanned_at) values ('20000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', now());
insert into public.scan_tiles (id, scan_id, name, status) values ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'Loteria', 'available');
insert into public.tickets (id, machine_id, name, price, bought_at) values ('40000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001', 'Loteria', 2, now());

set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-00000000000b","role":"authenticated"}';
do $$
declare t text; n int;
begin
  foreach t in array array['machines', 'scans', 'scan_tiles', 'tickets'] loop
    execute format('select count(*) from public.%I', t) into n;
    if n <> 0 then raise exception 'B can read %', t; end if;
    execute format('update public.%I set updated_at = now() + interval ''1 day''', t);
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'B can change %', t; end if;
    execute format('delete from public.%I', t);
    get diagnostics n = row_count;
    if n <> 0 then raise exception 'B can delete %', t; end if;
  end loop;
  begin
    insert into public.machines (owner, name) values ('00000000-0000-4000-8000-00000000000a', 'forged');
    raise exception 'B can insert as A';
  exception when insufficient_privilege then null; end;
  begin
    insert into public.tickets (machine_id, name, price, bought_at) values ('10000000-0000-4000-8000-000000000001', 'x', 2, now());
    raise exception 'B can attach to A''s machine';
  exception when foreign_key_violation then null; end;
end $$;

-- A still has everything; an older edit never replaces a newer one; deleting the machine keeps the ticket.
set local request.jwt.claims = '{"sub":"00000000-0000-4000-8000-00000000000a","role":"authenticated"}';
do $$
declare n int; m uuid;
begin
  update public.machines set name = 'stale', updated_at = now() - interval '1 day';
  if exists (select 1 from public.machines where name = 'stale') then raise exception 'older edit won'; end if;
  delete from public.machines;
  select count(*) into n from public.scans;
  if n <> 0 then raise exception 'scans outlived their machine'; end if;
  select count(*) into n from public.tickets where machine_id is null and owner = auth.uid();
  if n <> 1 then raise exception 'ticket lost with its machine'; end if;
end $$;

set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
do $$
declare t text;
begin
  foreach t in array array['machines', 'scans', 'scan_tiles', 'tickets'] loop
    begin
      execute format('select 1 from public.%I', t);
      raise exception 'anonymous can read %', t;
    exception when insufficient_privilege then null; end;
  end loop;
  if not public.ping() then raise exception 'ping failed'; end if;
end $$;
reset role;
select 'privacy ok' as result;
rollback;
