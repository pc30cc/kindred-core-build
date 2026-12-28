// @vitest-environment node
/**
 * The demonstration shops' configurations (docs/visitor-widget/demo/
 * webyar.json, respok.json), entered as their README says: in its order,
 * through the Super Admin's and the panel's own routes, on a plan that has
 * what the file names and nothing else, on a database built by the whole
 * migration chain. Then what a visitor gets, in each published language, and
 * each guided flow walked by a visitor.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { VISITOR_WIDGET_PLAN_KEYS } from '../../../shared/visitorWidgetPlanKeys';
import { EDITION_CHAT_WIDGET_TEMPLATES } from '../../../shared/widgetTemplates';
import { DEMO_SHOPS, demoShop, withIds, type DemoIds } from '../widget/demoShops';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

// This checkout has no built widget; a deployed one has every language's files.
vi.mock('../../../server/services/widget/manifest.js', async (original) => ({
  ...(await original<object>()), visitorLanguageAssets: () => ({ runtime: 'r.js', pack: 'p.js' }),
}));
vi.mock('../../../server/services/push/index.js', async (original) => ({ ...(await original<object>()), notifyInboundMessage: async () => {} }));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const ORIGIN = 'https://shop.example';

suite('the demonstration shops, entered by hand (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let admin: { Authorization: string };
  let visitorToken: (ws: string) => string;
  let credential: (ws: string, visitor: string) => string;
  let forget: (ws: string) => void;

  /** The answer, or the refusal in the failure's own words. */
  async function ok(sent: request.Test): Promise<Row> {
    const res = await sent;
    expect(res.status, `${sent.method} ${new URL(sent.url).pathname}: ${JSON.stringify(res.body)}`).toBeLessThan(300);
    return res.body;
  }
  const superAdmin = (method: 'post' | 'put', path: string, body: Row) => ok(request(world.app)[method](path).set(admin).send(body));

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'widget_demo_shops');
    const { app, q } = world;
    app.use('/api/plans', (await import('../../../server/routes/plans.js')).plansRouter);
    app.use('/api/admin/widget-catalog', (await import('../../../server/routes/adminWidgetCatalog.js')).adminWidgetCatalogRouter);
    app.use('/api/admin/visitor-languages', (await import('../../../server/routes/adminVisitorLanguages.js')).adminVisitorLanguagesRouter);
    app.use('/api/workspace-departments', (await import('../../../server/routes/workspaceDepartments.js')).workspaceDepartmentsRouter);
    app.use('/api/knowledge-base', (await import('../../../server/routes/knowledgeBase.js')).knowledgeBaseRouter);
    app.use('/api/widget-settings', (await import('../../../server/routes/widgetSettings.js')).widgetSettingsRouter);
    app.use('/api/widget-forms', (await import('../../../server/routes/widgetForms.js')).widgetFormsRouter);
    app.use('/api/widget-flows', (await import('../../../server/routes/widgetFlows.js')).widgetFlowsRouter);
    app.use('/api/widget-coupons', (await import('../../../server/routes/widgetCoupons.js')).widgetCouponsRouter);
    app.use('/api/widget/kb', (await import('../../../server/routes/kb.js')).widgetKbRouter);
    app.use('/api/widget', (await import('../../../server/routes/widget.js')).widgetRouter);

    const id = randomUUID();
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'admin@example.test')`, [id]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'admin@example.test') ON CONFLICT DO NOTHING`, [id]);
    await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [id]);
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    admin = { Authorization: `Bearer ${(await createSession(world.config as never, { userId: id, email: 'admin@example.test' })).token}` };
    await q(`INSERT INTO public.widget_platform_settings (widget_asset_base_url) SELECT 'https://widget.example' WHERE NOT EXISTS (SELECT 1 FROM public.widget_platform_settings)`);
    await q(`UPDATE public.widget_platform_settings SET widget_asset_base_url = 'https://widget.example'`);
    // WebYar opens the widget to a workspace whose owner confirmed a phone.
    await q(`INSERT INTO public.user_phone_verifications (user_id, phone_e164, phone_verified_at, verification_method) VALUES ($1, '+989120000000', now(), 'sms_otp')`, [world.owner]);

    const { createSessionToken } = await import('../../../server/services/widget/security.js');
    const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
    const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
    const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
    const { invalidateLocal } = await import('../../../server/lib/cacheBus.js');
    const { invalidateDepartmentCache } = await import('../../../server/services/calls/departments.js');
    visitorToken = (ws) => createSessionToken(ws, ORIGIN);
    credential = (ws, v) => issueVisitorCredential({ v, w: ws, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    forget = (ws) => { invalidateLocal(['all']); invalidateDepartmentCache(ws); __resetWidgetConfigCachesForTests(); clearEntitlementCache(); };
    // A plan decides from here on, as on both brands.
    process.env.SELF_HOST_BILLING_MODE = 'plans';
    (world.config as { selfHostBillingUnlimited: boolean }).selfHostBillingUnlimited = false;
  }, 600_000);
  afterAll(async () => { await world?.close(); });

  describe.each(DEMO_SHOPS)('%s', (name) => {
    const shop = demoShop(name);
    const ids: DemoIds = { department: {}, form: {}, flow: {} };
    const ws = randomUUID();
    let address = name === 'webyar' ? 10 : 110;

    /** One visitor: what they read and send, signed as the widget signs it. */
    const visitor = (language: string = shop.locale) => {
      const [id, from] = [randomUUID(), `45.33.50.${++address}`];
      const call = (method: 'get' | 'post', path: string, body?: Row) => {
        const r = request(world.app)[method](`/api/widget${path}`).set('Origin', ORIGIN).set('X-Widget-Token', visitorToken(ws))
          .set('x-widget-visitor', credential(ws, id)).set('X-Forwarded-For', from).set('Accept-Language', language);
        return ok(body ? r.send({ workspace_id: ws, ...body }) : r);
      };
      return {
        config: () => call('get', `/config?workspace_id=${ws}`),
        article: (slug: string) => call('get', `/kb/article?workspace_id=${ws}&slug=${slug}&locale=${language}`),
        start: async (flow: string) => (await call('post', '/flows/start', { flow_id: flow, start_id: randomUUID(), locale: language })).state as Row,
        act: async (state: Row, act: Row) => (await call('post', `/flows/runs/${state.run_id}/act`, {
          action_id: randomUUID(), step: state.step, node: state.node, conversation_id: null, locale: language, ...act,
        })).state as Row,
      };
    };

    it('is entered in the order of the README, and nothing of it is refused', async () => {
      const { q, post, send } = world;
      await q(`UPDATE public.platform_settings SET region_mode = $1`, [shop.edition === 'iran' ? 'iran' : 'multi']);
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, $2, $3, $4)`, [ws, shop.settings.brand_name, `demo-${name}`, world.owner]);
      await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, world.owner]);
      await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true) ON CONFLICT DO NOTHING`, [ws]);
      forget(ws);

      // 1. The Super Admin: the plan with the switches, the template, the languages.
      const { plan } = await superAdmin('post', '/api/plans/admin', {
        name: 'Demo', slug: `demo-${name}`, is_hidden: true, entitlements: Object.fromEntries(shop.super_admin.plan_switches.map((key) => [key, true])),
      }) as { plan: Row };
      await superAdmin('post', '/api/plans/admin/assign', { workspaceId: ws, planId: plan.id });
      // The template may be chosen; what everybody else wears stays as it was.
      const defaultId = EDITION_CHAT_WIDGET_TEMPLATES[shop.edition].default;
      await superAdmin('put', '/api/admin/widget-catalog', { defaultId, templates: [defaultId, shop.super_admin.template].map((id) => ({ id, enabled: true })) });
      const saved = await superAdmin('put', '/api/admin/visitor-languages', shop.super_admin.visitor_languages as unknown as Row);
      expect(saved).toMatchObject({ edition: shop.edition, ...shop.super_admin.visitor_languages });
      await superAdmin('put', '/api/admin/visitor-languages/mail', { enabled: shop.super_admin.visitor_mail_languages });
      // The platform's own switch for a shown screen: off as it ships (Super Admin → Call Center → Features).
      await q(`UPDATE public.platform_call_center_settings SET screen_share_enabled = true`);
      forget(ws);

      // 2. The departments, each with somebody who receives chats.
      for (const [key, { name: called }] of Object.entries(shop.departments)) {
        const { department } = await ok(post(`/api/workspace-departments/${ws}`, { name: called })) as { department: Row };
        ids.department[key] = String(department.id);
        await ok(send('put', `/api/workspace-departments/${ws}/${department.id}/members`, { user_ids: [world.owner] }));
      }

      // 3. The articles, then the assistant that answers from them.
      const { category } = await ok(post(`/api/knowledge-base/categories?workspaceId=${ws}`, { category: shop.article_category })) as { category: Row };
      for (const article of shop.articles) {
        const kept = (await ok(post(`/api/knowledge-base/articles?workspaceId=${ws}`, { article: { ...article, category_id: category.id } })) as { article: Row }).article;
        expect(kept).toMatchObject(article as unknown as Row);
      }
      expect((await ok(send('put', '/api/ai-agent/settings', { workspaceId: ws, ...shop.ai_agent })) as { settings: Row }).settings).toMatchObject(shop.ai_agent);

      // 4. The pre-chat questions and the forms.
      expect((await ok(send('put', `/api/widget-settings/${ws}/prechat`, shop.prechat)) as { settings: Row }).settings).toMatchObject(shop.prechat);
      for (const [key, form] of Object.entries(shop.forms)) {
        const made = (await ok(post(`/api/widget-forms/${ws}`, form as unknown as Row)) as { form: Row }).form;
        expect(made).toMatchObject(form as unknown as Row);
        ids.form[key] = String(made.id);
      }

      // 5. The guided flows, published.
      for (const [key, flow] of Object.entries(withIds(shop.flows, ids))) {
        const made = (await ok(post(`/api/widget-flows/${ws}`, flow as unknown as Row)) as { flow: Row }).flow;
        expect(made).toMatchObject({ ...flow, validation: { problems: [], warnings: [] } });
        const { flow: live } = await ok(post(`/api/widget-flows/${ws}/${made.id}/publish`, { expected_version: made.draft_version })) as { flow: Row };
        expect(live).toMatchObject({ status: 'live', live_revision: 1 });
        ids.flow[key] = String(made.id);
      }

      // 6. The widget itself.
      const settings = withIds(shop.settings, ids);
      const { settings: kept } = await ok(send('patch', `/api/widget-settings/${ws}`, settings)) as { settings: Row };
      expect(kept).toMatchObject(settings);

      // 7. The discount codes, and the languages of the assistant.
      for (const coupon of shop.coupons) expect((await ok(post(`/api/widget-coupons/${ws}`, coupon as unknown as Row)) as { coupon: Row }).coupon).toMatchObject({ code: coupon.code, title: coupon.title, enabled: true });
      const { enabled, languages } = shop.ai_answer_languages;
      expect(await ok(send('put', '/api/ai-agent/answer-languages', { workspaceId: ws, enabled, languages }))).toMatchObject({ available: true, enabled, chosen: languages });
      forget(ws);
    }, 120_000);

    it('a visitor gets all of it, in every published language', async () => {
      const { enabled, preview } = shop.super_admin.visitor_languages;
      for (const language of enabled) {
        const config = await visitor(language).config() as Row & { language: Row; templateOptions: { topics: Row[] }; homeCards: Row[]; flows: Row; forms: Row; shop: Row; tickets: Row; controls: Row; calls: Row; aiAgent: Row };
        expect([config.locale, config.templateId]).toEqual([language, shop.settings.widget_template_id]);
        expect((config.language.options as Row[]).map((o) => o.id).sort()).toEqual([...enabled].sort());
        expect(JSON.stringify(config.language)).not.toContain(`"${preview![0]}"`);
        const { topics } = shop.settings.widget_template_options;
        expect(config.templateOptions.topics.map((t) => t.label)).toEqual([topics[0].label, topics[1].label, topics[2].label, topics[3].fallback]);
        expect(config.templateOptions).toMatchObject({ csat: true, queuePlace: true });
        expect(config.homeCards.map((c) => c.type)).toEqual(shop.settings.home_cards.map((c) => c.type));
        expect(new Set(config.flows.ids as string[])).toEqual(new Set(Object.values(ids.flow)));
        expect(config.forms).toMatchObject({ prechat: { id: ids.form.prechat }, offline: { id: ids.form.offline } });
        expect(config.shop).toMatchObject({ products: true, cart: true, coupons: true });
        expect(config.tickets).toMatchObject({ mode: 'both' });
        // No mail to a visitor while the platform sends none.
        expect(config.controls).toMatchObject({ menu: true, window: true, end: true, export: true, rating: 'stars' });
        expect(config.controls).not.toHaveProperty('transcript');
        expect(config.calls).toMatchObject({ actions: true, share: true });
        expect(config.brandName).toBe(shop.settings.brand_name);
        // No history yet: no promise about the time.
        expect(config).not.toHaveProperty('replyEstimate');
      }
      // A language in preview is nobody's: a visitor who reads it gets the fallback.
      expect(await visitor(preview![0]).config()).toMatchObject({ locale: shop.super_admin.visitor_languages.fallback });
      for (const { slug, title } of shop.articles) expect(await visitor().article(slug)).toMatchObject({ article: { slug, title } });
    });

    it('its guided flows lead to a form and a department, to the AI, and to the team', async () => {
      const buyer = visitor();
      let at = await buyer.start(ids.flow.returns);
      at = await buyer.act(at, { do: 'choose', choice: 'hasdamage' });
      expect(at).toMatchObject({ status: 'active', node: 'orderform' });
      const [howTo, why] = [shop.forms.returns.document.fields[1], shop.forms.returns.document.fields[2]] as unknown as Array<{ options: Array<{ id: string }> }>;
      at = await buyer.act(at, {
        do: 'form', client_submission_id: randomUUID(), revision: 1,
        answers: { ordernumber: '1024', whattodo1: howTo.options[0].id, thereason: why.options[1].id },
      });
      expect(at).toMatchObject({ status: 'ended', outcome: 'human', department_id: ids.department.support });
      const said = await world.q(`SELECT body FROM public.conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id`, [at.conversation_id]);
      expect(said.map((m) => m.body).join('\n')).toContain('1024');

      const chooser = visitor();
      at = await chooser.act(await chooser.start(ids.flow.size), { do: 'choose', choice: 'shoeshelp' });
      at = await chooser.act(at, { do: 'choose', choice: 'between01' });
      // Their next message there is the AI's to answer; without it the team would have it by now.
      expect(at).toMatchObject({ node: 'askwords1', status: 'active', outcome: null });

      const asker = visitor();
      at = await asker.act(await asker.start(ids.flow.team), { do: 'department', department_id: ids.department.sales });
      expect(at).toMatchObject({ status: 'ended', outcome: 'human', department_id: ids.department.sales });
    });

    it('without the switches none of it shows, and it is all there when they are back', async () => {
      const [{ plan_id: plan }] = await world.q(`SELECT plan_id FROM public.workspace_subscriptions WHERE workspace_id = $1`, [ws]);
      const switches = (on: boolean) => superAdmin('put', `/api/plans/admin/${plan}`, {
        entitlements: Object.fromEntries(shop.super_admin.plan_switches.map((key) => [key, on || !(VISITOR_WIDGET_PLAN_KEYS as readonly string[]).includes(key)])),
      }).then(() => forget(ws));
      // The address of this server is another one on every request.
      const seen = async () => ({ ...(await visitor().config()), apiBase: null }) as Row;
      const before = await seen();
      await switches(false);
      const without = await seen();
      for (const part of ['homeCards', 'forms', 'flows', 'shop', 'tickets', 'controls', 'calls', 'replyEstimate']) expect(without, part).not.toHaveProperty(part);
      // This template always had topics that start a chat: they stay, with their second labels.
      const { topics } = shop.settings.widget_template_options;
      expect(without.templateOptions).toMatchObject({ topics: topics.map(({ icon, fallback }) => ({ icon, label: fallback })) });
      expect(without.templateOptions).not.toHaveProperty('queuePlace');
      await switches(true);
      expect(await seen()).toEqual(before);
    });
  });
});
