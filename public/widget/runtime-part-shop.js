/**
 * Core's part for products, the store's cart and coupons
 * (docs/visitor-widget/P4.md §7.1).
 *
 * Loaded only where /config has the shop (`config.modules['part-shop']`), with
 * the files of the first open. Core's seam for it (`corePart` in runtime.js)
 * answers for it until it is in, and for good where it is not. The parameters
 * of create() are Core's own variables, in the order Core gives them
 * (src/test/widget/runtimeParts.test.ts).
 */
(function () {
  'use strict';

  window['__gs_mod_part-shop'] = {
    v: '7eac',
    create: function (
      deps, Util, lazyPart
    ) {
  // A message NAMES products or a coupon (`metadata.shop`); what they are now
  // is read when the message is seen, and drawn by the lazy module
  // runtime-shop.js in a host of Core's under it, <div data-gs-shop>, in every
  // template. A repaint puts the same node back (forms.hold). The cart is the
  // page's own store's: its plugin is asked from here, on this very origin,
  // with an authorization of the server's for one product, which its prices
  // share while it is young. Nothing of it is kept but an `add` on its way, for a reload to ask what became of it.
  function createShop(deps) {
    var ctx = deps.ctx;
    var recs = {};        // a message's id -> its cards
    var load = lazyPart(ctx, 'shop', 'data-gs-shops', function () { return cfg().styleUrl; });
    var watcher = null;
    var KEY = 'gs:cart:' + ctx.workspaceId;
    var FRESH_MS = 5 * 60 * 1000;
    var pass = null;      // the last authorization: { of: a product's id, text, until }
    var cartPage;         // where the store says its cart is

    function cfg() { return ctx.config.shop || null; }
    /** What of a message is a card here, or null. */
    function named(m) {
      var shop = m.metadata && m.metadata.shop, on = cfg();
      if (!on || !m.__id || !shop || shop.v !== 1) return null;
      var products = !!(on.products && shop.products && shop.products.items && shop.products.items.length);
      var coupon = !!(on.coupons && shop.coupon);
      return products || coupon ? { products: products, coupon: coupon } : null;
    }
    /** A path of this very page's origin, else ''. */
    function onSite(url) {
      try { var u = new URL(url, location.href); return u.origin === location.origin && /^https?:$/.test(u.protocol) ? u.href : ''; } catch (_) { return ''; }
    }
    function cartAddress() { var at = (ctx.config._store || {}).cart; return at ? onSite(at) : ''; }

    // ─── The server ───
    /** cb(status, json) once; 0 without an answer in 15 s. */
    function post(path, rec, more, cb) {
      once(ctx.fetchWith(ctx.apiBase + '/api/widget/shop/' + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(Object.assign({ workspace_id: ctx.workspaceId, conversation_id: rec.cid, message_id: rec.id }, more)),
      }), cb);
    }
    function once(request, cb, stop) {
      var over = false;
      var timer = setTimeout(function () { end(0, null); if (stop) stop.abort(); }, 15000);
      function end(status, j) {
        if (over) return;
        over = true;
        clearTimeout(timer);
        cb(status, j || {});
      }
      request.then(function (r) {
        return r.json().then(function (j) { end(r.status, j); }, function () { end(r.status, null); });
      }).catch(function () { end(0, null); });
    }
    /** What the message names, as it is now. What did not come leaves what is on screen. */
    function read(rec) {
      var turn = rec.turn = (rec.turn || 0) + 1;
      var left = 0, got = {}, again = 0;
      var locale = deps.speaks().locale;
      rec.asking = true;
      function part(path, more, take) {
        left += 1;
        post(path, rec, more, function (status, j) {
          if (rec.turn !== turn) return;
          if (status === 200) take(j); else if (status !== 404) again = Date.now() + 30000;
          if (--left) return;
          rec.asking = false;
          rec.at = Date.now();
          rec.again = again;
          show(rec, got);
        });
      }
      if (rec.has.products) part('products', { locale: locale }, function (j) { got.products = j.products || []; got.cart = j.cart === true && !!cartAddress(); });
      if (rec.has.coupon) part('coupon', { language: locale }, function (j) { if (j.state) got.coupon = j; });
    }
    function show(rec, got) {
      if (rec.ui) { rec.ui.set(got); return; }
      if (!(got.products && got.products.length) && !got.coupon) return;
      load(function (mod) {
        if (rec.ui || recs[rec.id] !== rec) return;
        try {
          rec.ui = mod && mod.create(Object.assign({
            words: cfg().words, uuid: Util.uuid,
            ask: function (request, product) { return ask(rec, request, product); },
            couponNow: function () {
              return new Promise(function (resolve) {
                post('coupon', rec, { language: deps.speaks().locale }, function (status, j) { resolve(status === 200 && j.state ? j : null); });
              });
            },
          }, got, deps.speaks()));
        } catch (_) { rec.ui = null; }
        if (!rec.ui) { rec.again = Date.now() + 30000; return; }
        rec.host.appendChild(rec.ui.node);
        deps.repaint();
        var msgs = deps.messages();
        if (msgs.length && msgs[msgs.length - 1].__id === rec.id) deps.shown(rec.host);
        resume(rec);
      });
    }

    // ─── The store of this page ───
    /** One question to the store's plugin: cb(its answer), null when none came that says anything. */
    function store(request, cb) {
      // What is not waited for any more need not arrive.
      var stop = window.AbortController ? new AbortController() : null;
      once(fetch(cartAddress(), {
        signal: stop ? stop.signal : undefined,
        method: 'POST', credentials: 'same-origin', cache: 'no-store', redirect: 'error',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(request),
      }), function (status, j) {
        cb(status && status < 500 && (j.ok === true || (j.ok === false && typeof j.code === 'string')) ? j : null);
      }, stop);
    }
    /**
     * Every request of the module's, and an `add` followed to its end. An
     * `open` and an `add` go with an authorization of this moment; the prices
     * asked in between share the one before them.
     */
    function ask(rec, request, product) {
      return new Promise(function (resolve) {
        if (request.op === 'quote' && pass && pass.of === product && Date.now() < pass.until) { go(pass.text); return; }
        // (Nothing reached the store: the same key may go again.)
        post('cart/authorize', rec, { product_id: product }, function (status, j) {
          if (status === 200 && j.authorization) {
            pass = { of: product, text: j.authorization, until: Date.now() + 90000 };
            go(j.authorization);
          } else if (status === 429) resolve({ ok: false, code: 'wait', after: Math.min(Math.max(Number(j.retry_after) || 10, 1), 60), again: true });
          else resolve({ ok: false, code: status === 403 || status === 404 ? 'cart_unavailable' : 'failed', again: true });
        });
        function go(authorization) {
          if (request.op === 'add') keep(request.key, { token: request.token, message: rec.id, product: product, cart: cartPage, at: Date.now() });
          store(Object.assign({ authorization: authorization }, request), function (a) {
            if (request.op !== 'add') {
              if (a && a.ok && a.cart_url) cartPage = a.cart_url;
              if (!a || a.code === 'cart_unavailable') pass = null;
              resolve(a || { ok: false, code: 'failed' });
              return;
            }
            // No answer, or the same key at work: what became of it is asked, it is never sent blindly again.
            if (a && a.code !== 'busy') over(request.key, a, resolve);
            else follow(request.key, request.token, [1000, 2000, 4000], cartPage, resolve);
          });
        }
      });
    }
    /** `cart`: where the visitor looks when nobody can tell. */
    function follow(key, token, waits, cart, resolve) {
      if (!waits.length) { over(key, { ok: false, code: 'unsure', cart_url: cart }, resolve); return; }
      setTimeout(function () {
        store({ op: 'state', token: token, key: key }, function (a) {
          var state = a && a.ok && a.state;
          cart = (a && a.cart_url) || cart;
          if (state === 'done') over(key, Object.assign({}, a, { added: true }), resolve);
          // (The store will not take this key any more: the next try has its own.)
          else if (state === 'none') over(key, { ok: false, code: 'failed' }, resolve);
          else follow(key, token, state === 'unknown' ? [] : waits.slice(1), cart, resolve);
        });
      }, waits[0]);
    }
    function over(key, a, resolve) {
      keep(key, null);
      // Only what the store itself confirmed was added.
      if (a.ok && a.added !== true) a = { ok: false, code: 'unsure', cart_url: cartPage };
      if (a.ok) refresh(a.refresh);
      resolve(a);
    }
    /** The page's own cart shows it too, the way the store's own pages do. */
    function refresh(how) {
      try {
        if (how && how.kind === 'woocommerce') {
          var jq = window.jQuery;
          // (Nothing of ours in it: the shop asks itself for its fragments.)
          if (jq) try { jq(document.body).trigger('added_to_cart', [{}, '', jq()]).trigger('wc_fragment_refresh'); } catch (_) { /* a theme's own */ }
          document.body.dispatchEvent(new CustomEvent('wc-blocks_added_to_cart', { bubbles: true, cancelable: true, detail: { preserveCartData: false } }));
        } else if (how && how.kind === 'load' && onSite(how.url) && document.querySelector(how.into)) {
          fetch(onSite(how.url), { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.ok ? r.text() : ''; }).then(function (html) {
            var into = document.querySelector(how.into);
            var found = html && into ? new DOMParser().parseFromString(html, 'text/html').querySelectorAll(how.from) : [];
            if (!found.length) return;
            into.textContent = '';
            // (A match inside another came with it.)
            Array.prototype.forEach.call(found, function (el) { if (!into.contains(el)) into.appendChild(document.adoptNode(el)); });
          }).catch(function () { /* the next page shows it */ });
        }
      } catch (_) { /* the page's own markup */ }
    }

    // ─── An `add` that a page load cut off ───
    function kept() {
      try { return JSON.parse(window.sessionStorage.getItem(KEY)) || {}; } catch (_) { return {}; }
    }
    function keep(key, what) {
      var all = kept();
      if (what) all[key] = what; else delete all[key];
      try {
        if (Object.keys(all).length) window.sessionStorage.setItem(KEY, JSON.stringify(all)); else window.sessionStorage.removeItem(KEY);
      } catch (_) {}
    }
    var before = kept();
    /** Says on the card what became of it, once the card is there. */
    function resume(rec) {
      Object.keys(before).forEach(function (key) {
        var was = before[key];
        if (!was || was.message !== rec.id) return;
        delete before[key];
        // The store has forgotten the key by then.
        if (!cartAddress() || !(Date.now() - was.at < 24 * 3600 * 1000)) { keep(key, null); return; }
        rec.ui.set({ settled: { product: was.product, answer: null } });
        follow(key, was.token, [1000, 2000, 4000], was.cart, function (a) { rec.ui.set({ settled: { product: was.product, answer: a } }); });
      });
    }

    // ─── In a thread ───
    function see(rec, row) {
      if (!window.IntersectionObserver) { read(rec); return; }
      watcher = watcher || new IntersectionObserver(function (entries) {
        entries.forEach(function (e) {
          var one = e.isIntersecting && e.target.__gsShop;
          if (!one) return;
          watcher.unobserve(e.target);
          if (!one.asking) read(one);
        });
      });
      row.__gsShop = rec;
      watcher.observe(row);
    }
    /** After each paint of the messages in `root`: the cards stand under their messages. */
    function thread(root) {
      var here = {}, cid = deps.conversation();
      if (watcher) watcher.disconnect();
      if (cid) deps.messages().forEach(function (m) {
        var has = named(m);
        if (!has) return;
        var rec = recs[m.__id];
        if (!rec) {
          rec = recs[m.__id] = { id: m.__id, cid: cid, host: document.createElement('div') };
          rec.host.setAttribute('data-gs-shop', '');
          // Reading or choosing in it, the thread does not run to its end.
          rec.host.addEventListener('focusin', deps.reading);
        }
        rec.has = has;
        here[m.__id] = true;
        var at = root.querySelector('[data-msg-reply="' + String(m.__id).replace(/["\\]/g, '') + '"]');
        var row = at && at.closest('.msg-row');
        if (!row) { if (rec.host.parentNode) rec.host.parentNode.removeChild(rec.host); return; }
        if (rec.ui && row.nextSibling !== rec.host) row.parentNode.insertBefore(rec.host, row.nextSibling);
        // A price read a while ago is read again.
        if (!rec.asking && (!rec.at || (rec.again ? rec.again : rec.ui ? rec.at + FRESH_MS : Infinity) < Date.now())) see(rec, row);
      });
      for (var id in recs) if (!here[id] && recs[id].host.parentNode) recs[id].host.parentNode.removeChild(recs[id].host);
    }
    return {
      thread: thread,
      /** The widget speaks another language: the words at once, the prices and the coupon's text as they come. */
      language: function () {
        if (!cfg()) return;
        Object.keys(recs).forEach(function (id) {
          var rec = recs[id];
          if (rec.ui) rec.ui.set(Object.assign({ words: cfg().words }, deps.speaks()));
          if (rec.at || rec.asking) read(rec);
        });
      },
    };
  }

  return createShop(deps);
    },
  };
})();
