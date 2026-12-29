// Estimate a floor camera from visible support and straight edges on the ground.
import { getWallPlanes } from './wall-geometry.mjs?v=36';

const clamp = (value, lower, upper) => Math.max(lower, Math.min(upper, value));

function supportAtHeight(floorMask, carpets, width, height) {
  const floorTops = [];
  for (let column = 0; column < 40; column++) {
    const x = Math.floor((column + 0.5) * width / 40);
    let count = 0;
    let top = 1;
    for (let row = 0; row < 40; row++) {
      const y = Math.floor((row + 0.5) * height / 40);
      const index = y * width + x;
      if (floorMask[index] || carpets?.[index]) {
        top = Math.min(top, (row + 0.5) / 40);
        count++;
      }
    }
    if (count >= 5) floorTops.push(top);
  }
  return floorTops.sort((a, b) => a - b);
}

function groundVanishingX({ data, width, height }, floorMask, objects, carpets, horizon) {
  if (!data) return null;
  const step = Math.max(1, Math.ceil(Math.max(width, height) / 220));
  const angleStep = Math.PI / 45;
  const offsetStep = step * 1.5;
  const offsetRange = Math.ceil(Math.hypot(width, height) / offsetStep);
  const angles = Array.from({ length: 45 }, (_, index) => ({ cos: Math.cos(index * angleStep), sin: Math.sin(index * angleStep) }));
  const bins = Array.from(angles, () => Array(2 * offsetRange + 1));
  const luminance = index => 0.213 * data[index * 4] + 0.715 * data[index * 4 + 1] + 0.072 * data[index * 4 + 2];
  const onFloor = index => (floorMask[index] || carpets?.[index]) && !objects?.[index];

  for (let y = Math.max(step, Math.ceil(horizon + 0.09 * height)); y < height - step; y += step) {
    for (let x = step; x < width - step; x += step) {
      const i = y * width + x;
      if (!onFloor(i) || !onFloor(i - step) || !onFloor(i + step) ||
          !onFloor(i - step * width) || !onFloor(i + step * width)) continue;
      const gx = luminance(i + step) - luminance(i - step);
      const gy = luminance(i + step * width) - luminance(i - step * width);
      const intensity = Math.hypot(gx, gy);
      if (intensity < 9) continue;
      // Reject broad cast sunbeam/shadow boundaries while preserving thin repeating plank lines.
      const nx = gx / intensity;
      const ny = gy / intensity;
      const probeDist = Math.max(step * 4, Math.round(Math.min(width, height) * 0.015));
      const px1 = clamp(Math.round(x + nx * probeDist), 0, width - 1);
      const py1 = clamp(Math.round(y + ny * probeDist), 0, height - 1);
      const px2 = clamp(Math.round(x - nx * probeDist), 0, width - 1);
      const py2 = clamp(Math.round(y - ny * probeDist), 0, height - 1);
      const i1 = py1 * width + px1;
      const i2 = py2 * width + px2;
      if (onFloor(i1) && onFloor(i2)) {
        const lum1 = luminance(i1);
        const lum2 = luminance(i2);
        if (Math.abs(lum1 - lum2) > 45 && Math.max(lum1, lum2) >= 195) continue;
      }
      const normal = Math.round(Math.atan2(gy, gx) / angleStep);
      for (let neighbor = -1; neighbor <= 1; neighbor++) {
        const angle = (normal + neighbor + 90) % 45;
        const { cos, sin } = angles[angle];
        if (Math.abs(cos) < 0.38) continue; // Near-horizontal edges do not constrain the depth vanishing point.
        const offset = Math.round((x * cos + y * sin) / offsetStep) + offsetRange;
        const alongLine = -x * sin + y * cos;
        const bin = bins[angle][offset] ??= { hits: 0, bareHits: 0, strength: 0, start: Infinity, end: -Infinity };
        bin.hits++;
        if (floorMask[i] && !carpets?.[i]) bin.bareHits++;
        bin.strength += Math.min(intensity, 65);
        bin.start = Math.min(bin.start, alongLine);
        bin.end = Math.max(bin.end, alongLine);
      }
    }
  }

  const lines = [];
  for (const [angle, { cos, sin }] of angles.entries()) {
    for (const [offset, bin] of bins[angle].entries()) {
      if (!bin || bin.hits < 8 || bin.end - bin.start < Math.min(width, height) * 0.11) continue;
      const distance = (offset - offsetRange) * offsetStep;
      const horizonX = (distance - horizon * sin) / cos;
      if (horizonX < -width * 0.40 || horizonX > width * 1.40) continue;
      const mid = (bin.start + bin.end) / 2;
      const midY = distance * sin + mid * cos;
      if (midY - horizon < height * 0.16) continue;
      const floorX = (distance - height * 0.85 * sin) / cos;
      const density = Math.min(1, bin.hits * step / (bin.end - bin.start));
      const bareFraction = bin.bareHits / bin.hits;
      lines.push({ angle, horizonX, floorX, bareFraction, strength: bin.strength * density * (0.60 + 0.40 * bareFraction) });
    }
  }

  const strongest = lines.sort((a, b) => b.strength - a.strength).slice(0, 32);
  let best = null;
  for (let i = 0; i < strongest.length; i++) {
    for (let j = i + 1; j < strongest.length; j++) {
      const a = strongest[i];
      const b = strongest[j];
      const separation = Math.abs(a.angle - b.angle);
      if (Math.min(separation, 45 - separation) < 2 || Math.abs(a.floorX - b.floorX) < width * 0.10) continue;
      const difference = Math.abs(a.horizonX - b.horizonX) / width;
      if (difference > 0.15) continue;
      const strength = Math.min(a.strength, b.strength) * (1 - difference / 0.19);
      if (!best || strength > best.strength) {
        const confidence = (0.42 + 0.58 * Math.min(a.bareFraction, b.bareFraction)) * (1 - difference * 1.5);
        best = { strength, x: (a.horizonX + b.horizonX) / 2, confidence };
      }
    }
  }
  return best;
}

