/* f2-voice-call: a stand-in for the LiveKit client SDK (window.LivekitClient).
 *
 * The story has no LiveKit server (nothing may leave the machine), so this file
 * is served at the URL the widget's config names as `livekitSdkUrl`
 * (/widget/vendor/livekit-client.umd.min.js). The REAL engine,
 * public/widget/runtime-call.js, loads it exactly as it loads the real SDK and
 * drives it through the same calls: new Room(opts), room.on(...),
 * room.connect(wsUrl, token, opts), localParticipant.createTracks /
 * publishTrack / setMicrophoneEnabled, room.remoteParticipants, and
 * room.disconnect(). The engine then emits its real states ('connecting',
 * 'connected', 'disconnected') and runtime.js draws its real call surface.
 *
 * What it stands in for: signalling and ICE (connect resolves after a
 * believable moment, on the page's virtual clock), the operator joining the
 * room (one remote participant with an audio track), and the microphone. The
 * audio tracks are real MediaStreamTracks of an AudioContext with nothing
 * playing into them: silence. No network, no device.
 */
(function () {
  'use strict';
  if (window.LivekitClient) return;

  var CONNECT_MS = 400;   // signalling + ICE, as a call opens on a good line (capture.cjs CONNECT)
  var PEER_MS = 260;      // the operator's audio track arrives just after

  var RoomEvent = {
    ParticipantConnected: 'participantConnected',
    ParticipantDisconnected: 'participantDisconnected',
    TrackSubscribed: 'trackSubscribed',
    TrackUnsubscribed: 'trackUnsubscribed',
    TrackMuted: 'trackMuted',
    TrackUnmuted: 'trackUnmuted',
    TrackStreamStateChanged: 'trackStreamStateChanged',
    TrackSubscriptionStatusChanged: 'trackSubscriptionStatusChanged',
    LocalTrackPublished: 'localTrackPublished',
    LocalTrackUnpublished: 'localTrackUnpublished',
    Reconnecting: 'reconnecting',
    Reconnected: 'reconnected',
    Disconnected: 'disconnected',
  };
  var Track = {
    Kind: { Audio: 'audio', Video: 'video', Unknown: 'unknown' },
    Source: { Camera: 'camera', Microphone: 'microphone', ScreenShare: 'screen_share', Unknown: 'unknown' },
  };

  var ctx = null;
  /** A silent live audio track (an AudioContext destination nobody plays into). */
  function silentAudio() {
    try {
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      if (!ctx) ctx = new C();
      var dst = ctx.createMediaStreamDestination();
      return dst.stream.getAudioTracks()[0] || null;
    } catch (_) { return null; }
  }

  var seq = 0;
  function TrackObj(kind, local) {
    this.kind = kind;
    this.sid = (local ? 'TR_L' : 'TR_R') + (++seq);
    this.mediaStreamTrack = kind === 'audio' ? silentAudio() : null;
    this.isMuted = false;
    this._els = [];
  }
  TrackObj.prototype.stop = function () { try { if (this.mediaStreamTrack) this.mediaStreamTrack.stop(); } catch (_) {} };
  TrackObj.prototype.attach = function (el) {
    try { if (el && this.mediaStreamTrack) el.srcObject = new MediaStream([this.mediaStreamTrack]); } catch (_) {}
    this._els.push(el);
    return el;
  };
  TrackObj.prototype.detach = function (el) {
    try { if (el) el.srcObject = null; } catch (_) {}
    return el ? [el] : [];
  };

  function Publication(track, source) {
    this.kind = track.kind;
    this.track = track;
    this.trackSid = track.sid;
    this.source = source;
    this.isMuted = false;
    this.isSubscribed = true;
  }

  function LocalParticipant(room) {
    this._room = room;
    this.identity = 'visitor';
    this.sid = 'PA_local';
    this.trackPublications = new Map();
  }
  LocalParticipant.prototype._pub = function (kind) {
    var found = null;
    this.trackPublications.forEach(function (p) { if (!found && p.kind === kind) found = p; });
    return found;
  };
  Object.defineProperty(LocalParticipant.prototype, 'isMicrophoneEnabled', {
    get: function () { var p = this._pub('audio'); return !!(p && !p.isMuted); },
  });
  Object.defineProperty(LocalParticipant.prototype, 'isCameraEnabled', {
    get: function () { var p = this._pub('video'); return !!(p && !p.isMuted); },
  });
  LocalParticipant.prototype.createTracks = function (o) {
    var out = [];
    if (o && o.audio) out.push(new TrackObj('audio', true));
    // a voice call asks for no camera; a video request has no camera here
    if (o && o.video) return Promise.reject(Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' }));
    return Promise.resolve(out);
  };
  LocalParticipant.prototype.publishTrack = function (track, opts) {
    var pub = new Publication(track, (opts && opts.source) || (track.kind === 'audio' ? Track.Source.Microphone : Track.Source.Camera));
    this.trackPublications.set(pub.trackSid, pub);
    this._room._emit(RoomEvent.LocalTrackPublished, pub, this);
    return Promise.resolve(pub);
  };
  LocalParticipant.prototype.setMicrophoneEnabled = function (on) {
    var self = this;
    var pub = this._pub('audio');
    if (!pub) {
      if (!on) return Promise.resolve();
      return this.createTracks({ audio: true }).then(function (ts) { return self.publishTrack(ts[0], { source: Track.Source.Microphone }); });
    }
    if (pub.isMuted === !on) return Promise.resolve(pub);
    pub.isMuted = !on;
    pub.track.isMuted = !on;
    try { if (pub.track.mediaStreamTrack) pub.track.mediaStreamTrack.enabled = !!on; } catch (_) {}
    this._room._emit(on ? RoomEvent.TrackUnmuted : RoomEvent.TrackMuted, pub, this);
    return Promise.resolve(pub);
  };
  LocalParticipant.prototype.setCameraEnabled = function () {
    return Promise.reject(Object.assign(new Error('Requested device not found'), { name: 'NotFoundError' }));
  };

  function Room(options) {
    this.options = options || {};
    this.state = 'disconnected';
    this.name = '';
    this.remoteParticipants = new Map();
    this.localParticipant = new LocalParticipant(this);
    this._handlers = {};
    this._timers = [];
  }
  Room.prototype.on = function (evt, fn) { (this._handlers[evt] = this._handlers[evt] || []).push(fn); return this; };
  Room.prototype.off = function (evt, fn) { this._handlers[evt] = (this._handlers[evt] || []).filter(function (h) { return h !== fn; }); return this; };
  Room.prototype._emit = function (evt) {
    var args = Array.prototype.slice.call(arguments, 1);
    (this._handlers[evt] || []).slice().forEach(function (h) { try { h.apply(null, args); } catch (_) {} });
  };
  Room.prototype._later = function (fn, ms) { var id = setTimeout(fn, ms); this._timers.push(id); return id; };
  Room.prototype.connect = function () {
    var self = this;
    this.state = 'connecting';
    return new Promise(function (resolve) {
      self._later(function () {
        if (self.state !== 'connecting') return;
        self.state = 'connected';
        window.__lkStandIn = { connectedAt: Date.now() };
        resolve();
        // the operator is already in the room: their microphone track arrives
        self._later(function () {
          if (self.state !== 'connected') return;
          var p = { identity: 'operator', sid: 'PA_op', name: '', trackPublications: new Map() };
          var tr = new TrackObj('audio', false);
          var pub = new Publication(tr, Track.Source.Microphone);
          p.trackPublications.set(pub.trackSid, pub);
          self.remoteParticipants.set(p.identity, p);
          self._emit(RoomEvent.ParticipantConnected, p);
          self._emit(RoomEvent.TrackSubscribed, tr, pub, p);
        }, PEER_MS);
      }, CONNECT_MS);
    });
  };
  Room.prototype.disconnect = function () {
    var self = this;
    this._timers.forEach(function (id) { clearTimeout(id); });
    this._timers = [];
    if (this.state === 'disconnected') return Promise.resolve();
    this.state = 'disconnected';
    this.localParticipant.trackPublications.forEach(function (p) { p.track.stop(); });
    this.remoteParticipants.forEach(function (rp) { rp.trackPublications.forEach(function (p) { p.track.stop(); }); });
    this.remoteParticipants = new Map();
    // as the SDK does, the event follows the call (asynchronously)
    return Promise.resolve().then(function () { self._emit(RoomEvent.Disconnected, 'CLIENT_INITIATED'); });
  };

  window.LivekitClient = { version: 'stand-in', Room: Room, RoomEvent: RoomEvent, Track: Track };
})();
