import React, { useEffect, useState } from 'react';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@rekindle/ui/dialog';
import { Button } from '@rekindle/ui/button';
import { Input } from '@rekindle/ui/input';
import { supabase } from '@rekindle/supabase';
import { toast } from '@rekindle/ui/use-toast';
import { useLanguage } from '@rekindle/features/LanguageContext';
import { buildJoinUrl, generateQrPngDataUrl, generateQrSvgString } from '@rekindle/features/qrCode';
import { Copy, Download, Loader2, Printer } from 'lucide-react';

/**
 * QR code for a small group's join link: the same link "Share to WhatsApp"
 * sends (ministry join URL + ?group=), so scanning it joins the ministry if
 * needed, then joins the group (or sends the request) via
 * join_small_group_via_link (0435). For printing on bulletins, showing on
 * screen at church, or sharing as an image.
 */
interface SmallGroupQrDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  group: { id: string; name: string; ministry_id: string } | null;
}

const fileSafe = (s: string) => (s || 'small-group').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'small-group';

export const SmallGroupQrDialog: React.FC<SmallGroupQrDialogProps> = ({ open, onOpenChange, group }) => {
  const { t } = useLanguage();
  const [joinUrl, setJoinUrl] = useState('');
  const [ministryName, setMinistryName] = useState('');
  const [png, setPng] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!open || !group) return;
    let cancelled = false;
    setLoading(true);
    (async () => {
      try {
        const { data: m } = await supabase
          .from('ministry_groups')
          .select('name, slug, invite_code, qr_code_version')
          .eq('id', group.ministry_id)
          .maybeSingle();
        if (!m?.slug) throw new Error(t('smallGroupQr', 'noJoinLink', 'This ministry has no join link yet. Set one up under Settings > Registration.'));
        const url = buildJoinUrl(m.slug, m.invite_code || '', m.qr_code_version || 0, undefined, { group: group.id });
        const img = await generateQrPngDataUrl(url, 800);
        if (cancelled) return;
        setMinistryName(m.name || '');
        setJoinUrl(url);
        setPng(img);
      } catch (e: any) {
        if (!cancelled) toast({ title: t('smallGroupQr', 'error', 'Could not make the QR code'), description: e.message, variant: 'destructive' });
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, group?.id]);

  const download = (href: string, ext: string) => {
    const a = document.createElement('a');
    a.href = href;
    a.download = `${fileSafe(group?.name || '')}-qr.${ext}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const downloadSvg = async () => {
    const svg = await generateQrSvgString(joinUrl);
    const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    download(url, 'svg');
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(joinUrl);
      toast({ title: t('smallGroupQr', 'copied', 'Link copied') });
    } catch {
      toast({ title: t('smallGroupQr', 'copyFailed', 'Could not copy. Select the link and copy it.'), variant: 'destructive' });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-sm">
        <DialogHeader>
          <DialogTitle>{t('smallGroupQr', 'title', 'QR code for {group}').replace('{group}', group?.name || '')}</DialogTitle>
          <DialogDescription>
            {t('smallGroupQr', 'desc', 'People scan this to join {ministry} (if they haven\'t yet) and then this group. Request and invite-only groups send the leader a join request.').replace('{ministry}', ministryName || t('smallGroupQr', 'theMinistry', 'the ministry'))}
          </DialogDescription>
        </DialogHeader>
        {loading || !png ? (
          <div className="flex h-64 items-center justify-center"><Loader2 className="h-8 w-8 animate-spin text-muted-foreground" /></div>
        ) : (
          <div className="space-y-4">
            <div className="rounded-xl border bg-white p-3">
              <img src={png} alt={t('smallGroupQr', 'alt', 'QR code to join {group}').replace('{group}', group?.name || '')} className="mx-auto w-full max-w-[260px]" />
              <p className="mt-1 text-center text-sm font-semibold text-gray-900">{group?.name}</p>
              {ministryName && <p className="text-center text-xs text-gray-500">{ministryName}</p>}
            </div>
            <div className="flex gap-2">
              <Input readOnly value={joinUrl} className="text-xs" onFocus={(e) => e.currentTarget.select()} />
              <Button variant="outline" size="icon" aria-label={t('smallGroupQr', 'copyLink', 'Copy link')} onClick={copyLink}><Copy className="h-4 w-4" /></Button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <Button onClick={() => download(png, 'png')} className="gap-1.5"><Download className="h-4 w-4" />{t('smallGroupQr', 'downloadPng', 'Download')}</Button>
              <Button variant="outline" onClick={downloadSvg} className="gap-1.5"><Printer className="h-4 w-4" />{t('smallGroupQr', 'downloadSvg', 'For print (SVG)')}</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
};
