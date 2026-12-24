-- 331b — Super Admin → Database: exports that carry the whole database
-- (docs/operations/DATABASE_BACKUPS.md, "The other exports").
--
-- The JSON backup, the SQL dump and the one-click migration read the
-- database through these functions, and what they leave out is missing on the
-- database built from them.
--
--   Rows. A table was paged by OFFSET, ordered by its first column only.
--   Where that column repeats, rows with the same value may come in another
--   order on the next page, so one row could be read twice and another not
--   at all; and a row deleted between two pages moved every later one. The
--   exports now page with admin_export_table_page: by the whole primary
--   key, from the last key read. admin_export_table keeps its arguments and
--   answer for callers that page by offset, and orders by the primary key.
--
--   Rights. pg_get_functiondef carries no grants, and PostgreSQL (and a
--   hosted target's default privileges) gives a new function to everyone.
--   Each function is now followed by who may run it here, after taking back
--   what the target gave by default; tables, views and sequences likewise. A
--   view keeps its options (security_invoker).
--
--   Structure. A plain unique index that a foreign key refers to was taken
--   for a constraint's own and left out, and the key then failed; foreign
--   keys now come after every index. Composite types are created
--   (303's row type), and a sequence no column owns (the receipt numbers)
--   goes on from its value here instead of from 1.
--
-- The comparison (admin_database_inventory) also lists who may use each
-- function, table, view and sequence (`privileges`), so a difference shows.
--
-- Same signatures and grants for the functions that existed, EXECUTE for
-- service_role only on all of them. The backend running today works with it
-- as before; the backend that comes with it needs it. Creates and replaces
-- functions only, writes no data, re-runnable.

SET lock_timeout = '5s';

-- ─── 1. Rows, page by page ────────────────────────────────────────────────

-- The columns that name one row of a table, quoted, and their types: its
-- primary key, or its place on disk for a table without one.
CREATE OR REPLACE FUNCTION public.admin_export_key(_schema text, _name text, OUT cols text[], OUT types text[])
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  select coalesce(array_agg(quote_ident(a.attname) order by k.position), '{ctid}'),
         coalesce(array_agg(format_type(a.atttypid, a.atttypmod) order by k.position), '{tid}')
    from pg_index i
    join pg_class c on c.oid = i.indrelid
    join pg_namespace n on n.oid = c.relnamespace
    cross join lateral unnest(i.indkey::smallint[]) with ordinality as k(attnum, position)
    join pg_attribute a on a.attrelid = i.indrelid and a.attnum = k.attnum
   where n.nspname = _schema and c.relname = _name and i.indisprimary
$$;

-- One page of a table and the key of its last row: {rows, next}. The next
-- page is asked for with `next` as _after; the last page has fewer rows than
-- _limit.
CREATE OR REPLACE FUNCTION public.admin_export_table_page(
  _actor_user_id uuid, _table text, _limit integer DEFAULT 1000, _after jsonb DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '120s'
AS $$
DECLARE
  _schema text := 'public';
  _name   text := _table;
  _key    record;
  _order  text;
  _values text;
  _where  text := '';
  _result jsonb;
BEGIN
  IF NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _table LIKE 'billing\_v2\_archive.%' THEN
    _schema := 'billing_v2_archive';
    _name := substr(_table, length('billing_v2_archive.') + 1);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = _schema AND c.relkind = 'r' AND c.relname::text = _name
  ) THEN
    RAISE EXCEPTION 'unknown table %', _table;
  END IF;
  IF _limit IS NULL OR _limit <= 0 OR _limit > 5000 THEN
    _limit := 1000;
  END IF;

  SELECT k.cols, k.types INTO _key FROM public.admin_export_key(_schema, _name) k;
  SELECT string_agg('t.' || c, ', ' ORDER BY n), string_agg(format('t.%s::text', c), ', ' ORDER BY n)
    INTO _order, _values
    FROM unnest(_key.cols) WITH ORDINALITY AS x(c, n);
  IF _after IS NOT NULL AND jsonb_typeof(_after) <> 'null' THEN
    IF jsonb_typeof(_after) <> 'array' OR jsonb_array_length(_after) <> cardinality(_key.cols) THEN
      RAISE EXCEPTION 'invalid page key for %', _table;
    END IF;
    SELECT format('WHERE (%s) > (%s)', _order, string_agg(format('($1 ->> %s)::%s', n - 1, ty), ', ' ORDER BY n))
      INTO _where
      FROM unnest(_key.types) WITH ORDINALITY AS x(ty, n);
  END IF;

  EXECUTE format(
    'SELECT jsonb_build_object(
              ''rows'', coalesce(jsonb_agg(p.r ORDER BY p.n), ''[]''::jsonb),
              ''next'', jsonb_agg(p.k ORDER BY p.n DESC) -> 0)
       FROM (SELECT to_jsonb(t) AS r, jsonb_build_array(%1$s) AS k, row_number() OVER (ORDER BY %2$s) AS n
               FROM %3$I.%4$I t %5$s ORDER BY %2$s LIMIT %6$s) p',
    _values, _order, _schema, _name, _where, _limit
  ) INTO _result USING _after;

  RETURN _result;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_export_table(_actor_user_id uuid, _table text, _limit integer DEFAULT 1000, _offset integer DEFAULT 0)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public'
SET statement_timeout TO '120s'
AS $$
DECLARE
  _rows   jsonb;
  _schema text := 'public';
  _name   text := _table;
BEGIN
  IF NOT public.has_role(_actor_user_id, 'admin') THEN
    RAISE EXCEPTION 'forbidden';
  END IF;
  IF _table LIKE 'billing\_v2\_archive.%' THEN
    _schema := 'billing_v2_archive';
    _name := substr(_table, length('billing_v2_archive.') + 1);
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
     WHERE n.nspname = _schema AND c.relkind = 'r' AND c.relname::text = _name
  ) THEN
    RAISE EXCEPTION 'unknown table %', _table;
  END IF;
  IF _limit IS NULL OR _limit <= 0 OR _limit > 5000 THEN
    _limit := 1000;
  END IF;

  EXECUTE format(
    'SELECT coalesce(jsonb_agg(to_jsonb(t)), ''[]''::jsonb) FROM (SELECT * FROM %I.%I ORDER BY %s OFFSET %s LIMIT %s) t',
    _schema, _name, (SELECT array_to_string(k.cols, ', ') FROM public.admin_export_key(_schema, _name) k),
    greatest(coalesce(_offset, 0), 0), _limit
  ) INTO _rows;

  RETURN _rows;
