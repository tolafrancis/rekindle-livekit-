import { supabase } from '@rekindle/supabase';
import { ALL_MEMBER_MENU_KEYS, MEMBER_MENU_SAVED_EVENT } from './memberMenu';

// ReKindle Meetings workspaces (2026-12-23). A workspace that signed up at
// /meetings is an ordinary ministry_groups row with
// settings.workspace_type = 'meetings'. The app then shows only Meetings and
// Settings (MinistrySpace), the billing page sells only the meetings plans
// (plan_family 'meetings', migration 0450), and the member menu hides every
// screen except Meetings. "Turn on the full ministry app" flips it back.

export type WorkspaceType = 'ministry' | 'meetings';

/** Member menu for a meetings-only workspace: everything hidden but Meetings. */
export const MEETINGS_ONLY_HIDDEN: string[] = ALL_MEMBER_MENU_KEYS.filter((k) => k !== 'live.meetings');

/** Settings stored on a new meetings-only workspace. */
export function meetingsWorkspaceSettings(): Record<string, unknown> {
  return {
    workspace_type: 'meetings',
    member_menu: { hidden: MEETINGS_ONLY_HIDDEN },
    allow_broadcasts: false,
  };
}

export function isMeetingsWorkspace(settings: unknown): boolean {
  return (settings as any)?.workspace_type === 'meetings';
}

/** Switch a workspace between meetings-only and the full ministry app.
 *  Merges into the latest stored settings so nothing else is overwritten.
 *  Going to the full app also brings the member menu back to "Everything". */
export async function setWorkspaceType(ministryId: string, type: WorkspaceType): Promise<{ error?: string }> {
  const { data, error: readError } = await supabase
    .from('ministry_groups')
    .select('settings')
    .eq('id', ministryId)
    .single();
  if (readError) return { error: readError.message };
  const current = (data?.settings as Record<string, unknown>) ?? {};
  const hidden = type === 'meetings' ? MEETINGS_ONLY_HIDDEN : [];
  const settings = { ...current, workspace_type: type, member_menu: { hidden } };
  const { error } = await supabase
    .from('ministry_groups')
    .update({ settings, updated_at: new Date().toISOString() })
    .eq('id', ministryId);
  if (error) return { error: error.message };
  window.dispatchEvent(new CustomEvent(MEMBER_MENU_SAVED_EVENT, { detail: { ministryId, hidden } }));
  return {};
}
