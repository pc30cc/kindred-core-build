/**
 * What the other side of a call sends, for the surfaces that show it
 * (OperatorMediaConsole, CallStage): a person who muted themselves, or
 * switched their camera off, is said to have done so instead of the line
 * looking broken. Read from the room's own publications, so it is right for a
 * side that joined later too.
 */
import { useEffect, useState } from 'react';

/** `none`: nothing published (yet): still opening, refused, or no such device. `unknown`: nobody there to say it of. */
export type RemoteDevice = 'on' | 'off' | 'none' | 'unknown';
export interface RemoteDevices { mic: RemoteDevice; cam: RemoteDevice }
export const DEVICES_UNKNOWN: RemoteDevices = { mic: 'unknown', cam: 'unknown' };

/** The part of a LiveKit publication this reads. */
interface Publication { kind?: string; source?: string; isMuted?: boolean }

/** How long a side that has just come in has to open its devices before they read as off. */
export const DEVICE_OPENING_MS = 6_000;

export function remoteDevices(publications: { forEach(fn: (pub: Publication) => void): void } | null | undefined): RemoteDevices {
  const out: RemoteDevices = { mic: 'none', cam: 'none' };
  publications?.forEach?.((pub) => {
    // A shared screen is a picture too, whatever the camera does.
    const key = pub?.kind === 'audio' ? 'mic' : pub?.kind === 'video' ? 'cam' : null;
    if (!key || out[key] === 'on') return;
    out[key] = pub.isMuted ? 'off' : 'on';
  });
  return out;
}

/** Whether to say that the device is off: at once when it was switched off, after its time to open when it never came. */
export function useDeviceOff(device: RemoteDevice): boolean {
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (device !== 'none') return;
    const timer = setTimeout(() => setLate(true), DEVICE_OPENING_MS);
    return () => { clearTimeout(timer); setLate(false); };
  }, [device]);
  return device === 'off' || (device === 'none' && late);
}
