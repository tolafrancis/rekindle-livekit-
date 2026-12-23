import { useState } from 'react';
import { supabase } from '@rekindle/supabase';
import { useAuth } from '@rekindle/features/AuthContext';
import { useCurrentMinistry } from '@rekindle/features/CurrentMinistryContext';
import { Button } from '@rekindle/ui/button';
import { Input } from '@rekindle/ui/input';
import { Label } from '@rekindle/ui/label';
import { Card, CardContent, CardHeader, CardTitle } from '@rekindle/ui/card';
import { toast } from '@rekindle/ui/use-toast';
import { Video } from 'lucide-react';
import { meetingsWorkspaceSettings } from './meetingsWorkspace';

// ReKindle Meetings sign-up, step 2 (2026-12-23): after signing up from
// /meetings, the new user names their meeting space and lands on Meetings.
// It is an ordinary ministry_groups row marked settings.workspace_type =
// 'meetings', private (kept out of the ministry directory), with no handle
// to choose: one is made from the name.

/** Set by the /meetings page before sign-up; read once signed in. */
export const SIGNUP_PRODUCT_KEY = 'rk-signup-product';

export function wantsMeetingsSignup(): boolean {
  try { return localStorage.getItem(SIGNUP_PRODUCT_KEY) === 'meetings'; } catch { return false; }
}
export function setMeetingsSignup(on: boolean) {
  try {
    if (on) localStorage.setItem(SIGNUP_PRODUCT_KEY, 'meetings');
    else localStorage.removeItem(SIGNUP_PRODUCT_KEY);
  } catch { /* storage blocked: this visit only */ }
}

const slugify = (s: string) =>
  s.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 30);

export default function CreateMeetingsSpace({ onCancel }: { onCancel?: () => void }) {
  const { user } = useAuth();
  const { refresh, setCurrentMinistry } = useCurrentMinistry();
  const [name, setName] = useState('');
  const [creating, setCreating] = useState(false);
  const canSubmit = !!user?.id && name.trim().length >= 2 && !creating;

  const create = async () => {
    if (!canSubmit || !user?.id) return;
    setCreating(true);
    try {
      // The handle isn't shown anywhere for a meetings space; a short random
      // suffix keeps it unique without asking.
      const base = slugify(name) || 'meetings';
      const slug = `${base}-${Math.random().toString(36).slice(2, 7)}`;
      const { data, error } = await supabase
        .from('ministry_groups')
        .insert({
          name: name.trim(),
          slug,
          description: '',
          owner_id: user.id,
          leader_id: user.id,
          member_count: 1,
          is_active: true,
          is_public: false,
          join_method: 'invite',
          theme_color: '#7c3aed',
          invite_code: Math.random().toString(36).substring(2, 10).toUpperCase(),
          settings: meetingsWorkspaceSettings(),
        })
        .select()
        .single();
      if (error) throw error;

      await supabase.from('ministry_group_members').insert({
        ministry_id: data.id,
        group_id: data.id,
        user_id: user.id,
        role: 'admin',
        is_leader: true,
        joined_at: new Date().toISOString(),
      });

      setMeetingsSignup(false);
      toast({ title: 'Your meeting space is ready', description: 'Schedule your first meeting, or start one now.' });
      setCurrentMinistry(data.id); // remembered first, so refresh() lands on it
      await refresh();
    } catch (e: any) {
      toast({ title: 'Could not create your meeting space', description: e?.message, variant: 'destructive' });
      setCreating(false);
    }
  };

  return (
    <div className="min-h-screen bg-background text-foreground flex items-center justify-center p-6">
      <Card className="w-full max-w-md">
        <CardHeader>
          <div className="mb-2 flex h-11 w-11 items-center justify-center rounded-xl bg-gradient-to-br from-red-500 to-rose-600 text-white">
            <Video className="h-5 w-5" />
          </div>
          <CardTitle className="text-2xl">Name your meeting space</CardTitle>
          <p className="text-sm text-muted-foreground">
            This is the name people see when they join your meetings. You can change it later.
          </p>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="meetings-space-name">Name</Label>
            <Input
              id="meetings-space-name"
              value={name}
              autoFocus
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void create(); }}
              placeholder="Grace Prayer Line"
            />
          </div>
          <Button className="w-full" onClick={create} disabled={!canSubmit}>
            {creating ? 'Creating…' : 'Continue to Meetings'}
          </Button>
          <p className="text-xs text-muted-foreground">
            Free to start: meetings of up to 10 people, 5 hours a month. Upgrade any time from Plan &amp; billing.
          </p>
          {onCancel && (
            <button type="button" className="text-xs text-muted-foreground underline" onClick={() => { setMeetingsSignup(false); onCancel(); }}>
              Not now
            </button>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
