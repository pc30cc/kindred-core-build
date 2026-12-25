/**
 * Widget Module: the visitor's place in the queue, for a template without
 * Core features (`default`, `intl`). The others have it in runtime-late.js.
 *
 * Loaded by Core (ModuleLoader name `queue`) only while the template's
 * `queuePlace` option is on, and only once a thread holds the server's
 * "you are in the queue" line. It draws nothing and reaches no network of its
 * own: Core asks GET /api/widget/queue for it and draws the answer.
 *
 * Public API (window.__gs_mod_queue, v 1):
 *   queuedRow(messages)  index of the queued line that is the thread's last
 *                        word on routing, else -1
 *   create({ wanted, ask, onChange }) -> { sync, get, stop }
 *     wanted()           { cid, row } of the line worth asking about now (the
 *                        thread on screen, the panel open, the page visible),
 *                        else null
 *     ask(cid, cb)       GET /api/widget/queue; cb(status, body)
 *     onChange()         the answer changed: repaint
 *     sync()             call after every paint of the thread, and when the
 *                        panel or the page comes back
 *     get(cid, row)      { position, waitMinutes } for that line, else null
 *     stop()             forget everything (another conversation, a reset)
 */
(function () {
  'use strict';

  var EVERY_MS = 30000;

  function queuedRow(msgs) {
    for (var i = msgs.length - 1; i >= 0; i--) {
      var m = msgs[i] || {};
      var k = m.metadata && m.metadata.kind;
      if (k === 'routing_in_queue') return i;
      if (k === 'routing_agent_joined' || k === 'conversation_transferred' || k === 'conversation_closed'
        || (m.sender !== 'visitor' && (m.senderType === 'agent' || m.senderType === 'operator' || m.senderType === 'human'))) return -1;
    }
    return -1;
  }

  function create(opts) {
    var now = null;      // { cid, row, position, waitMinutes }
    var over = {};       // lines the server said are not waiting any more
    var timer = null;
    var asking = false;
    var epoch = 0;
    function wanted() {
      var w = opts.wanted();
      return w && !over[w.cid + ' ' + w.row] ? w : null;
    }
    function ask() {
      clearTimeout(timer);
      timer = null;
      var w = wanted();
      if (!w || asking) return;
      asking = true;
      var mine = epoch;
      opts.ask(w.cid, function (status, body) {
        if (mine !== epoch) return;
        asking = false;
        var next = now;
        if (status === 200) {
          var n = Math.floor(Number(body && body.position)) || 0;
          var wait = Math.floor(Number(body && body.wait_minutes)) || 0;
          next = n > 0 ? { cid: w.cid, row: w.row, position: n, waitMinutes: wait > 0 ? wait : null } : null;
        }
        // No place any more, or refused: this line is not asked about again.
        if ((status === 200 && !next) || (status > 399 && status < 500 && status !== 429)) over[w.cid + ' ' + w.row] = 1;
        // Planned before the repaint, which would ask again.
        if (wanted()) timer = setTimeout(ask, EVERY_MS);
        if (JSON.stringify(next) !== JSON.stringify(now)) { now = next; opts.onChange(); }
      });
    }
    return {
      sync: function () {
        if (!wanted()) { clearTimeout(timer); timer = null; } else if (!timer && !asking) ask();
      },
      get: function (cid, row) {
        return now && now.cid === cid && now.row === row ? { position: now.position, waitMinutes: now.waitMinutes } : null;
      },
      stop: function () {
        clearTimeout(timer);
        epoch += 1;
        timer = null; asking = false; now = null; over = {};
      },
    };
  }

  window.__gs_mod_queue = { v: 1, queuedRow: queuedRow, create: create };
})();
