// @vitest-environment node
/**
 * The product index of a synced shop, against a database built by the whole
 * chain (378 and 378b included) and the real data layer (postgres-only: the
 * in-repo PostgREST engine runs the functions):
 *
 *   378  a write carrying the version the row already has is applied when it
 *        says something else (a store's clock counts whole seconds), changes
 *        nothing when it says the same, and an older version never wins; for
 *        products and for variants;
 *   378b the search reads every product of the shop and puts the one holding
 *        the most of the shopper's words first, however many products share
 *        a word and whichever was changed last; the words are folded on both
 *        sides (Arabic yeh and kaf, Persian and Arabic-Indic digits, the
 *        half space); a compound written with a space or without one is the
 *        same words; the price, stock and category filters and the shop's
 *        own rows hold; without the function the plain query answers;
 *   378d the shop's categories are counted over all of its products, not over
 *        the first few hundred; without the function no part is given as the
 *        whole.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { CommerceProduct, CommerceVariant } from '../../../shared/commerce/types';
import type { ServerConfig } from '../../../server/config';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const migration = (name: string) => readFileSync(resolve(process.cwd(), 'database/migrations', name), 'utf8');

type Row = Record<string, unknown>;

suite('the product index of a synced shop (real PostgreSQL)', () => {
  let chain: FullChainDatabase;
  let config: ServerConfig;
  let index: typeof import('../../../server/services/commerce/productIndex');
  let ws = '';
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];

  const connection = async (): Promise<string> => {
    const installation = randomUUID();
    const id = randomUUID();
    await q(`INSERT INTO public.workspace_plugin_installations (id, workspace_id, plugin_id, instance_key) VALUES ($1, $2, 'woocommerce', $3)`, [installation, ws, id]);
    await q(`INSERT INTO public.commerce_connections (id, workspace_id, installation_id, store_id, approved_origin) VALUES ($1, $2, $3, $4, $4)`,
      [id, ws, installation, `https://shop-${id.slice(0, 8)}.example`]);
    return id;
  };

  const money = (amount: string | null) => (amount === null ? null : { amountMinor: amount, currency: 'IRT' });
  const product = (externalId: string, title: string, over: Partial<CommerceProduct> = {}): CommerceProduct => ({
    externalId, type: 'simple', sku: null, title, shortDescription: null, canonicalUrl: null, imageUrl: null, currency: 'IRT',
    regularPrice: money('1000'), salePrice: null, effectivePrice: money('1000'), stockState: 'in_stock', stockQuantity: 1,
    categories: [], tags: [], attributes: [], variants: [], isVirtual: false, isDownloadable: false, updatedAt: '2026-06-01T10:00:00+00:00', ...over,
  });
  const put = (conn: string, p: CommerceProduct) => index.upsertProductInIndex(config, ws, conn, p);
  /** `n` products indexed after everything already there, all sharing `words`. */
  const crowd = (conn: string, n: number, words: string) =>
    q(`INSERT INTO public.commerce_products (workspace_id, connection_id, external_id, title, currency, effective_price_minor, stock_state, entity_version, updated_at)
       SELECT $1, $2, 'crowd-' || md5($4) || '-' || g, $4 || ' مدل ' || g, 'IRT', 1000, 'in_stock', '2026-06-01T10:00:00+00:00', now() + make_interval(secs => g)
         FROM generate_series(1, $3::int) g`, [ws, conn, n, words]);
  const titles = async (conn: string, filters: Parameters<typeof index.searchIndexedProducts>[2]) =>
    (await index.searchIndexedProducts(config, conn, filters)).rows.map((r) => r.title);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `commerce_index_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    const owner = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `owner-${owner.slice(0, 6)}@test.local`]);
    ws = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, `shop-${ws.slice(0, 8)}`, owner]);
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig();
    index = await import('../../../server/services/commerce/productIndex.js');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  describe('the search finds the product that was named', () => {
    it('among hundreds changed later that share one of its words', async () => {
      const conn = await connection();
      await put(conn, product('s24', 'گوشی سامسونگ گلکسی S24'));
      await crowd(conn, 200, 'گوشی شیائومی');
      // The availability and reviews branches ask for one row and trust it.
      expect(await titles(conn, { text: 'گوشی سامسونگ گلکسی S24 موجوده؟', limit: 1 })).toEqual(['گوشی سامسونگ گلکسی S24']);
      const five = await titles(conn, { text: 'گوشی سامسونگ گلکسی S24 موجوده؟', limit: 5 });
      expect(five).toHaveLength(5);
      expect(five[0]).toBe('گوشی سامسونگ گلکسی S24');
      // A word that is in no product does not lose it either.
      expect(await titles(conn, { text: 'گوشی سامسونگ گلکسی S24 برای مادرم', limit: 1 })).toEqual(['گوشی سامسونگ گلکسی S24']);
    });

    it('a compound counts as the words it is made of', async () => {
      const conn = await connection();
      await put(conn, product('pb', 'پاوربانک ولت‌مکس'));
      await crowd(conn, 100, 'آداپتور پاور');
      expect(await titles(conn, { text: 'پاور بانک دارید؟', limit: 1 })).toEqual(['پاوربانک ولت‌مکس']);
    });

    it('keeps the filters and the shop', async () => {
      const mine = await connection();
      const other = await connection();
      const phones = [{ id: '1', name: 'موبایل', slug: 'mobile' }];
      await put(mine, product('cheap', 'گوشی نوا', { effectivePrice: money('500'), categories: phones }));
      await put(mine, product('dear', 'گوشی نوا پرو', { effectivePrice: money('5000'), categories: phones }));
      await put(mine, product('gone', 'گوشی نوا مینی', { effectivePrice: money('400'), stockState: 'out_of_stock' }));
      await put(other, product('theirs', 'گوشی نوا'));
      const text = 'گوشی نوا';
      expect((await titles(mine, { text })).sort()).toEqual(['گوشی نوا', 'گوشی نوا مینی', 'گوشی نوا پرو'].sort());
      expect((await titles(mine, { text, maxPrice: { amountMinor: '600', currency: 'IRT' } })).sort()).toEqual(['گوشی نوا', 'گوشی نوا مینی'].sort());
      expect(await titles(mine, { text, minPrice: { amountMinor: '600', currency: 'IRT' } })).toEqual(['گوشی نوا پرو']);
      expect((await titles(mine, { text, inStockOnly: true })).sort()).toEqual(['گوشی نوا', 'گوشی نوا پرو'].sort());
      expect((await titles(mine, { text, categorySlug: 'mobile' })).sort()).toEqual(['گوشی نوا', 'گوشی نوا پرو'].sort());
      expect(await titles(mine, { text: 'یخچال' })).toEqual([]);
      // Without a text the newest rows of the shop, counted.
      const all = await index.searchIndexedProducts(config, mine, { limit: 2 });
      expect(all.rows).toHaveLength(2);
      expect(all.totalMatched).toBe(3);
    });
  });

  describe('the categories of the shop', () => {
    const cat = (name: string, slug: string | null = name.toLowerCase()) => ({ id: '1', name, slug });
    /** `n` products of one category, written straight to the index. */
    const shelf = (conn: string, n: number, categories: unknown) =>
      q(`INSERT INTO public.commerce_products (workspace_id, connection_id, external_id, title, currency, entity_version, categories)
         SELECT $1, $2, 'shelf-' || md5($4::text) || '-' || g, 'P', 'IRT', '2026-06-01T10:00:00+00:00', $4::jsonb FROM generate_series(1, $3::int) g`,
        [ws, conn, n, JSON.stringify(categories)]);

    it('are counted over every product, the largest first', async () => {
      const conn = await connection();
      const other = await connection();
      await shelf(conn, 700, [cat('Phones'), cat('New')]);
      await shelf(conn, 650, [cat('Shoes')]);
      await shelf(conn, 2, [cat('Bags')]);
      await shelf(other, 5, [cat('Books')]);
      expect(await index.listIndexedCategories(config, conn)).toEqual([
        { name: 'New', slug: 'new', productCount: 700 },
        { name: 'Phones', slug: 'phones', productCount: 700 },
        { name: 'Shoes', slug: 'shoes', productCount: 650 },
        { name: 'Bags', slug: 'bags', productCount: 2 },
      ]);
      expect((await index.listIndexedCategories(config, conn, 2)).map((c) => c.name)).toEqual(['New', 'Phones']);
      expect(await index.listIndexedCategories(config, await connection())).toEqual([]);
    });

    it('are one per slug, by the name last seen, and a product counts once', async () => {
      const conn = await connection();
      await put(conn, product('1', 'A', { categories: [cat('Mobile', 'mobile')] }));
      await put(conn, product('2', 'B', { categories: [cat('Phones & Tablets', 'mobile'), cat('Phones & Tablets', 'mobile'), cat('Loose', null)] }));
      // What no category is made of.
      await shelf(conn, 1, [{ slug: 'nameless' }, { name: '  ', slug: 'blank' }, 'text', null, 7]);
      await shelf(conn, 1, { name: 'Not a list', slug: 'object' });
      expect(await index.listIndexedCategories(config, conn)).toEqual([
        { name: 'Phones & Tablets', slug: 'mobile', productCount: 2 },
        { name: 'Loose', slug: null, productCount: 1 },
      ]);
    });
  });

  describe('whatever keyboard either side typed on', () => {
    it.each([
      ['گوشی شیائومی', 'گوشي شيائومي', 'Arabic yeh typed'],
      ['گوشي سامسونگ', 'گوشی', 'Arabic yeh stored'],
      ['كيف چرم', 'کیف', 'Arabic kaf stored'],
      ['آیفون 15 Pro', '۱۵', 'Persian digits typed'],
      ['ساعت پالس ۳', '3', 'Persian digits stored'],
      ['ساعت پالس 3', '٣', 'Arabic-Indic digits typed'],
      ['گلکسی S۲۴', 's24', 'a model number with Persian digits'],
      ['تی‌شرت نخی', 'تیشرت', 'the half space stored'],
      ['تیشرت نخی', 'تی‌شرت', 'the half space typed'],
    ])('«%s» is found by «%s» (%s)', async (title, text) => {
      const conn = await connection();
      await put(conn, product('1', title));
      expect(await titles(conn, { text })).toEqual([title]);
    });

    it('a question word is one in either spelling', () => {
      expect(index.buildSearchTerms('قيمت هدفون چنده')).toEqual(['هدفون']);
    });
  });

  describe('a write of the same second', () => {
    const at = '2026-06-01T10:00:00+00:00';
    const stored = async (conn: string) => (await q(`SELECT title, stock_quantity, entity_version, updated_at::text AS updated_at FROM public.commerce_products WHERE connection_id = $1`, [conn]))[0];

    it('is applied when it says something else, and an older one is not', async () => {
      const conn = await connection();
      await put(conn, product('1', 'Shoe', { updatedAt: at, stockQuantity: 5 }));
      await put(conn, product('1', 'Shoe SALE', { updatedAt: at, stockQuantity: 5 }));
      expect(await stored(conn)).toMatchObject({ title: 'Shoe SALE' });
      // Stock moves without the store touching the product's own date.
      await put(conn, product('1', 'Shoe SALE', { updatedAt: at, stockQuantity: null }));
      expect(await stored(conn)).toMatchObject({ stock_quantity: null });
      await put(conn, product('1', 'Old', { updatedAt: '2026-06-01T09:59:59+00:00' }));
      expect(await stored(conn)).toMatchObject({ title: 'Shoe SALE', entity_version: at });
    });

    it('leaves a row that already says the same alone', async () => {
      const conn = await connection();
      const id = await put(conn, product('1', 'Shoe', { updatedAt: at }));
      const before = await stored(conn);
      expect(await put(conn, product('1', 'Shoe', { updatedAt: at }))).toBe(id);
      expect(await stored(conn)).toEqual(before);
    });

    it('holds for a variant too', async () => {
      const conn = await connection();
      const variant = (stock: number, updatedAt = at): CommerceVariant => ({
        externalId: 'v1', sku: null, attributes: { size: '43' }, regularPrice: money('10'), salePrice: null, effectivePrice: money('10'),
        stockState: 'in_stock', stockQuantity: stock, imageUrl: null, updatedAt,
      });
      const stock = async () => (await q(`SELECT stock_quantity FROM public.commerce_product_variants WHERE connection_id = $1`, [conn]))[0]?.stock_quantity;
      await put(conn, product('1', 'Shoe', { type: 'variable', variants: [variant(5)] }));
      await put(conn, product('1', 'Shoe', { type: 'variable', variants: [variant(4)] }));
      expect(await stock()).toBe(4);
      await put(conn, product('1', 'Shoe', { type: 'variable', variants: [variant(9, '2026-06-01T09:00:00+00:00')] }));
      expect(await stock()).toBe(4);
    });
  });

  describe('the migrations themselves', () => {
    const FILES = ['378_commerce_same_version_writes.sql', '378b_commerce_product_search.sql', '378d_commerce_category_counts.sql'];

    it('index the rows that were there, and change nothing on a second run', async () => {
      const conn = await connection();
      await put(conn, product('1', 'گوشي ۱۵'));
      // The row as the trigger before 378b left it.
      await q('ALTER TABLE public.commerce_products DISABLE TRIGGER commerce_products_search_text');
      await q(`UPDATE public.commerce_products SET search_text = to_tsvector('simple', title) WHERE connection_id = $1`, [conn]);
      await q('ALTER TABLE public.commerce_products ENABLE TRIGGER commerce_products_search_text');
      expect(await titles(conn, { text: 'گوشی 15' })).toEqual([]);

      for (const file of FILES) await applyMigrationSql(chain.db, migration(file));
      expect(await titles(conn, { text: 'گوشی 15' })).toEqual(['گوشي ۱۵']);

      const rows = () => q('SELECT id, xmin::text AS x FROM public.commerce_products ORDER BY id');
      const before = await rows();
      for (const file of FILES) await applyMigrationSql(chain.db, migration(file));
      expect(await rows()).toEqual(before);
    });

    it('keep the words as typed in the index (what the code before them searches)', async () => {
      const conn = await connection();
      await put(conn, product('1', 'تی‌شرت ۱۵'));
      const [row] = await q(`SELECT search_text @@ to_tsquery('simple', 'تی‌شرت & ۱۵') AS typed FROM public.commerce_products WHERE connection_id = $1`, [conn]);
      expect(row.typed).toBe(true);
    });

    it('are for the server only', async () => {
      const fns = await q(`SELECT p.oid::regprocedure::text AS fn,
                                  has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
                                  has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated,
                                  has_function_privilege('service_role', p.oid, 'EXECUTE') AS service_role
                             FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
                            WHERE n.nspname = 'public'
                              AND p.proname IN ('commerce_upsert_product', 'commerce_upsert_variant', 'commerce_product_search_vector', 'commerce_search_products', 'commerce_category_counts')`);
      expect(fns).toHaveLength(5);
      for (const fn of fns) expect(fn).toMatchObject({ anon: false, authenticated: false, service_role: true });
    });
  });

  // Last: these take the functions away.
  it('without the counting function a part of the shop is not given as the whole', async () => {
    const conn = await connection();
    await q('DROP FUNCTION public.commerce_category_counts(uuid, integer)');
    await q(`INSERT INTO public.commerce_products (workspace_id, connection_id, external_id, title, currency, entity_version, categories)
             SELECT $1, $2, g::text, 'P', 'IRT', '2026-06-01T10:00:00+00:00', '[{"id":"1","name":"Shoes","slug":"shoes"}]' FROM generate_series(1, 499) g`, [ws, conn]);
    expect(await index.listIndexedCategories(config, conn)).toEqual([{ name: 'Shoes', slug: 'shoes', productCount: 499 }]);
    await q(`INSERT INTO public.commerce_products (workspace_id, connection_id, external_id, title, currency, entity_version) VALUES ($1, $2, '500', 'P', 'IRT', '2026-06-01T10:00:00+00:00')`, [ws, conn]);
    expect(await index.listIndexedCategories(config, conn)).toEqual([{ name: 'Shoes', slug: 'shoes', productCount: null }]);
  });

  it('without the function the plain query still answers', async () => {
    const conn = await connection();
    await put(conn, product('1', 'گوشی سامسونگ'));
    await q('DROP FUNCTION public.commerce_search_products(uuid, text[], text[], numeric, numeric, boolean, text, integer)');
    expect(await titles(conn, { text: 'گوشي سامسونگ دارید؟' })).toEqual(['گوشی سامسونگ']);
  });
});
