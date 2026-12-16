'use strict';

function getTtsControlTap(node, viewport, id) {
  const b = node?.bounds;
  const valid = value => value && ['left', 'top', 'right', 'bottom'].every(key => Number.isSafeInteger(value[key]))
    && value.left >= 0 && value.top >= 0 && value.right - value.left >= 8 && value.bottom - value.top >= 8;
  if (!node?.enabled || node.clickable !== true || !valid(b) || !valid(viewport)
    || b.left < viewport.left || b.top < viewport.top || b.right > viewport.right || b.bottom > viewport.bottom) {
    throw new Error('Public TTS control has invalid or unavailable cached bounds.');
  }
  // Avoid rounded corners. The first slot can shrink as Play or Replay turns into Pause.
  const width = b.right - b.left;
  const halfHeight = Math.floor((b.bottom - b.top) / 2);
  const offset = id === 'tts-stop' ? Math.floor(width / 2) : Math.min(Math.floor(width / 4), halfHeight);
  return { x: b.left + offset, y: b.top + halfHeight };
}

function getTtsControlIds(phase) {
  switch (phase) {
    case 'ready': return ['tts-play'];
    case 'stopped': return ['tts-replay'];
    case 'playing': return ['tts-pause', 'tts-replay', 'tts-stop'];
    case 'paused': return ['tts-play', 'tts-replay', 'tts-stop'];
    default: return [];
  }
}

function controlsReady(snapshot) {
  const ids = getTtsControlIds(snapshot.state.phase);
  return ids.length > 0 && ids.every(id => {
    try { getTtsControlTap(snapshot.controls?.[id], snapshot.viewport, id); return true; }
    catch { return false; }
  });
}

/** Scroll only a static generated clip, then discard the old coordinates. */
function createTtsPublicSnapshotReader({ readSnapshot, bringControlsIntoView }) {
  return async () => {
    let snapshot = await readSnapshot();
    if (['paused', 'stopped'].includes(snapshot?.state?.phase)
      && Number.isSafeInteger(snapshot.state.sampleCount) && snapshot.state.sampleCount > 0
      && snapshot.state.sampleCount <= 768000 && !snapshot.state.errorCode && !controlsReady(snapshot)) {
      await bringControlsIntoView();
      snapshot = await readSnapshot();
    }
    return snapshot;
  };
}

