-- A failed AI fix still cost money. server.fail_fix can now record which model ran, with which prompt, and what it used.
-- The old function is dropped first: adding parameters would otherwise leave two functions with the same name, and a call with
-- three arguments could not choose between them. Calls with the old arguments keep working (the new ones have defaults).
drop function server.fail_fix(uuid, uuid, text, text);

create function server.fail_fix(
  p_org_id uuid, p_fix_id uuid, p_error text, p_status text default 'failed',
  p_model text default null, p_prompt_version text default null,
  p_input_tokens int default null, p_output_tokens int default null, p_cost_usd numeric default null)
returns void
language plpgsql set search_path = ''
as $$
begin
  if p_status not in ('failed', 'stale') then
    raise exception 'fail status must be failed or stale';
  end if;
  -- A value that is not given keeps what is already there (a fix can fail after its draft was saved).
  update public.fix_prs set status = p_status, error = left(p_error, 500),
    model          = coalesce(p_model, model),
    prompt_version = coalesce(p_prompt_version, prompt_version),
    input_tokens   = coalesce(p_input_tokens, input_tokens),
    output_tokens  = coalesce(p_output_tokens, output_tokens),
    cost_usd       = coalesce(p_cost_usd, cost_usd)
  where id = p_fix_id and org_id = p_org_id
    and status in ('generating', 'awaiting_approval', 'approved');
  if not found then
    raise exception 'fix % cannot fail from its current status', p_fix_id;
  end if;
end;
$$;

-- Same grants as every other function in the server schema: only the server may call it.
revoke all on function server.fail_fix(uuid, uuid, text, text, text, text, int, int, numeric) from public, anon, authenticated;
grant execute on function server.fail_fix(uuid, uuid, text, text, text, text, int, int, numeric) to service_role;
