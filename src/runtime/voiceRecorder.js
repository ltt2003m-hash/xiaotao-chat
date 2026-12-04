// Pure ES Module voice input recorder with dual channels:
// 1. Backend MediaRecorder channel (audio/webm;codecs=opus -> audio/webm -> audio/mp4) for local Python SenseVoice ASR.
// 2. Native Browser SpeechRecognition fallback channel (zh-CN, interimResults: true).
// Safe to statically import in Node 22 headless environments (zero top-level DOM/Web API access).

const PREFERRED_AUDIO_MIME_TYPES = Object.freeze([
  'audio/webm;codecs=opus',
  'audio/webm',
  'audio/mp4',
  'audio/ogg;codecs=opus'
]);

const DEFAULT_MAX_RECORD_MS = 30000;

export function isMediaRecorderSupported() {
  return Boolean(
    typeof globalThis !== 'undefined' &&
      globalThis.navigator?.mediaDevices &&
      typeof globalThis.navigator.mediaDevices.getUserMedia === 'function' &&
      typeof globalThis.MediaRecorder === 'function'
  );
}

export function getSpeechRecognitionCtor() {
  if (typeof globalThis === 'undefined') return null;
  return globalThis.SpeechRecognition || globalThis.webkitSpeechRecognition || null;
}

export function isBrowserSpeechRecognitionSupported() {
  return typeof getSpeechRecognitionCtor() === 'function';
}

export function selectBestAudioMimeType() {
  if (typeof globalThis === 'undefined' || typeof globalThis.MediaRecorder !== 'function') {
    return '';
  }
  const MR = globalThis.MediaRecorder;
  if (typeof MR.isTypeSupported !== 'function') {
    return 'audio/webm';
  }
  for (const candidate of PREFERRED_AUDIO_MIME_TYPES) {
    try {
      if (MR.isTypeSupported(candidate)) {
        return candidate;
      }
    } catch {}
  }
  return '';
}

export function arrayBufferToBase64(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength === 0) return '';
  if (typeof globalThis.Buffer === 'function' && typeof globalThis.btoa !== 'function') {
    return globalThis.Buffer.from(arrayBuffer).toString('base64');
  }
  const bytes = new Uint8Array(arrayBuffer);
  const chunkSize = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  if (typeof globalThis.btoa === 'function') {
    return globalThis.btoa(binary);
  }
  if (typeof globalThis.Buffer === 'function') {
    return globalThis.Buffer.from(bytes).toString('base64');
  }
  return '';
}

async function blobToBase64(blob) {
  if (!blob) return '';
  if (typeof blob.arrayBuffer === 'function') {
    const buf = await blob.arrayBuffer();
    return arrayBufferToBase64(buf);
  }
  if (typeof globalThis.FileReader === 'function') {
    return new Promise((resolve, reject) => {
      const reader = new globalThis.FileReader();
      reader.onloadend = () => {
        const res = typeof reader.result === 'string' ? reader.result : '';
        const idx = res.indexOf(',');
        resolve(idx !== -1 ? res.slice(idx + 1) : res);
      };
      reader.onerror = () => reject(reader.error || new Error('blob_read_failed'));
      reader.readAsDataURL(blob);
    });
  }
  return '';
}

function mapMediaError(err) {
  const name = String(err?.name || '');
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return {
      reason: 'permission_denied',
      message: '麦克风权限被拒绝，请在浏览器地址栏允许麦克风访问后再试。'
    };
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return {
      reason: 'device_not_found',
      message: '未检测到可用麦克风设备。'
    };
  }
  return {
    reason: 'media_error',
    message: err?.message || '无法启动麦克风录音，请检查设备与权限。'
  };
}

function mapSpeechError(code) {
  switch (String(code || '')) {
    case 'not-allowed':
    case 'service-not-allowed':
      return '麦克风或浏览器语音识别权限未开启。';
    case 'no-speech':
      return '没有听到说话声，可以再点一次试试。';
    case 'audio-capture':
      return '未检测到可用麦克风设备。';
    case 'network':
      return '浏览器语音识别网络受限，可配置本地语音后端或直接打字输入。';
    case 'aborted':
      return '';
    default:
      return '语音识别未完成，可以再试一次或直接打字输入。';
  }
}

