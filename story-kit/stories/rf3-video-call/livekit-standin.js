/* f3-video-call: a stand-in for the LiveKit client SDK (window.LivekitClient).
 *
 * Nothing may leave the machine, so there is no LiveKit server. The widget's
 * config names this file as its `livekitSdkUrl`, and the REAL engine,
 * public/widget/runtime-call.js, loads it exactly as it loads the vendored SDK
 * and drives it through the same calls: new Room(opts), room.on(...),
 * room.connect(wsUrl, token, opts), localParticipant.createTracks / publishTrack /
 * setMicrophoneEnabled / setCameraEnabled, room.remoteParticipants and
 * room.disconnect(). The engine emits its real states and tracks, and runtime.js
 * draws its real in-panel video call (renderCallSurface).
 *
 * What it stands in for:
 *  - signalling and ICE: connect() resolves CONNECT_MS later on the page's
 *    (virtual) clock, as a call opens on a good line;
 *  - the operator, already in the room and publishing: their microphone (a
 *    silent live track of an AudioContext) and their camera, which is
 *    scene.js's canvas (an illustrated room with the sofa), captureStream(0);
 *  - the visitor's devices: a microphone (silent) and NO camera on this
 *    computer (getUserMedia's NotFoundError), so the widget shows its own
 *    camera-off tile, never a person.
 */
(function () {
  'use strict';
  if (window.LivekitClient) return;

  var CONNECT_MS = 600;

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

  var audioCtx = null;
  function silentAudio() {
    try {
      var C = window.AudioContext || window.webkitAudioContext;
      if (!C) return null;
      if (!audioCtx) audioCtx = new C();
      return audioCtx.createMediaStreamDestination().stream.getAudioTracks()[0] || null;
    } catch (_) { return null; }
  }
  function noCamera() {
    var e = new Error('Requested device not found');
    e.name = 'NotFoundError';
    return e;
  }

  var seq = 0;
  function TrackObj(kind, local, mst) {
    this.kind = kind;
    this.sid = (local ? 'TR_L' : 'TR_R') + (++seq);
    this.mediaStreamTrack = mst || null;
    this.isMuted = false;
  }
  TrackObj.prototype.stop = function () { try { if (this.mediaStreamTrack) this.mediaStreamTrack.stop(); } catch (_) {} };
  TrackObj.prototype.attach = function (el) {
    try { if (el && this.mediaStreamTrack) el.srcObject = new MediaStream([this.mediaStreamTrack]); } catch (_) {}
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
  /** One request for microphone and camera, as getUserMedia would: no camera here, so it fails whole. */
  LocalParticipant.prototype.createTracks = function (o) {
    if (o && o.video) return Promise.reject(noCamera());
    return Promise.resolve(o && o.audio ? [new TrackObj('audio', true, silentAudio())] : []);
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
  LocalParticipant.prototype.setCameraEnabled = function (on) {
    return on ? Promise.reject(noCamera()) : Promise.resolve();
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
  Room.prototype.connect = function () {
    var self = this;
    this.state = 'connecting';
    return new Promise(function (resolve) {
      var id = setTimeout(function () {
        if (self.state !== 'connecting') return;
        self.state = 'connected';
        // when the visitor is in the room (the page's clock): the server's connected_at,
        // which capture.cjs's 'call_ended' row measures its duration from
        window.__lkStandIn = { connectedAt: Date.now() };
        // The operator is already in the room and publishing: their tracks are
        // subscribed as the visitor's connection comes up.
        var p = { identity: 'operator', sid: 'PA_op', name: '', trackPublications: new Map() };
        var cam = window.__f3scene ? window.__f3scene.track() : null;
        var tracks = [[new TrackObj('audio', false, silentAudio()), Track.Source.Microphone]];
        if (cam) tracks.push([new TrackObj('video', false, cam), Track.Source.Camera]);
        self.remoteParticipants.set(p.identity, p);
        self._emit(RoomEvent.ParticipantConnected, p);
        tracks.forEach(function (x) {
          var pub = new Publication(x[0], x[1]);
          p.trackPublications.set(pub.trackSid, pub);
          self._emit(RoomEvent.TrackSubscribed, x[0], pub, p);
        });
        resolve();
      }, CONNECT_MS);
      self._timers.push(id);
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
