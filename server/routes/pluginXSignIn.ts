/**
 * Connecting X on its own sign-in page, mounted at /api/plugins/x/oauth.
 *
 *   POST /start     the address to send the browser to
 *   GET  /callback  where X sends it back: public, and one fixed address,
 *                   because the owner enters it in their app at X
 *   POST /complete  the panel finishes the connect, as the signed-in member
 *                   who started it; the answer is a connect's (./pluginConnect.ts)
 *
 * What a state is worth, and to whom: services/channels/x/signIn.ts.
 */
import { Router } from 'express';
import { z } from 'zod';
import { authorizeWorkspaceAccess, authorizeWorkspaceAccessFor, requireUser, serverConfigOf } from '../lib/workspaceAuth.js';
import { redactSecrets } from '../lib/redactSecrets.js';
import { getServiceClient } from '../supabase.js';
import type { ServerConfig } from '../config.js';
import { finishedXSignIn, receiveXCallback, startXSignIn } from '../services/channels/x/signIn.js';
import { resolveAppBaseUrl } from '../services/invitations/tokens.js';
import { resolvePluginAvailability } from '../services/plugins/availability.js';
import { channelsWorkerOffline, connectChannel } from './pluginConnect.js';

export const pluginXSignInRouter = Router();

const wordsOf = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)) ?? 'unknown error';

/** Client ID and Client Secret as X writes them: printable, without spaces. */
const appKey = z.string().trim().regex(/^[\x21-\x7e]{8,512}$/);
const startSchema = z
  .object({ workspace_id: z.string().uuid(), client_id: appKey.optional(), client_secret: appKey.optional() })
  .refine((body) => !body.client_id === !body.client_secret);

pluginXSignInRouter.post('/start', async (req, res) => {
  const parsed = startSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_credentials' });
  const { workspace_id: workspaceId, client_id: clientId, client_secret: clientSecret } = parsed.data;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;

  try {
    const config = serverConfigOf(req);
    // Whatever would refuse the connect at the end refuses it here, before the
    // owner has signed in on X's page for nothing.
    const availability = await resolvePluginAvailability(config, workspaceId, 'x');
    if (availability.ok === false) return res.status(403).json({ error: 'Plugin unavailable', reason: availability.reason });
    if (await channelsWorkerOffline(config)) return res.status(503).json({ error: 'channels_worker_offline' });

    const started = await startXSignIn(config, {
      workspaceId,
      userId: auth.userId,
      app: clientId && clientSecret ? { clientId, clientSecret } : null,
    });
    if (started.ok === false) return res.status(started.reason === 'invalid_credentials' ? 400 : 503).json({ error: started.reason });
    res.json({ url: started.url });
  } catch (err) {
    console.error('[plugins] x sign-in start failed:', wordsOf(err));
    res.status(500).json({ error: 'service_not_ready' });
  }
});

/** The plugin's own page in the workspace; without one, in whichever the panel opens. */
async function pluginPage(config: ServerConfig, workspaceId: string | null, answer: Record<string, string>): Promise<string> {
  let slug: string | null = null;
  if (workspaceId) {
    const { data } = await getServiceClient(config).from('workspaces').select('slug').eq('id', workspaceId).maybeSingle<{ slug: string | null }>();
    slug = data?.slug ?? null;
  }
  return `${await resolveAppBaseUrl(config)}/${slug || 'app'}/plugins/x?${new URLSearchParams(answer)}`;
}

pluginXSignInRouter.get('/callback', async (req, res) => {
  const config = serverConfigOf(req);
  const param = (name: string, max: number): string => {
    const value = req.query[name];
    return typeof value === 'string' && value.length <= max ? value : '';
  };
  const state = param('state', 512);
  res.set('Cache-Control', 'no-store');
  try {
    const { workspaceId, receipt, problem } = await receiveXCallback(config, { state, code: param('code', 2048), error: param('error', 128) });
    // `mail_oauth` names the provider for every consent that ends in the
    // panel (src/features/plugins/useConsentReturn.ts).
    const answer = receipt ? { mail_oauth: 'x', state, code: receipt } : { x: 'error', reason: problem };
    res.redirect(await pluginPage(config, workspaceId, answer));
  } catch (err) {
    console.error('[plugins] x sign-in callback failed:', wordsOf(err));
    res.redirect(await pluginPage(config, null, { x: 'error', reason: 'service_not_ready' }));
  }
});

pluginXSignInRouter.post('/complete', async (req, res) => {
  const userId = await requireUser(req, res);
  if (!userId) return;
  const { state, code } = (req.body ?? {}) as { state?: unknown; code?: unknown };

  try {
    const signIn =
      typeof state === 'string' && typeof code === 'string'
        ? await finishedXSignIn(serverConfigOf(req), { state, receipt: code, userId })
        : null;
    if (!signIn) return res.status(400).json({ error: 'x_sign_in_expired' });
    const auth = await authorizeWorkspaceAccessFor(req, res, userId, signIn.workspaceId, { manage: true });
    if (!auth) return;
    if (!(await signIn.take())) return res.status(400).json({ error: 'x_sign_in_expired' });
    await connectChannel(req, res, { workspaceId: signIn.workspaceId, provider: 'x', credential: signIn.credential, userId });
  } catch (err) {
    console.error('[plugins] x sign-in completion failed:', wordsOf(err));
    res.status(500).json({ error: 'service_not_ready' });
  }
});
