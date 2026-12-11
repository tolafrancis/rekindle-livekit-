import { useEffect, useState, useCallback } from 'react';
import { supabase } from '@rekindle/supabase';
import { toast } from '@rekindle/ui/toast-compat';

export type QuestionStatus = 'pending' | 'approved' | 'rejected' | 'answered';

export interface WebinarQuestion {
  id: string;
  webinar_id: string;
  user_id: string;
  user_name: string | null;
  question: string;
  status: QuestionStatus;
  is_pinned: boolean;
  upvote_count: number;
  answered_at: string | null;
  created_at: string;
}

/** Q&A moderation queue — mirrors useWebinarSpeakerRequests.ts's realtime +
 *  polling-fallback shape. Pending/rejected rows are only visible to their
 *  asker and the host (RLS-enforced), so `questions` here naturally reflects
 *  "everything I'm allowed to see" per viewer. */
export function useWebinarQuestions(
  webinarId: string, userId: string, userName: string, isHost: boolean,
  /** Registered guest's ?tk= token (0442): asks/withdraws through RPCs and
   *  loads their own (pending) questions, which RLS hides from anon. */
  guestToken?: string | null,
) {
  const [questions, setQuestions] = useState<WebinarQuestion[]>([]);
  const [myVoteIds, setMyVoteIds] = useState<Set<string>>(new Set());
  const [guestOwn, setGuestOwn] = useState<WebinarQuestion[]>([]);

  const load = useCallback(async () => {
    try {
      const { data } = await supabase
        .from('webinar_questions')
        .select('*')
        .eq('webinar_id', webinarId)
        .order('is_pinned', { ascending: false })
        .order('upvote_count', { ascending: false })
        .order('created_at', { ascending: true });
      setQuestions((data ?? []) as WebinarQuestion[]);
      if (guestToken) {
        const { data: st } = await supabase.rpc('guest_webinar_my_state', { p_token: guestToken });
        setGuestOwn(((st as any)?.questions ?? []) as WebinarQuestion[]);
      }
    } catch {
      setQuestions([]);
    }
  }, [webinarId, guestToken]);

  const loadMyVotes = useCallback(async () => {
    if (!userId || guestToken) return;
    try {
      const { data } = await supabase.from('webinar_question_votes').select('question_id').eq('user_id', userId);
      setMyVoteIds(new Set((data ?? []).map((v: { question_id: string }) => v.question_id)));
    } catch {
      setMyVoteIds(new Set());
    }
  }, [userId, guestToken]);

  useEffect(() => {
    if (!webinarId) return;
    load();
    loadMyVotes();

    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel(`webinar-questions-${webinarId}`)
        .on('postgres_changes',
          { event: '*', schema: 'public', table: 'webinar_questions', filter: `webinar_id=eq.${webinarId}` },
          load)
        .subscribe();
    } catch {
      channel = null;
    }

    const poll = setInterval(load, 5000);
    return () => {
      clearInterval(poll);
      try { if (channel) supabase.removeChannel(channel); } catch { /* noop */ }
    };
  }, [webinarId, load, loadMyVotes]);

  const askQuestion = useCallback(async (text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (guestToken) {
      const { error: gErr } = await supabase.rpc('guest_webinar_ask', { p_token: guestToken, p_question: trimmed });
      if (gErr) {
        console.error('[useWebinarQuestions] guest ask failed:', gErr.message);
        toast.error(gErr.message === 'slow_down' ? 'Please wait a moment before asking again.' : "Couldn't send your question.");
      } else load();
      return;
    }
    const { error } = await supabase.from('webinar_questions').insert({
      webinar_id: webinarId, user_id: userId, user_name: userName, question: trimmed,
    });
    if (error) {
      console.error('[useWebinarQuestions] askQuestion failed:', error.message);
      toast.error(`Couldn't send your question: ${error.message}`);
    } else load();
  }, [webinarId, userId, userName, guestToken, load]);

  const withdrawQuestion = useCallback(async (id: string) => {
    const { error } = guestToken
      ? await supabase.rpc('guest_webinar_withdraw', { p_token: guestToken, p_question_id: id })
      : await supabase.from('webinar_questions').delete().eq('id', id);
    if (error) console.error('[useWebinarQuestions] withdrawQuestion failed:', error.message);
    else load();
  }, [guestToken, load]);

  const toggleUpvote = useCallback(async (id: string) => {
    if (guestToken) return; // upvotes need an account
    if (myVoteIds.has(id)) {
      await supabase.from('webinar_question_votes').delete().eq('question_id', id).eq('user_id', userId);
    } else {
      await supabase.from('webinar_question_votes').insert({ question_id: id, user_id: userId });
    }
    await loadMyVotes();
    load();
  }, [myVoteIds, userId, guestToken, loadMyVotes, load]);

  const setStatus = useCallback(async (id: string, status: QuestionStatus) => {
    if (!isHost) return;
    const patch: Record<string, unknown> = { status, updated_at: new Date().toISOString() };
    if (status === 'answered') patch.answered_at = new Date().toISOString();
    const { error } = await supabase.from('webinar_questions').update(patch).eq('id', id);
    if (error) console.error('[useWebinarQuestions] setStatus failed:', error.message);
    else load();
  }, [isHost, load]);

  const togglePin = useCallback(async (id: string, pinned: boolean) => {
    if (!isHost) return;
    const { error } = await supabase.from('webinar_questions').update({ is_pinned: !pinned }).eq('id', id);
    if (error) console.error('[useWebinarQuestions] togglePin failed:', error.message);
    else load();
  }, [isHost, load]);

  const visibleQuestions = questions.filter((q) => q.status === 'approved' || q.status === 'answered');
  const pendingQuestions = questions.filter((q) => q.status === 'pending');
  const myQuestions = guestToken ? guestOwn : questions.filter((q) => q.user_id === userId);

  return {
    questions, visibleQuestions, pendingQuestions, myQuestions, myVoteIds, canUpvote: !guestToken,
    askQuestion, withdrawQuestion, toggleUpvote,
    approve: (id: string) => setStatus(id, 'approved'),
    reject: (id: string) => setStatus(id, 'rejected'),
    markAnswered: (id: string) => setStatus(id, 'answered'),
    togglePin,
  };
}
