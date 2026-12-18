import { useCallback, useEffect, useRef, useState } from "react";
import { useI18n } from "../../../components/useI18n";

const LIVE_INTERVAL_MS = 2500;
const RECORDER_TIMESLICE_MS = 1000;

/**
 * Decode a recorded clip (webm/opus from MediaRecorder, or anything else the
 * browser's decoder understands) into 16 kHz mono PCM WAV bytes, ready to
 * feed to the local GigaAM sidecar over stdin.
 *
 * Uses the Web Audio API (native to Chromium/Electron, no extra dependency):
 * decodeAudioData does the container/codec decode, then an OfflineAudioContext
 * resamples to 16 kHz mono in one pass. The sidecar itself never has to deal
 * with WebM/Opus — see voice-sidecar.ts on the main-process side.
 */
async function decodeToWav16kMono(blob: Blob): Promise<Uint8Array> {
  const TARGET_SAMPLE_RATE = 16000;
  const AudioCtxCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext })
      .webkitAudioContext;
  if (!AudioCtxCtor) {
    throw new Error("Web Audio API is unavailable in this environment.");
  }
  const arrayBuffer = await blob.arrayBuffer();
  const decodeCtx = new AudioCtxCtor();
  let decoded: AudioBuffer;
  try {
    decoded = await decodeCtx.decodeAudioData(arrayBuffer.slice(0));
  } finally {
    void decodeCtx.close().catch(() => undefined);
  }

  const frameCount = Math.max(
    1,
    Math.ceil(decoded.duration * TARGET_SAMPLE_RATE),
  );
  const OfflineCtxCtor =
    window.OfflineAudioContext ||
    (
      window as unknown as {
        webkitOfflineAudioContext?: typeof OfflineAudioContext;
      }
    ).webkitOfflineAudioContext;
  const offlineCtx = new OfflineCtxCtor(1, frameCount, TARGET_SAMPLE_RATE);
  const source = offlineCtx.createBufferSource();
  source.buffer = decoded;
  source.connect(offlineCtx.destination);
  source.start();
  const rendered = await offlineCtx.startRendering();
  const samples = rendered.getChannelData(0);
  return encodeWavPcm16(samples, TARGET_SAMPLE_RATE);
}

/** Encode mono float32 samples in [-1, 1] as a 16-bit PCM WAV file. */
function encodeWavPcm16(samples: Float32Array, sampleRate: number): Uint8Array {
  const bytesPerSample = 2;
  const buffer = new ArrayBuffer(44 + samples.length * bytesPerSample);
  const view = new DataView(buffer);
  const writeString = (offset: number, s: string): void => {
    for (let i = 0; i < s.length; i++)
      view.setUint8(offset + i, s.charCodeAt(i));
  };
  writeString(0, "RIFF");
  view.setUint32(4, 36 + samples.length * bytesPerSample, true);
  writeString(8, "WAVE");
  writeString(12, "fmt ");
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // format = PCM
  view.setUint16(22, 1, true); // channels = mono
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * bytesPerSample, true); // byte rate
  view.setUint16(32, bytesPerSample, true); // block align
  view.setUint16(34, 16, true); // bits per sample
  writeString(36, "data");
  view.setUint32(40, samples.length * bytesPerSample, true);
  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += bytesPerSample) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Uint8Array(buffer);
}

export interface UseVoiceInput {
  supported: boolean;
  recording: boolean;
  /** A transcription request is in flight (final pass on the recorder path). */
  transcribing: boolean;
  error: string | null;
  toggle: () => void;
}

