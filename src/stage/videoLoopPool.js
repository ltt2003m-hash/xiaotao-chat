/**
 * Lazy-loadable P1 dual-video loop pool for optional state-bound avatar loops.
 * Pure slot selector is Node 22 safe; DOM pool uses requestVideoFrameCallback
 * with zero-black-frame opacity crossfade and silent P0 canvas fallback.
 */

export const VIDEO_LOOP_SLOTS = Object.freeze(['idle', 'thinking', 'speaking', 'happy']);

const DEFAULT_FRAME_TIMEOUT_MS = 450;
const DEFAULT_CROSSFADE_MS = 240;
const DEFAULT_PAUSE_DELAY_MS = 260;

function parsePositiveMs(val, fallback) {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return val;
  }
  return fallback;
}

function isBlobLike(val) {
  if (!val || typeof val !== 'object') return false;
  if (typeof Blob !== 'undefined' && val instanceof Blob) return true;
  return typeof val.size === 'number' && typeof val.type === 'string' && typeof val.arrayBuffer === 'function';
}

/**
 * Pure state-to-slot resolver.
 * Reacting states intentionally do NOT fall back to idle so P0 touch choreography stays visible.
 */
export function resolveVideoLoopSlot(fsmState, availableSlots) {
  const avail = availableSlots && typeof availableSlots === 'object' ? availableSlots : {};
  const has = (slot) => Boolean(avail[slot]);
  const state = typeof fsmState === 'string' ? fsmState.trim().toLowerCase() : 'idle';

  if (state === 'thinking') {
    if (has('thinking')) return 'thinking';
    if (has('idle')) return 'idle';
    return null;
  }

  if (state === 'speaking') {
    if (has('speaking')) return 'speaking';
    if (has('idle')) return 'idle';
    return null;
  }

  if (state === 'happy' || state === 'reacting' || state.startsWith('reacting:')) {
    return has('happy') ? 'happy' : null;
  }

  return has('idle') ? 'idle' : null;
}

function safeCreateObjectUrl(blob) {
  try {
    if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
      return URL.createObjectURL(blob);
    }
  } catch {
    // Ignore in environments without object URL support
  }
  return null;
}

function safeRevokeObjectUrl(url) {
  if (!url) return;
  try {
    if (typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      URL.revokeObjectURL(url);
    }
  } catch {
    // Ignore cleanup errors
  }
}

function configureVideoElement(video, crossfadeMs, reducedMotion) {
  video.muted = true;
  video.defaultMuted = true;
  video.playsInline = true;
  video.loop = true;
  video.preload = 'auto';
  video.tabIndex = -1;
  if (typeof video.setAttribute === 'function') {
    video.setAttribute('muted', '');
    video.setAttribute('playsinline', '');
    video.setAttribute('aria-hidden', 'true');
  }
  if (!video.dataset) {
    video.dataset = {};
  }
  if (!video.style) {
    video.style = {};
  }
  video.style.position = 'absolute';
  video.style.inset = '0';
  video.style.width = '100%';
  video.style.height = '100%';
  video.style.objectFit = 'cover';
  video.style.pointerEvents = 'none';
  video.style.opacity = '0';
  video.style.borderRadius = '0px';
  video.style.transitionProperty = 'opacity';
  video.style.transitionDuration = reducedMotion ? '0ms' : `${crossfadeMs}ms`;
  video.style.transitionTimingFunction = 'ease';
  return video;
}

