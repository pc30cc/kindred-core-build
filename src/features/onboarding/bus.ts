/**
 * "Open the getting-started guide": the account menu asks, the guide's host
 * (OnboardingHost, in the panel's layout) listens. A tiny in-page signal so
 * the menu does not need the guide's code.
 */
type Listener = () => void;

const listeners = new Set<Listener>();

/** Ask the host to open the guide from its welcome card. */
export function requestOnboardingGuide(): void {
  for (const listener of [...listeners]) listener();
}

/** Listen for requests; returns the unsubscribe. */
export function onOnboardingGuideRequest(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