export function createVoiceRecorder({
  maxDurationMs = DEFAULT_MAX_RECORD_MS,
  onStateChange = () => {},
  onAutoStop = () => {},
  onInterimTranscript = () => {},
  onTranscript = () => {},
  onError = () => {}
} = {}) {
  let mode = 'idle'; // 'idle' | 'recording_backend' | 'recognizing_browser'
  let mediaStream = null;
  let mediaRecorder = null;
  let audioChunks = [];
  let recordStartedAt = 0;
  let recordMimeType = '';
  let maxDurationTimer = null;
  let pendingStopPromise = null;
  let stopResolver = null;
  let cancelledBackend = false;
  let backendSeq = 0;

  let recognition = null;
  let browserSeq = 0;
  let browserSession = null;

  function finalizeBrowserSession(transcript = '', { cancelled = false } = {}) {
    const session = browserSession;
    if (!session) return;
    browserSession = null;
    if (session.stopTimer !== null) {
      clearTimeout(session.stopTimer);
      session.stopTimer = null;
    }
    try {
      onInterimTranscript('');
    } catch {}
    if (cancelled) {
      session.delivered = true;
      if (session.resolveStop) {
        const resolver = session.resolveStop;
        session.resolveStop = null;
        resolver({
          ok: false,
          cancelled: true,
          channel: 'browser',
          transcript: ''
        });
      }
      return;
    }
    const finalText = String(transcript || session.latestTranscript || '').trim();
    const wasDelivered = Boolean(session.delivered);
    if (session.resolveStop) {
      const resolver = session.resolveStop;
      session.resolveStop = null;
      session.delivered = true;
      resolver({
        ok: Boolean(finalText),
        channel: 'browser',
        transcript: finalText,
        alreadyDelivered: wasDelivered
      });
    } else if (finalText && !wasDelivered) {
      session.delivered = true;
      try {
        onTranscript(finalText);
      } catch {}
    }
  }

  function setMode(nextMode) {
    if (mode === nextMode) return;
    mode = nextMode;
    try {
      onStateChange({ mode, recording: mode !== 'idle' });
    } catch {}
  }

  function clearMaxTimer() {
    if (maxDurationTimer !== null) {
      clearTimeout(maxDurationTimer);
      maxDurationTimer = null;
    }
  }

  function releaseMediaTracks() {
    if (mediaStream) {
      try {
        for (const track of mediaStream.getTracks()) {
          try {
            track.stop();
          } catch {}
        }
      } catch {}
      mediaStream = null;
    }
  }

  function cleanupBackendRefs({ cancelPendingStop = false } = {}) {
    const pendingResolver = cancelPendingStop ? stopResolver : null;
    clearMaxTimer();
    releaseMediaTracks();
    if (mediaRecorder) {
      try {
        mediaRecorder.ondataavailable = null;
        mediaRecorder.onerror = null;
        mediaRecorder.onstop = null;
      } catch {}
    }
    mediaRecorder = null;
    audioChunks = [];
    recordStartedAt = 0;
    recordMimeType = '';
    pendingStopPromise = null;
    stopResolver = null;
    cancelledBackend = false;
    if (pendingResolver) {
      pendingResolver({
        ok: false,
        cancelled: true,
        audioBase64: '',
        mimeType: '',
        durationMs: 0
      });
    }
  }

  async function startBackendRecording({ maxDurationMs: overrideMaxMs } = {}) {
    if (!isMediaRecorderSupported()) {
      return {
        ok: false,
        reason: 'media_recorder_unsupported',
        message: '当前浏览器不支持麦克风录音，将尝试切换浏览器语音识别。'
      };
    }

    if (browserSession) {
      finalizeBrowserSession('', { cancelled: true });
    }
    if (mode === 'recognizing_browser' || recognition) {
      stopBrowserRecognition({ cancel: true });
    } else if (mode === 'recording_backend') {
      cancelBackendRecording();
    }

    const mySeq = ++backendSeq;
    let stream = null;
    try {
      stream = await globalThis.navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        }
      });
    } catch (err) {
      if (mySeq !== backendSeq) {
        return { ok: false, cancelled: true, reason: 'cancelled' };
      }
      const mapped = mapMediaError(err);
      return { ok: false, ...mapped };
    }

    if (mySeq !== backendSeq) {
      try {
        for (const track of stream.getTracks()) {
          try {
            track.stop();
          } catch {}
        }
      } catch {}
      return { ok: false, cancelled: true, reason: 'cancelled' };
    }

    const chosenMime = selectBestAudioMimeType();
    let recorder = null;
    try {
      recorder = chosenMime
        ? new globalThis.MediaRecorder(stream, { mimeType: chosenMime })
        : new globalThis.MediaRecorder(stream);
    } catch (err) {
      try {
        for (const track of stream.getTracks()) track.stop();
      } catch {}
      return {
        ok: false,
        reason: 'media_recorder_init_failed',
        message: err?.message || '录音器初始化失败'
      };
    }

    mediaStream = stream;
    mediaRecorder = recorder;
    audioChunks = [];
    recordStartedAt = Date.now();
    recordMimeType = recorder.mimeType || chosenMime || 'audio/webm';
    pendingStopPromise = null;
    stopResolver = null;
    cancelledBackend = false;

    recorder.ondataavailable = (evt) => {
      if (mediaRecorder !== recorder) return;
      if (evt?.data && evt.data.size > 0) {
        audioChunks.push(evt.data);
      }
    };

    recorder.onerror = () => {
      if (mediaRecorder !== recorder) return;
      const resolver = stopResolver;
      cleanupBackendRefs();
      setMode('idle');
      if (resolver) {
        resolver({
          ok: false,
          reason: 'recorder_error',
          audioBase64: '',
          mimeType: '',
          durationMs: 0,
          message: '录音过程中发生错误'
        });
      }
    };

    recorder.onstop = async () => {
      if (mediaRecorder !== recorder) return;
      const wasCancelled = cancelledBackend;
      const chunks = audioChunks.slice();
      const durationMs = Math.max(0, Date.now() - recordStartedAt);
      const mimeType = recordMimeType || 'audio/webm';
      const resolver = stopResolver;

      cleanupBackendRefs();
      setMode('idle');

      if (wasCancelled) {
        if (resolver) {
          resolver({
            ok: false,
            cancelled: true,
            audioBase64: '',
            mimeType,
            durationMs
          });
        }
        return;
      }

      try {
        const blob = new globalThis.Blob(chunks, { type: mimeType });
        const audioBase64 = await blobToBase64(blob);
        const result = {
          ok: Boolean(audioBase64),
          audioBase64,
          mimeType,
          durationMs
        };
        if (resolver) {
          resolver(result);
        }
      } catch (err) {
        if (resolver) {
          resolver({
            ok: false,
            reason: 'encode_failed',
            audioBase64: '',
            mimeType,
            durationMs,
            message: err?.message || '音频编码失败'
          });
        }
      }
    };

    try {
      recorder.start(250);
    } catch (err) {
      cleanupBackendRefs();
      return {
        ok: false,
        reason: 'recorder_start_failed',
        message: err?.message || '无法开始录音'
      };
    }

    setMode('recording_backend');

    const limitMs = Math.max(1000, Number(overrideMaxMs) || maxDurationMs || DEFAULT_MAX_RECORD_MS);
    maxDurationTimer = setTimeout(() => {
      maxDurationTimer = null;
      if (mode === 'recording_backend' && mediaRecorder === recorder) {
        stopBackendRecording()
          .then((result) => {
            try {
              onAutoStop({ ...result, autoStopped: true });
            } catch {}
          })
          .catch(() => {});
      }
    }, limitMs);

    return { ok: true, mimeType: recordMimeType };
  }

  function stopBackendRecording() {
    if (pendingStopPromise) {
      return pendingStopPromise;
    }
    if (mode !== 'recording_backend' || !mediaRecorder) {
      backendSeq += 1;
      cleanupBackendRefs();
      setMode('idle');
      return Promise.resolve({
        ok: false,
        reason: 'not_recording',
        audioBase64: '',
        mimeType: '',
        durationMs: 0
      });
    }

    clearMaxTimer();
    if (mediaRecorder.state === 'inactive') {
      cleanupBackendRefs();
      setMode('idle');
      return Promise.resolve({
        ok: false,
        reason: 'already_inactive',
        audioBase64: '',
        mimeType: '',
        durationMs: 0
      });
    }

    let resolveStop = null;
    const stopPromise = new Promise((resolve) => {
      resolveStop = resolve;
    });
    pendingStopPromise = stopPromise;
    stopResolver = resolveStop;

    try {
      mediaRecorder.stop();
    } catch {
      cleanupBackendRefs();
      setMode('idle');
      resolveStop({
        ok: false,
        reason: 'stop_failed',
        audioBase64: '',
        mimeType: '',
        durationMs: 0
      });
    }

    return stopPromise;
  }

  function cancelBackendRecording() {
    backendSeq += 1;
    if (mode !== 'recording_backend') {
      releaseMediaTracks();
      return;
    }
    cancelledBackend = true;
    clearMaxTimer();
    const rec = mediaRecorder;
    cleanupBackendRefs({ cancelPendingStop: true });
    setMode('idle');
    if (rec && rec.state !== 'inactive') {
      try {
        rec.stop();
      } catch {}
    }
  }

  function startBrowserRecognition({
    lang = 'zh-CN',
    interimResults = true,
    onInterim = () => {},
    onTranscript = () => {},
    onError = () => {},
    onEnd = () => {}
  } = {}) {
    const SpeechRecCtor = getSpeechRecognitionCtor();
    if (typeof SpeechRecCtor !== 'function') {
      return {
        ok: false,
        reason: 'speech_recognition_unsupported',
        message: '当前浏览器不支持原生语音识别，可配置本地语音后端或直接打字输入。'
      };
    }

    backendSeq += 1;
    if (mode === 'recording_backend') {
      cancelBackendRecording();
    } else if (mode === 'recognizing_browser' || recognition) {
      stopBrowserRecognition({ cancel: true });
    }

    let rec = null;
    try {
      rec = new SpeechRecCtor();
      rec.lang = lang;
      rec.interimResults = Boolean(interimResults);
      rec.continuous = false;
      rec.maxAlternatives = 1;
    } catch (err) {
      return {
        ok: false,
        reason: 'speech_recognition_init_failed',
        message: err?.message || '无法初始化浏览器语音识别'
      };
    }

    const myBrowserSeq = ++browserSeq;
    let latestTranscript = '';
    let delivered = false;

    const deliverTranscript = (text) => {
      const cleaned = typeof text === 'string' ? text.trim() : '';
      if (!cleaned || delivered) return;
      delivered = true;
      try {
        onTranscript(cleaned);
      } catch {}
    };

    rec.onresult = (event) => {
      if (myBrowserSeq !== browserSeq) return;
      if (!event?.results) return;
      let finalText = '';
      let interimText = '';
      for (let i = 0; i < event.results.length; i += 1) {
        const res = event.results[i];
        const seg = res?.[0]?.transcript || '';
        if (res.isFinal) {
          finalText += seg;
        } else {
          interimText += seg;
        }
      }
      const combined = (finalText || interimText).trim();
      if (combined) {
        latestTranscript = combined;
      }
      if (interimText.trim()) {
        try {
          onInterim(combined);
        } catch {}
      }
      if (finalText.trim()) {
        deliverTranscript(finalText);
      }
    };

    rec.onerror = (event) => {
      if (myBrowserSeq !== browserSeq) return;
      const errCode = event?.error || 'unknown';
      const message = mapSpeechError(errCode);
      if (message) {
        try {
          onError({ code: errCode, message });
        } catch {}
      }
    };

    rec.onend = () => {
      if (myBrowserSeq !== browserSeq) return;
      if (recognition === rec) {
        recognition = null;
      }
      if (mode === 'recognizing_browser') {
        setMode('idle');
      }
      if (!delivered && latestTranscript) {
        deliverTranscript(latestTranscript);
      }
      try {
        onEnd({ transcript: latestTranscript });
      } catch {}
    };

    recognition = rec;
    try {
      rec.start();
    } catch (err) {
      if (myBrowserSeq === browserSeq) {
        browserSeq += 1;
      }
      if (recognition === rec) {
        recognition = null;
      }
      try {
        rec.onresult = null;
        rec.onerror = null;
        rec.onend = null;
      } catch {}
      return {
        ok: false,
        reason: 'speech_recognition_start_failed',
        message: err?.message || '无法启动浏览器语音识别'
      };
    }

    setMode('recognizing_browser');
    return { ok: true };
  }

  function stopBrowserRecognition({ cancel = false } = {}) {
    const rec = recognition;
    if (cancel) {
      browserSeq += 1;
      recognition = null;
      if (rec) {
        try {
          rec.onresult = null;
          rec.onerror = null;
          rec.onend = null;
        } catch {}
        try {
          if (typeof rec.abort === 'function') {
            rec.abort();
          } else if (typeof rec.stop === 'function') {
            rec.stop();
          }
        } catch {
          try {
            rec.stop?.();
          } catch {}
        }
      }
      if (mode === 'recognizing_browser') {
        setMode('idle');
      }
      return;
    }

    if (rec) {
      try {
        rec.stop();
      } catch {
        try {
          rec.abort();
        } catch {}
      }
    }
    if (!rec && mode === 'recognizing_browser') {
      setMode('idle');
    }
  }

  async function start({
    preferredChannel = 'backend',
    lang = 'zh-CN',
    interimResults = true,
    maxDurationMs: overrideMaxMs
  } = {}) {
    if (preferredChannel === 'backend') {
      const res = await startBackendRecording({ maxDurationMs: overrideMaxMs });
      if (res.ok) {
        return { ok: true, channel: 'backend', mimeType: res.mimeType };
      }
      if (res.reason !== 'media_recorder_unsupported') {
        return { ok: false, channel: 'backend', ...res };
      }
      // Fall through to native browser SpeechRecognition when MediaRecorder is unavailable
    }

    if (browserSession) {
      finalizeBrowserSession('', { cancelled: true });
    }
    const session = {
      latestTranscript: '',
      delivered: false,
      manualStop: false,
      resolveStop: null,
      stopPromise: null,
      stopTimer: null
    };
    browserSession = session;

    const res = startBrowserRecognition({
      lang,
      interimResults,
      onInterim: (text) => {
        if (browserSession !== session) return;
        session.latestTranscript = text;
        try {
          onInterimTranscript(text);
        } catch {}
      },
      onTranscript: (text) => {
        if (browserSession !== session) return;
        session.latestTranscript = text;
        if (!session.manualStop && !session.delivered) {
          session.delivered = true;
          try {
            onTranscript(text);
          } catch {}
        }
      },
      onError: (err) => {
        if (browserSession !== session) return;
        try {
          onError(err);
        } catch {}
      },
      onEnd: ({ transcript }) => {
        if (browserSession === session) {
          finalizeBrowserSession(transcript);
        }
      }
    });

    if (!res.ok) {
      if (browserSession === session) {
        browserSession = null;
      }
      return { ok: false, channel: 'browser', ...res };
    }
    return { ok: true, channel: 'browser' };
  }

  async function stop() {
    if (mode === 'recording_backend') {
      const res = await stopBackendRecording();
      return { ...res, channel: 'backend' };
    }
    backendSeq += 1;
    if (mode === 'recognizing_browser') {
      if (browserSession) {
        const session = browserSession;
        if (session.stopPromise) {
          return session.stopPromise;
        }
        session.manualStop = true;
        session.stopPromise = new Promise((resolve) => {
          session.resolveStop = resolve;
          session.stopTimer = setTimeout(() => {
            if (browserSession === session) {
              stopBrowserRecognition({ cancel: true });
              finalizeBrowserSession(session.latestTranscript);
            }
          }, 350);
          stopBrowserRecognition({ cancel: false });
        });
        return session.stopPromise;
      }
      stopBrowserRecognition({ cancel: true });
      return { ok: false, channel: 'browser', transcript: '' };
    }
    if (browserSession) {
      const session = browserSession;
      if (session.stopPromise) {
        return session.stopPromise;
      }
      session.stopPromise = new Promise((resolve) => {
        session.resolveStop = resolve;
        finalizeBrowserSession(session.latestTranscript);
      });
      return session.stopPromise;
    }
    return {
      ok: false,
      channel: 'idle',
      reason: 'not_recording',
      transcript: '',
      audioBase64: ''
    };
  }

  function getMode() {
    return mode;
  }

  function isRecording() {
    return mode !== 'idle';
  }

  function dispose() {
    backendSeq += 1;
    if (browserSession) {
      finalizeBrowserSession('', { cancelled: true });
    }
    cancelBackendRecording();
    stopBrowserRecognition({ cancel: true });
    cleanupBackendRefs({ cancelPendingStop: true });
    setMode('idle');
  }

  return {
    start,
    stop,
    startBackendRecording,
    stopBackendRecording,
    cancelBackendRecording,
    startBrowserRecognition,
    stopBrowserRecognition,
    getMode,
    isRecording,
    dispose
  };
}
