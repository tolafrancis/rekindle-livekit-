import { useEffect, useState } from 'react';
import { supabase } from '@rekindle/supabase';
import { formatReference, parseReference, type ScriptureReference } from '@rekindle/features/scripture/parser';
import { fetchListenerPassage, fetchPassage, DEFAULT_BIBLE_VERSION } from '@rekindle/features/scripture/providers';

/**
 * Live Scripture, standalone from Captions (2026-09-28) — shared by
 * FloatingTranslationButton.tsx (Meetings + Webinar host/speaker) and
 * TranslationListenerButton.tsx (Live Broadcast + Webinar viewers).
 *
 * Deliberately NOT imported from packages/ministry/src/components/
 * liveScriptureSettings.ts / LiveScriptureOperatorCard.tsx — packages/live
 * doesn't depend on packages/ministry (it's the other way around:
 * MinistryTranslationServiceManager.tsx already imports FROM
 * @rekindle/live), so that logic is duplicated here in miniature rather
 * than creating a backwards package dependency. Both copies read/write the
 * exact same ministry_scripture_settings / translation_scripture_events
 * tables (migration 0373_live_scripture.sql) — there is no data-model
 * difference, just two small client-side copies of the same handful of
 * lines.
 */

export interface ScriptureSettings {
  preferred_version: string;
  preferred_version_label: string;
  display_seconds: number;
  /** Scan captions for spoken/typed references and put confirmed ones on
   *  screen without anyone touching the manual box — the original operator
   *  workflow (LiveScriptureOperatorCard.tsx), now mirrored here too. */
  auto_detect: boolean;
  auto_show: boolean;
}

export const DEFAULT_SCRIPTURE_SETTINGS: ScriptureSettings = {
  preferred_version: DEFAULT_BIBLE_VERSION,
  preferred_version_label: 'KJV',
  display_seconds: 30,
  auto_detect: true,
  auto_show: true,
};

/** Ministry's Live Scripture preferences — read-only here (writing them is
 *  the dashboard Settings tab's job, packages/ministry/liveScriptureSettings.ts). */
export function useScriptureSettings(ministryId: string): ScriptureSettings {
  const [settings, setSettings] = useState<ScriptureSettings>(DEFAULT_SCRIPTURE_SETTINGS);
  useEffect(() => {
    let cancelled = false;
    const load = () => {
      supabase
        .from('ministry_scripture_settings')
        .select('preferred_version, preferred_version_label, display_seconds, auto_detect, auto_show')
        .eq('ministry_id', ministryId)
        .maybeSingle()
        .then(({ data }) => {
          if (!cancelled && data) setSettings({ ...DEFAULT_SCRIPTURE_SETTINGS, ...(data as Partial<ScriptureSettings>) });
        });
    };
    load();
    // Re-read so a change made mid-meeting (e.g. from the "Open settings"
    // tip) applies without rejoining: on return to the tab, and every 30s.
    const timer = setInterval(load, 30_000);
    const onVisible = () => { if (document.visibilityState === 'visible') load(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      cancelled = true;
      clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [ministryId]);
  return settings;
}

/** Puts a verse on screen for a session — same translation_scripture_events
 *  insert LiveScriptureOperatorCard.tsx's show() does, RLS-gated to
 *  is_group_admin the same way (migration 0373). Returns an error message
 *  on failure, or null on success. */
export async function showScriptureVerse(
  sessionId: string,
  ministryId: string,
  referenceText: string,
  settings: ScriptureSettings,
  listenerLanguage?: string | null,
): Promise<string | null> {
  const reference = parseReference(referenceText);
  if (!reference) return 'Not a passage I recognise. Try "John 3:16".';
  try {
    const [passage, listener] = await Promise.all([
      fetchPassage(settings.preferred_version, ministryId, reference),
      fetchListenerPassage(listenerLanguage, reference).catch(() => null),
    ]);
    const label = settings.preferred_version === 'KJV' ? 'KJV' : settings.preferred_version_label || passage.versionLabel;
    const { error } = await supabase.from('translation_scripture_events').insert({
      session_id: sessionId,
      ministry_id: ministryId, // overwritten from the session by the DB trigger
      status: 'shown',
      reference: formatReference(reference),
      version: label,
      text: passage.text,
      attribution: passage.attribution ?? null,
      is_licensed: settings.preferred_version !== 'KJV',
      display_seconds: settings.display_seconds,
      listener_text: listener?.text ?? null,
      listener_version: listener?.versionLabel ?? null,
      listener_language: listener?.language ?? null,
    });
    if (error) throw error;
    return null;
  } catch (err) {
    console.warn('[liveScripture] showScriptureVerse failed:', err);
    return 'Scripture unavailable — please try again.';
  }
}

/** Puts an edited copy of the verse that's on screen back up (2026-11-21):
 *  the host changed its wording. Same insert as showScriptureVerse, with the
 *  reference/version/attribution and listener translation copied from the
 *  verse being edited, so every screen swaps to the new text. Returns an
 *  error message on failure, or null on success. */
export async function editScriptureVerse(
  sessionId: string,
  ministryId: string,
  verse: {
    reference: string | null;
    version: string | null;
    attribution: string | null;
    listener_text?: string | null;
    listener_version?: string | null;
    display_seconds: number;
  },
  text: string,
): Promise<string | null> {
  const trimmed = text.trim();
  if (!trimmed) return 'The verse text can\'t be empty.';
  try {
    const { error } = await supabase.from('translation_scripture_events').insert({
      session_id: sessionId,
      ministry_id: ministryId, // overwritten from the session by the DB trigger
      status: 'shown',
      reference: verse.reference,
      version: verse.version,
      text: trimmed,
      attribution: verse.attribution ?? null,
      is_licensed: !!verse.version && verse.version !== 'KJV',
      display_seconds: verse.display_seconds,
      listener_text: verse.listener_text ?? null,
      listener_version: verse.listener_version ?? null,
    });
    if (error) throw error;
    return null;
  } catch (err) {
    console.warn('[liveScripture] editScriptureVerse failed:', err);
    return 'Could not update the verse. Please try again.';
  }
}

/**
 * Keeps the on-screen verse up longer (2026-11-29, Tola). Every screen hides
 * a verse at created_at + display_seconds, so this puts the same verse up
 * again as a new event: addSeconds > 0 adds that much to the time left,
 * 0 keeps it until someone hides or replaces it.
 */
export async function extendScriptureVerse(
  sessionId: string,
  ministryId: string,
  verse: {
    reference: string | null;
    version: string | null;
    text: string | null;
    attribution: string | null;
    listener_text?: string | null;
    listener_version?: string | null;
    display_seconds: number;
    created_at: string;
  },
  addSeconds: number,
): Promise<string | null> {
  if (!verse.text) return 'Nothing on screen to extend.';
  const left = verse.display_seconds > 0
    ? Math.max(0, Math.ceil((new Date(verse.created_at).getTime() + verse.display_seconds * 1000 - Date.now()) / 1000))
    : 0;
  const display_seconds = addSeconds > 0 ? left + addSeconds : 0;
  return editScriptureVerse(sessionId, ministryId, { ...verse, display_seconds }, verse.text);
}

/** Clears whatever verse is currently on screen for a session. */
export async function hideScriptureVerse(sessionId: string, ministryId: string): Promise<void> {
  try {
    const { error } = await supabase.from('translation_scripture_events').insert({
      session_id: sessionId,
      ministry_id: ministryId,
      status: 'cleared',
    });
    if (error) throw error;
  } catch (err) {
    console.warn('[liveScripture] hideScriptureVerse failed:', err);
  }
}

export type { ScriptureReference };
