-- Shipwright fix (rls.definer_no_search_path · make_me_admin): pin the search_path.
-- The body already uses schema-qualified names (public.profiles, auth.uid), so '' is safe.
alter function public.make_me_admin() set search_path = '';
