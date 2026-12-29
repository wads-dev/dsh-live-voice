/** Speech or pending recognition keeps the clock held for this long after it was last seen. */
export const SPEECH_GRACE_MS = 5000;
/** Without any recognized text, activity stops holding the clock after this long: a stuck engine or noise. */
export const MAX_UNRECOGNIZED_ACTIVITY_MS = 10 * 60000;
/** Background tabs may run timers once per minute; only a longer gap means the page was suspended. */
const SUSPENSION_GAP_MS = 90000;
const ECHO_WINDOW_MS = 30000;

export interface InactivityInput {
  /** A voice session exists with its capture live, or only gated by playback or startup. */
  active: boolean;
  /** Speech is being detected, or captured speech is still being transcribed. */
  speaking?: boolean;
  /** The assistant is producing its response. */
  generating?: boolean;
  /** The user cannot reasonably be heard now: assistant playback, input startup or recovery. */
  held?: boolean;
}

/** One application-owned clock for all sources feeding the committed composer. */
export class VoiceInactivity {
  snapshot = { phase: 'idle', remaining: 0 };
  listeners = new Set<() => void>();
  active = false;
  lastText = 0;
  lastTick = 0;
  deadline = 0;
  /** Speech holds the clock until this instant. */
  speechUntil = 0;
  /** Accumulated speech hold since the last recognized text. */
  unrecognizedMs = 0;
  warningText = '';
  announced = false;
  echoUntil = 0;
  pausedAt = 0;
  constructor(
    private options: {
      now?: () => number;
      warn: (seconds: number) => string;
      /** Withdraw a warning that is no longer true, including one still being synthesized. */
      cancelWarning?: () => void;
      end: () => void;
    },
  ) {}
  now = () => this.options.now?.() ?? Date.now();
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  patch(phase: string, remaining = 0) {
    if (this.snapshot.phase === phase && this.snapshot.remaining === remaining) return;
    this.snapshot = { phase, remaining };
    for (const listener of this.listeners) listener();
  }
  private withdrawWarning() {
    this.deadline = 0;
    if (!this.announced) return;
    this.announced = false;
    this.options.cancelWarning?.();
  }
  keepAlive = () => {
    this.lastText = this.now();
    this.speechUntil = 0;
    this.unrecognizedMs = 0;
    this.patch('idle');
    this.withdrawWarning();
  };
  /** Report speech as it happens, so sparse background ticks cannot miss it. */
  speechDetected = () => {
    if (this.active && this.unrecognizedMs < MAX_UNRECOGNIZED_ACTIVITY_MS)
      this.speechUntil = this.now() + SPEECH_GRACE_MS;
  };
  /** Filter only matching warning echo; unrelated replies remain eligible. */
  recognized(text: string, final = true) {
    const normalize = (value: string) =>
      value
        .toLocaleLowerCase()
        .replace(/[^\p{L}\p{N}]+/gu, ' ')
        .trim();
    const heard = normalize(text);
    // Punctuation-only results are recognizer output for silence, not speech.
    if (!heard) return true;
    const own = normalize(this.warningText);
    if (
      this.now() < this.echoUntil &&
      own.includes(heard) &&
      // A hypothesis grows word by word through the echo; the final result decides short replies.
      (!final || (heard.length >= 24 && heard.length >= own.length / 2))
    )
      return false;
    this.keepAlive();
    return true;
  }
  /** Voice stopped: nothing may be counted, shown or spoken any longer. */
  private stop() {
    this.active = false;
    this.pausedAt = 0;
    this.speechUntil = 0;
    this.unrecognizedMs = 0;
    if (this.snapshot.phase !== 'ended') this.patch('idle');
    this.withdrawWarning();
  }
  tick({ active, speaking, generating, held }: InactivityInput, settings: any) {
    const now = this.now();
    const elapsed = this.lastTick ? now - this.lastTick : 0;
    const resumed = elapsed > SUSPENSION_GAP_MS;
    this.lastTick = now;
    if (!settings.autoEndEnabled || !active) return this.stop();
    if (!this.active) {
      this.active = true;
      this.keepAlive();
    }
    if (speaking) this.speechDetected();
    const speech = now < this.speechUntil;
    if (speech && !resumed) this.unrecognizedMs += elapsed;
    if (speech || held || (settings.autoEndPauseWhileResponding && generating)) {
      if (!this.pausedAt) this.pausedAt = now;
      // The echo window covers slow synthesis and the whole spoken warning.
      if (held && this.announced) this.echoUntil = now + ECHO_WINDOW_MS;
      return;
    }
    if (this.pausedAt) {
      const pausedFor = now - this.pausedAt;
      this.lastText = this.lastText >= this.pausedAt ? now : this.lastText + pausedFor;
      if (this.deadline) this.deadline += pausedFor;
      this.pausedAt = 0;
    }
    const total = settings.autoEndMinutes * 60000;
    const warning = settings.autoEndWarningMinutes * 60000;
    if (now - this.lastText < total - warning) return;
    // Resuming a suspended page provides one fresh full warning window. Throttled
    // background ticks must not: they would repeat the warning and never end.
    if (resumed) this.withdrawWarning();
    if (!this.deadline) {
      this.deadline = Math.max(this.lastText + total, now + warning);
      this.patch('warning', Math.ceil((this.deadline - now) / 1000));
      this.echoUntil = now + ECHO_WINDOW_MS;
      this.announced = true;
      this.warningText = this.options.warn(this.snapshot.remaining);
    }
    this.patch('warning', Math.max(0, Math.ceil((this.deadline - now) / 1000)));
    if (now < this.deadline) return;
    this.patch('ended');
    this.stop();
    this.options.end();
  }
}
