/**
 * A colleague call's controls and screen on the iPhone (`CallManager`,
 * `TeamCallScreen` and `TeamCallLayer`, ios/Webyar/Sources/Features/Calls/
 * TeamCalls), the rules that need CallKit, a LiveKit room or a drawn screen
 * and so have no XCTest:
 *
 * - a microphone or camera that would not start is shown off, on CallKit's
 *   screen too, and its warning goes once it works;
 * - a video call keeps the phone from locking, full screen or minimised, until
 *   it is over;
 * - the controls leave the picture by themselves on a call opened again too.
 *
 * There is no Xcode here: the sources are read as text; CI's ios.yml builds
 * them.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const CALLS = join(process.cwd(), 'ios', 'Webyar', 'Sources', 'Features', 'Calls', 'TeamCalls');

/** Swift with its comments removed and its whitespace squashed. */
function swift(file: string): string {
  return readFileSync(join(CALLS, file), 'utf8')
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

const MANAGER = swift('CallManager.swift');

describe('the microphone and camera of a colleague call on the iPhone', () => {
  it('goes by whether the microphone started, for the last press only', () => {
    const muted = body(MANAGER, 'private func setMuted(_ muted: Bool) {');
    expect(muted).toContain('let started = await room.setMicrophone(enabled: !muted)');
    expect(muted).toContain('guard !muted, press == micPress, isCurrent(uuid) else { return }');
    expect(muted).toMatch(/if !started \{ microphoneRefused\(uuid\) \} else if call\?\.degraded == \.noMicrophone \{ call\?\.degraded = nil \}/);
  });

  it('says a refused microphone is muted, here and in CallKit, wherever it was refused', () => {
    const refused = body(MANAGER, 'private func microphoneRefused(_ uuid: UUID) {');
    expect(refused).toContain('degraded = .noMicrophone');
    expect(refused).toContain('isMuted = true');
    expect(refused).toContain('CXSetMutedCallAction(call: uuid, muted: true)');
    expect(MANAGER.match(/degraded = \.noMicrophone/g)).toHaveLength(1);
  });

  it('goes by whether the camera started, and clears its warning when it did', () => {
    const camera = body(MANAGER, 'func toggleCamera() {');
    expect(camera).toContain('guard on, press == cameraPress else { return }');
    expect(camera).toMatch(/if !started \{ self\.call\?\.isCameraOn = false/);
    expect(camera).toContain('else if self.call?.degraded == .noCamera { self.call?.degraded = nil }');
  });

  it('keeps a choice made before the room is joined for the join to apply', () => {
    for (const signature of ['private func setMuted(_ muted: Bool) {', 'func toggleCamera() {']) {
      expect(body(MANAGER, signature)).toMatch(/room\.isJoined else \{ return \}/);
    }
    const room = swift('TeamCallMedia.swift');
    expect(body(room, 'func connect(url: String, credentials: CallToken) async throws {')).toContain('isJoined = self.room === room');
    expect(body(room, 'func disconnect() async {')).toContain('isJoined = false');
  });
});

describe('the screen of a colleague video call on the iPhone', () => {
  const LAYER = body(swift('TeamCallWindow.swift'), 'private struct TeamCallLayer: View {');
  const SCREEN = swift('TeamCallScreen.swift');

  it('keeps the phone awake from the window both forms of the call live in', () => {
    // Not from either form: one leaving would let go of what the other holds.
    expect(SCREEN).not.toContain('CallScreenAwake');
    expect(LAYER).toContain('return call.channel == .video && !call.phase.isOver');
    const held = LAYER.indexOf('.onChange(of: keepsScreenAwake, initial: true) { _, awake in CallScreenAwake.set(.colleagueCall, awake: awake) }');
    expect(held).toBeGreaterThan(LAYER.indexOf('TeamCallScreen(manager:'));
  });

  it('starts the clock on hiding the controls from the first frame', () => {
    expect(SCREEN).toContain('.onChange(of: isFullScreenVideo, initial: true) { _, _ in revealChrome() }');
  });
});
