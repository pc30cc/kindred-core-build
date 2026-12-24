/**
 * The letters of a contact's picture: whole characters, of the first two
 * words that have a letter; what is not a letter is passed over.
 *
 * @vitest-environment jsdom
 */
import { expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';

it.each([
  ['Sara Karimi', null, 'SK'],
  ['Sara', null, 'SA'],
  ['علی رضایی', null, 'عر'],
  ['🌹 Sara', null, 'SA'],
  ['🌹Sara 💫 Karimi', null, 'SK'],
  ['(VIP) Sara', null, 'VS'],
  ['𝓢ara', null, '𝓢A'],
  ['🌹', null, '🌹'],
  ['', 'ben@example.com', 'BE'],
  [' ', null, '?'],
])('%s %s', (name, email, letters) => {
  const { container } = render(<ContactAvatar name={name} email={email} />);
  expect(container.textContent).toBe(letters);
});