/** Native snapshots are read only initially and after a cached Pause/Stop settles. */
async function runTtsPublicControls({ readSnapshot, tap, captureScreenshot, delay, now = Date.now,
  initialTimeoutMs = 600000, settleTimeoutMs = 30000, isTransientObservationError = () => false }) {
  for (const budget of [initialTimeoutMs, settleTimeoutMs]) {
    if (!Number.isSafeInteger(budget) || budget < 1 || budget > 600000) throw new Error('Invalid TTS observation budget.');
  }
  const wait = async (predicate, timeoutMs, step) => {
    const deadline = now() + timeoutMs;
    let lastPhase = 'unknown';
    let stoppedAt = '';
    let failedReads = 0;
    do {
      let snapshot;
      try { snapshot = await readSnapshot(); }
      catch (error) {
        if (!isTransientObservationError(error)) throw error;
        failedReads += 1;
      }
      if (snapshot?.state?.errorCode) throw new Error('Public TTS controls reported an error.');
      if (getTtsControlIds(snapshot?.state?.phase).length) {
        const { phase, position, duration } = snapshot.state;
        lastPhase = phase;
        stoppedAt = phase === 'stopped' && Number.isFinite(position) && Number.isFinite(duration)
          && duration > 0 && position >= 0 && position <= duration
          ? ', position=' + (position === 0 ? 'zero' : position === duration ? 'end' : 'middle') : '';
      }
      if (snapshot && predicate(snapshot)) return snapshot;
      await delay(250);
    } while (now() < deadline);
    throw new Error(`Public TTS player did not settle (step=${step}, phase=${lastPhase}, failedReads=${failedReads}${stoppedAt}).`);
  };
  const initial = await wait(snapshot => {
    const s = snapshot.state;
    return s && Number.isFinite(s.position) && Number.isFinite(s.duration) && s.duration > 0
      && ((s.phase === 'playing' && s.position > 0 && s.position < s.duration && controlsReady(snapshot))
        || (s.phase === 'stopped' && s.position === s.duration));
  }, initialTimeoutMs, 'initial');
  const clip = initial.state;
  if (!Number.isSafeInteger(clip.sampleRate) || clip.sampleRate < 8000 || clip.sampleRate > 192000
    || !Number.isSafeInteger(clip.sampleCount) || clip.sampleCount < 1 || clip.sampleCount > 768000
    || clip.duration > 16 || Math.abs(clip.duration - clip.sampleCount / clip.sampleRate) > 1 / clip.sampleRate) {
    throw new Error('Public TTS playback metadata is invalid.');
  }
  const sameClip = snapshot => {
    const s = snapshot.state;
    if (!s || s.sampleCount !== clip.sampleCount || s.sampleRate !== clip.sampleRate || s.duration !== clip.duration
      || !Number.isFinite(s.position) || s.position < 0 || s.position > s.duration) {
      throw new Error('Public TTS playback changed or lost its clip.');
    }
    return s;
  };
  const point = (snapshot, id) => getTtsControlTap(snapshot.controls?.[id], snapshot.viewport, id);
  const pausedPositions = [];
  const fastScreenshots = [];
  const pauseProof = async (minimum, sourceIds, step) => {
    const snapshot = await wait(candidate => {
      const s = sameClip(candidate);
      return s.phase === 'paused' && s.position > minimum && s.position < s.duration && controlsReady(candidate);
    }, settleTimeoutMs, `${step}_pause`);
    pausedPositions.push({ sourceIds, position: snapshot.state.position });
    return snapshot;
  };
  const motion = async (snapshot, startId, minimum, step) => {
    const name = `tts-public-${step}-playing.png`;
    const pausePoint = point(snapshot, startId);
    await tap(pausePoint, startId);
    try {
      await delay(Math.min(800, Math.max(1, Math.floor((clip.duration - minimum) * 1000 / 4))));
      await captureScreenshot(name);
      fastScreenshots.push(name);
    } finally {
      // A failed screenshot must not leave playback running or postpone Pause for a hierarchy dump.
      await tap(pausePoint, 'tts-pause');
    }
    return pauseProof(minimum, [startId, 'tts-pause'], step);
  };
  const stop = async (snapshot, step) => {
    await tap(point(snapshot, 'tts-stop'), 'tts-stop');
    return wait(candidate => {
      const s = sameClip(candidate);
      return s.phase === 'stopped' && s.position === 0 && controlsReady(candidate);
    }, settleTimeoutMs, `${step}_stop`);
  };
  const firstObservation = clip.phase === 'playing' ? 'playing' : 'natural_eof';
  let paused;
  if (firstObservation === 'playing') {
    await tap(point(initial, 'tts-pause'), 'tts-pause');
    paused = await pauseProof(0, ['tts-pause'], 'initial');
  } else {
    paused = await motion(initial, 'tts-replay', 0, 'initial');
  }
  paused = await motion(paused, 'tts-play', paused.state.position, 'resume');
  const stopped = await stop(paused, 'resume');
  paused = await motion(stopped, 'tts-replay', 0, 'replay');
  await stop(paused, 'replay');
  return { status: 'passed', synthesis: 'passed', playback: 'passed', pause: 'passed', stop: 'passed', replay: 'passed',
    sampleRate: clip.sampleRate, sampleCount: clip.sampleCount, contentVerification: 'not_run',
    firstObservation, fastScreenshots, observedPausedPositions: pausedPositions };
}

module.exports = { createTtsPublicSnapshotReader, getTtsControlIds, getTtsControlTap, runTtsPublicControls };