END;
$$;

-- ─── 2. Rights, as statements ─────────────────────────────────────────────

-- Who may use an object, for the roles both kinds of target have: everything
-- is taken back first, then granted as it is here. MAINTAIN is left out: a
-- target before PostgreSQL 17 does not know it.
CREATE OR REPLACE FUNCTION public.admin_export_acl(_object text, _acl aclitem[])
RETURNS SETOF text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  select format('REVOKE ALL ON %s FROM PUBLIC, anon, authenticated, service_role;', _object)
  union all
  (select format('GRANT %s ON %s TO %s;',
                 string_agg(distinct a.privilege_type, ', '), _object,
                 coalesce(quote_ident(r.rolname), 'PUBLIC'))
     from aclexplode(_acl) a
     left join pg_roles r on r.oid = a.grantee
    where (a.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))
      and a.privilege_type <> 'MAINTAIN'
    group by r.rolname
    order by r.rolname)
$$;

CREATE OR REPLACE FUNCTION public.admin_export_function_acl(_function oid)
RETURNS SETOF text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  select x.stmt
    from pg_proc p
    cross join lateral public.admin_export_acl(
      format('%s public.%I(%s)', case p.prokind when 'p' then 'PROCEDURE' else 'FUNCTION' end,
             p.proname, pg_get_function_identity_arguments(p.oid)),
      coalesce(p.proacl, acldefault('f', p.proowner))) as x(stmt)
   where p.oid = _function
$$;

CREATE OR REPLACE FUNCTION public.admin_export_relation_acl(_relation oid)
RETURNS SETOF text
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  select x.stmt
    from pg_class c
    cross join lateral public.admin_export_acl(
      format('%s public.%I', case c.relkind when 'S' then 'SEQUENCE' else 'TABLE' end, c.relname),
      coalesce(c.relacl, acldefault(case c.relkind when 'S' then 's' else 'r' end::"char", c.relowner))) as x(stmt)
   where c.oid = _relation
$$;

-- ─── 3. The structure ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_export_schema_ddl(_actor_user_id uuid)
 RETURNS SETOF text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '120s'
AS $function$
declare
  r record;
