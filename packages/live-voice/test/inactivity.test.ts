import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_UNRECOGNIZED_ACTIVITY_MS,
  SPEECH_GRACE_MS,
  VoiceInactivity,
} from '../src/modules/conversation/models/inactivity.js';
import { normalizeSettings } from '../src/modules/core/settings.js';
function fixture() {
  let now = 1000,
    ended = 0;
  let cancelled = 0;
  const warnings: number[] = [];
  const clock = new VoiceInactivity({
    now: () => now,
    warn: (seconds) => {
      warnings.push(seconds);
      return 'Voice capture ends soon please continue listening';
    },
    cancelWarning: () => {
      cancelled++;
    },
    end: () => {
      ended++;
    },
  });
  const settings = normalizeSettings({});
  const tick = (seconds = 0, busy = false, active = true, generating = false, held = false) => {
    // Simulate an awake event loop rather than suspension.
    for (let i = 0; i < seconds; i++) {
      now += 1000;
      clock.tick({ active, speaking: busy, generating, held }, settings);
    }
    if (!seconds) clock.tick({ active, speaking: busy, generating, held }, settings);
  };
  tick();
  return {
    clock,
    settings,
    tick,
    warnings,
    jump: (ms: number) => {
      now += ms;
    },
    ended: () => ended,
    cancelled: () => cancelled,
  };
}
test('defaults, fractional minutes, 50% maximum and no absolute warning cap', () => {
  assert.equal(normalizeSettings({}).autoEndEnabled, true);
  assert.equal(normalizeSettings({}).autoEndPauseWhileResponding, true);
  assert.equal(
    normalizeSettings({ autoEndPauseWhileResponding: false }).autoEndPauseWhileResponding,
    false,
  );
  assert.equal(normalizeSettings({}).autoEndMinutes, 5);
  assert.equal(normalizeSettings({}).autoEndWarningMinutes, 1);
  assert.equal(
    normalizeSettings({ autoEndMinutes: 5, autoEndWarningMinutes: 4 }).autoEndWarningMinutes,
    2.5,
  );
  assert.equal(
    normalizeSettings({ autoEndMinutes: 60, autoEndWarningMinutes: 25 }).autoEndWarningMinutes,
    25,
  );
  for (const value of [0, -1, NaN, Infinity, '5'])
    assert.equal(normalizeSettings({ autoEndMinutes: value }).autoEndMinutes, 5);
});
test('one warning at four minutes then full ending at five', () => {
  const f = fixture();
  f.tick(239);
  assert.equal(f.warnings.length, 0);
  f.tick(1);
  assert.deepEqual(f.warnings, [60]);
  f.tick(59);
  assert.equal(f.ended(), 0);
  f.tick(1);
  assert.equal(f.ended(), 1);
  assert.equal(f.clock.getSnapshot().phase, 'ended');
});
test('nonempty recognition from any source and explicit continue reset the global clock', () => {
  const f = fixture();
  f.tick(240);
  f.clock.recognized('hello');
  f.tick(239);
  assert.equal(f.warnings.length, 1);
  f.tick(1);
  f.clock.keepAlive();
  f.tick(239);
  assert.equal(f.ended(), 0);
});
test('empty results and matching warning echo do not keep capture alive', () => {
  const f = fixture();
  f.tick(240);
  assert.equal(f.clock.recognized('Voice capture ends soon please continue listening'), false);
  f.clock.recognized('  ');
  f.tick(60);
  assert.equal(f.ended(), 1);
});
test('assistant generation pauses and resumes the whole inactivity countdown', () => {
  const f = fixture();
  f.tick(239);
  f.tick(30, false, true, true);
  // The assistant is still generating; no warning is shown and elapsed time is frozen.
  for (let i = 0; i < 180; i++) {
    f.jump(1000);
    f.clock.tick({ active: true, generating: true }, f.settings);
  }
  assert.equal(f.warnings.length, 0);
  f.tick(1);
  assert.deepEqual(f.warnings, [60]);
  f.tick(59);
  assert.equal(f.ended(), 0);
  f.tick(1);
  assert.equal(f.ended(), 1);
});
test('recognized text during generation resets inactivity from response completion', () => {
  const f = fixture();
  f.tick(239);
  for (let i = 0; i < 180; i++) {
    f.jump(1000);
    f.clock.tick({ active: true, generating: true }, f.settings);
  }
  f.clock.recognized('I heard you');
  f.tick(180, false, true);
  assert.equal(f.ended(), 0);
  assert.equal(f.warnings.length, 0);
});
test('disabling generation pause leaves automatic ending unchanged', () => {
  const f = fixture();
  f.settings.autoEndPauseWhileResponding = false;
  f.tick(300, false, true);
  assert.equal(f.ended(), 1);
});
test('generation beginning during a warning preserves its remaining countdown', () => {
  const f = fixture();
  f.tick(240);
  assert.deepEqual(f.warnings, [60]);
  for (let i = 0; i < 120; i++) {
    f.jump(1000);
    f.clock.tick({ active: true, generating: true }, f.settings);
  }
  f.tick(30);
  assert.equal(f.ended(), 0);
  assert.equal(f.clock.getSnapshot().remaining, 30);
});
test('speech in progress holds the warning and the ending, then the remaining time continues', () => {
  const f = fixture();
  f.tick(230);
  f.tick(300, true);
  assert.deepEqual(f.warnings, []);
  assert.equal(f.ended(), 0);
  // Speech without recognized text only holds the clock; a short grace covers its transcription.
  f.tick(SPEECH_GRACE_MS / 1000 + 8);
  assert.deepEqual(f.warnings, []);
  f.tick(2);
  assert.equal(f.warnings.length, 1);
  f.tick(55);
  f.tick(120, true);
  assert.equal(f.ended(), 0);
  f.tick(20);
  assert.equal(f.ended(), 1);
});
test('activity that never yields text cannot keep a forgotten microphone open forever', () => {
  const f = fixture();
  f.tick(MAX_UNRECOGNIZED_ACTIVITY_MS / 1000 + 330, true);
  assert.equal(f.warnings.length, 1);
  assert.equal(f.ended(), 1);
});
test('speech reported between sparse background ticks still holds the warning', () => {
  const f = fixture();
  f.tick(238);
  f.jump(1000);
  f.clock.speechDetected();
  f.jump(1000);
  f.tick();
  assert.deepEqual(f.warnings, []);
});
test('timers throttled to one per minute warn once and end once', () => {
  const f = fixture();
  for (let minute = 0; minute < 30 && !f.ended(); minute++) {
    f.jump(60000);
    f.tick();
  }
  assert.equal(f.warnings.length, 1);
  assert.equal(f.ended(), 1);
});
test('playback or a gated input holds the clock', () => {
  const f = fixture();
  f.tick(230);
  f.tick(600, false, true, false, true);
  assert.deepEqual(f.warnings, []);
  f.tick(11);
  assert.equal(f.warnings.length, 1);
});
test('text, continuing, stopping and disabling each withdraw a spoken warning once', () => {
  for (const act of [
    (f: any) => f.clock.recognized('hello'),
    (f: any) => f.clock.keepAlive(),
    (f: any) => f.tick(1, false, false),
    (f: any) => {
      f.settings.autoEndEnabled = false;
      f.tick(1);
    },
  ]) {
    const f = fixture();
    f.tick(240);
    assert.equal(f.cancelled(), 0);
    act(f);
    act(f);
    assert.equal(f.cancelled(), 1);
    assert.equal(f.clock.getSnapshot().phase, 'idle');
  }
});
test('growing hypotheses of the warning echo do not count as the user speaking', () => {
  const f = fixture();
  f.tick(240);
  assert.equal(f.clock.recognized('Voice', false), false);
  assert.equal(f.clock.recognized('voice capture ends', false), false);
  assert.equal(f.clock.recognized('...'), true);
  assert.equal(f.clock.getSnapshot().phase, 'warning');
  assert.equal(f.clock.recognized('wait', false), true);
  assert.equal(f.clock.getSnapshot().phase, 'idle');
});
test('pending recognition completing with text cancels ending', () => {
  const f = fixture();
  f.tick(299);
  f.tick(10, true);
  f.clock.recognized('I came back');
  f.tick(100);
  assert.equal(f.ended(), 0);
  assert.equal(f.clock.getSnapshot().phase, 'idle');
});
test('suspension gives a fresh warning window rather than immediate shutdown', () => {
  const f = fixture();
  f.jump(7200000);
  f.tick();
  assert.deepEqual(f.warnings, [60]);
  f.tick(59);
  assert.equal(f.ended(), 0);
  f.tick(1);
  assert.equal(f.ended(), 1);
});
test('disable and explicit stop clear warnings without automatic ending', () => {
  const f = fixture();
  f.tick(240);
  f.settings.autoEndEnabled = false;
  f.tick(60);
  assert.equal(f.ended(), 0);
  assert.equal(f.clock.getSnapshot().phase, 'idle');
  f.settings.autoEndEnabled = true;
  f.tick(240);
  f.tick(1, false, false);
  assert.equal(f.clock.getSnapshot().phase, 'idle');
});
