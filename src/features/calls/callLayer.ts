/**
 * Where the panel draws a call that rings or is on: a layer of its own at the
 * end of the page, above every dialog, sheet, menu and their dark layer, and
 * under the toasts; a colleague's ring stands above the toasts too (on a
 * phone both are at the top).
 *
 * The call stays in reach while a dialog is open: it can be pressed, scrolled
 * and reached with Tab (after the dialog's last button). None of that closes
 * the dialog or answers what it asks, and typing in it goes on afterwards.
 *
 * What a call opens itself (its menu, its dialogs) is drawn in the same layer
 * (`container`), over the call, with the usual z-50. The windows' own order
 * is below that.
 */
const HEIGHT = { window: 95, ring: 1_000_000_000 } as const;

type LayerName = keyof typeof HEIGHT;
const layers = new Map<LayerName, HTMLElement>();

const layerOf = (node: EventTarget | null): HTMLElement | null =>
  [...layers.values()].find((layer) => node instanceof Node && layer.contains(node)) ?? null;

/** In the call's layer, with nothing of the call's own open there that has to hear it. */
function inCall(node: EventTarget | null): boolean {
  const layer = layerOf(node);
  return !!layer && !layer.querySelector('[data-state="open"]:is([role="dialog"], [role="alertdialog"], [role="listbox"])');
}

/** What an open dialog hears of the call: nothing. (React has heard it by then.) */
function keepFromDialogs(e: Event): void {
  if (inCall(e.target) || (e instanceof FocusEvent && e.type === 'focusout' && inCall(e.relatedTarget))) e.stopPropagation();
}

/** Where the focus was before it came to the call, and what has it there. */
let before: HTMLElement | null = null;
let focused: HTMLElement | null = null;
function followFocus(e: FocusEvent): void {
  if (!(e.target instanceof HTMLElement)) return;
  if (!layerOf(e.target)) {
    if (layerOf(e.relatedTarget)) before = e.target;
  } else if (e.type === 'focusin') {
    focused = e.target;
  }
}
/** The pressed button went away with its card: the focus goes back. */
function giveFocusBack(): void {
  if (!focused || focused.isConnected) return;
  focused = null;
  if (document.activeElement === document.body && before?.isConnected) before.focus({ preventScroll: true });
}

const isPlainTab = (e: KeyboardEvent) => e.key === 'Tab' && !e.altKey && !e.ctrlKey && !e.metaKey;

/** A dialog or menu that keeps Tab to itself was at its end: the call comes next. */
function tabToCall(e: KeyboardEvent): void {
  const from = e.target;
  if (!isPlainTab(e) || !e.defaultPrevented || !(from instanceof HTMLElement) || from.isContentEditable || layerOf(from)) return;
  if (!from.closest('[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]')) return;
  const stops = [layers.get('ring'), layers.get('window')]
    .flatMap((layer) => [...(layer?.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex="0"]') ?? [])])
    .filter((el) => !el.matches(':disabled') && el.checkVisibility?.({ visibilityProperty: true }) !== false);
  const next = e.shiftKey ? stops[stops.length - 1] : stops[0];
  if (!next) return;
  next.focus();
  before = from; // not the dialog's first field, where it had gone round to
}

/** Pressing the call's button leaves the caret in the field that has it. */
function keepCaret(e: MouseEvent): void {
  const has = document.activeElement;
  if (!has || has === document.body || layerOf(has)) return;
  if (e.target instanceof Element && e.target.closest('button, a')) e.preventDefault();
}

let listening = false;
function listen(): void {
  if (listening) return;
  listening = true;
  // Between React (on <body>) and what an open dialog listens to (the document).
  const page = document.documentElement;
  page.addEventListener('focusin', followFocus);
  page.addEventListener('focusout', followFocus);
  for (const type of ['focusin', 'focusout', 'wheel', 'touchmove']) page.addEventListener(type, keepFromDialogs, { passive: true });
  page.addEventListener('keydown', tabToCall);
  // Escape closes the topmost dialog from wherever it is pressed.
  window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && inCall(e.target)) e.stopPropagation(); }, true);
}

/** The element a call surface is drawn into (`createPortal`). */
export function callLayer(name: LayerName = 'window'): HTMLElement {
  let layer = layers.get(name);
  if (!layer) {
    layer = document.createElement('div');
    layer.dataset.callLayer = name;
    // An open dialog takes the pointer from the page.
    layer.style.cssText = `position:fixed;top:0;left:0;pointer-events:auto;z-index:${HEIGHT[name]}`;
    // And hides the page from a screen reader, but for what is live.
    layer.setAttribute('aria-live', 'off');
    // A press "outside" a dialog closes it: a press here is not one.
    layer.addEventListener('dismissableLayer.pointerDownOutside', (e) => { if (inCall(e.target)) e.preventDefault(); }, true);
    layer.addEventListener('mousedown', keepCaret);
    new MutationObserver(giveFocusBack).observe(layer, { childList: true, subtree: true });
    layers.set(name, layer);
    listen();
  }
  if (!layer.isConnected) document.body.append(layer);
  return layer;
}
