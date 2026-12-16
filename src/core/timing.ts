import { AnimeCadence, BONE_LIST, BoneName, EasingType, Keyframe, PoseData, Vec3 } from './types';

export function quantizeAnimeTime(timeSec: number, fps: number, cadence: AnimeCadence): number {
  const effectiveFps = fps / cadence;
  const frameIndex = Math.floor(Math.max(0, timeSec) * effectiveFps + 1e-6);
  return frameIndex / effectiveFps;
}

export function applyEasing(t: number, easing: EasingType): number {
  const c = Math.max(0, Math.min(1, t));
  switch (easing) {
    case 'hold':
      return c >= 1 ? 1 : 0;
    case 'linear':
      return c;
    case 'snapOut':
      return 1 - Math.pow(1 - c, 4);
    case 'easeIn':
      return c * c;
    case 'overshoot': {
      const c1 = 1.70158;
      const c3 = c1 + 1;
      return 1 + c3 * Math.pow(c - 1, 3) + c1 * Math.pow(c - 1, 2);
    }
    case 'easeInOut':
      return c < 0.5 ? 4 * c * c * c : 1 - Math.pow(-2 * c + 2, 3) / 2;
  }
}

function lerpVec3(a: Vec3, b: Vec3, t: number): Vec3 {
  return [
    a[0] + (b[0] - a[0]) * t,
    a[1] + (b[1] - a[1]) * t,
    a[2] + (b[2] - a[2]) * t,
  ];
}

export function clonePose(pose: PoseData): PoseData {
  const bones = {} as Record<BoneName, Vec3>;
  for (const b of BONE_LIST) {
    const v = pose.bones[b.name] ?? [0, 0, 0];
    bones[b.name] = [v[0], v[1], v[2]];
  }
  return {
    rootPos: [pose.rootPos[0], pose.rootPos[1], pose.rootPos[2]],
    bones,
  };
}

/** Root xyz followed by every bone's xyz, in BONE_LIST order. */
function flatten(pose: PoseData): number[] {
  const out = [pose.rootPos[0], pose.rootPos[1], pose.rootPos[2]];
  for (const b of BONE_LIST) {
    const v = pose.bones[b.name] ?? [0, 0, 0];
    out.push(v[0], v[1], v[2]);
  }
  return out;
}

function unflatten(v: number[]): PoseData {
  const bones = {} as Record<BoneName, Vec3>;
  BONE_LIST.forEach((b, i) => {
    bones[b.name] = [v[3 + i * 3], v[4 + i * 3], v[5 + i * 3]];
  });
  return { rootPos: [v[0], v[1], v[2]], bones };
}

/** Easings that arrive at their end key at rest, so a smooth segment leaving that key starts from rest too. */
const ARRIVES_AT_REST: ReadonlySet<EasingType> = new Set(['hold', 'snapOut', 'overshoot']);

/**
 * Auto-clamped tangent (units/second) at key j for one channel: Catmull-Rom style slope through
 * the neighbours, zero at local extremes, limited so the curve never overshoots between keys
 * (Fritsch–Carlson), which also keeps joints inside the range the keys were authored in.
 */
function autoTangent(times: number[], vals: number[], j: number): number {
  if (j <= 0 || j >= vals.length - 1) return 0;
  const h0 = times[j] - times[j - 1];
  const h1 = times[j + 1] - times[j];
  if (h0 <= 1e-6 || h1 <= 1e-6) return 0;
  const d0 = (vals[j] - vals[j - 1]) / h0;
  const d1 = (vals[j + 1] - vals[j]) / h1;
  if (d0 * d1 <= 0) return 0;
  const m = (d0 * h1 + d1 * h0) / (h0 + h1);
  const lim = 3 * Math.min(Math.abs(d0), Math.abs(d1));
  return Math.sign(m) * Math.min(Math.abs(m), lim);
}

