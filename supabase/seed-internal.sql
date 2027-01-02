-- NOT run automatically (config.toml seeds only seed.sql). Run it by hand, once, after creating your test org:
-- replace the placeholder with the org id, then paste the line into Studio's SQL editor.
-- Orgs listed here are left out of server.cost_report.
insert into public.internal_orgs (org_id, reason) values ('<my test org id>', 'my test workspace');
