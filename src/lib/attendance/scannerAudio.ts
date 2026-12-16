export type ScannerSoundMode = 'voice' | 'chime' | 'mute' | 'voice_chime';

export const SCANNER_SOUND_MODE_STORAGE_KEY = 'bls_qr_scanner_sound_mode';
export const QR_WELCOME_PHRASE = 'Welcome';
export const DEFAULT_SCANNER_SOUND_MODE: ScannerSoundMode = 'voice';

interface BlsNativeTtsBridge {
  isAvailable?: () => boolean;
  speak?: (text: string, rate?: number) => void;
  stop?: () => void;
}

interface ScannerAudioWindow extends Window {
  webkitAudioContext?: typeof AudioContext;
  BlsNativeTts?: BlsNativeTtsBridge;
}

const VALID_MODES = new Set<ScannerSoundMode>(['voice', 'chime', 'mute', 'voice_chime']);
const SPEECH_DEBOUNCE_MS = 80;
const WELCOME_SPEECH_RATE = 1.03;

let sharedAudioCtx: AudioContext | null = null;
let activeUtterance: SpeechSynthesisUtterance | null = null;
let speakTimerId: ReturnType<typeof setTimeout> | null = null;
let speakSeq = 0;

function getAudioWindow(): ScannerAudioWindow | null {
  if (typeof window === 'undefined') return null;
  return window as ScannerAudioWindow;
}

function normalizeScannerSoundMode(raw: string | null | undefined): ScannerSoundMode {
  if (!raw || !VALID_MODES.has(raw as ScannerSoundMode)) {
    return DEFAULT_SCANNER_SOUND_MODE;
  }
  if (raw === 'voice_chime') {
    return 'voice';
  }
  return raw as ScannerSoundMode;
}

export function getStoredScannerSoundMode(): ScannerSoundMode {
  if (typeof localStorage === 'undefined') return DEFAULT_SCANNER_SOUND_MODE;
  try {
    const raw = localStorage.getItem(SCANNER_SOUND_MODE_STORAGE_KEY);
    return normalizeScannerSoundMode(raw);
  } catch {
    /* ignore storage errors */
  }
  return DEFAULT_SCANNER_SOUND_MODE;
}

export function setStoredScannerSoundMode(mode: ScannerSoundMode): void {
  if (!VALID_MODES.has(mode) || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(SCANNER_SOUND_MODE_STORAGE_KEY, normalizeScannerSoundMode(mode));
  } catch {
    /* ignore storage errors */
  }
}

function getOrCreateAudioContext(): AudioContext | null {
  const win = getAudioWindow();
  if (!win) return null;
  const AudioCtx = win.AudioContext || win.webkitAudioContext;
  if (!AudioCtx) return null;

  if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
    try {
      sharedAudioCtx = new AudioCtx();
    } catch {
      sharedAudioCtx = null;
      return null;
    }
  }
  return sharedAudioCtx;
}

export function unlockScannerAudio(): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (ctx && ctx.state === 'suspended') {
      void ctx.resume().catch(() => {});
    }
  } catch {
    /* ignore restricted audio contexts */
  }
}

function scheduleTone(
  ctx: AudioContext,
  freq: number,
  startOffsetSec: number,
  durationSec: number,
  gainPeak: number,
  waveform: OscillatorType
): void {
  const now = ctx.currentTime;
  const start = now + startOffsetSec;
  const end = start + durationSec;

  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = waveform;
  osc.frequency.setValueAtTime(freq, start);

  gain.gain.setValueAtTime(0.0001, start);
  gain.gain.exponentialRampToValueAtTime(gainPeak, start + 0.015);
  gain.gain.exponentialRampToValueAtTime(0.0001, end);

  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(start);
  osc.stop(end + 0.02);
}

function playWithAudioContext(fn: (ctx: AudioContext) => void): void {
  try {
    const ctx = getOrCreateAudioContext();
    if (!ctx) return;
    if (ctx.state === 'suspended') {
      void ctx
        .resume()
        .then(() => {
          fn(ctx);
        })
        .catch(() => {});
      return;
    }
    fn(ctx);
  } catch {
    /* ignore audio errors on restricted devices */
  }
}

function selectEnglishVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | null {
  if (!voices || voices.length === 0) return null;

  const matchPriority = (langFilter: (lang: string) => boolean, localOnly: boolean) =>
    voices.find((v) => {
      const lang = (v.lang || '').toLowerCase();
      return (!localOnly || v.localService) && langFilter(lang);
    });

  return (
    matchPriority((l) => l === 'en-pk' || l.startsWith('en-pk'), true) ||
    matchPriority((l) => l === 'en-gb' || l.startsWith('en-gb'), true) ||
    matchPriority((l) => l === 'en-us' || l.startsWith('en-us'), true) ||
    matchPriority((l) => l.startsWith('en'), true) ||
    matchPriority((l) => l === 'en-pk' || l.startsWith('en-pk'), false) ||
    matchPriority((l) => l === 'en-gb' || l.startsWith('en-gb'), false) ||
    matchPriority((l) => l === 'en-us' || l.startsWith('en-us'), false) ||
    matchPriority((l) => l.startsWith('en'), false) ||
    null
  );
}