export function createVideoLoopPool(containerEl, options = {}) {
  const frameTimeoutMs = parsePositiveMs(options?.frameTimeoutMs, DEFAULT_FRAME_TIMEOUT_MS);
  const crossfadeMs = parsePositiveMs(options?.crossfadeMs, DEFAULT_CROSSFADE_MS);
  const pauseDelayMs = parsePositiveMs(options?.pauseDelayMs, DEFAULT_PAUSE_DELAY_MS);
  const createVideoOpt = typeof options?.createVideo === 'function' ? options.createVideo : null;

  let transitionSeq = 0;
  let activeIndex = -1;
  let activeSlot = null;
  let activeUrl = null;
  let lastFsmState = 'idle';
  let reducedMotion = Boolean(options?.reducedMotion);
  let disposed = false;
  let pauseTimerId = null;

  const activeWaitCancels = new Set();
  const clipUrls = Object.create(null);
  const ownedSlotUrls = Object.create(null);
  const allOwnedUrls = new Set();

  let wrapperEl = null;
  const slots = [];
  const slotSeq = [0, 0];

  // Mount dual stacked <video> overlay when container + element factory exist
  const doc = containerEl?.ownerDocument || (typeof document !== 'undefined' ? document : null);
  const canCreateDom = Boolean(containerEl) && (Boolean(createVideoOpt) || Boolean(doc && typeof doc.createElement === 'function'));

  if (canCreateDom) {
    if (doc && typeof doc.createElement === 'function') {
      wrapperEl = doc.createElement('div');
      wrapperEl.className = 'livephoto-video-pool';
      if (typeof wrapperEl.setAttribute === 'function') {
        wrapperEl.setAttribute('data-role', 'video-loop-pool');
      }
      if (!wrapperEl.style) wrapperEl.style = {};
      wrapperEl.style.position = 'absolute';
      wrapperEl.style.inset = '0';
      wrapperEl.style.width = '100%';
      wrapperEl.style.height = '100%';
      wrapperEl.style.pointerEvents = 'none';
      wrapperEl.style.overflow = 'hidden';
      wrapperEl.style.borderRadius = 'inherit';
      wrapperEl.style.zIndex = '2';
    }

    const mountTarget = wrapperEl || containerEl;
    for (let i = 0; i < 2; i += 1) {
      const video = createVideoOpt ? createVideoOpt(i) : doc.createElement('video');
      if (video) {
        configureVideoElement(video, crossfadeMs, reducedMotion);
        slots.push(video);
        if (typeof mountTarget.appendChild === 'function') {
          mountTarget.appendChild(video);
        }
      }
    }

    if (wrapperEl && typeof containerEl.appendChild === 'function') {
      containerEl.appendChild(wrapperEl);
    }
  }

  function clearPauseTimer() {
    if (pauseTimerId !== null) {
      clearTimeout(pauseTimerId);
      pauseTimerId = null;
    }
  }

  function cancelPendingWaits() {
    for (const cancel of activeWaitCancels) {
      try { cancel(); } catch {}
    }
    activeWaitCancels.clear();
  }

  function detachUrlFromVideos(url) {
    if (!url) return;
    for (let i = 0; i < slots.length; i += 1) {
      const v = slots[i];
      if (v.dataset?.clipUrl === url || v.src === url) {
        slotSeq[i] = 0;
        try { v.pause?.(); } catch {}
        v.style.opacity = '0';
        v.style.zIndex = '1';
        if (typeof v.removeAttribute === 'function') {
          v.removeAttribute('src');
        }
        v.src = '';
        if (v.dataset) v.dataset.clipUrl = '';
      }
    }
  }

  function scheduleOldPause(video, videoIdx, seqToken) {
    clearPauseTimer();
    pauseTimerId = setTimeout(() => {
      pauseTimerId = null;
      if (disposed) return;
      if (seqToken !== transitionSeq) return;
      if (activeIndex !== videoIdx) {
        try { video.pause?.(); } catch {}
      }
    }, pauseDelayMs);
  }

  function fallbackToP0(seqToken) {
    if (seqToken !== transitionSeq) return;
    clearPauseTimer();
    for (let i = 0; i < slots.length; i += 1) {
      const v = slots[i];
      slotSeq[i] = 0;
      v.style.opacity = '0';
      v.style.zIndex = '1';
      try { v.pause?.(); } catch {}
    }
    activeIndex = -1;
    activeSlot = null;
    activeUrl = null;
  }

  function waitForFirstFrame(video) {
    return new Promise((resolve) => {
      let settled = false;
      let timerId = null;
      let rvfcHandle = null;

      const cleanup = () => {
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
        if (rvfcHandle !== null && typeof video.cancelVideoFrameCallback === 'function') {
          try { video.cancelVideoFrameCallback(rvfcHandle); } catch {}
          rvfcHandle = null;
        }
        if (typeof video.removeEventListener === 'function') {
          video.removeEventListener('loadeddata', onReady);
          video.removeEventListener('canplay', onReady);
          video.removeEventListener('error', onError);
        }
        activeWaitCancels.delete(cancel);
      };

      const done = (ok) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(Boolean(ok));
      };

      const cancel = () => done(false);
      const onReady = () => done(true);
      const onError = () => done(false);

      activeWaitCancels.add(cancel);

      if (typeof video.addEventListener === 'function') {
        video.addEventListener('error', onError);
      }

      timerId = setTimeout(() => {
        const ready = typeof video.readyState === 'number' && video.readyState >= 2;
        done(ready);
      }, frameTimeoutMs);

      if (typeof video.requestVideoFrameCallback === 'function') {
        try {
          rvfcHandle = video.requestVideoFrameCallback(() => done(true));
        } catch {
          if (typeof video.readyState === 'number' && video.readyState >= 2) {
            done(true);
          } else if (typeof video.addEventListener === 'function') {
            video.addEventListener('loadeddata', onReady);
            video.addEventListener('canplay', onReady);
          }
        }
      } else if (typeof video.readyState === 'number' && video.readyState >= 2) {
        done(true);
      } else if (typeof video.addEventListener === 'function') {
        video.addEventListener('loadeddata', onReady);
        video.addEventListener('canplay', onReady);
      }
    });
  }

  return {
    setClips(slotMap) {
      if (disposed) return;
      const incoming = slotMap && typeof slotMap === 'object' ? slotMap : {};
      const urlsToRevoke = [];
      const changedOldUrls = new Set();
      let anySlotModified = false;

      for (const slot of VIDEO_LOOP_SLOTS) {
        const val = incoming[slot];
        const prevUrl = clipUrls[slot] || null;
        const prevOwned = ownedSlotUrls[slot];

        if (isBlobLike(val)) {
          const nextUrl = safeCreateObjectUrl(val);
          if (prevOwned) {
            urlsToRevoke.push(prevOwned);
            delete ownedSlotUrls[slot];
            allOwnedUrls.delete(prevOwned);
          }
          if (nextUrl) {
            ownedSlotUrls[slot] = nextUrl;
            allOwnedUrls.add(nextUrl);
            clipUrls[slot] = nextUrl;
          } else {
            delete clipUrls[slot];
          }
        } else if (typeof val === 'string' && val.trim()) {
          if (prevOwned) {
            urlsToRevoke.push(prevOwned);
            delete ownedSlotUrls[slot];
            allOwnedUrls.delete(prevOwned);
          }
          clipUrls[slot] = val.trim();
        } else {
          if (prevOwned) {
            urlsToRevoke.push(prevOwned);
            delete ownedSlotUrls[slot];
            allOwnedUrls.delete(prevOwned);
          }
          delete clipUrls[slot];
        }

        const nextSlotUrl = clipUrls[slot] || null;
        if (prevUrl !== nextSlotUrl) {
          anySlotModified = true;
          if (prevUrl) {
            changedOldUrls.add(prevUrl);
          }
        }
      }

      if (anySlotModified || urlsToRevoke.length > 0 || activeWaitCancels.size > 0) {
        transitionSeq += 1;
        cancelPendingWaits();
        clearPauseTimer();
        for (let i = 0; i < slots.length; i += 1) {
          if (i !== activeIndex && slots[i]) {
            slotSeq[i] = 0;
            try { slots[i].pause?.(); } catch {}
            slots[i].style.opacity = '0';
            slots[i].style.zIndex = '1';
          }
        }
      }

      for (const oldUrl of urlsToRevoke) {
        detachUrlFromVideos(oldUrl);
        safeRevokeObjectUrl(oldUrl);
      }

      for (const oldUrl of changedOldUrls) {
        for (let i = 0; i < slots.length; i += 1) {
          if (i === activeIndex) continue;
          const v = slots[i];
          if (v && (v.dataset?.clipUrl === oldUrl || v.src === oldUrl)) {
            slotSeq[i] = 0;
            try { v.pause?.(); } catch {}
            v.style.opacity = '0';
            v.style.zIndex = '1';
            if (typeof v.removeAttribute === 'function') {
              v.removeAttribute('src');
            }
            v.src = '';
            if (v.dataset) v.dataset.clipUrl = '';
          }
        }
      }

      // If active slot was removed or changed URL, reset cleanly to P0 until next setState
      if (activeSlot && clipUrls[activeSlot] !== activeUrl) {
        clearPauseTimer();
        for (let i = 0; i < slots.length; i += 1) {
          const v = slots[i];
          slotSeq[i] = 0;
          v.style.opacity = '0';
          v.style.zIndex = '1';
          try { v.pause?.(); } catch {}
        }
        activeIndex = -1;
        activeSlot = null;
        activeUrl = null;
      }
    },

    async setState(fsmState) {
      lastFsmState = typeof fsmState === 'string' ? fsmState : 'idle';

      if (disposed || reducedMotion) {
        transitionSeq += 1;
        cancelPendingWaits();
        clearPauseTimer();
        for (let i = 0; i < slots.length; i += 1) {
          const v = slots[i];
          slotSeq[i] = 0;
          v.style.opacity = '0';
          v.style.zIndex = '1';
          try { v.pause?.(); } catch {}
        }
        activeIndex = -1;
        activeSlot = null;
        activeUrl = null;
        return false;
      }

      const availableMap = Object.create(null);
      for (const s of VIDEO_LOOP_SLOTS) {
        availableMap[s] = Boolean(clipUrls[s]);
      }

      const targetSlot = resolveVideoLoopSlot(lastFsmState, availableMap);
      if (!targetSlot) {
        const mySeq = ++transitionSeq;
        cancelPendingWaits();
        clearPauseTimer();
        for (let i = 0; i < slots.length; i += 1) {
          if (i !== activeIndex && slots[i]) {
            slotSeq[i] = 0;
            try { slots[i].pause?.(); } catch {}
            slots[i].style.opacity = '0';
            slots[i].style.zIndex = '1';
          }
        }
        if (activeIndex !== -1 && slots[activeIndex]) {
          const oldIdx = activeIndex;
          const oldVideo = slots[oldIdx];
          slotSeq[oldIdx] = 0;
          oldVideo.style.opacity = '0';
          activeIndex = -1;
          activeSlot = null;
          activeUrl = null;
          scheduleOldPause(oldVideo, oldIdx, mySeq);
        } else {
          activeIndex = -1;
          activeSlot = null;
          activeUrl = null;
        }
        return false;
      }

      if (slots.length < 2) {
        return false;
      }

      const targetUrl = clipUrls[targetSlot];

      // Fast path if exact slot and URL are already playing visibly — cancel any in-flight transition first
      if (
        activeIndex !== -1 &&
        activeSlot === targetSlot &&
        activeUrl === targetUrl &&
        !slots[activeIndex].paused
      ) {
        const mySeq = ++transitionSeq;
        cancelPendingWaits();
        clearPauseTimer();
        slotSeq[activeIndex] = mySeq;
        slots[activeIndex].style.opacity = '1';
        slots[activeIndex].style.zIndex = '2';
        const otherIdx = activeIndex === 0 ? 1 : 0;
        slotSeq[otherIdx] = 0;
        if (slots[otherIdx]) {
          try { slots[otherIdx].pause?.(); } catch {}
          slots[otherIdx].style.opacity = '0';
          slots[otherIdx].style.zIndex = '1';
        }
        return true;
      }

      const mySeq = ++transitionSeq;
      cancelPendingWaits();
      clearPauseTimer();

      const nextIdx = activeIndex === 0 ? 1 : 0;
      const prevIdx = activeIndex;
      for (let i = 0; i < slots.length; i += 1) {
        if (i !== activeIndex && i !== nextIdx && slots[i]) {
          slotSeq[i] = 0;
          try { slots[i].pause?.(); } catch {}
          slots[i].style.opacity = '0';
          slots[i].style.zIndex = '1';
        }
      }
      const nextVideo = slots[nextIdx];
      slotSeq[nextIdx] = mySeq;

      nextVideo.style.opacity = '0';
      nextVideo.style.zIndex = '2';
      if (prevIdx !== -1 && slots[prevIdx]) {
        slots[prevIdx].style.zIndex = '1';
      }

      if (nextVideo.dataset.clipUrl !== targetUrl) {
        nextVideo.dataset.clipUrl = targetUrl;
        nextVideo.src = targetUrl;
        try { nextVideo.load?.(); } catch {}
      }

      let playOk = true;
      try {
        const playResult = nextVideo.play?.();
        if (playResult && typeof playResult.then === 'function') {
          await playResult;
        }
      } catch {
        playOk = false;
      }

      if (disposed || reducedMotion || mySeq !== transitionSeq) {
        if (
          disposed ||
          reducedMotion ||
          (activeIndex !== nextIdx && (slotSeq[nextIdx] === mySeq || slotSeq[nextIdx] === 0))
        ) {
          try { nextVideo.pause?.(); } catch {}
          nextVideo.style.opacity = '0';
          nextVideo.style.zIndex = '1';
        }
        return false;
      }

      if (!playOk) {
        fallbackToP0(mySeq);
        return false;
      }

      const frameReady = await waitForFirstFrame(nextVideo);

      if (disposed || reducedMotion || mySeq !== transitionSeq) {
        if (
          disposed ||
          reducedMotion ||
          (activeIndex !== nextIdx && (slotSeq[nextIdx] === mySeq || slotSeq[nextIdx] === 0))
        ) {
          try { nextVideo.pause?.(); } catch {}
          nextVideo.style.opacity = '0';
          nextVideo.style.zIndex = '1';
        }
        return false;
      }

      if (!frameReady) {
        fallbackToP0(mySeq);
        return false;
      }

      // Guard against mid-flight clip URL swap or detachment before revealing frame
      if (clipUrls[targetSlot] !== targetUrl || nextVideo.dataset?.clipUrl !== targetUrl) {
        if (activeIndex !== nextIdx && (slotSeq[nextIdx] === mySeq || slotSeq[nextIdx] === 0)) {
          slotSeq[nextIdx] = 0;
          try { nextVideo.pause?.(); } catch {}
          nextVideo.style.opacity = '0';
          nextVideo.style.zIndex = '1';
        }
        return false;
      }

      nextVideo.style.opacity = '1';
      activeIndex = nextIdx;
      activeSlot = targetSlot;
      activeUrl = targetUrl;

      if (prevIdx !== -1 && prevIdx !== nextIdx && slots[prevIdx]) {
        const prevVideo = slots[prevIdx];
        slotSeq[prevIdx] = 0;
        prevVideo.style.opacity = '0';
        scheduleOldPause(prevVideo, prevIdx, mySeq);
      }

      return true;
    },

    setReducedMotion(reduced) {
      reducedMotion = Boolean(reduced);
      const dur = reducedMotion ? '0ms' : `${crossfadeMs}ms`;
      for (const v of slots) {
        v.style.transitionDuration = dur;
      }
      if (reducedMotion) {
        transitionSeq += 1;
        cancelPendingWaits();
        clearPauseTimer();
        for (let i = 0; i < slots.length; i += 1) {
          const v = slots[i];
          slotSeq[i] = 0;
          v.style.opacity = '0';
          v.style.zIndex = '1';
          try { v.pause?.(); } catch {}
        }
        activeIndex = -1;
        activeSlot = null;
        activeUrl = null;
      }
    },

    getState() {
      return {
        activeSlot,
        boundSlots: VIDEO_LOOP_SLOTS.filter((s) => Boolean(clipUrls[s]))
      };
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      transitionSeq += 1;
      cancelPendingWaits();
      clearPauseTimer();

      for (let i = 0; i < slots.length; i += 1) {
        const v = slots[i];
        slotSeq[i] = 0;
        try {
          v.pause?.();
          v.style.opacity = '0';
          v.style.zIndex = '1';
          if (typeof v.removeAttribute === 'function') {
            v.removeAttribute('src');
          }
          v.src = '';
          if (v.dataset) v.dataset.clipUrl = '';
          v.load?.();
        } catch {}
      }

      if (wrapperEl) {
        try {
          if (typeof wrapperEl.remove === 'function') {
            wrapperEl.remove();
          } else if (containerEl && typeof containerEl.removeChild === 'function') {
            containerEl.removeChild(wrapperEl);
          }
        } catch {}
        wrapperEl = null;
      }

      for (const u of allOwnedUrls) {
        safeRevokeObjectUrl(u);
      }
      allOwnedUrls.clear();
      for (const s of VIDEO_LOOP_SLOTS) {
        delete ownedSlotUrls[s];
        delete clipUrls[s];
      }

      activeIndex = -1;
      activeSlot = null;
      activeUrl = null;
    }
  };
}
