-- Day 19 follow-up: one SHARED audit budget, counted live.
--
-- Why: the five AI reviews run at the same time. Each one used to look at what the audit had spent only when it
-- STARTED (about $0 for all five), so together they could spend about $3.00 against a $2.50 limit. And when an agent
-- crashed, what it had spent so far was never written down.
--
-- server.add_agent_cost adds the cost of ONE model step to the agent's row the moment the step ends, and returns
-- the TOTAL spent on the whole scan. Every agent sees that total after each of its steps and stops when it passes the
-- budget. Same rules as the other server.* functions: security invoker, search_path '', service_role only, org id checked.
create function server.add_agent_cost(
  p_org_id   uuid,
  p_scan_id  uuid,
  p_agent    text,
  p_cost_usd numeric
)
returns numeric
language plpgsql set search_path = ''
as $$
declare
  v_found boolean;
begin
  if p_cost_usd is null or p_cost_usd < 0 or p_cost_usd > 5 then
    raise exception 'cost must be between 0 and 5 dollars';
  end if;

  update public.agent_runs
  set cost_usd = cost_usd + p_cost_usd
  where scan_id = p_scan_id and org_id = p_org_id and agent = p_agent
  returning true into v_found;
  if v_found is null then
    raise exception 'agent % has no run in scan %', p_agent, p_scan_id;
  end if;

  return server.scan_cost(p_org_id, p_scan_id);
end;
$$;

revoke all on function server.add_agent_cost(uuid, uuid, text, numeric) from public, anon, authenticated;
grant execute on function server.add_agent_cost(uuid, uuid, text, numeric) to service_role;
