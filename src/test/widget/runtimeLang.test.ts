/**
 * The language selector (public/widget/runtime-lang.js), the shipped file in
 * a page: what a screen reader hears, the keyboard, and what it tells Core.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

interface Selector { node: HTMLElement; open(): void; close(focus?: boolean): void; set(next: Record<string, unknown>): void }
const OPTIONS = [{ id: 'fa', name: 'فارسی', dir: 'rtl' }, { id: 'de', name: 'Deutsch', dir: 'ltr' }, { id: 'ja', name: '日本語', dir: 'ltr' }];
const WORDS = { title: 'Language', change: 'Change language', failed: 'Try again' };
const onPick = vi.fn();
let selector: Selector;
const button = () => selector.node.querySelector<HTMLButtonElement>('.gs-lang-btn')!;
const list = () => selector.node.querySelector<HTMLElement>('.gs-lang-list')!;
const frame = () => list().parentElement!;
const option = (id: string) => list().querySelector<HTMLElement>(`[data-lang="${id}"]`)!;
const press = (key: string) => {
  const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
  document.activeElement!.dispatchEvent(event);
  return event;
};

beforeEach(() => {
  document.body.innerHTML = '';
  onPick.mockClear();
  new Function(readFileSync(resolve(process.cwd(), 'public/widget/runtime-lang.js'), 'utf8')).call(window);
  const mod = (window as unknown as { __gs_mod_lang: { v: number; create(o: unknown): Selector } }).__gs_mod_lang;
  expect(mod.v).toBe(1);
  selector = mod.create({ options: OPTIONS, current: 'de', words: WORDS, onPick });
  document.body.appendChild(selector.node);
});

describe('the language selector', () => {
  it('names the language it is in, each option in its own language and direction', () => {
    expect(button().textContent).toBe('Deutsch');
    expect(button().getAttribute('aria-label')).toBe('Change language: Deutsch');
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(frame().hidden).toBe(true);
    expect([...list().children].map((o) => [o.getAttribute('lang'), o.getAttribute('dir'), o.textContent, o.getAttribute('aria-selected')]))
      .toEqual([['fa', 'rtl', 'فارسی', 'false'], ['de', 'ltr', 'Deutsch', 'true'], ['ja', 'ltr', '日本語', 'false']]);
  });

  it('opens on the current one, moves with the arrows, picks with Enter and gives the focus back', () => {
    button().click();
    expect(document.activeElement).toBe(option('de'));
    press('ArrowDown'); expect(document.activeElement).toBe(option('ja'));
    press('ArrowDown'); expect(document.activeElement).toBe(option('fa'));
    press('End'); expect(document.activeElement).toBe(option('ja'));
    expect(press('Enter').defaultPrevented).toBe(true);
    expect(onPick.mock.calls).toEqual([['ja']]);
    expect(frame().hidden).toBe(true);
    expect(document.activeElement).toBe(button());
  });

  it('the button closes its own list with a mouse, also where a pressed button takes no focus (Safari)', () => {
    /** A mouse press as Safari does it: unless refused, the focus goes to the page, not to the button. */
    const press = () => {
      const down = new MouseEvent('mousedown', { bubbles: true, cancelable: true });
      button().dispatchEvent(down);
      if (!down.defaultPrevented) (document.activeElement as HTMLElement).blur();
      button().click();
    };
    press();
    expect(button().getAttribute('aria-expanded')).toBe('true');
    press();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(frame().hidden).toBe(true);
    expect(document.activeElement).toBe(button());
    press();
    expect(button().getAttribute('aria-expanded')).toBe('true');
  });

  it('Escape closes the list only: the panel under it never hears it', () => {
    const outside = vi.fn();
    document.body.addEventListener('keydown', outside);
    selector.open();
    press('Escape');
    expect(frame().hidden).toBe(true);
    expect(outside).not.toHaveBeenCalled();
    document.body.removeEventListener('keydown', outside);
  });

  it('says when the list opens and closes (Core holds its repaints meanwhile), once each', () => {
    const onToggle = vi.fn();
    const mod = (window as unknown as { __gs_mod_lang: { create(o: unknown): Selector } }).__gs_mod_lang;
    const other = mod.create({ options: OPTIONS, current: 'fa', words: WORDS, onPick, onToggle });
    document.body.appendChild(other.node);
    other.open();
    other.open();
    expect(onToggle.mock.calls).toEqual([[true]]);
    other.close();
    other.close();
    expect(onToggle.mock.calls).toEqual([[true], [false]]);
  });

  it('the current language and a switch on its way pick nothing', () => {
    button().click(); option('de').click();
    selector.set({ busy: true });
    expect(button().getAttribute('aria-busy')).toBe('true');
    button().click();
    expect(frame().hidden).toBe(true);
    option('fa').click();
    expect(onPick).not.toHaveBeenCalled();
  });

  it('is redrawn in the new language, and says when a switch failed', () => {
    selector.set({ current: 'fa', words: { title: 'زبان', change: 'تغییر زبان', failed: 'نشد' } });
    expect(button().getAttribute('aria-label')).toBe('تغییر زبان: فارسی');
    expect(option('fa').getAttribute('aria-selected')).toBe('true');
    selector.set({ error: true });
    expect(selector.node.querySelector('[role="alert"]')!.textContent).toBe('نشد');
    selector.set({ error: false });
    expect(selector.node.querySelector('[role="alert"]')!.textContent).toBe('');
  });
});
