const TARGET_SAMPLE_RATE = 16000;
const CHUNK_SAMPLES = 2880; // ~180 ms @ 16 kHz
const MIN_TAIL_SAMPLES = 320; // ~20 ms

export interface AudioChunkPayload {
  seq: number;
  audioBase64: string;
  level: number;
}

export interface AudioCaptureHandle {
  flush(): void;
  stop(): Promise<void>;
}

function encodeBytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const step = 0x4000;
  for (let i = 0; i < bytes.length; i += step) {
    const slice = bytes.subarray(i, Math.min(i + step, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function downsampleToInt16(input: Float32Array, inputRate: number, outputRate: number): Int16Array {
  if (inputRate === outputRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i += 1) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff);
    }
    return out;
  }
  const ratio = inputRate / outputRate;
  const outLength = Math.max(1, Math.floor(input.length / ratio));
  const out = new Int16Array(outLength);
  for (let i = 0; i < outLength; i += 1) {
    const pos = i * ratio;
    const idx = Math.floor(pos);
    const frac = pos - idx;
    const s0 = input[idx] ?? 0;
    const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0;
    const sample = Math.max(-1, Math.min(1, s0 + (s1 - s0) * frac));
    out[i] = sample < 0 ? Math.round(sample * 0x8000) : Math.round(sample * 0x7fff);
  }
  return out;
}

function computeRmsLevel(input: Float32Array): number {
  if (input.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < input.length; i += 1) {
    sum += input[i] * input[i];
  }
  const rms = Math.sqrt(sum / input.length);
  return Math.min(1, rms * 6);
}

export async function startMicCapture(options: {
  onChunk(chunk: AudioChunkPayload): void;
  onLevel?(level: number): void;
  onError?(error: Error): void;
}): Promise<AudioCaptureHandle> {
  const nav = globalThis.navigator;
  if (!nav?.mediaDevices?.getUserMedia) {
    throw new Error("Захват микрофона недоступен в этом окружении (нужен браузер или Electron с HTTPS).");
  }

  const AudioCtx =
    globalThis.AudioContext ??
    (globalThis as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    throw new Error("Web Audio API не поддерживается в этом клиенте.");
  }

  let stream: MediaStream;
  try {
    stream = await nav.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Нет доступа к микрофону: ${msg}`);
  }

  const ctx = new AudioCtx();
  if (ctx.state === "suspended") {
    await ctx.resume().catch(() => undefined);
  }

  const source = ctx.createMediaStreamSource(stream);
  const processor = ctx.createScriptProcessor(4096, 1, 1);
  const silence = ctx.createGain();
  silence.gain.value = 0;

  let seq = 0;
  let stopped = false;
  let pending: number[] = [];
  let latestLevel = 0;

  const emitChunk = (samples: Int16Array, level: number) => {
    const bytes = new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
    const audioBase64 = encodeBytesToBase64(bytes);
    const currentSeq = seq;
    seq += 1;
    options.onChunk({ seq: currentSeq, audioBase64, level });
  };

  processor.onaudioprocess = (event: AudioProcessingEvent) => {
    if (stopped) return;
    try {
      const input = event.inputBuffer.getChannelData(0);
      latestLevel = computeRmsLevel(input);
      options.onLevel?.(latestLevel);

      const pcm16 = downsampleToInt16(input, ctx.sampleRate, TARGET_SAMPLE_RATE);
      for (let i = 0; i < pcm16.length; i += 1) {
        pending.push(pcm16[i]);
      }

      while (pending.length >= CHUNK_SAMPLES) {
        const frame = Int16Array.from(pending.slice(0, CHUNK_SAMPLES));
        pending = pending.slice(CHUNK_SAMPLES);
        emitChunk(frame, latestLevel);
      }
    } catch (err) {
      options.onError?.(err instanceof Error ? err : new Error(String(err)));
    }
  };

  source.connect(processor);
  processor.connect(silence);
  silence.connect(ctx.destination);

  const flush = () => {
    if (pending.length >= MIN_TAIL_SAMPLES) {
      const tail = Int16Array.from(pending);
      pending = [];
      emitChunk(tail, latestLevel);
    } else {
      pending = [];
    }
  };

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    flush();
    try {
      processor.onaudioprocess = null;
      source.disconnect();
      processor.disconnect();
      silence.disconnect();
    } catch {
      // ignore
    }
    for (const track of stream.getTracks()) {
      try {
        track.stop();
      } catch {
        // ignore
      }
    }
    try {
      await ctx.close();
    } catch {
      // ignore
    }
  };

  return { flush, stop };
}
