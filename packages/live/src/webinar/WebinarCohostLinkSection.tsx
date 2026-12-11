import React, { useEffect, useState } from 'react';
import { Button } from '@rekindle/ui/button';
import { Input } from '@rekindle/ui/input';
import { Label } from '@rekindle/ui/label';
import { toast } from '@rekindle/ui/toast-compat';
import { Copy, Link2, Loader2, MessageCircle, RefreshCw, Share2, X } from 'lucide-react';
import {
  webinarCohostLinkUrl, getWebinarCohostLink, saveWebinarCohostLink, deleteWebinarCohostLink,
} from './webinarControl';

interface WebinarCohostLinkSectionProps {
  /** Set when editing a saved webinar: changes apply straight away. */
  webinarId: string | null;
  userId: string | null;
  webinarTitle: string;
  /** Create mode only: the token the wizard saves along with the new webinar. */
  pendingToken: string | null;
  onPendingTokenChange: (token: string | null) => void;
}

function newToken(): string {
  return crypto.randomUUID();
}

/** "Co-host invite link" block in CreateWebinarWizard: a link the host can
 *  copy or send on WhatsApp instead of inviting co-hosts by email. Anyone
 *  who opens it and signs in becomes a co-host, so it can be reset (old link
 *  stops working) or turned off. */
export function WebinarCohostLinkSection({
  webinarId, userId, webinarTitle, pendingToken, onPendingTokenChange,
}: WebinarCohostLinkSectionProps) {
  const isSaved = !!webinarId;
  const [savedToken, setSavedToken] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!webinarId) { setSavedToken(null); return; }
    let active = true;
    setLoading(true);
    getWebinarCohostLink(webinarId).then((t) => {
      if (!active) return;
      setSavedToken(t);
      setLoading(false);
    });
    return () => { active = false; };
  }, [webinarId]);

  const token = isSaved ? savedToken : pendingToken;
  const url = token ? webinarCohostLinkUrl(token) : '';
  const shareText = `You're invited to co-host "${webinarTitle || 'our webinar'}". Open this link to join as a co-host: ${url}`;

  const create = async () => {
    const t = newToken();
    if (!isSaved) { onPendingTokenChange(t); return; }
    setBusy(true);
    try {
      await saveWebinarCohostLink(webinarId!, t, userId);
      setSavedToken(t);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't create the link");
    } finally {
      setBusy(false);
    }
  };

  const reset = async () => {
    if (!window.confirm('Make a new co-host link? The old link will stop working. People who already joined stay co-hosts.')) return;
    await create();
    toast.success('New co-host link ready');
  };

  const turnOff = async () => {
    if (!isSaved) { onPendingTokenChange(null); return; }
    if (!window.confirm('Turn off the co-host link? It will stop working. People who already joined stay co-hosts.')) return;
    setBusy(true);
    try {
      await deleteWebinarCohostLink(webinarId!);
      setSavedToken(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Couldn't turn off the link");
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Co-host link copied');
    } catch {
      window.prompt('Copy this link', url);
    }
  };

  const share = async () => {
    if (navigator.share) {
      try { await navigator.share({ title: 'Co-host invite', text: shareText }); } catch { /* cancelled */ }
      return;
    }
    copy();
  };

  const whatsapp = () => {
    window.open(`https://wa.me/?text=${encodeURIComponent(shareText)}`, '_blank', 'noopener,noreferrer');
  };

  return (
    <div className="space-y-2 rounded-md border p-3">
      <div className="flex items-center gap-2">
        <Link2 className="h-4 w-4 text-purple-600" />
        <Label className="text-sm">Co-host invite link</Label>
      </div>
      <p className="text-xs text-gray-500">
        Share a link instead of an email. Anyone who opens it and signs in becomes a co-host, with the same controls as you, so only send it to people you trust.
      </p>

      {loading ? (
        <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
      ) : !token ? (
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={create}>
          {busy ? <Loader2 className="h-4 w-4 mr-1.5 animate-spin" /> : <Link2 className="h-4 w-4 mr-1.5" />}
          Create co-host link
        </Button>
      ) : (
        <div className="space-y-2">
          <div className="flex gap-2">
            <Input readOnly value={url} onFocus={(e) => e.currentTarget.select()} className="text-xs" />
            <Button type="button" variant="secondary" size="sm" onClick={copy}><Copy className="h-4 w-4 mr-1" />Copy</Button>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={whatsapp}>
              <MessageCircle className="h-4 w-4 mr-1 text-green-600" />WhatsApp
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={share}><Share2 className="h-4 w-4 mr-1" />Share</Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={reset}><RefreshCw className="h-4 w-4 mr-1" />New link</Button>
            <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={turnOff}><X className="h-4 w-4 mr-1" />Turn off</Button>
          </div>
          {!isSaved && (
            <p className="text-xs text-amber-600">The link starts working once you save the webinar.</p>
          )}
        </div>
      )}
    </div>
  );
}

export default WebinarCohostLinkSection;
