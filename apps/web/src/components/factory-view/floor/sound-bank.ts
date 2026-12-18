/** Short mono samples made locally once per enabled room. Nothing is fetched,
 * recorded or looped. The pitch and stereo position belong to each figure. */
type Voice = "hello" | "thinking" | "cheer" | "oops";
const hits = { key: 276, space: 181, step: 156, stamp: 236 };
type Hit = keyof typeof hits;
export type Sound = Voice | Hit;

const TAU = Math.PI * 2;
const sine = (cycles: number) => Math.sin(TAU * cycles);

/** A key bottoms out against the case, then springs back with a lighter click.
 * A short noise burst over damped resonances keeps it from sounding like a note. */
function impact(kind: Hit, rate: number) {
  const soft = kind === "step";
  const hz = hits[kind];
  const release = kind === "stamp" ? 0.028 : 0.063;
  // Split the noise into a low case rattle and the brighter switch mechanism.
  const lowPass = (frequency: number) => {
    let value = 0;
    const mix = 1 - Math.exp((-TAU * frequency) / rate);
    return (sample: number) => {
      value += mix * (sample - value);
      return value;
    };
  };
  const shell = lowPass(soft ? 280 : 980);
  const click = lowPass(5800);
  return (t: number) => {
    const noise = Math.random() * 2 - 1;
    const low = shell(noise);
    const high = click(noise) - low;
    const body = (sine(t * hz) + 0.5 * sine(t * hz * 1.73)) * Math.exp(-t * (soft ? 55 : 160));
    if (soft) return Math.min(1, 250 * t) * (body + 1.8 * low * Math.exp(-t * 55));
    const hit = (s: number) =>
      s < 0
        ? 0
        : Math.min(1, 3800 * s) * (3 * low * Math.exp(-s * 87) + 0.78 * high * Math.exp(-s * 195));
    return 0.42 * body + 0.48 * hit(t) + hit(t - 0.005) + 0.58 * hit(t - release);
  };
}

// A few wordless syllables. Each slides from one pitch to another, opening
// or closing its vowel as it goes. Start and length are in seconds.
type Syllable = [start: number, length: number, from: number, to: number, open: number];
const voices: Record<Voice, Syllable[]> = {
  hello: [
    [0, 0.078, 370, 460, 0.35],
    [0.085, 0.125, 480, 620, 0.82],
  ],
  thinking: [[0, 0.19, 305, 425, 0.1]],
  cheer: [
    [0, 0.1, 430, 720, 0.95],
    [0.103, 0.16, 670, 530, 0.52],
  ],
  oops: [[0, 0.17, 406, 234, 0.27]],
};

function syllable(t: number, [start, length, from, to, open]: Syllable) {
  const x = (t - start) / length;
  if (x <= 0 || x >= 1) return 0;
  // Integral of the pitch glide, with a soft lift in the middle of the sound.
  const phase = length * (from * x + ((to - from) * x * x) / 2) + 0.55 * sine(x - 0.25);
  const vowel = open * Math.sin(Math.PI * x);
  const tone =
    sine(phase) +
    (0.2 + vowel * 0.6) * sine(2 * phase) +
    0.37 * vowel * sine(3 * phase) +
    0.12 * (1 - vowel) * sine(4 * phase);
  return tone * Math.min(1, x * 10) * (1 - x * x) ** 2;
}

function render(ctx: BaseAudioContext, sound: Sound) {
  const isHit = sound === "step" || sound === "stamp" || sound === "key" || sound === "space";
  const buffer = ctx.createBuffer(
    1,
    Math.ceil(ctx.sampleRate * (isHit ? 0.12 : 0.28)),
    ctx.sampleRate,
  );
  const sampleAt = isHit
    ? impact(sound, ctx.sampleRate)
    : (t: number) => voices[sound].reduce((sum, part) => sum + syllable(t, part), 0);
  const data = buffer.getChannelData(0);
  let peak = 0;
  for (let i = 0; i < data.length; i++) {
    const sample = sampleAt(i / ctx.sampleRate);
    data[i] = sample;
    peak = Math.max(peak, Math.abs(sample));
  }
  if (peak) for (let i = 0; i < data.length; i++) data[i] = (data[i] ?? 0) / peak;
  return buffer;
}

export class SoundBank {
  private readonly buffers = new Map<Sound, AudioBuffer>();

  constructor(readonly ctx: BaseAudioContext) {}

  play(sound: Sound, pan: number, speed: number, volume: number) {
    const ctx = this.ctx;
    let buffer = this.buffers.get(sound);
    if (!buffer) {
      buffer = render(ctx, sound);
      this.buffers.set(sound, buffer);
    }
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = speed;
    const balance = ctx.createStereoPanner();
    balance.pan.value = Math.max(-0.72, Math.min(0.72, pan));
    const gain = ctx.createGain();
    gain.gain.value = volume;
    source.connect(balance).connect(gain).connect(ctx.destination);
    source.start();
  }
}
