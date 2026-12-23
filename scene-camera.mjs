// Estimate a floor camera from visible support and straight edges on the ground.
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
      if (intensity < 14) continue;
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
      if (!bin || bin.hits < 11 || bin.end - bin.start < Math.min(width, height) * 0.17) continue;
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

export function estimateCamera({ roomPixels, floorMask = null, objects = null, carpets = null }) {
  const { width, height } = roomPixels;
  const fallback = { horizon: height * 0.40, direction: 0 };
  if (!floorMask) return fallback;
  const floorTops = supportAtHeight(floorMask, carpets, width, height);
  if (floorTops.length < 10) return fallback;

  const floorTop = floorTops[Math.floor(floorTops.length * 0.20)];
  const highAngle = clamp((0.52 - floorTop) / 0.38, 0, 1);
  // Furniture can hide the distant floor without moving the camera's horizon down.
  const horizon = height * clamp(floorTop - 0.21 - 0.23 * highAngle, -0.44, 0.40);
  const vanishing = groundVanishingX(roomPixels, floorMask, objects, carpets, horizon);
  const focalLength = Math.max(width, height) * 0.95;
  const pitch = Math.atan((height / 2 - horizon) / focalLength);
  const rawDirection = vanishing ? Math.atan((vanishing.x - width / 2) * Math.cos(pitch) / focalLength) * 180 / Math.PI : 0;
  // Printed carpet stripes can look like room edges. Give an uncertain estimate less influence.
  const direction = clamp(rawDirection, -30, 30) * (vanishing?.confidence ?? 0);
  return { horizon, direction };
}