begin
  if not public.has_role(_actor_user_id, 'admin') then
    raise exception 'forbidden';
  end if;

  return next 'CREATE SCHEMA IF NOT EXISTS public;';
  return next 'CREATE SCHEMA IF NOT EXISTS extensions;';

  -- extensions (recreate in the same schema they live in on the source)
  for r in
    select e.extname, n.nspname
    from pg_extension e
    join pg_namespace n on n.oid = e.extnamespace
    where e.extname not in ('plpgsql', 'supabase_vault')
    order by e.extname
  loop
    return next format(
      'DO $do$ BEGIN CREATE EXTENSION IF NOT EXISTS %I WITH SCHEMA %I; EXCEPTION WHEN others THEN NULL; END $do$;',
      r.extname, r.nspname);
  end loop;

  -- enum types (skip anything owned by an extension)
  for r in
    select t.typname,
           string_agg(quote_literal(e.enumlabel), ', ' order by e.enumsortorder) as labels
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    join pg_enum e on e.enumtypid = t.oid
    where n.nspname = 'public'
      and not exists (select 1 from pg_depend d where d.objid = t.oid and d.deptype = 'e')
    group by t.typname
    order by t.typname
  loop
    return next format(
      'DO $do$ BEGIN CREATE TYPE public.%I AS ENUM (%s); EXCEPTION WHEN duplicate_object THEN NULL; END $do$;',
      r.typname, r.labels);
  end loop;

  -- domains
  for r in
    select t.typname, format_type(t.typbasetype, t.typtypmod) as base
    from pg_type t
    join pg_namespace n on n.oid = t.typnamespace
    where n.nspname = 'public' and t.typtype = 'd'
      and not exists (select 1 from pg_depend d where d.objid = t.oid and d.deptype = 'e')
    order by t.typname
  loop
    return next format(
      'DO $do$ BEGIN CREATE DOMAIN public.%I AS %s; EXCEPTION WHEN duplicate_object THEN NULL; END $do$;',
      r.typname, r.base);
  end loop;

  -- composite types (functions return them)
  for r in
    select c.relname,
           (select string_agg(format('%I %s', a.attname, format_type(a.atttypid, a.atttypmod)), ', ' order by a.attnum)
              from pg_attribute a
             where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as cols
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'c'
      and not exists (select 1 from pg_depend d where d.objid = c.reltype and d.deptype = 'e')
    order by c.relname
  loop
    return next format(
      'DO $do$ BEGIN CREATE TYPE public.%I AS (%s); EXCEPTION WHEN duplicate_object OR duplicate_table THEN NULL; END $do$;',
      r.relname, r.cols);
  end loop;

  -- ALL sequences (including serial/identity-owned ones: a plain CREATE TABLE
  -- with DEFAULT nextval(...) does not create them)
  for r in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'S'
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
    order by 1
  loop
    return next format('CREATE SEQUENCE IF NOT EXISTS public.%I;', r.relname);
  end loop;

  -- functions, first pass: column defaults and generated expressions may call
  -- them, so they must exist before the tables (bodies referencing tables can
  -- fail here and are replayed again after the tables exist)
  for r in
    select pg_get_functiondef(p.oid) as def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind in ('f', 'p')
      and p.proname not like 'admin_export_schema_ddl%'
      and p.prolang <> (select oid from pg_language where lanname = 'c')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    order by p.proname
  loop
    return next r.def || ';';
  end loop;

  -- tables + columns
  for r in
    select c.oid, c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r'
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
    order by c.relname
  loop
    return next format('CREATE TABLE IF NOT EXISTS public.%I (%s);', r.relname, (
      select string_agg(
        format('%I %s%s%s',
          a.attname,
          format_type(a.atttypid, a.atttypmod),
          case
            when a.attgenerated = 's'
              then ' GENERATED ALWAYS AS (' || pg_get_expr(ad.adbin, ad.adrelid) || ') STORED'
            when a.attidentity in ('a','d')
              then ' GENERATED ' || case a.attidentity when 'a' then 'ALWAYS' else 'BY DEFAULT' end || ' AS IDENTITY'
            when ad.adbin is not null then ' DEFAULT ' || pg_get_expr(ad.adbin, ad.adrelid)
            else '' end,
          case when a.attnotnull and a.attgenerated = '' then ' NOT NULL' else '' end),
        ', ' order by a.attnum)
      from pg_attribute a
      left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
      where a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
    ));
  end loop;

  -- missing columns for tables that already exist on the target
  for r in
    select cl.relname,
           a.attname,
           format_type(a.atttypid, a.atttypmod) as typ,
           case
             when a.attgenerated = 's'
               then ' GENERATED ALWAYS AS (' || pg_get_expr(ad.adbin, ad.adrelid) || ') STORED'
             when a.attidentity in ('a','d')
               then ' GENERATED ' || case a.attidentity when 'a' then 'ALWAYS' else 'BY DEFAULT' end || ' AS IDENTITY'
             when ad.adbin is not null then ' DEFAULT ' || pg_get_expr(ad.adbin, ad.adrelid)
             else '' end as extra
    from pg_class cl
    join pg_namespace n on n.oid = cl.relnamespace
    join pg_attribute a on a.attrelid = cl.oid and a.attnum > 0 and not a.attisdropped
    left join pg_attrdef ad on ad.adrelid = a.attrelid and ad.adnum = a.attnum
    where n.nspname = 'public' and cl.relkind = 'r'
    order by cl.relname, a.attnum
  loop
    return next format('ALTER TABLE public.%I ADD COLUMN IF NOT EXISTS %I %s%s;',
      r.relname, r.attname, r.typ, r.extra);
  end loop;

  -- link owned sequences back to their columns
  for r in
    select s.relname as seq, t.relname as tbl, a.attname as col
    from pg_class s
    join pg_namespace n on n.oid = s.relnamespace
    join pg_depend d on d.objid = s.oid and d.deptype in ('a','i')
    join pg_class t on t.oid = d.refobjid
    join pg_attribute a on a.attrelid = t.oid and a.attnum = d.refobjsubid
    where n.nspname = 'public' and s.relkind = 'S'
    order by s.relname
  loop
    return next format('ALTER SEQUENCE public.%I OWNED BY public.%I.%I;', r.seq, r.tbl, r.col);
  end loop;

  -- a sequence no column owns (the receipt numbers) goes on from where it
  -- is; it never goes back on a database that is already further
  for r in
    select s.relname, q.last_value
    from pg_class s
    join pg_namespace n on n.oid = s.relnamespace
    join pg_sequences q on q.schemaname = n.nspname and q.sequencename = s.relname
    where n.nspname = 'public' and s.relkind = 'S' and q.last_value is not null
      and not exists (select 1 from pg_depend d where d.objid = s.oid and d.deptype in ('a', 'i', 'e'))
    order by s.relname
  loop
    return next format('SELECT setval(%L, greatest(%s, last_value)) FROM public.%I;',
      format('public.%I', r.relname), r.last_value, r.relname);
  end loop;

  -- constraints but the foreign keys, added after all tables exist
  for r in
    select c.conname, cl.relname, pg_get_constraintdef(c.oid) as def
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public' and cl.relkind = 'r' and c.contype in ('p', 'u', 'c', 'x')
    order by case c.contype when 'p' then 0 when 'u' then 1 when 'c' then 2 else 3 end, cl.relname, c.conname
  loop
    return next format(
      'DO $do$ BEGIN ALTER TABLE public.%I ADD CONSTRAINT %I %s; EXCEPTION WHEN duplicate_table OR duplicate_object OR invalid_table_definition THEN NULL; END $do$;',
      r.relname, r.conname, r.def);
  end loop;

  -- indexes no constraint made. A foreign key only refers to its parent's
  -- unique index, which may be a plain one, so it does not count here
  for r in
    select replace(pg_get_indexdef(i.indexrelid), 'CREATE INDEX ', 'CREATE INDEX IF NOT EXISTS ') as def
    from pg_index i
    join pg_class ic on ic.oid = i.indexrelid
    join pg_class tc on tc.oid = i.indrelid
    join pg_namespace n on n.oid = tc.relnamespace
    where n.nspname = 'public' and tc.relkind = 'r'
      and not exists (
        select 1 from pg_constraint c
        where c.conindid = i.indexrelid and c.conrelid = i.indrelid and c.contype in ('p', 'u', 'x'))
    order by ic.relname
  loop
    return next replace(r.def, 'CREATE UNIQUE INDEX ', 'CREATE UNIQUE INDEX IF NOT EXISTS ') || ';';
  end loop;

  -- foreign keys, once every unique index they refer to exists
  for r in
    select c.conname, cl.relname, pg_get_constraintdef(c.oid) as def
    from pg_constraint c
    join pg_class cl on cl.oid = c.conrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public' and cl.relkind = 'r' and c.contype = 'f'
    order by cl.relname, c.conname
  loop
    return next format(
      'DO $do$ BEGIN ALTER TABLE public.%I ADD CONSTRAINT %I %s; EXCEPTION WHEN duplicate_table OR duplicate_object OR invalid_table_definition THEN NULL; END $do$;',
      r.relname, r.conname, r.def);
  end loop;

  -- functions, second pass (bodies that depend on tables/views)
  for r in
    select p.oid, pg_get_functiondef(p.oid) as def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.prokind in ('f', 'p')
      and p.proname not like 'admin_export_schema_ddl%'
      and p.prolang <> (select oid from pg_language where lanname = 'c')
      and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    order by p.proname
  loop
    return next r.def || ';';
    return query select public.admin_export_function_acl(r.oid);
  end loop;

  -- views (may reference functions, so they come after them)
  for r in
    select c.relname, pg_get_viewdef(c.oid, true) as def,
           case when c.reloptions is null then '' else ' WITH (' || array_to_string(c.reloptions, ', ') || ')' end as opts
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'v'
    order by c.relname
  loop
    return next format('CREATE OR REPLACE VIEW public.%I%s AS %s', r.relname, r.opts, r.def);
  end loop;

  -- materialized views
  for r in
    select c.relname, pg_get_viewdef(c.oid, true) as def
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'm'
    order by c.relname
  loop
    return next format(
      'DO $do$ BEGIN CREATE MATERIALIZED VIEW public.%I AS %s; EXCEPTION WHEN duplicate_table THEN NULL; END $do$;',
      r.relname, r.def);
  end loop;

  -- triggers
  for r in
    select pg_get_triggerdef(t.oid) as def, t.tgname, cl.relname
    from pg_trigger t
    join pg_class cl on cl.oid = t.tgrelid
    join pg_namespace n on n.oid = cl.relnamespace
    where n.nspname = 'public' and not t.tgisinternal
    order by cl.relname, t.tgname
  loop
    return next format('DROP TRIGGER IF EXISTS %I ON public.%I;', r.tgname, r.relname);
    return next r.def || ';';
  end loop;

  -- row level security + policies
  for r in
    select c.relname
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
    order by c.relname
  loop
    return next format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', r.relname);
  end loop;

  for r in
    select p.policyname, p.tablename, p.permissive, p.roles, p.cmd, p.qual, p.with_check
    from pg_policies p
    where p.schemaname = 'public'
    order by p.tablename, p.policyname
  loop
    return next format('DROP POLICY IF EXISTS %I ON public.%I;', r.policyname, r.tablename);
    return next format(
      'CREATE POLICY %I ON public.%I AS %s FOR %s TO %s%s%s;',
      r.policyname, r.tablename,
      case when r.permissive = 'PERMISSIVE' then 'PERMISSIVE' else 'RESTRICTIVE' end,
      r.cmd,
      array_to_string(r.roles, ', '),
      case when r.qual is not null then ' USING (' || r.qual || ')' else '' end,
      case when r.with_check is not null then ' WITH CHECK (' || r.with_check || ')' else '' end);
  end loop;

  -- who may use the tables, views and sequences: exactly as here. A target
  -- may give new tables to every role by default, so what is not granted
  -- here is taken back first
  for r in
    select c.oid
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind in ('r', 'v', 'm', 'S')
      and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
    order by c.relkind, c.relname
  loop
    return query select public.admin_export_relation_acl(r.oid);
  end loop;

  return;
end;
$function$;

CREATE OR REPLACE FUNCTION public.admin_export_function_ddl(_actor_user_id uuid, _name text)
 RETURNS SETOF text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  r record;
begin
  if not public.has_role(_actor_user_id, 'admin') then
    raise exception 'forbidden';
  end if;

  for r in
    select p.oid, pg_get_functiondef(p.oid) || ';' as def
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = _name and p.prokind in ('f','p')
  loop
    return next r.def;
    return query select public.admin_export_function_acl(r.oid);
  end loop;
end;
$function$;

-- ─── 4. The comparison ───────────────────────────────────────────────────────

-- The same statement as INVENTORY_SQL in server/services/database/inventoryCompare.ts.
CREATE OR REPLACE FUNCTION public.admin_database_inventory(_actor_user_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
 SET statement_timeout TO '180s'
AS $function$
declare
  result jsonb;
begin
  if not public.has_role(_actor_user_id, 'admin') then
    raise exception 'forbidden';
  end if;

  select jsonb_build_object(
    'tables', coalesce((
      select jsonb_object_agg(x.relname, jsonb_build_object('columns', x.cols, 'rows', x.nrows))
      from (
        select c.relname,
               (select coalesce(jsonb_object_agg(a.attname, format_type(a.atttypid, a.atttypmod)), '{}'::jsonb)
                  from pg_attribute a
                 where a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped) as cols,
               coalesce(((xpath('/row/c/text()',
                 query_to_xml(format('select count(*) as c from public.%I', c.relname), false, true, '')))[1])::text::bigint, 0) as nrows
          from pg_class c
          join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'r'
      ) x), '{}'::jsonb),
    'views', coalesce((select jsonb_agg(s.v order by s.v) from (
        select c.relname as v from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind in ('v','m')) s), '[]'::jsonb),
    'functions', coalesce((select jsonb_agg(s.v order by s.v) from (
        select p.oid::regprocedure::text as v from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public') s), '[]'::jsonb),
    'triggers', coalesce((select jsonb_agg(s.v order by s.v) from (
        select cl.relname || '.' || t.tgname as v
          from pg_trigger t join pg_class cl on cl.oid = t.tgrelid
          join pg_namespace n on n.oid = cl.relnamespace
         where n.nspname = 'public' and not t.tgisinternal) s), '[]'::jsonb),
    'policies', coalesce((select jsonb_agg(s.v order by s.v) from (
        select tablename || '.' || policyname as v from pg_policies where schemaname = 'public') s), '[]'::jsonb),
    'indexes', coalesce((select jsonb_agg(s.v order by s.v) from (
        select indexname as v from pg_indexes where schemaname = 'public') s), '[]'::jsonb),
    'sequences', coalesce((select jsonb_agg(s.v order by s.v) from (
        select c.relname as v from pg_class c join pg_namespace n on n.oid = c.relnamespace
         where n.nspname = 'public' and c.relkind = 'S') s), '[]'::jsonb),
    'enums', coalesce((select jsonb_object_agg(e.typname, e.labels) from (
        select tt.typname, jsonb_agg(en.enumlabel order by en.enumsortorder) as labels
          from pg_type tt join pg_namespace n on n.oid = tt.typnamespace
          join pg_enum en on en.enumtypid = tt.oid
         where n.nspname = 'public' group by tt.typname) e), '{}'::jsonb),
    'constraints', coalesce((select jsonb_agg(s.v order by s.v) from (
        select cl.relname || '.' || co.conname as v
          from pg_constraint co join pg_class cl on cl.oid = co.conrelid
          join pg_namespace n on n.oid = cl.relnamespace
         where n.nspname = 'public') s), '[]'::jsonb),
    'privileges', coalesce((select jsonb_agg(s.v order by s.v) from (
        select o.name || ' ' || g.who || ' ' || g.rights as v
          from (
            select p.oid::regprocedure::text as name, coalesce(p.proacl, acldefault('f', p.proowner)) as acl
              from pg_proc p
             where p.pronamespace = 'public'::regnamespace
               and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
            union all
            select c.relname::text, coalesce(c.relacl, acldefault(case c.relkind when 'S' then 's' else 'r' end::"char", c.relowner))
              from pg_class c
             where c.relnamespace = 'public'::regnamespace and c.relkind in ('r', 'v', 'm', 'S')
               and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
          ) o
          cross join lateral (
            select coalesce(r.rolname::text, 'PUBLIC') as who, string_agg(a.privilege_type, ',' order by a.privilege_type) as rights
              from aclexplode(o.acl) a
              left join pg_roles r on r.oid = a.grantee
             where (a.grantee = 0 or r.rolname in ('anon', 'authenticated', 'service_role'))
               and a.privilege_type <> 'MAINTAIN'
             group by 1
          ) g) s), '[]'::jsonb)
  ) into result;

  return result;
end;
$function$;

-- ─── 5. Server only ───────────────────────────────────────────────────────
DO $m331b$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.admin_export_key(text, text)',
    'public.admin_export_table_page(uuid, text, integer, jsonb)',
    'public.admin_export_table(uuid, text, integer, integer)',
    'public.admin_export_acl(text, aclitem[])',
    'public.admin_export_function_acl(oid)',
    'public.admin_export_relation_acl(oid)',
    'public.admin_export_schema_ddl(uuid)',
    'public.admin_export_function_ddl(uuid, text)',
    'public.admin_database_inventory(uuid)'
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
$m331b$;
