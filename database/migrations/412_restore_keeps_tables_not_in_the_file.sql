-- 412 — Super Admin → Database: a JSON restore is one step, and touches no
-- table its file does not hold (docs/operations/DATABASE_BACKUPS.md, "The JSON
-- restore").
--
-- admin_restore_database (331) loads everything or changes nothing. What it
-- still did besides:
--   - A table made after the backup was emptied when its rows refer to a
--     table of the file, although nothing in the file could fill it again. It
--     now keeps its rows. Only a row whose parent is gone after the load
--     follows its foreign key's own delete rule (it goes, or its reference is
--     cleared) and is counted in `adjusted`, as the file's own rows are.
--   - A table of the file that this database does not have was left out
--     without a word. With rows in it, it is now an error naming it. The
--     migration ledger and billing_v2_archive.* stay out as before: a restore
--     never writes them.
--   - The error of a table that cannot be loaded could quote a value of the
--     file. It names the table and the reason.
--   - The structure of a full backup was applied in a transaction of its own,
--     so it stayed when the rows were refused. admin_restore_backup() applies
--     it (admin_apply_schema, unchanged) and loads the rows in one.
--
-- Payments and ledger rows still go to 269's archives as they are deleted.
-- Their triggers are switched on for the length of the restore's transaction
-- (ENABLE ALWAYS, and back), so a kept table that refers to them keeps its
-- references. A saved card, when the file holds no cards, stays as it is
-- while its workspace is there, and is ended at the provider when it is not.
--
-- The rest is the text of 331: signature, SECURITY DEFINER, search_path,
-- statement_timeout, and EXECUTE for service_role only. The backend running
-- today works with it as before: the same name, arguments and answer. The
-- backend that comes with it calls admin_restore_backup(), so apply this file
-- first; without it a restore is refused and nothing changes.
--
-- Needs 269, 331 and 112 (admin_apply_schema). Creates and replaces functions
-- only, writes no data, re-runnable. No hosted twin under supabase/migrations.
-- It opens no transaction of its own.

