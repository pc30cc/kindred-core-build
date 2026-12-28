/**
 * Widget Module: product cards with the store's cart, and the coupon card of
 * a message (docs/visitor-widget/P4.md §7.1).
 *
 * Loaded by Core (ModuleLoader name `shop`, `config.modules.shop`) only once a
 * message names products or a coupon. It draws what the server and the store
 * answered and says what the visitor wants; it reaches no network and no
 * storage, and knows no price, stock or code of its own. "Added" is said only
 * for the store's own confirmation. The message's text stays in its bubble
 * above it.
 *
 * Public API (window.__gs_mod_shop, v 1):
 *   create(options) -> { node, set, destroy }
 *     options  words      config.shop.words
 *              locale, dir, intl   as config.language has them
 *              products   ShopProductCard[] (shared/widgetShop.ts)
 *              cart       true: "Add to cart" may be tried from this page
 *              coupon     ShopCouponAnswer
 *              ask(request, productId) -> promise of a CartAnswers
 *                         (`request` without its authorization), never
 *                         rejected. These answers are Core's own:
 *                         { ok: false, code: 'failed', again: true } = nothing
 *                         was added, the same key may be sent again;
 *                         { ok: false, code: 'wait', after } = too often,
 *                         again in so many seconds;
 *                         { ok: false, code: 'unsure', cart_url? } = nobody
 *                         can tell; and code 'cart_unavailable' = not here
 *              uuid()     a new key for one confirmation
 *              couponNow() -> promise of a fresh ShopCouponAnswer, or null
 *                         when it could not be read; never rejected
 *     node     the element to put in the page, kept for good
 *     set({ products?, cart?, coupon?, words?, locale?, dir?, intl?, settled? })
 *              what changed; what did not is left alone, the focus and an open
 *              choice included. `settled`: { product, answer } what became of
 *              an `add` a page load cut off (answer null: being asked)
 */
