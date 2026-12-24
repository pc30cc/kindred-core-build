/**
 * The rich text editor writes in the direction it is given and follows a
 * change of it, which is how a mail's box turns to what is typed. An article
 * that gives none keeps left to right.
 *
 * @vitest-environment jsdom
 */
import { afterEach, expect, it } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import RichTextEditor from '@/components/app/knowledge/RichTextEditor';

afterEach(cleanup);
const box = () => document.querySelector('.ProseMirror');

it('takes the direction, and a new one while it is open', async () => {
  const view = render(<RichTextEditor value="" onChange={() => {}} dir="rtl" />);
  await waitFor(() => expect(box()).toHaveAttribute('dir', 'rtl'));
  view.rerender(<RichTextEditor value="<p>hi</p>" onChange={() => {}} dir="auto" />);
  await waitFor(() => expect(box()).toHaveAttribute('dir', 'auto'));
  expect(box()!.textContent).toBe('hi');
});

it('without one is left to right', async () => {
  render(<RichTextEditor value="" onChange={() => {}} />);
  await waitFor(() => expect(box()).toHaveAttribute('dir', 'ltr'));
});
