/**
 * What this browser can do with a screen in a call, sent with every request
 * for a call's token (docs/visitor-widget/P7.md §5.3): the room then tells it
 * to the other side, and the server lets nobody show a screen while someone
 * in the call could not see it as one.
 */
import type { ShareAbility } from '../../shared/callScreenShare';

/** Whether this browser can show its screen. A phone's cannot, and still sees the other side's. */
export const canCaptureScreen = (): boolean =>
  typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';

export const screenShareAbility = (): ShareAbility => ({ view: true, start: canCaptureScreen() });
