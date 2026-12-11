import React, { useEffect, useState } from 'react';
import { Label } from '@rekindle/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@rekindle/ui/select';
import { toast } from '@rekindle/ui/toast-compat';
import {
  REPLAY_VISIBILITY_OPTIONS, normalizeReplayVisibility, setWebinarReplayVisibility,
  type WebinarReplayVisibility,
} from './webinarControl';

interface ControlledProps {
  value: WebinarReplayVisibility;
  onChange: (v: WebinarReplayVisibility) => void;
  disabled?: boolean;
  label?: string | null;
  className?: string;
}

/** The webinar "Recording visibility" choice: Hosts only / Attendees /
 *  Members / Public. Controlled (the create/edit wizard saves it with the rest). */
export function ReplayVisibilityField({ value, onChange, disabled, label = 'Recording visibility', className }: ControlledProps) {
  const current = REPLAY_VISIBILITY_OPTIONS.find((o) => o.value === value);
  return (
    <div className={`space-y-1 text-left ${className ?? ''}`}>
      {label && <Label className="text-xs">{label}</Label>}
      <Select value={value} onValueChange={(v) => onChange(v as WebinarReplayVisibility)} disabled={disabled}>
        <SelectTrigger><SelectValue /></SelectTrigger>
        <SelectContent>
          {REPLAY_VISIBILITY_OPTIONS.map((o) => (
            <SelectItem key={o.value} value={o.value}>{o.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      {current && <p className="text-xs text-gray-500">{current.hint}</p>}
    </div>
  );
}

interface LiveProps {
  webinarId: string;
  value: string | null | undefined;
  label?: string | null;
  className?: string;
  onSaved?: (v: WebinarReplayVisibility) => void;
}

/** Same choice, saved straight away (Manage panel, end screen, Past cards). */
export function ReplayVisibilitySelect({ webinarId, value, label, className, onSaved }: LiveProps) {
  const [v, setV] = useState<WebinarReplayVisibility>(normalizeReplayVisibility(value));
  const [saving, setSaving] = useState(false);
  useEffect(() => { setV(normalizeReplayVisibility(value)); }, [value]);

  const change = async (next: WebinarReplayVisibility) => {
    const prev = v;
    setV(next);
    setSaving(true);
    try {
      await setWebinarReplayVisibility(webinarId, next);
      onSaved?.(next);
      toast.success(next === 'hosts' ? 'Replay is now hosts only.' : 'Replay visibility updated.');
    } catch (err) {
      console.error('[ReplayVisibilitySelect] update failed:', err);
      toast.error("Couldn't update recording visibility.");
      setV(prev);
    } finally {
      setSaving(false);
    }
  };

  return <ReplayVisibilityField value={v} onChange={change} disabled={saving} label={label} className={className} />;
}

export default ReplayVisibilitySelect;