/**
 * Pose of an actor at a time.
 *
 * Interpolation is continuous: 'easeInOut' segments are an auto-clamped cubic spline, so a
 * move authored as several keys flows through them instead of stopping at each one. The other
 * easings shape single segments (accents such as strikes and recoils).
 *
 * stepped = true snaps the time to the fps / cadence drawing grid first (anime "on 1s/2s");
 * stepped = false evaluates at the exact time for smooth display-rate playback.
 */
export function evaluatePoseAtTime(
  keyframes: Keyframe[],
  timeSec: number,
  fps: number,
  cadence: AnimeCadence,
  stepped = true
): PoseData {
  const sorted = [...keyframes].sort((a, b) => a.time - b.time);
  if (sorted.length === 0) {
    const zeroBones = {} as Record<BoneName, Vec3>;
    for (const b of BONE_LIST) zeroBones[b.name] = [0, 0, 0];
    return { rootPos: [0, 0, 0], bones: zeroBones };
  }

  const rawTime = Math.max(0, timeSec);
  let t = rawTime;
  if (stepped) {
    if (rawTime <= sorted[0].time || rawTime >= sorted[sorted.length - 1].time) {
      t = quantizeAnimeTime(rawTime, fps, cadence);
    } else {
      let segIdx = 0;
      while (segIdx < sorted.length - 2 && rawTime >= sorted[segIdx + 1].time - 1e-9) segIdx++;
      const segKey = sorted[segIdx];
      if (segKey.cadence !== undefined) {
        t = segKey.time + quantizeAnimeTime(rawTime - segKey.time, fps, segKey.cadence);
      } else {
        t = quantizeAnimeTime(rawTime, fps, cadence);
      }
    }
  }
  if (t <= sorted[0].time) return clonePose(sorted[0].pose);
  if (t >= sorted[sorted.length - 1].time) return clonePose(sorted[sorted.length - 1].pose);

  let i = 0;
  while (i < sorted.length - 2 && t >= sorted[i + 1].time - 1e-9) i++;
  const k0 = sorted[i];
  const k1 = sorted[i + 1];
  const span = Math.max(0.0001, k1.time - k0.time);
  const rawT = Math.max(0, Math.min(1, (t - k0.time) / span));

  if (k0.easing !== 'easeInOut') {
    const e = applyEasing(rawT, k0.easing);
    const a = flatten(k0.pose);
    const b = flatten(k1.pose);
    return unflatten(a.map((v, c) => v + (b[c] - v) * e));
  }

  // Smooth spline segment: cubic Hermite with auto-clamped tangents from the neighbouring keys
  const lo = Math.max(0, i - 1);
  const hi = Math.min(sorted.length - 1, i + 2);
  const times = sorted.slice(lo, hi + 1).map((k) => k.time);
  const flat = sorted.slice(lo, hi + 1).map((k) => flatten(k.pose));
  const j0 = i - lo;
  const j1 = j0 + 1;
  // Leaving a key that the previous segment reached at rest: start from rest
  const startFromRest = i === 0 || ARRIVES_AT_REST.has(sorted[i - 1].easing);
  // Arriving at a key that then holds, or at the last key: arrive at rest
  const endAtRest = k1.easing === 'hold' || i + 1 === sorted.length - 1;

  const s = rawT;
  const s2 = s * s;
  const s3 = s2 * s;
  const h00 = 2 * s3 - 3 * s2 + 1;
  const h10 = s3 - 2 * s2 + s;
  const h01 = -2 * s3 + 3 * s2;
  const h11 = s3 - s2;
  const out = flat[j0].map((v0, c) => {
    const vals = flat.map((f) => f[c]);
    const m0 = startFromRest ? 0 : autoTangent(times, vals, j0);
    const m1 = endAtRest ? 0 : autoTangent(times, vals, j1);
    return h00 * v0 + h10 * span * m0 + h01 * vals[j1] + h11 * span * m1;
  });
  return unflatten(out);
}
