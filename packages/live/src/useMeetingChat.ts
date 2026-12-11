import { useEffect, useState, useCallback } from 'react';
import { supabase } from '@rekindle/supabase';
import type { ChatAttachment } from '@rekindle/types/liveChannelTypes';

export interface MeetingChatMessage {
  id: string;
  user_id: string;
  user_name: string | null;
  content: string;
  created_at: string;
  attachment?: ChatAttachment | null;
}

/**
 * Meeting-level chat that works for everyone in a webinar — including HLS
 * attendees who are not in the Daily room. Backed by the meeting_chat table
 * with Supabase realtime. Degrades quietly if the table/realtime is missing.
 *
 * `meetingTable` (2026-09-22): meeting_chat.meeting_id has no single-table FK
 * any more — it was ministry_video_meetings-only, which meant every insert
 * for the standalone Webinar feature (ministry_webinars.id) hit a foreign-key
 * violation. Same meeting_table discriminator pattern already used by
 * meeting_attendance/livekit_recordings for the same reason (one column can't
 * FK two tables). Defaults to the original table so every existing caller
 * (Interactive Meetings, channels) needs no changes.
 */
export function useMeetingChat(
  meetingId: string,
  userId: string,
  userName: string,
  meetingTable: string = 'ministry_video_meetings',
  /** Registered webinar guest's ?tk= token: posts through guest_webinar_chat
   *  (migration 0442) since guests have no account. */
  guestToken?: string | null,
) {
  const [messages, setMessages] = useState<MeetingChatMessage[]>([]);

  const load = useCallback(async () => {
    try {
      const { data } = await supabase
        .from('meeting_chat')
        .select('id, user_id, user_name, content, created_at, attachment')
        .eq('meeting_id', meetingId)
        .order('created_at', { ascending: true })
        .limit(300);
      setMessages(data || []);
    } catch {
      /* table may not exist yet — keep current messages */
    }
  }, [meetingId]);

  useEffect(() => {
    if (!meetingId) return;
    load();

    let channel: ReturnType<typeof supabase.channel> | null = null;
    try {
      channel = supabase
        .channel(`meeting-chat-${meetingId}`)
        .on('postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'meeting_chat', filter: `meeting_id=eq.${meetingId}` },
          (payload) => {
            const m = payload.new as MeetingChatMessage;
            setMessages(prev => (prev.some(x => x.id === m.id) ? prev : [...prev, m]));
          })
        .subscribe();
    } catch {
      channel = null;
    }

    // Polling fallback so messages still arrive if realtime is unavailable.
    const poll = setInterval(load, 6000);

    return () => {
      clearInterval(poll);
      try { if (channel) supabase.removeChannel(channel); } catch { /* noop */ }
    };
  }, [meetingId, load]);

  const sendMessage = useCallback(async (content: string, attachment?: ChatAttachment | null) => {
    const text = content.trim();
    if (!text && !attachment) return;
    if (guestToken) {
      const { error: gErr } = await supabase.rpc('guest_webinar_chat', { p_token: guestToken, p_content: text });
      if (gErr) console.error('[useMeetingChat] guest send failed:', gErr.message);
      else load();
      return;
    }
    const { error } = await supabase
      .from('meeting_chat')
      .insert({ meeting_id: meetingId, meeting_table: meetingTable, user_id: userId, user_name: userName, content: text, attachment: attachment || null });
    if (error) console.error('[useMeetingChat] send failed:', error.message, error);
    else load();
  }, [meetingId, userId, userName, meetingTable, guestToken, load]);

  return { messages, sendMessage };
}
