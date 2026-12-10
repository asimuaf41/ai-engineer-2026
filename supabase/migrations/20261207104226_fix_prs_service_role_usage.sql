-- The server calls server.start_fix, approve_fix and discard_fix as service_role, and those call private.is_org_admin.
-- Day 18's migration granted execute on that function but not usage on its schema, so every call stopped with 42501.
-- Usage only opens the schema: service_role still needs execute on each function inside it.
grant usage on schema private to service_role;
