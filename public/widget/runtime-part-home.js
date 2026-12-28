/**
 * Core's part for the home screen's cards (docs/visitor-widget/P1.md).
 *
 * Loaded only where /config has home cards (`config.modules['part-home']`),
 * with the files of the first open. Core's seam for it (`corePart` in
 * runtime.js) answers for it until it is in, and for good where it is not. The
 * parameters of create() are Core's own variables, in the order Core gives
 * them (src/test/widget/runtimeParts.test.ts).
 */
(function () {
  'use strict';

  window['__gs_mod_part-home'] = {
    v: '1f01',
    create: function (
      ModuleLoader, ownText, ctx, config, shadowRoot, t, kbEnabled, body, core, lang, shellStore, kbStore, renderHome,
      bindHomeDoors, placeHomeEnd
    ) {
    // ─── The home cards (`config.homeCards`, shared/widgetHomeCards.ts) ───
    // Drawn by runtime-home.js with runtime-home.css, both asked for when
    // home is first shown in an open panel, and put in as the last child of
    // home's scroller, so nothing above them moves. Home's repaints keep the
    // node: a picture does not load twice and a video keeps its place.
    function homeCardsOf(cfg) { return Array.isArray(cfg.homeCards) && cfg.homeCards.length ? cfg.homeCards : null; }
    var homeCards = homeCardsOf(config);
    var cardsAsked = false;
    var cardsMod = null;     // the module, once it and its stylesheet settled
    var cardsBox = null;     // the node, while it is drawn
    var cardsHtml = '';
    var cardsHeld = false;   // a repaint of home waits for the video to stop
    /** The card's video that is playing, or null. */
    function cardVideo() {
      var all = cardsBox && cardsBox.isConnected ? cardsBox.querySelectorAll('video') : [];
      for (var i = 0; i < all.length; i++) if (!all[i].paused && !all[i].ended) return all[i];
      return null;
    }
    function stopCardVideo() {
      var v = cardVideo();
      if (v) { try { v.pause(); } catch (_) {} }
      return v;
    }
    function loadHomeCards() {
      cardsAsked = true;
      var mod = null;
      var pending = 2;
      function show() {
        if (!mod || cardsMod) return;
        cardsMod = mod;
        placeHomeEnd();
      }
      function done() { if (!--pending) show(); }
      // By its content hash, else by its canonical name (moduleSources).
      var canonical = ctx.assetBase + '/widget/runtime-home.css?v=' + encodeURIComponent(config.loaderVersion || config._loaderVersion || 'dev');
      (function link(href, retry) {
        var el = document.createElement('link');
        el.rel = 'stylesheet';
        el.setAttribute('data-gs-home', '');
        el.onload = done;
        el.onerror = function () {
          if (el.parentNode) el.parentNode.removeChild(el);
          if (retry) link(retry); else done();
        };
        el.href = href;
        shadowRoot.appendChild(el);
      })(config.homeStyleUrl || canonical, config.homeStyleUrl && canonical);
      ModuleLoader.loadFor(ctx, 'home', 'runtime-home.js', function (m) {
        mod = m && typeof m.html === 'function' ? m : null;
        // A stylesheet that never answers does not keep the cards away for good.
        if (mod) setTimeout(show, 3000);
        done();
      });
    }
    /**
     * The cards of this paint: an article while it is published (its live
     * title, unless the owner wrote one), a way into the chat while the chat
     * is offered.
     */
    function shownHomeCards() {
      var live = {};
      (kbStore.get().featured || []).forEach(function (a) { if (a && a.slug) live[a.slug] = a; });
      var own = function (text) { return text ? ownText(String(text), ctx.locale) : ''; };
      return homeCards.filter(function (c) {
        return c && (c.type === 'article' ? kbEnabled && Object.prototype.hasOwnProperty.call(live, c.slug) : c.type !== 'contact' || core.homeChat);
      }).map(function (c) {
        var a = c.type === 'article' ? live[c.slug] : {};
        return Object.assign({}, c, { title: own(c.title || a.title), text: own(c.text), excerpt: own(a.excerpt) });
      });
    }
    function placeHomeCards() {
      if (!homeCards || !shellStore.get().isOpen || shellStore.get().activeTab !== 'home') return;
      if (!cardsAsked) loadHomeCards();
      var scroller = cardsMod && body && body.querySelector('.wy-home-scroll');
      // (Not into the skeleton, which has a scroller of the same name.)
      if (!scroller || scroller.closest('.wy-skeleton')) return;
      var html = cardsMod.html({ cards: shownHomeCards(), t: { video: t('homeCardPlay'), newTab: t('newTab') } }) || '';
      if (html !== cardsHtml || !cardsBox) {
        if (cardsBox && cardsBox.parentNode) cardsBox.parentNode.removeChild(cardsBox);
        cardsHtml = html;
        cardsBox = html ? homeCardsNode(html) : null;
      }
      // (Before what else stands there already.)
      var after = scroller.querySelector('[data-gs-ticket]') || lang.at(scroller);
      if (cardsBox && (cardsBox.parentNode !== scroller || cardsBox.nextSibling !== after)) scroller.insertBefore(cardsBox, after);
    }
    function homeCardsNode(html) {
      var box = document.createElement('div');
      box.setAttribute('data-home-cards', '');
      // The picture that cannot load goes, and with it a card with no words.
      // (Listening before the markup is in: neither event bubbles.)
      box.addEventListener('error', function (ev) {
        var el = ev.target;
        if (!el || !/^(IMG|VIDEO)$/.test(el.tagName)) return;
        el.style.display = 'none';
        var card = el.closest('.wy-hc');
        if (card && !card.querySelector('.wy-hc-t')) card.style.display = 'none';
      }, true);
      // Dragging a video's position pauses it for a moment: home waits a little.
      var stopped = function () {
        setTimeout(function () {
          if (!cardsHeld || cardVideo()) return;
          cardsHeld = false;
          if (shellStore.get().activeTab === 'home') renderHome();
        }, 400);
      };
      // A video under its cover (runtime-home.js): the press takes the cover
      // away and starts it; nothing of it is asked for before.
      box.addEventListener('click', function (ev) {
        var cover = ev.target.closest('[data-home-play]');
        var film = cover && cover.parentNode.querySelector('video');
        if (!film) return;
        cover.parentNode.removeChild(cover);
        try { film.focus({ preventScroll: true }); } catch (_) {}
        try { var p = film.play(); if (p && p.catch) p.catch(function () {}); } catch (_) {}
      });
      box.addEventListener('pause', stopped, true);
      box.addEventListener('ended', stopped, true);
      box.innerHTML = html;
      bindHomeDoors(box);
      return box;
    }

    return {
      place: placeHomeCards,
      /** Home is not painted anew under a card's video that plays: it is once that stops. */
      hold: function () {
        if (!cardVideo()) return false;
        cardsHeld = true;
        return true;
      },
      stop: stopCardVideo,
      /** Another view: the video stops, and home paints anew on the way back. */
      left: function () { stopCardVideo(); cardsHeld = false; },
      language: function () { homeCards = homeCardsOf(config); },
    };
    },
  };
})();