export function useVoiceInput(
  onResult: (text: string, isFinal: boolean) => void,
  profile?: string,
): UseVoiceInput {
  const [recording, setRecording] = useState(false);
  const [transcribing, setTranscribing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { t } = useI18n();

  const startingRef = useRef(false);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const liveTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  // True while a re-transcription request is in flight (so interim ticks don't
  // pile up) and once the user has hit stop (so a late interim can't clobber
  // the final, more-complete transcript).
  const inFlightRef = useRef(false);
  const finalizingRef = useRef(false);
  // Tri-state cache for whether the local (offline, Rust/GigaAM)
  // sidecar is usable: null = not yet determined, true = known available,
  // false = known unavailable (not bundled on this platform) — once false we
  // stop trying it for the rest of the component's lifetime instead of
  // paying a failed-spawn round trip on every tick.
  const localSidecarRef = useRef<boolean | null>(null);
  // True while the *sidecar* owns the microphone (as opposed to
  // MediaRecorder), so toggle()/cleanup know which one to shut down.
  const sidecarRecordingRef = useRef(false);
  // Why the sidecar declined, kept for the console so a failure there is
  // never silently reported as a getUserMedia problem.
  const sidecarErrorRef = useRef<string | null>(null);
  // Keep the latest onResult without re-creating callbacks each render.
  const onResultRef = useRef(onResult);
  onResultRef.current = onResult;

  const canRecord =
    typeof window.MediaRecorder !== "undefined" &&
    !!navigator.mediaDevices?.getUserMedia;
  const supported =
    canRecord || typeof window.hermesAPI?.startVoiceRecording === "function";

  const stopStream = useCallback(() => {
    streamRef.current?.getTracks().forEach((tr) => tr.stop());
    streamRef.current = null;
  }, []);

  // Transcribe the audio captured so far. `isFinal` marks the post-stop pass.
  const transcribeAccumulated = useCallback(
    async (isFinal: boolean): Promise<void> => {
      if (chunksRef.current.length === 0) return;
      if (!isFinal && inFlightRef.current) return; // skip overlapping interims
      inFlightRef.current = true;
      try {
        const type = recorderRef.current?.mimeType || "audio/webm";
        const blob = new Blob(chunksRef.current, { type });
        if (blob.size === 0) return;

        let wav: Uint8Array | null = null;
        try {
          wav = await decodeToWav16kMono(blob);
        } catch (error) {
          if (!isFinal) throw error;
        }
        const text = isFinal
          ? await window.hermesAPI.finishBrowserVoice(
              new Uint8Array(await blob.arrayBuffer()),
              blob.type,
              wav,
              profile,
            )
          : wav
            ? await window.hermesAPI.transcribeAudioLocal(wav, "ru")
            : "";

        // A late interim must not overwrite the final transcript.
        if (!isFinal && finalizingRef.current) return;
        if (isFinal || text) onResultRef.current(text, isFinal);
      } catch (e) {
        // Interim failures are transient — only surface the final one.
        if (isFinal) setError((e as Error).message || "Transcription failed.");
      } finally {
        inFlightRef.current = false;
      }
    },
    [profile],
  );

  /**
   * Opens the microphone. Some devices — notably laptops using Intel Smart
   * Sound Technology for their digital mic array — fail Chromium's default
   * getUserMedia call with NotReadableError ("Could not start audio
   * source"), because Chromium's built-in audio processing (echo
   * cancellation / noise suppression / auto gain control) can't negotiate
   * with that driver's own DSP pipeline, even though the OS and every
   * non-Chromium app can open the same device fine. Retrying once with that
   * processing explicitly turned off falls back to a plain, unprocessed
   * capture path that those drivers do support.
   */
  async function getMicStream(): Promise<MediaStream> {
    try {
      return await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (e) {
      const name = (e as { name?: string } | undefined)?.name;
      if (name !== "NotReadableError") throw e;
      return navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    }
  }

  const startMediaRecorder = useCallback(async () => {
    if (!canRecord) {
      setError("Voice input isn't available here.");
      return;
    }
    try {
      const stream = await getMicStream();
      streamRef.current = stream;
      chunksRef.current = [];
      finalizingRef.current = false;
      inFlightRef.current = false;
      const recorder = new MediaRecorder(stream);
      recorderRef.current = recorder;
      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      recorder.onstop = async () => {
        finalizingRef.current = true;
        // Keep only the pre-recording draft while the final result is pending.
        onResultRef.current("", false);
        if (liveTimerRef.current) {
          clearInterval(liveTimerRef.current);
          liveTimerRef.current = null;
        }
        stopStream();
        setRecording(false);
        setTranscribing(true);
        await transcribeAccumulated(true);
        recorderRef.current = null;
        chunksRef.current = [];
        setTranscribing(false);
      };
      // Timeslice so chunks accumulate; the interval re-transcribes them live.
      recorder.start(RECORDER_TIMESLICE_MS);
      liveTimerRef.current = setInterval(() => {
        void transcribeAccumulated(false);
      }, LIVE_INTERVAL_MS);
      setRecording(true);
      setError(null);
    } catch (e) {
      // Say what actually went wrong. The DOMException name is the only
      // signal the browser gives, and each one means something different:
      //
      // NotReadableError — the device exists and permission was granted, but
      // the OS still refused to open it. On Windows that is almost always an
      // endpoint-protection product denying the application access to sound
      // recording devices (Kaspersky's Host Intrusion Prevention does exactly
      // this to unsigned or unknown applications). No retry, no other capture
      // API and no audio format can get around it — only a policy change can
      // — so the message has to point at that instead of leaving the user to
      // debug an opaque "could not start audio source".
      const err = e as { name?: string; message?: string } | undefined;
      const name = err?.name;
      const detail = name
        ? `${name}${err?.message ? `: ${err.message}` : ""}`
        : String(e);
      if (sidecarErrorRef.current) {
        console.warn(
          "[voice] both capture paths failed; sidecar said:",
          sidecarErrorRef.current,
        );
      }
      if (name === "NotReadableError") setError(t("chat.voiceBlocked"));
      else if (name === "NotAllowedError" || name === "SecurityError")
        setError(t("chat.voiceDenied"));
      else if (name === "NotFoundError" || name === "OverconstrainedError")
        setError(t("chat.voiceNoDevice"));
      else setError(t("chat.voiceFailed", { detail }));
      setRecording(false);
    }
  }, [canRecord, stopStream, transcribeAccumulated, t]);

  /**
   * Preferred capture path: the microphone is opened by the bundled Rust
   * sidecar (cpal → WASAPI shared mode), not by Chromium.
   *
   * Chromium opens Windows capture devices in *raw* mode whenever it decides
   * no audio processing is needed, which Intel Smart Sound microphone arrays
   * reject outright (IAudioClient::Initialize → E_INVALIDARG), surfacing here
   * as "NotReadableError: Could not start audio source" even though the OS
   * and its own Voice Recorder can use the very same device. The sidecar asks
   * for the device the ordinary way, so that whole failure mode disappears —
   * and since it also runs GigaAM locally, nothing leaves the machine.
   *
   * Returns false when the sidecar isn't usable (not bundled, no device, or
   * it failed to start) so the caller can fall back to the browser paths.
   */
  const startSidecarRecording = useCallback(async (): Promise<boolean> => {
    if (localSidecarRef.current === false) return false;
    if (!window.hermesAPI?.startVoiceRecording) return false;
    const language = (navigator.language || "ru").split("-")[0];
    try {
      await window.hermesAPI.startVoiceRecording(language);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      if (/isn't bundled for this platform/.test(message)) {
        // Known-permanent: stop paying a failed spawn on every press.
        localSidecarRef.current = false;
      } else {
        sidecarErrorRef.current = message;
        console.warn("[voice] local sidecar could not record:", message);
      }
      return false;
    }
    localSidecarRef.current = true;
    sidecarRecordingRef.current = true;
    finalizingRef.current = false;
    inFlightRef.current = false;
    setRecording(true);
    setError(null);
    // Live interim transcripts: the sidecar re-runs GigaAM over everything
    // captured so far without interrupting the recording.
    liveTimerRef.current = setInterval(() => {
      if (finalizingRef.current || inFlightRef.current) return;
      inFlightRef.current = true;
      void window.hermesAPI
        .partialVoiceTranscript()
        .then((text) => {
          if (finalizingRef.current) return;
          if (text) onResultRef.current(text, false);
        })
        .catch(() => undefined) // interim failures are transient
        .finally(() => {
          inFlightRef.current = false;
        });
    }, LIVE_INTERVAL_MS);
    return true;
  }, []);

  /** Stops the sidecar recording and commits its final transcript. */
  const finishSidecarRecording = useCallback(async (): Promise<void> => {
    sidecarRecordingRef.current = false;
    finalizingRef.current = true;
    if (liveTimerRef.current) {
      clearInterval(liveTimerRef.current);
      liveTimerRef.current = null;
    }
    setRecording(false);
    setTranscribing(true);
    onResultRef.current("", false);
    try {
      const text = await window.hermesAPI.stopVoiceRecording(profile);
      onResultRef.current(text, true);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Transcription failed.");
    } finally {
      setTranscribing(false);
    }
  }, [profile]);

  const toggle = useCallback(() => {
    if (recording) {
      if (sidecarRecordingRef.current) {
        void finishSidecarRecording();
        return;
      }
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        recorderRef.current.stop(); // onstop runs the final transcription
      } else {
        setRecording(false);
      }
      return;
    }
    if (transcribing || startingRef.current) return;
    startingRef.current = true;
    setError(null);
    void (async () => {
      try {
        if (!(await startSidecarRecording())) await startMediaRecorder();
      } finally {
        startingRef.current = false;
      }
    })();
  }, [
    recording,
    transcribing,
    startMediaRecorder,
    startSidecarRecording,
    finishSidecarRecording,
  ]);

  // Tear down any live capture on unmount.
  useEffect(
    () => () => {
      if (liveTimerRef.current) clearInterval(liveTimerRef.current);
      if (sidecarRecordingRef.current) {
        sidecarRecordingRef.current = false;
        void window.hermesAPI?.cancelVoiceRecording?.().catch(() => undefined);
      }
      if (recorderRef.current && recorderRef.current.state !== "inactive") {
        try {
          recorderRef.current.onstop = null;
          recorderRef.current.stop();
        } catch {
          /* ignore */
        }
      }
      stopStream();
    },
    [stopStream],
  );

  return { supported, recording, transcribing, error, toggle };
}