export function estimateCamera({ roomPixels, floorMask = null, objects = null, carpets = null, wallMask = null, ceilingMask = null }) {
  const { width, height } = roomPixels;
  const fallback = { horizon: height * 0.40, direction: 0 };
  if (!floorMask) return fallback;
  const floorTops = supportAtHeight(floorMask, carpets, width, height);
  if (floorTops.length < 10) return fallback;

  const floorTop = floorTops[Math.floor(floorTops.length * 0.20)];
  const highAngle = clamp((0.52 - floorTop) / 0.38, 0, 1);
  // Furniture can hide the distant floor without moving the camera's horizon down.
  const hasArchMasks = Boolean(wallMask && ceilingMask);
  const maxHorizonRatio = hasArchMasks ? 0.50 : 0.40;
  const horizonOffset = hasArchMasks ? 0.17 : 0.21;
  let horizon = height * clamp(floorTop - horizonOffset - 0.23 * highAngle, -0.44, maxHorizonRatio);
  const planes = hasArchMasks
    ? getWallPlanes({
        canvasWidth: width,
        canvasHeight: height,
        isSampleRoom: false,
        floorMask,
        floorHorizon: horizon,
        cameraHorizon: horizon,
        objectMask: objects,
        wallMask,
        ceilingMask
      })
    : null;
  if (planes?.[0]?.horizonFromArch && Number.isFinite(planes[0].horizonRatio)) {
    const archHorizon = planes[0].horizonRatio * height;
    if (!(highAngle >= 0.15 && archHorizon > horizon + height * 0.10)) {
      horizon = clamp(
        archHorizon,
        -0.44 * height,
        Math.min(0.65 * height, floorTop * height - height * 0.04)
      );
    }
  }
  const vanishing = groundVanishingX(roomPixels, floorMask, objects, carpets, horizon);
  const focalLength = Math.max(width, height) * 0.95;
  const pitch = Math.atan((height / 2 - horizon) / focalLength);
  const rawDirection = vanishing ? Math.atan((vanishing.x - width / 2) * Math.cos(pitch) / focalLength) * 180 / Math.PI : 0;
  // Printed carpet stripes can look like room edges. Give an uncertain estimate less influence.
  let direction = clamp(rawDirection, -30, 30) * (vanishing?.confidence ?? 0);
  if (planes) {
    const spanOf = p => (p.snapMaxX - p.snapMinX) / Math.max(1, width);
    const hasFrontalWall = planes.some(p => Math.abs(p.yaw) < 7 && spanOf(p) >= 0.30);
    if (hasFrontalWall) {
      return { horizon, direction: 0 };
    }
    const obliqueCandidates = planes
      .filter(p => Math.abs(p.yaw) >= 10 && Math.abs(p.yaw) <= 45 && spanOf(p) >= 0.35)
      .sort((a, b) => spanOf(b) - spanOf(a) || Math.abs(a.yaw) - Math.abs(b.yaw));
    const symmetricCorner = obliqueCandidates.length >= 2 &&
      obliqueCandidates[0].yaw * obliqueCandidates[1].yaw < 0 &&
      Math.abs(obliqueCandidates[0].yaw) >= 38 &&
      Math.abs(obliqueCandidates[1].yaw) >= 38 &&
      Math.abs(spanOf(obliqueCandidates[0]) - spanOf(obliqueCandidates[1])) < 0.08;
    const dominantBackWall = !symmetricCorner ? obliqueCandidates[0] : null;
    if (dominantBackWall) {
      const archPrior = clamp(-dominantBackWall.yaw, -28, 28);
      const archWeight = spanOf(dominantBackWall) >= 0.45 ? 0.80 : 0.50;
      if (!vanishing || Math.abs(direction) < 5 || (vanishing.confidence ?? 0) < 0.55 || direction * archPrior < 0) {
        direction = archPrior;
      } else {
        direction = clamp((1 - archWeight) * direction + archWeight * archPrior, -28, 28);
      }
    } else if (Math.abs(direction) < 9) {
      // Frontal/ambiguous scenes with SegFormer architectural masks should not tilt rugs from weak noisy floor edges.
      direction = 0;
    }
  }
  return { horizon, direction };
}
