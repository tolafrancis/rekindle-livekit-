/**
 * Short webinar link: /w/:code (e.g. /w/abc-defg-hij, migration 0439).
 * Resolves the code (RPC, so members-only webinars resolve signed out too)
 * and replaces the URL with the full join path, which does the rest.
 */
import React, { useEffect, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Loader2 } from 'lucide-react';
import { supabase } from '@rekindle/supabase';

export function WebinarCodeRedirect() {
  const { code } = useParams<{ code: string }>();
  const navigate = useNavigate();
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const shortCode = (code || '').trim().toLowerCase();
    if (!shortCode) { setNotFound(true); return; }
    (async () => {
      const { data } = await supabase.rpc('webinar_by_short_code', { p_code: shortCode });
      if (cancelled) return;
      const row = (Array.isArray(data) ? data[0] : data) as { webinar_id: string; ministry_id: string } | undefined;
      if (!row) { setNotFound(true); return; }
      // Keep any query string (e.g. a personal ?tk= link) on the redirect.
      navigate(`/ministry/${row.ministry_id}/webinar/${row.webinar_id}${window.location.search}`, { replace: true });
    })();
    return () => { cancelled = true; };
  }, [code, navigate]);

  if (notFound) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center gap-2 p-6 text-center">
        <p className="text-lg font-semibold">Webinar not found</p>
        <p className="text-sm text-muted-foreground">Check the link and try again, or ask the host to send it again.</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex items-center justify-center">
      <Loader2 className="h-8 w-8 animate-spin text-purple-600" />
    </div>
  );
}

export default WebinarCodeRedirect;
