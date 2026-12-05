// The four catalog queries of the live checks (Day 17).
// NOTE: the course file day-17-files/live-probes.sql was not available, so these are OURS, not the course's tested ones.
// Rules: only Postgres's own catalog (pg_catalog), never a table of the founder's; every name schema qualified; read only.

// More rows than this and the answer would be cut short, so that part counts as "could not read" (never as "not there").
export const MAX_ROWS = 1000;

export const TABLES_SQL = `
select c.relname as table_name, c.relrowsecurity as rls_enabled,
       pg_catalog.has_table_privilege('anon', c.oid, 'SELECT, INSERT, UPDATE, DELETE') as anon_has_access
from pg_catalog.pg_class c
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p')
order by c.relname
limit 1001`;

export const POLICIES_SQL = `
select tablename as table_name, policyname as policy_name, cmd as command, qual, with_check,
       (permissive = 'PERMISSIVE') as permissive, pg_catalog.array_to_string(roles, ',') as roles
from pg_catalog.pg_policies
where schemaname = 'public'
order by tablename, policyname
limit 1001`;

// Functions of the app's own schemas (not the ones Supabase or an extension owns). "anon can execute" needs the schema too.
export const FUNCTIONS_SQL = `
select n.nspname as schema_name,
       p.proname as function_name,
       p.prosecdef as security_definer,
       exists (select 1 from pg_catalog.unnest(p.proconfig) as setting(value) where setting.value like 'search_path=%') as has_search_path,
       (pg_catalog.has_schema_privilege('anon', n.oid, 'USAGE') and pg_catalog.has_function_privilege('anon', p.oid, 'EXECUTE')) as anon_can_execute,
       (pg_catalog.has_schema_privilege('authenticated', n.oid, 'USAGE') and pg_catalog.has_function_privilege('authenticated', p.oid, 'EXECUTE')) as signed_in_can_execute,
       (p.prorettype in ('pg_catalog.trigger'::pg_catalog.regtype, 'pg_catalog.event_trigger'::pg_catalog.regtype)) as is_trigger
from pg_catalog.pg_proc p
join pg_catalog.pg_namespace n on n.oid = p.pronamespace
where p.prokind = 'f'
  and n.nspname not like 'pg\\_%'
  and n.nspname not in ('information_schema', 'auth', 'storage', 'realtime', 'extensions', 'graphql', 'graphql_public', 'vault',
                        'pgsodium', 'pgbouncer', 'net', 'cron', 'supabase_functions', 'supabase_migrations', '_realtime', '_analytics')
  and not exists (select 1 from pg_catalog.pg_depend d
                  where d.classid = 'pg_catalog.pg_proc'::pg_catalog.regclass and d.objid = p.oid and d.deptype = 'e')
order by n.nspname, p.proname
limit 1001`;

// Foreign keys whose first column is not the first column of any full (not partial), valid index.
export const UNINDEXED_FKS_SQL = `
select c.relname as table_name, a.attname as column_name
from pg_catalog.pg_constraint con
join pg_catalog.pg_class c on c.oid = con.conrelid
join pg_catalog.pg_namespace n on n.oid = c.relnamespace
join pg_catalog.pg_attribute a on a.attrelid = con.conrelid and a.attnum = con.conkey[1]
where con.contype = 'f' and n.nspname = 'public'
  and not exists (select 1 from pg_catalog.pg_index i
                  where i.indrelid = con.conrelid and i.indisvalid and i.indpred is null and i.indkey[0] = con.conkey[1])
order by c.relname, a.attname
limit 1001`;
