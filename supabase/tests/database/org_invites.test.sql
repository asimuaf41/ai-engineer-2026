-- Team invites: who may invite, and that a link works once, in time, and only for the invited email. Run with: pnpm db:test
begin;
create extension if not exists pgtap with schema extensions;
select plan(25);

-- Acme: Ann (owner), Adam (admin), Mia (member). Globex: Gus (owner). Bea and Eve are invited people.
insert into auth.users (id, email, email_confirmed_at) values
  ('11111111-1111-1111-1111-111111111111', 'ann@example.test', now()),
  ('22222222-2222-2222-2222-222222222222', 'adam@example.test', now()),
  ('33333333-3333-3333-3333-333333333333', 'mia@example.test', now()),
  ('44444444-4444-4444-4444-444444444444', 'gus@example.test', now()),
  ('55555555-5555-5555-5555-555555555555', 'bea@example.test', now()),
  ('66666666-6666-6666-6666-666666666666', 'eve@example.test', now());
insert into public.orgs (id, name, slug, created_by) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Acme', 'acme-invites', '11111111-1111-1111-1111-111111111111'),
  ('bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', 'Globex', 'globex-invites', '44444444-4444-4444-4444-444444444444');
insert into public.org_members (org_id, user_id, role) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '22222222-2222-2222-2222-222222222222', 'admin'),
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '33333333-3333-3333-3333-333333333333', 'member');

-- ----- Mia, a member of Acme -----
select set_config('request.jwt.claims', '{"sub":"33333333-3333-3333-3333-333333333333","role":"authenticated"}', true);
set local role authenticated;
select throws_ok($$insert into public.org_invites (org_id, email, role, token_hash, created_by) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'x@example.test', 'member', repeat('0', 64), '33333333-3333-3333-3333-333333333333')$$, '42501', null, 'a member cannot invite');
reset role;

-- ----- Adam, an admin of Acme -----
select set_config('request.jwt.claims', '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}', true);
set local role authenticated;
select lives_ok($$insert into public.org_invites (org_id, email, role, token_hash, created_by) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bea@example.test', 'member', repeat('a', 64), '22222222-2222-2222-2222-222222222222')$$, 'an admin can invite');
select throws_ok($$insert into public.org_invites (org_id, email, role, token_hash, created_by) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bea@example.test', 'member', repeat('b', 64), '22222222-2222-2222-2222-222222222222')$$, '23505', null, 'only one open invite per email');
select is((select count(*)::int from public.org_invites), 1, 'an admin sees the invites of their workspace');
select throws_ok($$select token_hash from public.org_invites$$, '42501', null, 'token_hash cannot be read from the browser');
select throws_ok($$select * from server.use_invite(repeat('a', 64), '55555555-5555-5555-5555-555555555555', true)$$, '42501', null, 'a signed-in person cannot call the server functions');
reset role;

-- ----- Gus, the owner of Globex -----
select set_config('request.jwt.claims', '{"sub":"44444444-4444-4444-4444-444444444444","role":"authenticated"}', true);
set local role authenticated;
select is((select count(*)::int from public.org_invites), 0, 'Globex cannot see the invites of Acme');
select throws_ok($$insert into public.org_invites (org_id, email, role, token_hash, created_by) values ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'x@example.test', 'admin', repeat('c', 64), '44444444-4444-4444-4444-444444444444')$$, '42501', null, 'Globex cannot invite into Acme');
reset role;

set local role anon;
select throws_ok($$select id from public.org_invites$$, '42501', null, 'a visitor who is not signed in gets nothing');
reset role;

-- ----- The server, on behalf of the invited people -----
select is((select outcome from server.use_invite(repeat('a', 64), '66666666-6666-6666-6666-666666666666', true)), 'wrong_email', 'another email cannot accept');
select is((select outcome from server.use_invite(repeat('a', 64), '55555555-5555-5555-5555-555555555555', false)), 'ok', 'looking at an invite does not use it');
select is((select outcome from server.use_invite(repeat('a', 64), '55555555-5555-5555-5555-555555555555', true)), 'accepted', 'the invited email can accept');
select is((select role from public.org_members where org_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and user_id = '55555555-5555-5555-5555-555555555555'), 'member', 'and is now a member');
select is((select outcome from server.use_invite(repeat('a', 64), '55555555-5555-5555-5555-555555555555', true)), 'used', 'an invite cannot be used twice');
select is((select count(*)::int from public.audit_log where action = 'org.invite_accepted'), 1, 'accepting is written to the audit log once');

insert into public.org_invites (org_id, email, role, token_hash, created_by, expires_at) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'eve@example.test', 'admin', repeat('e', 64), '11111111-1111-1111-1111-111111111111', now() - interval '1 minute');
select is((select outcome from server.use_invite(repeat('e', 64), '66666666-6666-6666-6666-666666666666', true)), 'expired', 'an expired invite fails');

select is(server.replace_invite('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'bea@example.test', '11111111-1111-1111-1111-111111111111'), 'member', 'someone already in the workspace is not invited again');
select is(server.cancel_invite('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', (select id from public.org_invites where token_hash = repeat('e', 64)), '33333333-3333-3333-3333-333333333333'), false, 'a member cannot cancel an invite');
select is((select count(*)::int from server.list_members('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '44444444-4444-4444-4444-444444444444')), 0, 'an outsider gets no member list');

select is(server.remove_member('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '33333333-3333-3333-3333-333333333333', '22222222-2222-2222-2222-222222222222'), 'denied', 'an admin cannot remove a member');
select is(server.remove_member('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '11111111-1111-1111-1111-111111111111', '11111111-1111-1111-1111-111111111111'), 'denied', 'an owner cannot be removed');
select is(server.remove_member('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', '55555555-5555-5555-5555-555555555555', '11111111-1111-1111-1111-111111111111'), 'removed', 'an owner can remove a member');
select is((select outcome from server.use_invite(repeat('a', 64), '55555555-5555-5555-5555-555555555555', true)), 'used', 'and the old link does not bring them back');

delete from public.org_invites where token_hash = repeat('e', 64);
insert into public.org_invites (org_id, email, role, token_hash, created_by) values
  ('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'eve@example.test', 'member', repeat('d', 64), '22222222-2222-2222-2222-222222222222');
select is(server.cancel_invite('aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', (select id from public.org_invites where token_hash = repeat('d', 64)), '44444444-4444-4444-4444-444444444444'), false, 'another workspace owner cannot cancel an Acme invite');
update public.org_members set role = 'member' where org_id = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa' and user_id = '22222222-2222-2222-2222-222222222222';
select is((select outcome from server.use_invite(repeat('d', 64), '66666666-6666-6666-6666-666666666666', true)), 'not_found', 'an invite stops working when its sender is no longer an admin');

select * from finish();
rollback;