SET lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.admin_restore_database(_actor_user_id uuid, _payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '300s'
AS $$
declare
  _tables   jsonb;
  _merged   text[] := array_remove(array_remove(
                        public.admin_reset_permanent_tables(), '_schema_migrations'), 'billing_account_cards');
  _load     text[];
  _emptied  text[];
  _by_row   text[];
  _touched  text[];
  _cards    jsonb;
  _t        text;
  _rows     jsonb;
  _cols     text;
  _n        bigint;
  _changed  bigint;
  _fk       record;
  _seq      record;
  _role     text := current_setting('session_replication_role');
  _restored jsonb := '{}'::jsonb;
  _skipped  jsonb := '{}'::jsonb;
  _adjusted jsonb := '{}'::jsonb;
begin
  if not public.has_role(_actor_user_id, 'admin') then
    raise exception 'forbidden';
  end if;

  _tables := _payload -> 'tables';
  if _tables is null or jsonb_typeof(_tables) <> 'object' then
    raise exception 'invalid backup payload';
  end if;
  -- The export writes this key when it stops half way.
  if _tables ? '__error__' then
    raise exception 'backup_incomplete';
  end if;

  -- Only tables that exist right now, and never the migration ledger.
  select array_agg(c.relname::text order by c.relname) into _load
    from pg_class c
   where c.relnamespace = 'public'::regnamespace and c.relkind = 'r'
     and c.relname <> '_schema_migrations'
     and _tables ? c.relname::text;
  if _load is null then
    raise exception 'backup contains no known tables';
  end if;
  foreach _t in array _load loop
    if jsonb_typeof(_tables -> _t) <> 'array' then
      raise exception 'invalid backup payload: %', _t;
    end if;
  end loop;

  -- Rows of a table this database does not have would be lost without a word.
  select key into _t
    from jsonb_each(_tables)
   where key <> '_schema_migrations' and key not like 'billing\_v2\_archive.%'
     and not key = any (_load)
     and case when jsonb_typeof(value) = 'array' then jsonb_array_length(value) > 0 else true end
   order by key limit 1;
  if _t is not null then
    raise exception '%: this database has no such table', left(_t, 63) using errcode = 'undefined_table';
  end if;

  -- What is emptied: the file's tables, and no other. One that a kept table
  -- refers to cannot be truncated (nor what it refers to in turn): it is
  -- emptied row by row.
  _emptied := array(select e from unnest(_load) e where not e = any (_merged) order by e);
  with recursive named as (
    select c.oid, c.relname::text as name
      from pg_class c
     where c.relnamespace = 'public'::regnamespace and c.relkind = 'r' and c.relname::text = any (_emptied)
  ), by_row(oid) as (
    select k.confrelid
      from pg_constraint k
     where k.contype = 'f'
       and k.confrelid in (select oid from named) and k.conrelid not in (select oid from named)
    union
    select k.confrelid
      from pg_constraint k
      join by_row b on b.oid = k.conrelid
     where k.contype = 'f' and k.confrelid in (select oid from named)
  )
  select coalesce(array_agg(n.name order by n.name), '{}') into _by_row
    from named n where n.oid in (select oid from by_row);

  -- Nothing is written to a replaced table until the restore is done, whichever
  -- way it is emptied.
  select string_agg(format('public.%I', e), ', ') into _cols from unnest(_emptied) e;
  if _cols is not null then
    execute format('lock table %s in access exclusive mode', _cols);
  end if;

  if 'billing_account_cards' = any (_emptied) then
    select jsonb_agg(to_jsonb(c)) into _cards
      from public.billing_account_cards c
     where c.status <> 'canceled'
       and not exists (
         select 1 from jsonb_array_elements(coalesce(_tables -> 'billing_account_cards', '[]')) f
          where f ->> 'id' = c.id::text);
  end if;

  perform set_config('session_replication_role', 'replica', true);
  -- Triggers are held from here on, but for the two that copy a payment or a
  -- ledger row to 269's archives as it goes.
  alter table public.billing_account_payments enable always trigger trg_billing_account_payments_archive;
  alter table public.billing_account_ledger enable always trigger trg_billing_account_ledger_archive;

  foreach _t in array _emptied loop
    if _t = any (_by_row || array['billing_account_payments', 'billing_account_ledger']) then
      execute format('delete from public.%I', _t);
    end if;
  end loop;
  select string_agg(format('public.%I', e), ', ') into _cols
    from unnest(_emptied) e where not e = any (_by_row);
  if _cols is not null then
    execute 'truncate table ' || _cols;
  end if;

  foreach _t in array _load loop
    _rows := _tables -> _t;
    continue when jsonb_array_length(_rows) = 0;
    -- A column added since the backup keeps its default; a generated one is
    -- computed.
    select string_agg(quote_ident(a.attname), ', ' order by a.attnum) into _cols
      from pg_attribute a
     where a.attrelid = format('public.%I', _t)::regclass
       and a.attnum > 0 and not a.attisdropped and a.attgenerated = ''
       and (_rows -> 0) ? a.attname::text;
    if _cols is null then
      raise exception 'invalid backup payload: %', _t;
    end if;
    begin
      execute format(
        'insert into public.%1$I (%2$s) overriding system value
         select %2$s from jsonb_populate_recordset(null::public.%1$I, $1) on conflict do nothing',
        _t, _cols
      ) using _rows;
      get diagnostics _n = row_count;
    exception when others then
      -- The table and the reason. A value that does not fit its column is
      -- quoted in PostgreSQL's own message, so that one is not passed on.
      raise exception '%: %', _t,
        case when left(sqlstate, 2) in ('22', 'P0', 'XX')
             then format('a row of the file does not fit this table (%s)', sqlstate) else sqlerrm end
        using errcode = sqlstate;
    end;
    _restored := _restored || jsonb_build_object(_t, _n);
    if _n < jsonb_array_length(_rows) and not _t = any (_merged) then
      _skipped := _skipped || jsonb_build_object(_t, jsonb_array_length(_rows) - _n);
    end if;
  end loop;

  if _cards is not null then
    insert into public.billing_account_cards
    select r.*
      from jsonb_array_elements(_cards) x
      cross join lateral jsonb_populate_record(null::public.billing_account_cards, x || jsonb_build_object(
        'status', 'canceling', 'cancel_reason', coalesce(x ->> 'cancel_reason', 'restored'), 'setup_payment_id', null,
        'sync_version', (x ->> 'sync_version')::bigint + 1, 'next_sync_at', now(), 'updated_at', now())) r
    on conflict do nothing;
  end if;
  -- A file from before the saved cards leaves them as they are, but for a
  -- workspace it does not have the card is ended like the ones above.
  if not 'billing_account_cards' = any (_load) and 'workspaces' = any (_load) then
    update public.billing_account_cards c
       set status = 'canceling', cancel_reason = coalesce(c.cancel_reason, 'restored'),
           sync_version = c.sync_version + 1, next_sync_at = now(), updated_at = now()
     where c.status in ('active', 'past_due')
       and not exists (select 1 from public.workspaces w where w.id = c.workspace_id);
  end if;

  -- Rows whose parent is not in the file, by each key's own delete rule: the
  -- loaded rows, and the rows of a kept table whose parent was replaced or
  -- went. A row that goes may leave rows of its own behind, hence the rounds.
  _touched := _emptied;
  loop
    _changed := 0;
    for _fk in
      select k.conname::text as name, c.relname::text as child, p.relname::text as parent, k.confdeltype,
             (select string_agg(format('p.%I = c.%I', pa.attname, ca.attname), ' and ')
                from unnest(k.conkey, k.confkey) as x(child_no, parent_no)
                join pg_attribute ca on ca.attrelid = k.conrelid and ca.attnum = x.child_no
                join pg_attribute pa on pa.attrelid = k.confrelid and pa.attnum = x.parent_no) as same,
             (select string_agg(format('c.%I is not null', ca.attname), ' and ')
                from unnest(k.conkey) as x(child_no)
                join pg_attribute ca on ca.attrelid = k.conrelid and ca.attnum = x.child_no) as named,
             (select string_agg(format('%I = null', ca.attname), ', ')
                from unnest(k.conkey) as x(child_no)
                join pg_attribute ca on ca.attrelid = k.conrelid and ca.attnum = x.child_no
               where not ca.attnotnull
                 and (k.confdelsetcols is null or x.child_no = any (k.confdelsetcols))) as cleared
        from pg_constraint k
        join pg_class c on c.oid = k.conrelid
        join pg_class p on p.oid = k.confrelid
       where k.contype = 'f'
         and c.relnamespace = 'public'::regnamespace and p.relnamespace = 'public'::regnamespace
         and (c.relname::text = any (_load) or p.relname::text = any (_touched))
       order by k.conname
    loop
      execute format(
        case when _fk.confdeltype = 'c' or _fk.cleared is null
             then 'delete from public.%1$I c' else 'update public.%1$I c set %2$s' end
        || ' where %3$s and not exists (select 1 from public.%4$I p where %5$s)',
        _fk.child, _fk.cleared, _fk.named, _fk.parent, _fk.same);
      get diagnostics _n = row_count;
      if _n > 0 then
        _changed := _changed + _n;
        _touched := _touched || _fk.child;
        _adjusted := _adjusted || jsonb_build_object(
          _fk.name, coalesce((_adjusted ->> _fk.name)::bigint, 0) + _n);
      end if;
    end loop;
    exit when _changed = 0;
  end loop;

  for _seq in
    select s.oid::regclass::text as seq, t.relname::text as tbl, a.attname::text as col
      from pg_class s
      join pg_depend d on d.objid = s.oid and d.classid = 'pg_class'::regclass and d.deptype in ('a', 'i')
      join pg_class t on t.oid = d.refobjid
      join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
     where s.relkind = 'S' and t.relnamespace = 'public'::regnamespace
       and t.relname::text = any (_load)
  loop
    execute format('select setval(%1$L, greatest((select max(%2$I) from public.%3$I), (select last_value from %1$s)))',
                   _seq.seq, _seq.col, _seq.tbl);
  end loop;

  alter table public.billing_account_payments enable trigger trg_billing_account_payments_archive;
  alter table public.billing_account_ledger enable trigger trg_billing_account_ledger_archive;
  perform set_config('session_replication_role', _role, true);

  return jsonb_build_object('restored', _restored, 'skipped', _skipped, 'adjusted', _adjusted);
end;
$$;

-- ─── A full backup: its structure and its rows in one transaction ─────────
--
-- _with_structure: apply the file's `schema` before its rows. Statements that
-- could not be applied are counted in the answer's `schema`, as
-- admin_apply_schema counts them; a row they leave without a table or a
-- column's rule is then the restore's error, and the structure goes back too.
CREATE OR REPLACE FUNCTION public.admin_restore_backup(_actor_user_id uuid, _payload jsonb, _with_structure boolean)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '300s'
AS $$
declare
  _schema jsonb;
begin
  if not public.has_role(_actor_user_id, 'admin') then
    raise exception 'forbidden';
  end if;
  if coalesce(_with_structure, false) and jsonb_typeof(_payload -> 'schema') = 'array' then
    _schema := public.admin_apply_schema(_actor_user_id, _payload -> 'schema');
  end if;
  return public.admin_restore_database(_actor_user_id, _payload) || jsonb_build_object('schema', _schema);
end;
$$;

-- ─── Server only ──────────────────────────────────────────────────────────
DO $m412$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.admin_restore_database(uuid, jsonb)',
    'public.admin_restore_backup(uuid, jsonb, boolean)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
      EXECUTE format('REVOKE ALL ON FUNCTION %s FROM authenticated', f);
    END IF;
    IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO service_role', f);
    END IF;
  END LOOP;
END
$m412$;
