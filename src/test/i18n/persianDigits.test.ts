import { afterEach, describe, expect, it } from 'vitest';
import { installPersianDigits, uninstallPersianDigits } from '@/lib/persian-digits';

/** A turn of the event loop: the observer has seen the last change. */
const seen = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the Persian digits of the panel', () => {
  afterEach(() => { uninstallPersianDigits(); document.body.innerHTML = ''; });

  it('shows Persian digits while they are on and gives each text its own digits back after', async () => {
    document.body.innerHTML = '<p id="old">AI 2</p><p id="mixed">۳ of 5</p><code id="code">v1</code><p id="none">Inbox</p>';
    const text = (id: string) => document.getElementById(id)?.textContent;
    installPersianDigits();
    expect([text('old'), text('mixed'), text('code')]).toEqual(['AI ۲', '۳ of ۵', 'v1']);
    document.body.insertAdjacentHTML('beforeend', '<p id="new">Spam 1</p>');
    await seen();
    expect(text('new')).toBe('Spam ۱');

    // The panel is in another language now: React writes only the texts that changed for it.
    uninstallPersianDigits();
    expect(['old', 'mixed', 'code', 'none', 'new'].map(text)).toEqual(['AI 2', '۳ of 5', 'v1', 'Inbox', 'Spam 1']);
  });

  it('leaves a text written since as it is, and works when it is turned on again', async () => {
    document.body.innerHTML = '<p id="a">7 new</p>';
    const node = document.getElementById('a')!.firstChild as Text;
    installPersianDigits();
    expect(node.nodeValue).toBe('۷ new');
    node.nodeValue = '9 new';
    await seen();
    expect(node.nodeValue).toBe('۹ new');
    uninstallPersianDigits();
    expect(node.nodeValue).toBe('9 new');
    installPersianDigits();
    expect(node.nodeValue).toBe('۹ new');
  });
});
