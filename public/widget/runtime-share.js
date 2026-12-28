/**
 * Widget Module: a screen shown in a call, for both widgets
 * (docs/visitor-widget/P7.md §7.3).
 *
 * The chat and the call center's widget load this one file, only for a call
 * of a workspace whose calls may share a screen: the chat as its module
 * `share` (`config.modules.share`), the call widget from its bootstrap
 * (`assets.share_script_url`). It shows the visitor's own screen after their
 * own click and the browser's own picker, draws the one the operator shows,
 * and keeps the line that says a screen is being shown. It reaches no network
 * and no storage: the host asks the server. The camera is never its business,
 * and a question of the operator's starts nothing.
 *
 * Public API (window.__gs_mod_share, v 1):
 *   ability() -> { view: true, start: boolean }: `screen_share` of the request
 *              for a call's token (ShareAbility, shared/callScreenShare.ts)
 *   create(options) -> { node, bar, start, stop, state, set, destroy }
 *     options  sdk      window.LivekitClient
 *              room     the call's own Room, connected
 *              view     `screen_share` of the answer that brought the token
 *                       (ScreenShareView, shared/callScreenShare.ts)
 *              words    config.calls.words; null in the call widget, where
 *                       every GET answers them (body.words)
 *              locale, dir   as the widget speaks now
 *              ask(method, path, body, last) -> promise of { status, body },
 *                       never rejected (status 0: no answer), of the call's
 *                       own share route: 'GET' '' | 'POST' '' { sid } |
 *                       'POST' '/stop' { sid, reason }. `last`: the page is
 *                       going, the request must outlive it (keepalive)
 *              changed()   state() says something else now
 *     node     what stands in the call's own screen, before its controls:
 *              <div data-gs-share>, kept for good
 *     bar      what must be seen wherever the visitor is, outside the panel so
 *              that it stays when that is small or closed: the line that says
 *              their own screen is shown, with Stop, and the operator's
 *              question: <div data-gs-share-bar data-call-surface>
 *     start()  inside the visitor's own click, nothing awaited before it
 *     stop()   the visitor's own stop
 *     state()  { mine: 'off' | 'starting' | 'live',
 *                shown: null | 'theirs' | 'preview',
 *                can: a browser that can show a screen, with its words here,
 *                why: the sentence that says why not now, else '' }
 *     set({ words?, locale?, dir?, mini? })   `mini`: the call is a small card.
 *              Also, with {}, after the host put `node` back in the page: a
 *              picture taken out of it has stopped
 *     destroy()   the call is over: nothing is captured, listened to or due
 *   forCallWidget(ctrl, host) -> { ready, sync, destroy }: the same for the
 *              call widget, whose core has no room for a host of its own
 *              (public/call-widget/presentation-default.js loads this file)
 *     ctrl     its controller; host { root: its .ccw-root, style: the address
 *              of this module's stylesheet }
 *     ready    promise: whether the stylesheet is in (never rejected)
 *     sync()   after every render: one instance per room of a call that may
 *              share, `node` before the shown screen's dock, `bar` in the root
 *   LIMITS     what a test holds equal to SCREEN_SHARE_LIMITS
 */
