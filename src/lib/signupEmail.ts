import { CONTACT_EMAIL } from '../../shared/contactRow';

/**
 * Whether the server takes `email`: for a new account (zod's `.email()`,
 * server/routes/auth.ts) and as the workspace's contact email.
 */
export const isSignupEmail = (email: string) => CONTACT_EMAIL.test(email.trim());
