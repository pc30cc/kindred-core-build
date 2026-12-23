import { Router, type Request, type Response } from 'express';
import { BRIDGE_LINK_TOKEN, isAutomatedLinkHit, openedLinkToken } from '../../shared/widgetBridgeLinks.js';
import { bridgeConfig, bridgePool } from '../services/widgetBridge/config.js';

/**
 * Public: a campaign tracking link (`/r/<token>` on the panel's host, proxied
 * to `/api/r/<token>`). A person's GET counts one click for that site; a
 * link preview, crawler or HEAD counts as a bot hit. Redirects only to the
 * target stored with the token. Nothing about the visitor is stored.
 */
export const widgetBridgeLinkRouter = Router();

const notFound = (res: Response) => res.status(404).type('text/plain').send('Link not found.');

async function follow(req: Request, res: Response) {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex, nofollow' });
  const token = openedLinkToken(req.params.token);
  if (!BRIDGE_LINK_TOKEN.test(token)) { notFound(res); return; }
  let appId: string;
  try { appId = bridgeConfig().appId; } catch { notFound(res); return; }
  const automated = isAutomatedLinkHit(req.method, req.get('user-agent'));
  try {
    const { rows } = await bridgePool().query<{ target: string }>(`UPDATE widget_bridge_links SET
      clicks=clicks+CASE WHEN $3 THEN 0 ELSE 1 END,
      bot_hits=bot_hits+CASE WHEN $3 THEN 1 ELSE 0 END,
      first_click_at=CASE WHEN $3 THEN first_click_at ELSE COALESCE(first_click_at,now()) END,
      last_click_at=CASE WHEN $3 THEN last_click_at ELSE now() END
      WHERE token=$1 AND app_id=$2 RETURNING target`, [token, appId, automated]);
    if (!rows.length) { notFound(res); return; }
    res.redirect(302, rows[0].target);
  } catch {
    // The bridge database is down: nothing to redirect to.
    res.status(503).type('text/plain').send('Try again in a moment.');
  }
}

// GET also answers HEAD (Express), which follow() counts as automated.
widgetBridgeLinkRouter.get('/:token', (req, res) => { void follow(req, res); });
