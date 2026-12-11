import React, { useEffect, useState } from 'react';
import { Button } from '@rekindle/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@rekindle/ui/dialog';
import { toast } from '@rekindle/ui/toast-compat';
import { Copy, Download, Loader2, QrCode } from 'lucide-react';
import {
  generateQrPngDataUrl, generateQrSvgString, downloadUrl, downloadTextFile,
} from '@rekindle/features/qrCode';

interface LinkQrButtonProps {
  /** The link the QR code opens. */
  url: string;
  /** Shown in the dialog and used for the download file name. */
  title: string;
  size?: 'icon' | 'sm';
  className?: string;
}

function fileSlug(title: string): string {
  return (title || 'link').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50) || 'link';
}

/** QR code button for a webinar / meeting link: opens a dialog with the
 *  code, the link, and PNG (phones, slides) / SVG (print) downloads. */
export function LinkQrButton({ url, title, size = 'sm', className }: LinkQrButtonProps) {
  const [open, setOpen] = useState(false);
  const [png, setPng] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let active = true;
    setPng(null);
    generateQrPngDataUrl(url, 800).then((d) => { if (active) setPng(d); }).catch((err) => {
      console.error('[LinkQrButton] QR generation failed:', err);
      toast.error("Couldn't make the QR code");
    });
    return () => { active = false; };
  }, [open, url]);

  const name = `${fileSlug(title)}-qr`;

  const downloadSvg = async () => {
    try {
      downloadTextFile(await generateQrSvgString(url), `${name}.svg`);
    } catch (err) {
      console.error('[LinkQrButton] SVG failed:', err);
      toast.error("Couldn't download the QR code");
    }
  };

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      toast.success('Link copied');
    } catch {
      window.prompt('Copy this link', url);
    }
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size={size}
        className={className}
        title="QR code"
        onClick={(e) => { e.stopPropagation(); setOpen(true); }}
      >
        <QrCode className={size === 'icon' ? 'h-4 w-4' : 'h-3.5 w-3.5'} />
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-sm" onClick={(e) => e.stopPropagation()}>
          <DialogHeader>
            <DialogTitle className="line-clamp-2">{title}</DialogTitle>
            <DialogDescription>Scan with a phone camera to open the link. Download it for slides, flyers or screens.</DialogDescription>
          </DialogHeader>
          <div className="flex justify-center">
            {png ? (
              <img src={png} alt={`QR code for ${title}`} className="w-60 h-60 rounded-md border" />
            ) : (
              <div className="w-60 h-60 flex items-center justify-center"><Loader2 className="h-6 w-6 animate-spin text-purple-600" /></div>
            )}
          </div>
          <p className="text-xs text-gray-500 text-center break-all">{url}</p>
          <div className="grid grid-cols-3 gap-2">
            <Button type="button" variant="outline" size="sm" onClick={copy}><Copy className="h-3.5 w-3.5 mr-1" />Copy</Button>
            <Button type="button" size="sm" className="bg-purple-600 hover:bg-purple-700" disabled={!png}
              onClick={() => png && downloadUrl(png, `${name}.png`)}>
              <Download className="h-3.5 w-3.5 mr-1" />PNG
            </Button>
            <Button type="button" variant="outline" size="sm" onClick={downloadSvg}><Download className="h-3.5 w-3.5 mr-1" />SVG</Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default LinkQrButton;
