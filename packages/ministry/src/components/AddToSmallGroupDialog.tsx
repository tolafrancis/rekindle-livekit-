import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@rekindle/ui/dialog';
import { Button } from '@rekindle/ui/button';
import { Label } from '@rekindle/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@rekindle/ui/select';
import { supabase } from '@rekindle/supabase';
import { toast } from '@rekindle/ui/use-toast';
import { useLanguage } from '@rekindle/features/LanguageContext';
import { Loader2 } from 'lucide-react';

export interface SmallGroupOption {
  id: string;
  name: string;
  member_count?: number | null;
  max_members?: number | null;
}

interface AddToSmallGroupDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  groups: SmallGroupOption[];
  /** People to add (auth user ids) with display names for the summary. */
  people: { user_id: string; name: string }[];
  onAdded?: () => void;
}

/**
 * Ministry Members list → "Add to small group": pick one of the ministry's
 * groups and add the chosen people as active members, via the same
 * add_small_group_members RPC (0392) the group's own "Add members" uses
 * (ministry admins pass its is_small_group_leader check). They get the usual
 * "You've been added to a group" notification.
 */
export const AddToSmallGroupDialog: React.FC<AddToSmallGroupDialogProps> = ({ open, onOpenChange, groups, people, onAdded }) => {
  const { t } = useLanguage();
  const [groupId, setGroupId] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => { if (open) setGroupId(groups.length === 1 ? groups[0].id : ''); }, [open, groups]);

  const submit = async () => {
    if (!groupId || people.length === 0) return;
    setSaving(true);
    try {
      const { data, error } = await supabase.rpc('add_small_group_members', {
        p_group_id: groupId,
        p_user_ids: people.map((p) => p.user_id),
      });
      if (error) throw error;
      const added = Number(data) || 0;
      const groupName = groups.find((g) => g.id === groupId)?.name || '';
      const skipped = people.length - added;
      toast({
        title: t('addToSmallGroup', 'addedTitle', 'Added {n} to {group}').replace('{n}', String(added)).replace('{group}', groupName),
        description: skipped > 0
          ? t('addToSmallGroup', 'skippedDesc', '{n} skipped: already in the group, or not fully joined to the ministry yet.').replace('{n}', String(skipped))
          : undefined,
      });
      onOpenChange(false);
      onAdded?.();
    } catch (e: any) {
      toast({ title: t('addToSmallGroup', 'error', 'Could not add to group'), description: e.message, variant: 'destructive' });
    } finally {
      setSaving(false);
    }
  };

  const who = people.length === 1
    ? people[0].name
    : t('addToSmallGroup', 'nPeople', '{n} people').replace('{n}', String(people.length));

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t('addToSmallGroup', 'title', 'Add to small group')}</DialogTitle>
          <DialogDescription>
            {t('addToSmallGroup', 'desc', 'Add {who} to a small group. They join straight away and get a notification.').replace('{who}', who)}
          </DialogDescription>
        </DialogHeader>
        {groups.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            {t('addToSmallGroup', 'noGroups', 'This ministry has no active small groups yet. Create one under Small Groups first.')}
          </p>
        ) : (
          <div className="space-y-2">
            <Label>{t('addToSmallGroup', 'group', 'Small group')}</Label>
            <Select value={groupId} onValueChange={setGroupId}>
              <SelectTrigger><SelectValue placeholder={t('addToSmallGroup', 'chooseGroup', 'Choose a group')} /></SelectTrigger>
              <SelectContent>
                {groups.map((g) => (
                  <SelectItem key={g.id} value={g.id}>
                    {g.name}
                    {g.max_members ? ` (${g.member_count ?? 0}/${g.max_members})` : (g.member_count != null ? ` (${g.member_count})` : '')}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>{t('addToSmallGroup', 'cancel', 'Cancel')}</Button>
          <Button onClick={submit} disabled={!groupId || saving || people.length === 0}>
            {saving && <Loader2 className="h-4 w-4 mr-1 animate-spin" />}
            {t('addToSmallGroup', 'add', 'Add')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
};
