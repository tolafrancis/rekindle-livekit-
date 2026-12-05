import React, { useEffect, useState } from 'react';
import { supabase } from '@rekindle/supabase';
import { useLanguage } from '@rekindle/features/LanguageContext';
import { Users, X, ChevronRight } from 'lucide-react';

/**
 * Ministry home prompt for members who aren't in (or waiting on) any small
 * group yet: "Find your small group", which opens Discover Small Groups.
 * Shown only when the ministry has at least one group the member can see,
 * and hidden for good once dismissed (per ministry, on this device).
 */
interface FindSmallGroupCardProps {
  ministryId: string;
  userId?: string | null;
  onOpen: () => void;
}

const dismissKey = (ministryId: string, userId: string) => `rk_find_small_group_dismissed_${ministryId}_${userId}`;

export const FindSmallGroupCard: React.FC<FindSmallGroupCardProps> = ({ ministryId, userId, onOpen }) => {
  const { t } = useLanguage();
  const [groupCount, setGroupCount] = useState(0);
  const [show, setShow] = useState(false);

  useEffect(() => {
    if (!userId) return;
    try {
      if (localStorage.getItem(dismissKey(ministryId, userId))) return;
    } catch { /* storage unavailable: still show */ }
    let cancelled = false;
    (async () => {
      const [{ data: mine }, { count }] = await Promise.all([
        supabase
          .from('small_group_members')
          .select('id')
          .eq('ministry_id', ministryId)
          .eq('user_id', userId)
          .in('status', ['active', 'pending', 'invited'])
          .limit(1),
        supabase
          .from('small_groups')
          .select('id', { count: 'exact', head: true })
          .eq('ministry_id', ministryId)
          .eq('status', 'active')
          .in('privacy', ['public', 'private']),
      ]);
      if (cancelled) return;
      if ((mine || []).length === 0 && (count || 0) > 0) {
        setGroupCount(count || 0);
        setShow(true);
      }
    })();
    return () => { cancelled = true; };
  }, [ministryId, userId]);

  if (!show || !userId) return null;

  const dismiss = (e: React.MouseEvent) => {
    e.stopPropagation();
    try { localStorage.setItem(dismissKey(ministryId, userId), '1'); } catch { /* ignore */ }
    setShow(false);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onOpen(); } }}
      className="relative flex w-full cursor-pointer items-center gap-3 rounded-2xl border border-cyan-200 bg-gradient-to-r from-cyan-50 to-blue-50 p-4 text-left shadow-sm transition-shadow hover:shadow-md"
    >
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-500 to-blue-600 text-white">
        <Users className="h-5 w-5" />
      </span>
      <span className="min-w-0 flex-1 pr-6">
        <span className="block text-sm font-semibold text-gray-900">{t('smallGroupsMember', 'findYourGroupTitle', 'Find your small group')}</span>
        <span className="block text-xs text-gray-600">
          {t('smallGroupsMember', 'findYourGroupDesc', '{n} group(s) meet in this ministry. Join one to grow, pray and stay connected.').replace('{n}', String(groupCount))}
        </span>
      </span>
      <ChevronRight className="h-4 w-4 shrink-0 text-gray-400" />
      <button
        type="button"
        aria-label={t('smallGroupsMember', 'dismiss', 'Dismiss')}
        onClick={dismiss}
        className="absolute right-2 top-2 rounded-full p-1 text-gray-400 hover:bg-white hover:text-gray-600"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
};
