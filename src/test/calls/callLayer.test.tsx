/**
 * A call that rings or is on stays in reach while a dialog of the panel is
 * open: pressing it neither closes the dialog nor takes the caret out of it,
 * and the keyboard reaches it. (That it lies above the dark layer is
 * the layer's own height, seen in a browser.)
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createPortal } from 'react-dom';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { callLayer } from '@/features/calls/callLayer';

const closed = vi.fn();
const pressed = vi.fn();
function Panel({ ring = true, inCall = false }: { ring?: boolean; inCall?: boolean }) {
  return (
    <>
      <Dialog open onOpenChange={closed}>
        <DialogContent>
          <DialogTitle>New department</DialogTitle>
          <DialogDescription>Its name</DialogDescription>
          <input aria-label="name" />
        </DialogContent>
      </Dialog>
      {ring && createPortal(<div data-call-surface=""><button onClick={pressed}>Answer</button></div>, callLayer('ring'))}
      {inCall && (
        <Dialog open onOpenChange={closed}>
          <DialogContent container={callLayer()}><DialogTitle>Transfer</DialogTitle><DialogDescription>To whom</DialogDescription></DialogContent>
        </Dialog>
      )}
    </>
  );
}
const settle = () => act(() => new Promise((r) => { setTimeout(r, 5); }));
afterEach(() => { cleanup(); vi.clearAllMocks(); });

/** What the browser does with a press: the button takes the focus, unless told not to. */
function press(button: HTMLElement) {
  fireEvent.pointerDown(button);
  if (fireEvent.mouseDown(button)) act(() => button.focus());
  fireEvent.click(button);
}
const answer = () => screen.getByRole('button', { name: 'Answer' });

describe('a call over an open dialog', () => {
  it('is pressed at once: the dialog stays open and keeps the caret', async () => {
    const { rerender } = render(<Panel />);
    await settle();
    const field = screen.getByLabelText('name');
    act(() => field.focus());
    press(answer());
    expect(pressed).toHaveBeenCalledTimes(1);
    expect(closed).not.toHaveBeenCalled();
    rerender(<Panel ring={false} />);
    expect(field).toHaveFocus();
  });

  it('is pressed with a finger, and its button goes away with the press: the dialog stays open', async () => {
    render(<Panel ring={false} />);
    await settle();
    const button = document.createElement('button');
    button.onclick = () => button.remove();
    callLayer('ring').append(button);
    const down = new MouseEvent('pointerdown', { bubbles: true, cancelable: true });
    Object.defineProperty(down, 'pointerType', { value: 'touch' });
    fireEvent(button, down);
    fireEvent.click(button);
    expect(button.isConnected).toBe(false);
    expect(closed).not.toHaveBeenCalled();
  });

  it('is reached with Tab after the dialog\'s last button, and the focus goes back once it is answered', async () => {
    const { rerender } = render(<Panel />);
    await settle();
    const last = screen.getByRole('dialog').querySelector<HTMLElement>('[data-slot="dialog-close"]')!;
    act(() => last.focus());
    fireEvent.keyDown(last, { key: 'Tab' });
    expect(answer()).toHaveFocus();
    fireEvent.keyDown(answer(), { key: 'Escape' });
    expect(closed).not.toHaveBeenCalled();
    rerender(<Panel ring={false} />);
    await waitFor(() => expect(last).toHaveFocus());
  });

  it('is not hidden from a screen reader, and scrolls', async () => {
    render(<Panel />);
    await settle();
    expect(callLayer('ring').closest('[aria-hidden]')).toBeNull();
    const heard = vi.fn();
    document.addEventListener('wheel', heard);
    fireEvent.wheel(answer());
    document.removeEventListener('wheel', heard);
    expect(heard).not.toHaveBeenCalled();
  });

  it('a dialog the call opens itself still closes from outside it', async () => {
    render(<Panel ring={false} inCall />);
    await settle();
    fireEvent.pointerDown(callLayer().querySelector('[data-slot="dialog-overlay"]')!);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('every call surface the panel floats is drawn there', () => {
    for (const file of ['teamCalls/TeamCallOverlay', 'calls/FloatingOperatorCallWindow', 'calls/ReturnToCallCard', 'calls/DeskCallContext']) {
      const source = readFileSync(`src/features/${file}.tsx`, 'utf8');
      const surfaces = source.match(/data-call-surface=""/g)!.length;
      expect(source.match(/callLayer\((?:'ring')?\)[,;)]/g)?.length ?? 0, file).toBeGreaterThanOrEqual(surfaces);
      expect(source, file).not.toMatch(/fixed[^'"`]*\sz-\[/);
    }
  });
});