(function () {
  'use strict';

  var LIMITS = { publishWithinMs: 30000, permissionWaitMs: 8000, checkEveryMs: 30000, askShownMs: 60000, maxFps: 15, maxBitrate: 1500000 };
  /** The source of a shown screen, and the topic of what is said about it (SHARE_TOPIC). */
  var SCREEN = 'screen_share';
  /** The same source in a token's permission (TrackSource, a number on the wire). */
  var SCREEN_SOURCE = 3;
  var FRAME = 'M3 5h18v11H3zM8 20h8';
  var ICONS = {
    start: FRAME + 'M12 13V8.4M9.8 10.4 12 8.2l2.2 2.2',
    stop: FRAME + 'M9.9 8.4l4.2 4.2M14.1 8.4l-4.2 4.2',
    full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  };

  function noop() {}
  /** An element with its hook, `data-share-<name>`. */
  function make(tag, name, into) {
    var node = document.createElement(tag);
    if (name) node.setAttribute('data-share-' + name, '');
    if (into) into.appendChild(node);
    return node;
  }
  function button(into, name, icon, run) {
    var ns = 'http://www.w3.org/2000/svg', node = make('button', name, into);
    node.type = 'button';
    if (icon) {
      var svg = node.appendChild(document.createElementNS(ns, 'svg'));
      svg.setAttribute('viewBox', '0 0 24 24');
      svg.setAttribute('aria-hidden', 'true');
      svg.appendChild(document.createElementNS(ns, 'path')).setAttribute('d', ICONS[icon]);
    }
    make('span', '', node);
    node.addEventListener('click', run);
    return node;
  }
  function write(node, text) {
    var at = node.lastElementChild || node;
    if (at.textContent !== text) at.textContent = text;
  }
  /** What a node says; one that says nothing is not there. */
  function put(node, text) {
    write(node, text);
    node.hidden = !text;
  }
  function flag(node, name, on) { if (on) node.setAttribute(name, on === true ? '' : on); else node.removeAttribute(name); }
  /** A picture with its caption. A screen: whole, as it is, never mirrored. */
  function picture(into, name, hook) {
    var fig = make('figure', name, into), video = make('video', hook, fig);
    ['muted', 'autoplay', 'playsinline'].forEach(function (a) { video.setAttribute(a, ''); });
    video.muted = true;
    return { fig: fig, video: video, say: make('figcaption', '', fig) };
  }
  function box(cls) {
    var node = document.createElement('div');
    node.className = cls;
    node.setAttribute('data-' + cls, '');
    return node;
  }
  function close(track) { try { track.stop(); } catch (_) { /* over already */ } }

  function ability() {
    var devices = window.navigator.mediaDevices;
    return { view: true, start: !!(devices && typeof devices.getDisplayMedia === 'function') };
  }

  function create(o) {
    var room = o.room, lp = room.localParticipant;
    var able = ability().start;
    var words = o.words, locale = o.locale, lang = o.locale, dir = o.dir, mini = false;
    var fetched = !words;       // the words come with a GET's answer
    var due = fetched;          // and are still to come
    var blocked = o.view.blocked; // the server's last word on why not
    var mine = 'off';           // 'off', 'starting', 'live'
    var turn = 0;               // raised by every start and every end: what belongs to an earlier one changes nothing
    var track = null;           // the captured screen
    var claim = null;           // { sid, on: the server may know of it, ok: granted, out: given to the room }
    var owed = null;            // a stop the server did not hear: [claim, reason]
    var theirs = null, own = null; // the pictures on show: the other side's, the visitor's own
    var note = '';              // the word said last
    var lost = false;           // ended from there: the next answer says why
    var asked = false;          // the operator's question stands
    var here = false;           // and was answered in the bar
    var cut = false;            // the connection is down
    var gone = false;           // no sharing any more in this call
    var over = false;
    var asks = 0, heard = 0;    // the requests, and the newest one with an answer
    var line = Promise.resolve(); // the POSTs, one after the other: a stop never overtakes the claim it ends
    var timers = {};
    var told = null;

    // ─── What stands in the page ───
    var node = box('gs-share'), bar = box('gs-share-bar');
    var seen = picture(node, 'shown', 'video'), sample = picture(node, 'preview', '');
    var full = button(seen.fig, 'full', 'full', fill);
    var say = make('p', 'say', node), whyNot = make('p', 'why', node), warn = make('p', 'warn', node);
    // (The second press of a double click is no Stop.)
    var go = button(node, '', 'start', function (e) { if (mine === 'off') start(); else if (!(e.detail > 1)) stop(); });
    var saysLive = make('p', 'line', bar), saysWarn = make('p', '', bar);
    var halt = button(bar, 'stop', 'stop', stop);
    var accept = button(bar, 'accept', 'start', function () { here = true; start(); });
    var decline = button(bar, 'decline', '', function () {
      asked = false;
      try { lp.publishData(new TextEncoder().encode('{"v":1,"t":"no"}'), { reliable: true, topic: SCREEN }).catch(noop); } catch (_) { /* the question ends there by itself */ }
      paint();
    });
    say.setAttribute('role', 'status');
    saysLive.setAttribute('role', 'alert');
    warn.id = 'gs-share-warn';
    whyNot.id = 'gs-share-why';
    go.setAttribute('aria-describedby', 'gs-share-warn gs-share-why');
    bar.setAttribute('data-call-surface', '');

    /** One timer a name; without `run` it is only taken back. */
    function later(name, ms, run) {
      clearTimeout(timers[name]);
      timers[name] = run ? setTimeout(run, ms) : 0;
    }
    function text(key) { return key && words ? words[key] || words.failed : ''; }
    /** What has just happened, until the next thing does. What the visitor did themselves goes by itself. */
    function tell(key, brief) {
      note = key && words && !words[key] ? 'failed' : key;
      later('note', 10000, brief && function () { note = ''; paint(); });
    }
    function face() { [node, bar].forEach(function (el) { el.lang = lang; el.dir = dir; }); }

    // ─── Who may show ───
    function can() { return !!(able && words && !gone && !cut); }
    /** The room's right to publish a screen; a token without a list has them all. */
    function allowed() {
      var list = lp.permissions && lp.permissions.canPublishSources;
      return !list || !list.length || list.indexOf(SCREEN_SOURCE) >= 0;
    }
    /** Who else is there, as the room itself tells it. */
    function crowd() {
      var some = false, all = true;
      room.remoteParticipants.forEach(function (p) {
        some = true;
        if (!p.attributes || p.attributes.share_view !== '1') all = false;
      });
      return !some ? 'nobody_there' : all ? '' : 'viewer_cannot_show';
    }
    function inRoom() { return room.isRecording ? 'call_recording' : theirs ? 'screen_share_busy' : crowd(); }
    /** Why nobody could start now: the server's word, then what the room says (SCREEN_SHARE_BLOCKS, in its order). */
    function reason() { return blocked || inRoom(); }

    // ─── The server ───
    /** What an answer says, a refusal too; an older one than the newest heard says nothing any more. */
    function hear(n, r) {
      var body = r.body || {}, code = body.code, view = r.status === 200 && body.screen_share;
      if (n > heard && (view || code)) {
        heard = n;
        if (view) blocked = view.blocked; else if (words && words[code]) blocked = code;
      }
      // No session, no right, no such call: sharing is over for this call.
      if (r.status === 401 || r.status === 403 || r.status === 404) {
        gone = true;
        end('', mine === 'live' ? 'ended' : 'notStarted');
      }
      return view;
    }
    function read() {
      var live = mine === 'live' && turn, asLocale = locale, n = ++asks;
      later('read');
      if (over || gone) return;
      o.ask('GET', '').then(function (r) {
        if (over) return;
        var newest = n > heard, view = hear(n, r);
        if (view && fetched && asLocale === locale && r.body.words) {
          words = r.body.words;
          lang = r.body.language || locale;
          due = false;
          face();
        }
        if (view && newest) {
          // The server knows of no share here any more, and was asked while there was one.
          if (live && live === turn && !view.mine) end('', blocked || 'ended');
          else if (lost && blocked) tell(blocked);
          lost = false;
        }
        paint();
      });
    }
    /**
     * While a screen is shown, the words are missing, or the server says no for a reason the room does not tell the end of
     * (a recording that is being saved), it is asked again and again.
     */
    function nextRead() { if (!timers.read && !gone && (mine === 'live' || due || (blocked && !theirs))) later('read', LIMITS.checkEveryMs, read); }
    function soon() { later('read', 500, read); }
    /** `wanted`: whether it still is when its turn comes. */
    function post(path, body, wanted) {
      var n;
      return (line = line.then(function () {
        if (!wanted()) return null;
        n = ++asks;
        return o.ask('POST', path, body);
      }).then(function (r) {
        if (r && !over) hear(n, r);
        return r;
      }));
    }
    function bye(c, why, again) {
      post('/stop', { sid: c.sid, reason: why }, function () { return c.on; }).then(function (r) {
        if (!r || again || (r.status && r.status < 500)) return;
        owed = [c, why];
        // (The answer may have been given up only after the connection was back.)
        if (why === 'interrupted') repay();
      });
    }
    /** A stop the server did not hear, once more. */
    function repay() {
      var debt = owed;
      if (!debt || cut || over) return;
      owed = null;
      bye(debt[0], debt[1], true);
    }

    // ─── Showing one's own ───
    function start() {
      var ready = mine === 'off' && can(), why = ready && reason();
      if (why) { tell(why); read(); }
      if (ready && !why) capture(); else paint();
    }
    /** In the visitor's own click: the browser asks what to show, then the server is asked, then the room gets it. */
    function capture() {
      var now = ++turn;
      function fail() { end('failed', 'failed'); }
      mine = 'starting';
      lost = false;
      tell('starting');
      lp.createScreenTracks({
        audio: false, video: true, contentHint: 'detail', selfBrowserSurface: 'exclude', systemAudio: 'exclude', surfaceSwitching: 'include',
      }).then(function (tracks) {
        // Stopped, or cut off, while the browser was still asking.
        if (now !== turn) { tracks.forEach(close); return; }
        var c = claim = { sid: lp.sid, on: false, ok: false, out: false };
        track = tracks[0];
        track.mediaStreamTrack.addEventListener('ended', function () { if (now === turn) end('source_ended', 'ended'); });
        owed = null;
        later('wait', LIMITS.publishWithinMs, fail);
        post('', { sid: c.sid }, function () { return (c.on = now === turn); }).then(function (r) {
          // No answer, or a server's own trouble: it may have been granted, so the stop is said.
          if (r && r.status && r.status < 500) c.on = r.status === 200;
          if (now !== turn) return;
          if (r.status !== 200) {
            end('failed', r.body && r.body.code || 'failed');
            return;
          }
          c.ok = true;
          later('right', LIMITS.permissionWaitMs, fail);
          rights();
        });
      }, function (e) {
        // The browser does not say whether the visitor closed its question, refused it, or the site forbids it.
        if (now === turn) end('', e && e.name === 'NotAllowedError' ? 'notStarted' : 'failed');
      });
      paint();
    }
    /** The right comes with the room's own message, before or after the server's answer, and may be taken back. */
    function rights() {
      if (!claim || !claim.ok) return;
      if (!claim.out) { if (allowed()) publish(); } else if (!allowed()) taken();
    }
    function publish() {
      var now = turn;
      claim.out = true;
      later('right');
      lp.publishTrack(track, {
        source: SCREEN, simulcast: false, screenShareEncoding: { maxBitrate: LIMITS.maxBitrate, maxFramerate: LIMITS.maxFps },
      }).then(function () {
        if (now !== turn) return;
        later('wait');
        mine = 'live';
        tell('');
        paint();
        // The question's button left with the question: whoever pressed it stands at Stop now.
        if (here && document.activeElement === document.body) halt.focus();
        here = false;
      }, function () { if (now === turn) end('failed', 'failed'); });
    }
    /**
     * Over, or never begun: the capture first, then the room, then the server. The first two are done when this returns:
     * a client that connects again publishes whatever is still on its list.
     */
    function end(why, said, last) {
      var t = track, c = claim;
      if (mine === 'off') return;
      turn++;
      mine = 'off';
      track = claim = null;
      later('wait');
      later('right');
      later('read');
      if (t) {
        close(t);
        if (c.out) { try { lp.unpublishTrack(t, true).catch(noop); } catch (_) { /* the room has closed */ } }
      }
      tell(said, why === 'stopped' || said === 'notStarted');
      if (c && c.on && why) {
        if (last) o.ask('POST', '/stop', { sid: c.sid, reason: why }, true); else bye(c, why);
      }
      paint();
    }
    function stop() { end('stopped', mine === 'live' ? 'ended' : 'notStarted'); }
    /** The page is going. */
    function leave() { end('stopped', 'ended', true); }
    /** The server took it back: its next answer says why. */
    function taken() {
      end('', 'ended');
      lost = true;
      read();
    }

    // ─── The room ───
    function dropped() {
      cut = true;
      end('interrupted', 'interrupted');
      paint();
    }
    function back() {
      cut = false;
      repay();
      soon();
      paint();
    }
    /** Somebody came or went, or a recording did: the room knows better than the server's last word. */
    function moved() {
      if (/^(nobody|viewer)_/.test(blocked)) blocked = null;
      var why = room.isRecording ? 'call_recording' : crowd();
      if (why) end('interrupted', why === 'nobody_there' ? 'interrupted' : why);
      soon();
      paint();
    }
    function appeared(t) {
      if (t.source !== SCREEN || t.kind !== 'video') return;
      if (theirs) theirs.detach(seen.video);
      theirs = t;
      t.attach(seen.video);
      if (mine === 'off') tell('');
      paint();
    }
    function vanished(t) {
      if (t !== theirs) return;
      var v = seen.video;
      // A picture that filled the screen would leave it black.
      if (v.getRootNode().fullscreenElement === v) document.exitFullscreen().catch(noop);
      else if (v.webkitDisplayingFullscreen) v.webkitExitFullscreen();
      t.detach(v);
      theirs = null;
      if (blocked === 'screen_share_busy') blocked = null;
      soon();
      paint();
    }
    /**
     * Off the room's list, and not by this page. The browser's own stop says so itself, and a lost connection too, before
     * a timer can run; what neither explains was the server's doing.
     */
    function unpublished(pub) {
      var now = turn;
      if (!track || pub.track !== track) return;
      claim.ok = claim.out = false;
      later('taken', 0, function () { if (now === turn) taken(); });
    }
    /** An operator would like to see the visitor's screen: a line and two buttons, for a minute, where one could start. Nothing does. */
    function question(data, from, kind, topic) {
      if (topic !== SCREEN || !from || !/^(operator|admin):/.test(from.identity)) return;
      try {
        var said = data.length <= 200 && JSON.parse(new TextDecoder().decode(data));
        if (!said || said.v !== 1 || said.t !== 'ask') return;
      } catch (_) { return; }
      asked = true;
      later('asked', LIMITS.askShownMs, function () { asked = false; paint(); });
      // The server's no may be over by now: the question waits for its answer.
      if (blocked) read();
      paint();
    }
    var on = {
      SignalReconnecting: dropped, Reconnecting: dropped, Disconnected: dropped, Reconnected: back,
      ParticipantConnected: moved, ParticipantDisconnected: moved, ParticipantAttributesChanged: moved, RecordingStatusChanged: moved,
      TrackSubscribed: appeared, TrackUnsubscribed: vanished, LocalTrackUnpublished: unpublished,
      ParticipantPermissionsChanged: rights, DataReceived: question,
    };
    function listen(how) { Object.keys(on).forEach(function (name) { room[how](o.sdk.RoomEvent[name], on[name]); }); }

    // ─── What is seen ───
    function fill() {
      var v = seen.video;
      try {
        var asking = v.requestFullscreen ? v.requestFullscreen() : v.webkitEnterFullscreen();
        if (asking) asking.catch(noop);
      } catch (_) { /* it stays as it is */ }
    }
    function state() {
      return {
        mine: mine, shown: theirs ? 'theirs' : own ? 'preview' : null, can: can(), why: mine === 'off' ? text(reason()) : '',
      };
    }
    function paint() {
      if (over) return;
      nextRead();
      var off = mine === 'off', live = mine === 'live', why = off ? reason() : '';
      // Small, the call has room for the picture alone; with the other side's screen on show there is no start to explain.
      var ready = can() && !mini && !(off && theirs);
      // A reason that no longer holds is not said any longer.
      if (off && note !== why && /_/.test(note)) note = '';
      // Nobody is asked for what they cannot do now.
      asked = asked && off && can() && !inRoom();
      var offered = asked && !why, body = document.activeElement === document.body, had = bar.contains(bar.getRootNode().activeElement);
      // One's own window or tab; never the whole screen, which would show this picture again.
      var kind = live && !mini && track.mediaStreamTrack.getSettings().displaySurface;
      var next = kind === 'window' || kind === 'browser' ? track : null;
      if (next !== own) {
        if (own) own.detach(sample.video);
        if (next) next.attach(sample.video);
        own = next;
      }
      node.setAttribute('data-mine', mine);
      node.setAttribute('data-shown', state().shown || '');
      flag(node, 'data-mini', mini);
      seen.fig.hidden = !theirs;
      sample.fig.hidden = !!theirs || !own;
      put(seen.say, mini ? '' : text('viewing'));
      put(sample.say, text('preview'));
      put(full, !mini && (document.fullscreenEnabled || seen.video.webkitEnterFullscreen) ? text('full') : '');
      write(say, text(note));
      put(whyNot, ready && why !== note ? text(why) : '');
      put(warn, ready && off && !why ? text('warn') : '');
      put(go, ready ? text(off ? 'share' : 'stop') : '');
      flag(go, 'data-share-start', off);
      flag(go, 'data-share-stop', !off);
      flag(go, 'aria-disabled', why && 'true');
      go.querySelector('path').setAttribute('d', ICONS[off ? 'start' : 'stop']);
      flag(bar, 'data-mode', live ? 'live' : offered && 'asked');
      write(saysLive, text(live ? 'live' : offered && 'asked'));
      put(saysWarn, offered ? text('warn') : '');
      put(halt, live ? text('stop') : '');
      put(accept, offered ? text('share') : '');
      put(decline, offered ? text('decline') : '');
      node.hidden = !theirs && !ready && !note;
      bar.hidden = !live && !offered;
      // The keyboard does not go with the bar: it is at the call's own button then, on the small card at the one that makes it large.
      if (off && bar.hidden) {
        if ((had || (here && body)) && node.parentNode) (go.hidden ? node.parentNode.querySelector('button') : go).focus();
        here = false;
      }
      var now = JSON.stringify(state()), first = told === null;
      if (now === told) return;
      told = now;
      if (!first) o.changed();
    }
    function set(next) {
      var other = next.locale && next.locale !== locale;
      if (next.locale) locale = next.locale;
      if (next.dir) dir = next.dir;
      if (next.words) words = next.words;
      if ('mini' in next) mini = !!next.mini;
      if (!fetched) { lang = locale; face(); } else if (other) { due = true; read(); }
      paint();
      [[theirs, seen], [own, sample]].forEach(function (pair) {
        var v = pair[1].video;
        if (!pair[0] || !v.paused) return;
        var again = v.play();
        if (again) again.catch(noop);
      });
    }
    function destroy() {
      if (over) return;
      over = true;
      end('interrupted', '');
      turn++;
      Object.keys(timers).forEach(function (name) { later(name); });
      listen('off');
      window.removeEventListener('pagehide', leave);
      if (theirs) theirs.detach(seen.video);
      if (own) own.detach(sample.video);
      theirs = own = null;
      [node, bar].forEach(function (el) { if (el.parentNode) el.parentNode.removeChild(el); });
    }

    face();
    listen('on');
    window.addEventListener('pagehide', leave);
    room.remoteParticipants.forEach(function (p) {
      p.trackPublications.forEach(function (pub) { if (pub.track) appeared(pub.track); });
    });
    if (/^(nobody|viewer)_/.test(blocked)) blocked = null;
    paint();
    if (fetched) read();
    return { node: node, bar: bar, start: start, stop: stop, state: state, set: set, destroy: destroy };
  }

  // ─── The call center's widget ───
  /** The statuses of a call whose room is up (public/call-widget/runtime.js). */
  var UP = /^(waiting_for_operator|operator_connected|in_call|media_reconnecting|microphone_permission_denied)$/;

  function forCallWidget(ctrl, host) {
    var root = host.root, share = null, room = null, locale = '', shows = null;

    /** The sheet, by the name of this build, else by the one every build has. */
    var ready = new Promise(function (done) {
      var link = document.createElement('link'), plain = host.style.replace(/\.[0-9a-f]+(\.css)$/, '$1');
      link.rel = 'stylesheet';
      link.onload = function () { done(true); };
      link.onerror = function () {
        if (link.href === new URL(plain, location.href).href) done(false); else link.href = plain;
      };
      link.href = host.style;
      root.parentNode.appendChild(link);
    });

    /**
     * The call's own share route, as the visitor whose call this is, also once the widget has left it. A stop always
     * outlives the page: the media client leaves the room as the page begins to go, before this module hears of it.
     */
    function route(id, session) {
      return function (method, path, body) {
        return ctrl.api('/api/call-widget/calls/' + id + '/screen-share' + path + (method === 'GET' ? '?locale=' + ctrl.locale : ''), {
          method: method, body: body, last: !!path, headers: { 'x-cc-session': session },
        }).catch(function () { return { status: 0 }; });
      };
    }
    function mark(screen) {
      if (shows === screen) return;
      if (shows) shows.classList.remove('gs-shows');
      if (screen) screen.classList.add('gs-shows');
      shows = screen;
    }
    /** Before the dock of the call's screen on show; while the visitor is only being connected there is nothing to share yet. */
    function place() {
      if (!share) return;
      var dock = root.querySelector('.scr.on:not([data-screen="joining"]) > .dock, .scr.on > .vdock');
      if (dock && share.node.nextSibling !== dock) {
        dock.parentNode.insertBefore(share.node, dock);
        share.set({});
      }
      mark(dock && share.state().shown === 'theirs' ? dock.parentNode : null);
    }
    function drop() {
      var was = share;
      share = null;
      mark(null);
      if (was) was.destroy();
    }
    function sync() {
      var view = ctrl.joinInfo && ctrl.joinInfo.screen_share;
      if (share && ctrl.lkRoom !== room) drop();
      if (!share && view && ctrl.lkRoom && UP.test(ctrl.connectStatus)) {
        room = ctrl.lkRoom;
        locale = ctrl.locale;
        share = create({
          sdk: window.LivekitClient || window.LiveKit, room: room, view: view, words: null, locale: locale, dir: root.dir,
          ask: route(ctrl.callId, ctrl.session), changed: place,
        });
        root.appendChild(share.bar);
      }
      if (share && ctrl.locale !== locale) {
        locale = ctrl.locale;
        share.set({ locale: locale, dir: root.dir });
      }
      place();
    }
    return { ready: ready, sync: sync, destroy: drop };
  }

  window.__gs_mod_share = { v: 1, LIMITS: LIMITS, ability: ability, create: create, forCallWidget: forCallWidget };
})();
