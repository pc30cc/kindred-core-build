/**
 * A visitor's call on the iPhone (`CallSession`,
 * ios/Webyar/Sources/Features/Calls/CallSession.swift, and the screen that
 * shows it), the rules that need a LiveKit room or a presented screen and so
 * have no XCTest:
 *
 * - the call is connected, and its timer counts, only once the visitor is in
 *   the room with the operator; a visitor who never arrives ends it;
 * - the loudspeaker is what the button says from the first second, whatever
 *   the call before it chose (LiveKit keeps that choice for the whole app);
 * - a join that cannot go on ends through `finish`, which tells the server;
 * - End on an invitation goes by the server's word on it: a visitor who has
 *   joined is in a call, which is joined, or hung up once this side is over;
 * - a microphone or camera that would not start is shown off, and its warning
 *   goes once it works;
 * - an ended call's screen only ever closes itself, never a newer call's.
 *
 * There is no Xcode here: the sources are read as text; CI's ios.yml builds
 * them, and ios/Webyar/Tests/App/VisitorCallJoinTests.swift runs the joins
 * that end before a room.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SOURCES = join(process.cwd(), 'ios', 'Webyar', 'Sources');

/** Swift with its comments removed and its whitespace squashed. */
function swift(path: string): string {
  return readFileSync(join(SOURCES, path), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .map((line) => line.replace(/(^|\s)\/\/.*$/, ''))
    .join('\n')
    .replace(/\s+/g, ' ');
}

/** From `signature` to the brace that closes it. */
function body(text: string, signature: string): string {
  const start = text.indexOf(signature);
  expect(start, signature).toBeGreaterThan(-1);
  let depth = 0;
  for (let i = text.indexOf('{', start + signature.length - 1); i < text.length; i++) {
    if (text[i] === '{') depth++;
    if (text[i] === '}' && --depth === 0) return text.slice(start, i + 1);
  }
  throw new Error(`unclosed ${signature}`);
}

const SESSION = swift('Features/Calls/CallSession.swift');
const JOIN = body(SESSION, 'private func join(callSessionID: String) async {');
const FINISH = body(SESSION, 'private func finish(_ outcome: CallOutcome) async {');

describe('a visitor call on the iPhone is connected when both sides are in', () => {
  it('goes live in one place, behind the visitor being in the room and our own join being done', () => {
    expect(SESSION.match(/phase = \.connected/g)).toHaveLength(1);
    expect(SESSION.match(/connectedAt = Date\(\)/g)).toHaveLength(1);
    const goLive = body(SESSION, 'private func goLive() {');
    expect(goLive).toContain('guard phase == .connecting, hasJoined, visitorPresent else { return }');
    expect(goLive).toContain('phase = .connected');
    expect(goLive).toContain('connectedAt = Date()');
  });

  it('asks again when the room says somebody came in, and when our own join is done', () => {
    expect(body(SESSION, 'fileprivate func refreshVisitorPresence() {')).toContain('goLive()');
    expect(body(SESSION, 'participantDidConnect participant: RemoteParticipant) {')).toContain('refreshVisitorPresence()');
    // After the microphone and the camera: a visitor already there is
    // connected to an operator they can hear.
    const done = JOIN.indexOf('hasJoined = true');
    expect(done).toBeGreaterThan(JOIN.indexOf('setCamera(enabled: true)'));
    expect(JOIN.indexOf('refreshVisitorPresence()', done)).toBeGreaterThan(done);
  });

  it('ends a join nobody came to, and tells the server', () => {
    expect(JOIN).toContain('startJoinTimer()');
    const timer = body(SESSION, 'private func startJoinTimer() {');
    expect(timer).toContain('Task.sleep(for: Self.joinTimeout)');
    expect(timer).toContain('phase == .connecting');
    expect(timer).toMatch(/await self\.finish\(/);
    const seconds = Number(/static let joinTimeout: Duration = \.seconds\((\d+)\)/.exec(SESSION)?.[1]);
    // Never shorter than a colleague call's: a visitor's browser may still be
    // loading the call and connecting through the relay.
    expect(seconds).toBeGreaterThanOrEqual(30);
    expect(seconds).toBeLessThanOrEqual(60);
    expect(FINISH).toContain('joinTimer?.cancel()');
  });
});

describe('a visitor call on the iPhone starts on the loudspeaker its button shows', () => {
  it('sets the output before the room connects, on every join', () => {
    const set = JOIN.indexOf('AudioManager.shared.isSpeakerOutputPreferred = isSpeakerOn');
    expect(set).toBeGreaterThan(-1);
    expect(set).toBeLessThan(JOIN.indexOf('room.connect('));
  });
});

describe('a visitor call on the iPhone that cannot be joined', () => {
  it('ends through finish, never by setting the phase alone', () => {
    expect(JOIN).toContain('await finish(.failed("no_server_url"))');
    expect(JOIN).not.toContain('phase = .ended');
  });
});

describe('End on an invitation the visitor may just have accepted', () => {
  it('reads what the server says the invitation is', () => {
    const cancel = body(swift('Core/Networking/APIClient.swift'), 'func cancelInvitation(id: String) async throws -> CallInvitation {');
    expect(cancel).toContain('perform(request, as: CallInvitationResponse.self).invitation');
  });

  it('joins a call the visitor is already in, and hangs it up when this side is over', () => {
    const takeBack = body(SESSION, 'private func takeBack() {');
    expect(takeBack).toMatch(/if phase\.isLive \{ callSessionID = sessionID \} else \{ try\? await api\.hangUp\(callSessionID: sessionID\) \}/);
    expect(takeBack).toContain('await self.join(callSessionID: sessionID)');
  });

  it('leaves no visitor alone when the call ends another way while the offer is out', () => {
    expect(FINISH).toMatch(
      /else if !takingBack \{ if let joined = try\? await api\.cancelInvitation\(id: invitationID\)\.joinedSessionID \{ try\? await api\.hangUp\(callSessionID: joined\)/,
    );
  });

  it('joins nothing once the screen has gone', () => {
    expect(body(SESSION, 'func leave() async {')).toMatch(/\{ await finish\(\.hungUp\) \}$/);
    const host = body(swift('Features/Calls/CallScreen.swift'), 'struct CallHost: View {');
    expect(body(host, '.onDisappear {')).toContain('if session.phase.isLive { Task { await session.leave() } }');
    expect(host).not.toContain('hangUp()');
  });

  it('drops a read that was out when End was pressed', () => {
    const wait = body(SESSION, 'private func waitForVisitor() async {');
    expect(wait).toMatch(/try await api\.invitation\(id: invitationID\) guard !Task\.isCancelled else \{ return \}/);
  });
});

describe('the microphone and camera of a visitor call on the iPhone', () => {
  it('shows what would not start as off, and clears the warning of what did', () => {
    const mute = body(SESSION, 'func toggleMute() {');
    expect(mute).toMatch(/guard !next, press == micPress else \{ return \} if degraded == \.noMicrophone \{ degraded = nil \}/);
    expect(mute).toMatch(/catch \{ guard !next, press == micPress, phase == \.connected else \{ return \} isMuted = true degraded = \.noMicrophone/);
    const camera = body(SESSION, 'func toggleCamera() {');
    expect(camera).toContain('if degraded == .noCamera { degraded = nil }');
    expect(camera).toMatch(/catch \{ guard next, press == cameraPress, phase == \.connected else \{ return \} isCameraOn = false/);
  });
});

describe('the screen of an ended visitor call', () => {
  it('closes only its own call, not one placed since', () => {
    const cover = body(swift('Features/Chat/ChatView.swift'), '.fullScreenCover(item: $actions.pendingInvitation) {');
    expect(cover).toMatch(
      /onClose: \{ (guard|if) actions\.pendingInvitation\?\.id == invitation\.id (else \{ return \} |\{ )actions\.pendingInvitation = nil/,
    );
  });
});
