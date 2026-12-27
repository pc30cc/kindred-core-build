/**
 * What a track of a call shows, by its source and never by its kind: since a
 * call can carry a shared screen, "the video" of a person is their camera
 * alone, and it stays theirs whichever of the two was published first
 * (useLiveKitCall, remoteDevices, OperatorMediaConsole).
 *
 * A publication that names no source is read by its kind, as every call was
 * before. Without imports: the call center's console loads LiveKit itself and
 * must not carry a copy of it.
 */
export type CallTrackRole = 'camera' | 'microphone' | 'screen';

/** The part of a LiveKit track or publication this reads. */
export interface SourcedTrack { kind?: string; source?: string | null }

export function trackRole(track: SourcedTrack | null | undefined): CallTrackRole | null {
  if (track?.source === 'screen_share') return 'screen';
  // Nobody may send a screen's sound: it is no microphone.
  if (track?.source === 'screen_share_audio') return null;
  return track?.kind === 'video' ? 'camera' : track?.kind === 'audio' ? 'microphone' : null;
}

/** The first of these publications with that role: a person's camera, their microphone, their screen. */
export function publicationOf<P extends SourcedTrack>(publications: Iterable<P> | null | undefined, role: CallTrackRole): P | undefined {
  for (const pub of publications ?? []) if (trackRole(pub) === role) return pub;
  return undefined;
}