function cancelActiveSpeechOnly(): void {
  if (speakTimerId !== null) {
    clearTimeout(speakTimerId);
    speakTimerId = null;
  }

  const win = getAudioWindow();
  if (!win) return;

  try {
    if (win.BlsNativeTts?.isAvailable?.()) {
      win.BlsNativeTts.stop?.();
    }
  } catch {
    /* ignore native bridge errors */
  }

  try {
    if (typeof win.speechSynthesis !== 'undefined') {
      win.speechSynthesis.cancel();
    }
  } catch {
    /* ignore Web Speech errors */
  }
  activeUtterance = null;
}

export function stopScannerSpeech(): void {
  speakSeq += 1;
  cancelActiveSpeechOnly();
}

function speakNow(phrase: string, seq: number): void {
  if (seq !== speakSeq) return;
  const win = getAudioWindow();
  if (!win) return;

  try {
    if (win.BlsNativeTts?.isAvailable?.() === true) {
      win.BlsNativeTts.speak?.(phrase, WELCOME_SPEECH_RATE);
      return;
    }
  } catch {
    /* fall through to Web Speech API */
  }

  if (typeof win.speechSynthesis === 'undefined' || typeof SpeechSynthesisUtterance === 'undefined') {
    return;
  }

  try {
    const synth = win.speechSynthesis;
    synth.cancel();

    const utterance = new SpeechSynthesisUtterance(phrase);
    const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
    const chosenVoice = selectEnglishVoice(voices);
    if (chosenVoice) {
      utterance.voice = chosenVoice;
      utterance.lang = chosenVoice.lang;
    } else {
      utterance.lang = 'en-US';
    }
    utterance.rate = WELCOME_SPEECH_RATE;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    // Keep strong reference until speech completes to prevent Chrome GC cutoff
    activeUtterance = utterance;
    const clearRef = () => {
      if (activeUtterance === utterance) {
        activeUtterance = null;
      }
    };
    utterance.onend = clearRef;
    utterance.onerror = clearRef;

    synth.speak(utterance);
  } catch {
    activeUtterance = null;
  }
}

export function playSuccessChime(mode: ScannerSoundMode = getStoredScannerSoundMode()): void {
  if (mode !== 'voice_chime' && mode !== 'chime') return;
  playWithAudioContext((ctx) => {
    // Warm ascending C-major triad arpeggio: C5 -> E5 -> G5
    scheduleTone(ctx, 523.25, 0, 0.14, 0.11, 'sine');
    scheduleTone(ctx, 659.25, 0.075, 0.15, 0.11, 'sine');
    scheduleTone(ctx, 783.99, 0.15, 0.22, 0.12, 'sine');
  });
}

export function playDuplicateFeedback(mode: ScannerSoundMode = getStoredScannerSoundMode()): void {
  if (mode !== 'voice_chime' && mode !== 'chime') return;
  playWithAudioContext((ctx) => {
    // Gentle D5 chime
    scheduleTone(ctx, 587.33, 0, 0.16, 0.085, 'sine');
  });
}

export function playWarningFeedback(mode: ScannerSoundMode = getStoredScannerSoundMode()): void {
  if (mode !== 'voice_chime' && mode !== 'chime') return;
  playWithAudioContext((ctx) => {
    // Soft muted descending triangle tone
    scheduleTone(ctx, 330, 0, 0.11, 0.085, 'triangle');
    scheduleTone(ctx, 262, 0.1, 0.14, 0.08, 'triangle');
  });
}

export function playWelcomeFeedback(
  _name?: string,
  mode: ScannerSoundMode = getStoredScannerSoundMode()
): void {
  const activeMode = normalizeScannerSoundMode(mode);
  if (activeMode === 'mute') return;

  if (activeMode === 'chime') {
    playSuccessChime('chime');
    return;
  }

  // 'voice' mode speaks ONLY the single word "Welcome" with no chime and 80ms anti-backlog debounce
  speakSeq += 1;
  const currentSeq = speakSeq;
  cancelActiveSpeechOnly();
  speakTimerId = setTimeout(() => {
    speakTimerId = null;
    speakNow(QR_WELCOME_PHRASE, currentSeq);
  }, SPEECH_DEBOUNCE_MS);
}

export function testScannerWelcomeVoice(mode?: ScannerSoundMode): boolean {
  const activeMode = normalizeScannerSoundMode(mode ?? getStoredScannerSoundMode());
  unlockScannerAudio();

  if (activeMode === 'mute') {
    stopScannerSpeech();
    return false;
  }

  if (activeMode === 'chime') {
    playSuccessChime('chime');
    return true;
  }

  playWelcomeFeedback(QR_WELCOME_PHRASE, 'voice');
  return true;
}
