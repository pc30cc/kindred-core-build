/**
 * Widget Module: the home screen's cards (shared/widgetHomeCards.ts), in
 * every template.
 *
 * Loaded by Core (ModuleLoader name `home`) only while /config carries
 * `homeCards`, when the home screen is first drawn in an open panel. Pure
 * markup, held to the renderer rules (docs/operations/WIDGET_TEMPLATE_RULES.md):
 * no network, no storage, no host. Its look is runtime-home.css.
 *
 * Public API (window.__gs_mod_home, v 1):
 *   html(vm) -> string, '' without a card
 *     vm.cards   the public cards, an article with the title Core resolved
 *                (`title`, `excerpt`); one Core cannot resolve is not given
 *     vm.t       { video, newTab }: "Play the video", "opens in a new tab"
 *
 * Hooks, bound by Core: `data-home-article="<slug>"` opens the article,
 * `data-home-action="chat"` starts the conversation
 * (the guided flow of `data-home-flow` first), `data-home-play` takes
 * the cover off the video beside it and starts it. Links are links. A video is
 * the browser's own player with nothing fetched until it is started; pictures,
 * covers included, are asked for as they near the screen, with no referrer.
 */
(function () {
  'use strict';

  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function icon(d) {
    return '<svg class="wy-hc-i" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>';
  }
  var BOOK = icon('<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M4 20.5A2.5 2.5 0 0 0 6.5 21H20v-3"/>');
  var CHAT = icon('<path d="M20 4H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h3v4l5-4h8a1 1 0 0 0 1-1V5a1 1 0 0 0-1-1z"/>');
  var PLAY = '<svg class="wy-hc-play" viewBox="0 0 48 48" aria-hidden="true"><circle cx="24" cy="24" r="23"/><path d="M19 15l15 9-15 9z"/></svg>';

  function words(title, text) {
    return '<span class="wy-hc-w"><span class="wy-hc-t" dir="auto">' + esc(title) + '</span>'
      + (text ? '<span class="wy-hc-s" dir="auto">' + esc(text) + '</span>' : '') + '</span>';
  }
  function image(src, alt) {
    // The address of the page the visitor is on is nobody else's business.
    return '<img src="' + esc(src) + '" alt="' + esc(alt) + '" loading="lazy" decoding="async" referrerpolicy="no-referrer">';
  }
  function link(href, cls, inner, t) {
    return '<a class="wy-hc ' + cls + '" href="' + esc(href) + '" target="_blank" rel="noopener noreferrer">' + inner
      + '<span class="wy-hc-sr">' + esc(t.newTab) + '</span></a>';
  }

  function card(c, t) {
    if (c.type === 'article') {
      return '<button type="button" class="wy-hc wy-hc-row" data-home-article="' + esc(c.slug) + '">' + BOOK + words(c.title, c.excerpt) + '</button>';
    }
    if (c.type === 'contact') {
      return '<button type="button" class="wy-hc wy-hc-row" data-home-action="chat"' + (c.flowId ? ' data-home-flow="' + esc(c.flowId) + '"' : '') + '>' + CHAT + words(c.title, c.text) + '</button>';
    }
    if (c.type === 'image') {
      var picture = image(c.src, c.alt) + (c.title ? words(c.title) : '');
      return c.href ? link(c.href, 'wy-hc-media', picture, t) : '<div class="wy-hc wy-hc-media">' + picture + '</div>';
    }
    if (c.type === 'video' && c.kind === 'file') {
      // Its cover is a picture over it, not the player's `poster`, which would
      // be asked for at once and with the page's address.
      return '<div class="wy-hc wy-hc-media">'
        + (c.poster ? '<button type="button" class="wy-hc-v" data-home-play aria-label="' + esc(t.video + ': ' + c.title) + '">' + image(c.poster, '') + PLAY + '</button>' : '')
        + '<video controls preload="none" playsinline aria-label="' + esc(c.title) + '" src="' + esc(c.src) + '"></video>' + words(c.title) + '</div>';
    }
    if (c.type === 'video') {
      return link(c.src, 'wy-hc-media', '<span class="wy-hc-v">' + (c.poster ? image(c.poster, '') : '') + PLAY + '</span>'
        + '<span class="wy-hc-sr">' + esc(t.video) + '</span>' + words(c.title), t);
    }
    return '';
  }

  window.__gs_mod_home = {
    v: 1,
    html: function (vm) {
      var t = (vm && vm.t) || {};
      return ((vm && vm.cards) || []).map(function (c) { return card(c || {}, t); }).join('');
    },
  };
})();
