-- supabase/migrations/0435_small_group_join_via_link.sql
--
-- A small group's "Share to WhatsApp" link used to only open the group for
-- the new person; they still had to find and tap Join. This RPC is called
-- when the link opens, so the person is put straight into the group (or
-- their request is sent) as the group's privacy setting allows:
--   public               -> active member right away
--   private, invite_only -> pending request for a leader to approve
--   already invited      -> invite accepted (active)
-- security definer so it also works for invite_only groups, which aren't
-- RLS-visible to people who aren't in them yet. The caller must already be a
-- member of the group's ministry.
-- Returns: 'joined' | 'requested' | 'already_member' | 'already_requested' | 'full'
create or replace function public.join_small_group_via_link(p_group_id uuid)
returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid    uuid := auth.uid();
  v_group  public.small_groups%rowtype;
  v_row    public.small_group_members%rowtype;
  v_active integer;
begin
  if v_uid is null then
    raise exception 'Sign in to join this group.' using errcode = '42501';
  end if;
  select * into v_group from public.small_groups where id = p_group_id;
  if v_group.id is null or v_group.status <> 'active' then
    raise exception 'This group is not accepting members.' using errcode = '22023';
  end if;
  if not public.is_group_member(v_group.ministry_id, v_uid) then
    raise exception 'Join the ministry first, then open the group link again.' using errcode = '42501';
  end if;

  select * into v_row from public.small_group_members where group_id = p_group_id and user_id = v_uid;
  if v_row.id is not null and v_row.status = 'active' then
    return 'already_member';
  end if;
  if v_row.id is not null and v_row.status = 'pending' and v_group.privacy <> 'public' then
    return 'already_requested';
  end if;

  if v_group.privacy = 'public' or (v_row.id is not null and v_row.status = 'invited') then
    if v_group.max_members is not null then
      select count(*) into v_active from public.small_group_members where group_id = p_group_id and status = 'active';
      if v_active >= v_group.max_members then
        return 'full';
      end if;
    end if;
    insert into public.small_group_members (group_id, user_id, role, status, approved_at, joined_at)
      values (p_group_id, v_uid, 'member', 'active', now(), now())
      on conflict (group_id, user_id) do update
        set status = 'active', role = 'member', approved_at = now(), joined_at = now();
    return 'joined';
  end if;

  insert into public.small_group_members (group_id, user_id, role, status, requested_at)
    values (p_group_id, v_uid, 'member', 'pending', now())
    on conflict (group_id, user_id) do update
      set status = 'pending', role = 'member', requested_at = now(),
          approved_by = null, approved_at = null, joined_at = null;
  return 'requested';
end;
$$;
revoke all on function public.join_small_group_via_link(uuid) from public, anon;
grant execute on function public.join_small_group_via_link(uuid) to authenticated;