(function () {
  'use strict';

  var BOX = 'M12 3 4 7v10l8 4 8-4V7l-8-4zM4 7l8 4 8-4M12 11v10';
  /** What the store does not let the chat do: its own page does. */
  var ELSEWHERE = ['unsupported_product', 'price_hidden', 'not_allowed', 'cart_unavailable'];
  var STOCK = { in_stock: 'inStock', out_of_stock: 'outOfStock', backorder: 'backorder' };
  var uid = 0;

  function make(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (tag === 'button') node.type = 'button';
    if (text) node.textContent = text;
    return node;
  }
  function put(node, text) { if (node.textContent !== (text || '')) node.textContent = text || ''; }
  /** Words of the shop: they run in their own direction. */
  function own(tag, cls) {
    var node = make(tag, cls);
    node.appendChild(make('bdi')).dir = 'auto';
    return node;
  }
  function tell(node, text) {
    put(node.firstChild, text);
    node.hidden = !text;
  }
  function say(text, values) {
    return String(text || '').replace(/\{(\w+)\}/g, function (all, key) { return values && key in values ? values[key] : all; });
  }
  /** A price inside a sentence keeps its own order: in Arabic "$9" does not turn into "9$". */
  function priced(text, price) { return say(text, { price: '\u2068' + price + '\u2069' }); }
  function flag(node, name, on) { if (on) node.setAttribute(name, 'true'); else node.removeAttribute(name); }
  /** A web address as a browser reads it, or null. `here`: only on this page's own site. */
  function address(url, here) {
    try {
      var u = new URL(url);
      return /^https?:$/.test(u.protocol) && (!here || u.origin === location.origin) ? u : null;
    } catch (_) { return null; }
  }
  /** The page's own site stays in this tab, any other opens a new one. */
  function aim(link, u) {
    link.hidden = !u;
    if (!u) { link.removeAttribute('href'); return; }
    if (link.href !== u.href) link.href = u.href;
    if (u.origin === location.origin) { link.removeAttribute('target'); link.removeAttribute('rel'); }
    else { link.target = '_blank'; link.rel = 'noopener'; }
  }
  function focused(node) {
    var root = node.getRootNode();
    return root.activeElement || null;
  }
  /** Where there is no picture, or it did not come: the same neutral one for all. */
  function noPicture() {
    var ns = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(ns, 'svg');
    var path = svg.appendChild(document.createElementNS(ns, 'path'));
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    path.setAttribute('d', BOX);
    return svg;
  }
  /** What was typed as a number, in any of the digits a keyboard here writes. */
  function number(text) {
    var plain = String(text).trim().replace(/[\u0660-\u0669\u06f0-\u06f9\u0966-\u096f\uff10-\uff19]/g, function (d) {
      var c = d.charCodeAt(0);
      return String(c - (c < 0x6f0 ? 0x660 : c < 0x966 ? 0x6f0 : c < 0xff10 ? 0x966 : 0xff10));
    });
    return /^\d{1,4}$/.test(plain) ? Number(plain) : NaN;
  }

  function create(options) {
    var o = options;
    var words = o.words || {};
    var node = make('section', 'gs-shop');
    var list = node.appendChild(make('ul', 'gp-list'));
    var cards = [];

    function digits(n) {
      try { return new Intl.NumberFormat(o.intl || o.locale, { useGrouping: false }).format(n); } catch (_) { return String(n); }
    }

    // ─── One product ───
    function card(first) {
      var product = first;
      var open = null;      // the product as the store has it, while the visitor chooses (CartProduct)
      var token = '', key = '', busy = ''; // busy: '', 'open', 'quote', 'add'
      var quote = null, choice = {}, count = 1;
      var over = false;     // not from the chat: its own page
      var note = null;      // what is said of it: [a key of the words, its values, the field it is about]
      var cartUrl = null;
      var since = 0;        // when a price took the place of a confirmed one
      var turn = 0, timer = null, due = false; // only the newest question's answer counts
      var picture = false;
      var controls = [];
      var id = 'gs-shop-' + (++uid);

      var item = make('li', 'gp-card');
      var frame = item.appendChild(make('div', 'gp-pic'));
      var body = item.appendChild(make('div', 'gp-body'));
      var name = body.appendChild(own('p', 'gp-name'));
      var price = body.appendChild(own('p', 'gp-price'));
      var was = body.appendChild(own('p', 'gp-was'));
      var stock = body.appendChild(own('p', 'gp-note'));
      var chooser = item.appendChild(make('div', 'gp-choose'));
      var fields = chooser.appendChild(make('div', 'gp-fields'));
      var amount = chooser.appendChild(make('div', 'gp-f'));
      var amountLabel = amount.appendChild(make('label', 'gp-l'));
      var stepper = amount.appendChild(make('div', 'gp-step'));
      var less = stepper.appendChild(make('button', 'gp-b', '\u2212'));
      var field = stepper.appendChild(make('input', 'gp-c'));
      var more = stepper.appendChild(make('button', 'gp-b', '+'));
      var total = chooser.appendChild(own('p', 'gp-price'));
      var said = item.appendChild(make('p', 'gp-say'));
      var row = item.appendChild(make('div', 'gp-row'));
      var confirm = row.appendChild(make('button', 'gp-b gp-main'));
      var cancel = row.appendChild(make('button', 'gp-b'));
      var add = row.appendChild(make('button', 'gp-b gp-main'));
      var cart = row.appendChild(make('a', 'gp-b'));
      var view = row.appendChild(make('a', 'gp-b'));

      item.setAttribute('data-shop-product', product.id);
      chooser.setAttribute('role', 'group');
      chooser.tabIndex = -1;
      // (In the tree while empty: a screen reader hears the price when it comes.)
      total.setAttribute('aria-live', 'polite');
      said.id = id + '-say';
      said.setAttribute('role', 'status');
      said.tabIndex = -1;
      amountLabel.htmlFor = field.id = id + '-n';
      field.type = 'text';
      field.inputMode = 'numeric';
      field.autocomplete = 'off';
      field.setAttribute('role', 'spinbutton');
      confirm.setAttribute('data-shop-do', 'confirm');
      cancel.setAttribute('data-shop-do', 'cancel');
      add.setAttribute('data-shop-do', 'add');
      cart.setAttribute('data-shop-do', 'cart');
      view.setAttribute('data-shop-do', 'view');

      // ─── The choice ───
      function lowest() { return Math.max(1, (open && open.minimum) || 1); }
      function stride() { return (open && open.step) || 1; }
      /** The largest number that can be had: of threes, nine where ten are left. */
      function highest() {
        var low = lowest(), max = (open && open.maximum) || 9999;
        return max < low ? max : max - (max - low) % stride();
      }
      /** The first thing that must be chosen and is not. */
      function lacks() {
        return open.options.filter(function (option) { return option.required && !choice[option.id]; })[0] || null;
      }
      /** No combination of the store has `value` beside what else is chosen: a word of help, the store decides. */
      function gone(option, value) {
        if (!value.available) return true;
        return !!open.combinations && !open.combinations.some(function (c) {
          return c.available && open.options.every(function (other) {
            var wants = other.id === option.id ? value.id : choice[other.id];
            return !wants || c.values[other.id] == null || c.values[other.id] === wants;
          });
        });
      }
      function valueText(option, value) {
        var text = '\u2068' + value.name + '\u2069' + (value.price_delta ? ' (\u2068' + value.price_delta + '\u2069)' : '');
        return gone(option, value) ? say(words.notAvailable, { name: text }) : text;
      }
      function chosen(option, value, wait) {
        if (value && value.length) choice[option.id] = value; else delete choice[option.id];
        ask(wait || 300);
      }
      /** The store's options as fields; what was chosen of them stays. */
      function build() {
        var had = choice;
        choice = {};
        controls = [];
        fields.textContent = '';
        open.options.forEach(function (option, n) {
          var several = option.type === 'choices';
          var at = id + '-' + n;
          var box = fields.appendChild(make(several ? 'fieldset' : 'div', 'gp-f'));
          var label = box.appendChild(own(several ? 'legend' : 'label', 'gp-l'));
          var known = option.values.map(function (v) { return v.id; });
          tell(label, option.name);
          var control = { option: option, texts: [], el: null };
          if (several) {
            var kept = [].concat(had[option.id] || []).filter(function (v) { return known.indexOf(v) >= 0; });
            if (kept.length) choice[option.id] = kept;
            option.values.forEach(function (value) {
              var line = box.appendChild(make('label', 'gp-p'));
              var tick = line.appendChild(make('input'));
              tick.type = 'checkbox';
              tick.value = value.id;
              tick.checked = kept.indexOf(value.id) >= 0;
              tick.disabled = !value.available;
              tick.addEventListener('change', function () {
                chosen(option, known.filter(function (v, i) { return box.querySelectorAll('input')[i].checked; }));
              });
              control.texts.push([line.appendChild(make('span')), value]);
              control.el = control.el || tick;
            });
          } else if (option.type === 'text') {
            var text = control.el = box.appendChild(make('input', 'gp-c'));
            text.type = 'text';
            text.dir = 'auto';
            if (option.max_length) text.maxLength = option.max_length;
            text.value = typeof had[option.id] === 'string' ? had[option.id] : '';
            if (text.value.trim()) choice[option.id] = text.value;
            text.addEventListener('input', function () { chosen(option, text.value.trim() ? text.value : '', 800); });
            // (Words are priced once they are written, or left.)
            text.addEventListener('change', function () { if (due) ask(0); });
          } else {
            var select = control.el = box.appendChild(make('select', 'gp-c'));
            control.blank = select.appendChild(make('option'));
            control.blank.value = '';
            option.values.forEach(function (value) {
              var line = select.appendChild(make('option'));
              line.value = value.id;
              line.disabled = !value.available;
              control.texts.push([line, value]);
            });
            if (known.indexOf(had[option.id]) >= 0) { choice[option.id] = had[option.id]; select.value = had[option.id]; }
            select.addEventListener('change', function () { chosen(option, select.value); });
          }
          if (control.el && !several) { control.el.id = at; label.htmlFor = at; }
          control.box = several ? box : control.el;
          if (option.required && control.el && !several) control.el.setAttribute('aria-required', 'true');
          controls.push(control);
        });
      }
      function setCount(n) {
        count = n;
        field.value = n === n ? digits(n) : field.value;
        ask(300);
      }
      function wrongCount() {
        if (count > highest()) return ['maximum', { n: digits(highest()) }, field];
        if (!(count >= lowest())) return ['minimum', { n: digits(lowest()) }, field];
        return (count - lowest()) % stride() ? ['step', { n: digits(stride()) }, field] : null;
      }
      function step(by) {
        // From a number between two steps, to the next one that way.
        var at = (count - lowest()) / stride();
        var n = count === count ? Math.min(highest(), Math.max(lowest(), lowest() + (by > 0 ? Math.floor(at) + 1 : Math.ceil(at) - 1) * stride())) : lowest();
        if (n !== count && busy !== 'add') setCount(n);
      }

      // ─── The store ───
      /** Asks for the price of what is chosen now; the last question wins. `before`: the total they had confirmed (null: another one). */
      function ask(wait, before) {
        var mine = ++turn;
        clearTimeout(timer);
        quote = null;
        key = '';
        busy = '';
        due = false;
        note = wrongCount();
        if (!note && !lacks()) {
          busy = 'quote';
          note = ['checking'];
          due = true;
          timer = setTimeout(function () {
            due = false;
            o.ask({ op: 'quote', token: token, product_id: open.id, options: choice, quantity: count }, product.id).then(function (a) {
              if (mine !== turn) return;
              if (a.code === 'wait') {
                note = ['wait'];
                paint();
                timer = setTimeout(function () { ask(0, before); }, a.after * 1000);
                return;
              }
              busy = '';
              if (!a.ok) { refused(a); return; }
              quote = a;
              note = before === undefined ? null : a.total.formatted === before ? ['failed'] : ['changed'];
              if (note) since = Date.now();
              paint();
            });
          }, wait);
        }
        paint();
      }
      function start() {
        if (busy) return;
        var mine = ++turn;
        busy = 'open';
        note = ['checking'];
        cartUrl = null;
        paint();
        o.ask({ op: 'open', product_id: product.id }, product.id).then(function (a) {
          if (mine !== turn) return;
          busy = '';
          if (!a.ok) { refused(a); return; }
          var at = focused(item);
          open = a.product;
          token = a.token;
          choice = {};
          build();
          count = lowest();
          field.value = digits(count);
          note = null;
          ask(0);
          // Its button is gone: on to what there is to choose, unless they went on themselves.
          if (!at || at === add) chooser.focus();
        });
      }
      function settle() {
        if (busy || !open) return;
        var lack = lacks(), wrong = wrongCount();
        if (lack || wrong) {
          var control = lack && controls.filter(function (c) { return c.option.id === lack.id; })[0];
          note = wrong || ['pick', { name: lack.name }, control && control.box];
          paint();
          (wrong ? field : (control && control.el) || chooser).focus();
          return;
        }
        // The last price did not come: asked for again, and confirmed after that.
        if (!quote) { ask(0); return; }
        // The second half of a double click does not confirm a price nobody has read.
        if (Date.now() - since < 600) return;
        var mine = ++turn;
        busy = 'add';
        key = key || o.uuid();
        note = ['checking'];
        paint();
        o.ask({ op: 'add', token: token, quote: quote.quote, key: key }, product.id).then(function (a) {
          if (mine !== turn) return;
          busy = '';
          if (a.ok) added(a); else refused(a, true);
        });
      }
      function added(a) {
        cartUrl = address(a.cart_url, true);
        close(['added']);
      }
      /** Back to the card alone; the focus goes along when it was in what closes. */
      function close(why) {
        var at = focused(item);
        var inside = at && (chooser.contains(at) || at === confirm || at === cancel || at === add);
        turn++;
        clearTimeout(timer);
        open = quote = null;
        token = key = busy = '';
        note = why || null;
        paint();
        if (inside && (at.hidden || chooser.contains(at))) (cart.hidden ? add.hidden ? said : add : cart).focus();
      }
      function refused(a, adding) {
        var code = a.code;
        if (code === 'unsure') { cartUrl = address(a.cart_url, true); close(['unsure']); return; }
        if (code === 'already_in_cart') { cartUrl = address(a.cart_url, true); close(['inCart']); return; }
        if (code === 'session_changed') { close(['session']); return; }
        if (code === 'product_not_found' || ELSEWHERE.indexOf(code) >= 0) { over = true; close([code === 'product_not_found' ? 'gone' : 'onPage']); return; }
        if (!open) { close([code === 'out_of_stock' ? 'outOfStock' : code === 'wait' ? 'wait' : 'failed']); return; }
        if (a.product) { open = a.product; build(); }
        if (code === 'price_changed') {
          if (!a.quote) { ask(0, null); return; }
          quote = a.quote;
          since = Date.now();
          key = '';
          note = ['changed'];
        } else if (code === 'expired' && adding) {
          // The price they saw is too old to be confirmed: the one of now.
          ask(0, quote.total.formatted);
          return;
        } else if (code === 'options_required' && lacks()) {
          quote = null;
          settle();
          return;
        } else if (code === 'quantity_invalid') {
          if (a.minimum) open.minimum = a.minimum;
          if (a.maximum) open.maximum = a.maximum;
          if (a.step) open.step = a.step;
          quote = null;
          note = wrongCount() || ['unavailable', null, field];
        } else if (/^(options_required|options_invalid|combination_unavailable|out_of_stock)$/.test(code)) {
          quote = null;
          note = [code === 'out_of_stock' && !open.options.length ? 'outOfStock' : 'unavailable'];
        } else {
          // What the store did not take frees its key; what never came to it goes again with the same one.
          if (!a.again) key = '';
          note = [code === 'wait' ? 'wait' : 'failed'];
        }
        paint();
      }

      // ─── What is on screen ───
      function paint() {
        var now = quote ? quote.unit_price : open && open.price;
        var full = product.name;
        var ready = !!quote && !busy;
        var trying = !open && !over && o.cart && product.stock !== 'out_of_stock';
        if (picture !== product.image) {
          picture = product.image;
          frame.textContent = '';
          if (!picture) frame.appendChild(noPicture());
          else {
            var img = frame.appendChild(make('img'));
            img.alt = '';
            img.loading = 'lazy';
            img.referrerPolicy = 'no-referrer';
            img.onerror = function () { if (img.parentNode === frame) frame.replaceChild(noPicture(), img); };
            img.src = picture;
          }
        }
        tell(name, full);
        tell(price, now ? now.formatted : product.price ? (product.from ? priced(words.from, product.price.text) : product.price.text) : '');
        tell(was, !now && product.price && product.was ? priced(words.was, product.was.text) : '');
        var has = quote ? quote.stock : product.stock;
        tell(stock, [!now && !product.price && product.priceHidden ? words.login : '', words[STOCK[has]] || '', quote && quote.left != null ? say(words.left, { n: digits(quote.left) }) : '']
          .filter(Boolean).join(' · '));

        chooser.hidden = !open;
        chooser.setAttribute('aria-label', full);
        controls.forEach(function (c) {
          if (!open) return;
          if (c.blank) put(c.blank, c.option.required ? say(words.pick, { name: '\u2068' + c.option.name + '\u2069' }) : '\u2014');
          c.texts.forEach(function (t) { put(t[0], valueText(c.option, t[1])); });
        });
        put(amountLabel, words.quantity);
        less.setAttribute('aria-label', words.less);
        more.setAttribute('aria-label', words.more);
        flag(less, 'aria-disabled', count <= lowest());
        flag(more, 'aria-disabled', count >= highest());
        field.setAttribute('aria-valuemin', String(lowest()));
        if (open && open.maximum) field.setAttribute('aria-valuemax', String(open.maximum)); else field.removeAttribute('aria-valuemax');
        if (count === count) field.setAttribute('aria-valuenow', String(count)); else field.removeAttribute('aria-valuenow');
        // While it is being added, what was chosen stands still.
        flag(chooser, 'inert', busy === 'add');
        put(total.firstChild, quote ? priced(words.total, quote.total.formatted) : '');

        put(said, note ? say(words[note[0]], note[1]) : '');
        var about = note && note[2];
        [field].concat(controls.map(function (c) { return c.box; })).forEach(function (el) {
          if (!el) return;
          flag(el, 'aria-invalid', el === about);
          if (el === about) el.setAttribute('aria-describedby', said.id); else el.removeAttribute('aria-describedby');
        });
        said.classList.toggle('gp-bad', !!note && ['checking', 'added'].indexOf(note[0]) < 0);

        flag(item, 'aria-busy', !!busy);
        confirm.hidden = cancel.hidden = !open;
        // (A price that did not come is asked for again; it is confirmed after that.)
        put(confirm, quote || busy || lacksAny() ? words.confirm : words.add);
        flag(confirm, 'aria-disabled', !ready && (busy || lacksAny()));
        put(cancel, words.cancel);
        flag(cancel, 'aria-disabled', busy === 'add');
        add.hidden = !trying;
        put(add, product.from ? words.choose : words.add);
        add.setAttribute('aria-label', add.textContent + ': ' + full);
        flag(add, 'aria-disabled', !!busy);
        aim(cart, cartUrl);
        put(cart, words.cart);
        aim(view, address(product.url));
        put(view, words.view);
        view.setAttribute('aria-label', words.view + ': ' + full);
      }
      function lacksAny() { return !!open && (!!lacks() || !!wrongCount()); }

      add.addEventListener('click', start);
      confirm.addEventListener('click', settle);
      cancel.addEventListener('click', function () { if (busy !== 'add') close(); });
      less.addEventListener('click', function () { step(-1); });
      more.addEventListener('click', function () { step(1); });
      field.addEventListener('input', function () { count = number(field.value); ask(300); });
      field.addEventListener('keydown', function (e) {
        var by = { ArrowUp: 1, ArrowDown: -1 }[e.key];
        if (by) { e.preventDefault(); step(by); }
      });
      paint();

      return {
        id: product.id,
        node: item,
        /** The visitor is in the middle of it. */
        live: function () { return !!open || !!busy; },
        set: function (next) { if (next) product = next; paint(); },
        /** An `add` that a page load cut off: what became of it. */
        settled: function (a) {
          if (open) return;
          if (!a) { busy = 'add'; note = ['checking']; paint(); return; }
          busy = '';
          if (a.ok) added(a); else refused(a);
        },
        destroy: function () { turn++; clearTimeout(timer); item.remove(); },
      };
    }
    function drawProducts() {
      var all = o.products || [];
      var next = all.map(function (product) {
        var there = cards.filter(function (c) { return c.id === product.id; })[0];
        if (there) there.set(product);
        return there || card(product);
      });
      cards.forEach(function (c, n) {
        if (next.indexOf(c) >= 0) return;
        // Gone while it is being chosen: the store says so itself, to the next question.
        if (c.live()) next.splice(n, 0, c); else c.destroy();
      });
      cards = next;
      // (A node that is where it belongs is not moved: moving takes the focus away.)
      cards.forEach(function (c, n) { if (list.children[n] !== c.node) list.insertBefore(c.node, list.children[n] || null); });
      list.hidden = !cards.length;
    }

    // ─── The coupon ───
    var offer = node.appendChild(make('div', 'gp-coupon'));
    var couponName = offer.appendChild(own('p', 'gp-name'));
    var couponLabel = offer.appendChild(make('p', 'gp-note'));
    var code = offer.appendChild(make('code', 'gp-code'));
    var codeField = offer.appendChild(make('input', 'gp-c gp-code'));
    var terms = offer.appendChild(own('p', 'gp-terms'));
    var ends = offer.appendChild(make('p', 'gp-note'));
    var copy = offer.appendChild(make('button', 'gp-b gp-main'));
    var copySaid = offer.appendChild(make('p', 'gp-say'));
    var copyNote = '', copying = false;
    code.dir = codeField.dir = 'ltr';
    codeField.type = 'text';
    codeField.readOnly = true;
    copy.setAttribute('data-shop-do', 'copy');
    copySaid.setAttribute('role', 'status');
    copySaid.tabIndex = -1;

    function until(iso) {
      var at = new Date(iso);
      try { return at.toLocaleString(o.intl || o.locale, { dateStyle: 'medium', timeStyle: 'short' }); } catch (_) { return at.toLocaleDateString(); }
    }
    function drawCoupon() {
      var c = o.coupon, on = !!c && c.state === 'on', by = on && copyNote === 'select';
      offer.hidden = !c;
      [couponName, couponLabel, code, codeField, terms, ends, copy].forEach(function (el) { el.hidden = !on; });
      flag(offer, 'aria-busy', copying);
      if (on) {
        tell(couponName, c.title);
        put(couponLabel, words.coupon);
        put(code, c.code);
        code.hidden = by;
        codeField.hidden = !by;
        if (codeField.value !== c.code) codeField.value = c.code;
        codeField.setAttribute('aria-label', words.coupon);
        tell(terms, c.terms);
        ends.hidden = !c.ends_at;
        put(ends, c.ends_at ? say(words.ends, { date: until(c.ends_at) }) : '');
        put(copy, words.copy);
        flag(copy, 'aria-disabled', copying);
      } else {
        code.textContent = codeField.value = '';
      }
      put(copySaid, !c ? '' : c.state === 'elsewhere' ? say(words.elsewhere, { store: '\u2068' + c.store + '\u2069' }) : !on ? words.ended : copyNote === 'copied' ? c.success || words.copied : words[copyNote] || '');
      copySaid.dir = 'auto';
    }
    /** Copies the code as it is now, never the one that was read when the card came. */
    function copyCode() {
      if (copying) return;
      copying = true;
      copyNote = '';
      drawCoupon();
      var clip = navigator.clipboard;
      var read = o.couponNow();
      function now() { return read.then(function (a) { if (!a || a.state !== 'on') throw new Error('no_code'); return a.code; }); }
      function plain() { return now().then(function (text) { return clip.writeText(text); }); }
      var wrote;
      try {
        if (!window.ClipboardItem || !clip.write) throw new Error('no_item');
        // The browser takes the click for it, however long the code is on its way.
        var blob = now().then(function (text) { return new Blob([text], { type: 'text/plain' }); });
        blob.catch(function () {});
        wrote = clip.write([new window.ClipboardItem({ 'text/plain': blob })]).catch(plain);
      } catch (_) { wrote = plain(); }
      wrote.then(function () { return true; }, function () { return false; }).then(function (ok) {
        return read.then(function (a) {
          var at = focused(node);
          copying = false;
          if (a) o.coupon = a;
          copyNote = !a ? 'failed' : a.state !== 'on' ? '' : ok ? 'copied' : 'select';
          drawCoupon();
          if (at && at !== copy) return;
          if (copyNote === 'select') { codeField.focus(); codeField.select(); }
          else if (at && copy.hidden) copySaid.focus();
        });
      });
    }
    copy.addEventListener('click', copyCode);

    function dress() {
      node.dir = o.dir || 'ltr';
      node.lang = o.locale || '';
      list.setAttribute('aria-label', words.region || '');
    }
    // A double click on a button marks no words: its second half may meet what moved under the pointer.
    var pressed = 0;
    node.addEventListener('mousedown', function (e) {
      if (e.detail > 1 && Date.now() - pressed < 600) e.preventDefault();
      if (e.target.closest('button')) pressed = Date.now();
    });
    dress();
    drawProducts();
    drawCoupon();
    return {
      node: node,
      set: function (next) {
        for (var k in next) if (Object.prototype.hasOwnProperty.call(next, k) && k !== 'settled') o[k] = next[k];
        words = o.words || {};
        dress();
        drawProducts();
        if ('coupon' in next && copyNote !== 'select') copyNote = '';
        drawCoupon();
        if (next.settled) cards.forEach(function (c) { if (c.id === next.settled.product) c.settled(next.settled.answer); });
      },
      destroy: function () {
        cards.forEach(function (c) { c.destroy(); });
        node.remove();
      },
    };
  }

  window.__gs_mod_shop = { v: 1, create: create };
})();
