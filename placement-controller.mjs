// Pure controller logic for placement constraints, window avoidance, and clear wall detection

import { floorCameraHorizon, wallBaseAtCoordinates, insidePolygon } from './wall-geometry.mjs?v=33';

export function getPolygonBounds(points) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const [x, y] of points) {
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return { minX, maxX, minY, maxY };
}

export function findClearWallPosition({
  canvasWidth = 1200,
  canvasHeight = 800,
  rect = null,
  isSampleRoom = true,
  floorMask = null,
  floorHorizon = null,
  windowZones = [],
  windowMaskData = null,
  occlusionMaskData = null,
  existingPictures = []
}) {
  const w = rect?.width ?? Math.round(canvasWidth * 0.056);
  const h = rect?.height ?? Math.round(canvasHeight * 0.077);
  const halfW = w / 2;
  const halfH = h / 2;
  const margin = Math.max(14, canvasWidth * 0.015);

  const candidates = [];
  const stepX = Math.round(canvasWidth / 28);
  const minX = Math.round(margin + halfW);
  const maxX = Math.round(canvasWidth - margin - halfW);

  // Preferred reference X for spacing multiple pictures across the room
  const preferredX = existingPictures.length === 1
    ? canvasWidth * 0.81
    : existingPictures.length >= 2
      ? canvasWidth * 0.42
      : canvasWidth * 0.25;

  const ceilingFloor = canvasHeight * (isSampleRoom ? 0.27 : 0.16);

  for (let x = minX; x <= maxX; x += stepX) {
    const wallBottom = floorMask
      ? wallBaseAtCoordinates(x, canvasWidth, canvasHeight, floorMask, floorHorizon, canvasWidth * 0.035)
      : (floorHorizon ?? canvasHeight * 0.58);
    const wallTop = Math.max(margin + halfH, ceilingFloor + halfH * 0.5);
    const maxCenterY = wallBottom - halfH - margin;
    if (maxCenterY <= wallTop) continue;

    // Evaluate multiple wall heights: upper third (ideal eye level), middle, and slightly lower
    const yOffsets = [0.32, 0.45, 0.22];
    for (const ratio of yOffsets) {
      const y = Math.round(wallTop + (maxCenterY - wallTop) * ratio);
      let windowHits = 0;
      let occlusionHits = 0;
      let samples = 0;

      // Sample a grid across product bounds
      const stepSample = Math.max(8, Math.round(Math.min(halfW, halfH) * 0.35));
      for (let sy = y - halfH; sy <= y + halfH; sy += stepSample) {
        for (let sx = x - halfW; sx <= x + halfW; sx += stepSample) {
          samples++;
          if (sx < 0 || sy < 0 || sx >= canvasWidth || sy >= canvasHeight) {
            windowHits += 2;
            continue;
          }
          const idx = (sy * canvasWidth + sx) * 4;
          if (windowMaskData && windowMaskData[idx + 3] > 30) windowHits++;
          if (occlusionMaskData && occlusionMaskData[idx + 3] > 30) occlusionHits++;
        }
      }

      // Check explicit window polygons if provided
      let inWindowPolygon = false;
      if (windowZones && windowZones.length > 0) {
        for (const zone of windowZones) {
          // Check center and four corners against polygon
          const pointsToCheck = [
            { x, y },
            { x: x - halfW, y: y - halfH },
            { x: x + halfW, y: y - halfH },
            { x: x + halfW, y: y + halfH },
            { x: x - halfW, y: y + halfH }
          ];
          for (const pt of pointsToCheck) {
            if (insidePolygon(pt, zone.map(([zx, zy]) => ({ x: zx * canvasWidth / 1200, y: zy * canvasHeight / 800 })))) {
              inWindowPolygon = true;
              break;
            }
          }
          if (inWindowPolygon) break;
        }
      }

      // Heavy penalty if candidate overlaps an existing placed picture
      let pictureOverlapPenalty = 0;
      if (existingPictures && existingPictures.length > 0) {
        for (const ep of existingPictures) {
          const epHalfW = (ep.rect?.width ?? halfW) / 2;
          const epHalfH = (ep.rect?.height ?? halfH) / 2;
          const dx = Math.abs(x - ep.x);
          const dy = Math.abs(y - ep.y);
          if (dx < (halfW + epHalfW) * 1.15 && dy < (halfH + epHalfH) * 1.15) {
            pictureOverlapPenalty += 3000;
          }
        }
      }

      const winRatio = samples ? windowHits / samples : 0;
      const occRatio = samples ? occlusionHits / samples : 0;

      // Heavy penalty for window intersections (1000x), existing picture overlap (3000x), and occlusion (80x)
      let score = (winRatio * 1000) + (inWindowPolygon ? 1000 : 0) + pictureOverlapPenalty + (occRatio * 80);
      // Tie-breaker preferring clear wall near slot reference
      score += Math.abs(x - preferredX) * 0.005;

      candidates.push({ x, y, score, winRatio, occRatio });
    }
  }

  candidates.sort((a, b) => a.score - b.score);
  if (candidates.length && candidates[0].score < 800) {
    return { x: candidates[0].x, y: candidates[0].y };
  }

  // Fallback staggered positions across the room
  if (existingPictures.length === 1) {
    return { x: Math.round(canvasWidth * 0.52), y: Math.round(canvasHeight * 0.32) };
  } else if (existingPictures.length >= 2) {
    return { x: Math.round(canvasWidth * 0.84), y: Math.round(canvasHeight * 0.30) };
  }
  return {
    x: Math.round(canvasWidth * 0.12),
    y: Math.round(canvasHeight * 0.28)
  };
}

export function constrainPosition({
  mode,
  x,
  y,
  rect,
  quad = null,
  canvasWidth = 1200,
  canvasHeight = 800,
  isSampleRoom = true,
  floorMask = null,
  floorHorizon = null,
  windowZones = [],
  projectAt = null,
  previous = null,
  preferCoverage = false
}) {
  let cx = x;
  let cy = y;

  if (mode === 'picture') {
    const margin = Math.max(8, canvasWidth * 0.008);
    const halfH = (rect?.height ?? canvasHeight * 0.063) / 2;
    const halfW = (rect?.width ?? canvasWidth * 0.049) / 2;

    const wallBottom = floorMask
      ? wallBaseAtCoordinates(cx, canvasWidth, canvasHeight, floorMask, floorHorizon, canvasWidth * 0.035)
      : (floorHorizon ?? canvasHeight * 0.58);

    // Keep product below ceiling and above wall bottom within canvas bounds
    const ceilingFloor = canvasHeight * (isSampleRoom ? 0.27 : 0.16);
    const minY = Math.max(margin + halfH * 0.4, ceilingFloor + halfH * 0.5);
    const maxY = Math.max(minY, wallBottom - halfH);
    cy = Math.max(minY, Math.min(maxY, cy));

    const minX = margin + halfW * 0.4;
    const maxX = Math.max(minX, canvasWidth - margin - halfW * 0.4);
    cx = Math.max(minX, Math.min(maxX, cx));

    // Window avoidance boundary check
    if (windowZones && windowZones.length > 0) {
      for (const rawZone of windowZones) {
        const zone = rawZone.map(([zx, zy]) => [zx * canvasWidth / 1200, zy * canvasHeight / 800]);
        const bounds = getPolygonBounds(zone);
        // If picture center is inside window exclusion zone
        if (cx >= bounds.minX - 10 && cx <= bounds.maxX + 10 && cy >= bounds.minY - 10 && cy <= bounds.maxY + 10) {
          const distLeft = Math.abs(cx - bounds.minX);
          const distRight = Math.abs(bounds.maxX - cx);
          const distTop = Math.abs(cy - bounds.minY);
          const minDist = Math.min(distLeft, distRight, distTop);

          if (minDist === distTop && bounds.minY - halfH >= margin) {
            cy = bounds.minY - halfH;
          } else if (minDist === distLeft) {
            cx = bounds.minX - halfW * 0.4;
          } else {
            cx = bounds.maxX + halfW * 0.4;
          }
        }
      }
    }

    return { x: cx, y: cy };
  }

  const horizon = floorCameraHorizon(canvasHeight, floorHorizon);
  const minY = Math.max(0, Math.min(canvasHeight - 1, horizon + canvasHeight * 0.07));
  cx = Math.max(0, Math.min(canvasWidth - 1, cx));
  cy = Math.max(minY, Math.min(canvasHeight - 1, cy));

  const sampleCount = 7;
  const samples = new Float64Array(sampleCount * sampleCount);
  const queue = new Int32Array(samples.length);
  const displayAt = (centerX, centerY) => {
    const halfWidth = (rect?.width ?? 100) / 2;
    const halfHeight = (rect?.height ?? 60) / 2;
    const footprint = projectAt?.(centerX, centerY) ?? (quad
      ? quad.map(point => ({ x: point.x + centerX - x, y: point.y + centerY - y }))
      : [
        { x: centerX - halfWidth, y: centerY - halfHeight }, { x: centerX + halfWidth, y: centerY - halfHeight },
        { x: centerX + halfWidth, y: centerY + halfHeight }, { x: centerX - halfWidth, y: centerY + halfHeight }
      ]);
    const [topLeft, topRight, bottomRight, bottomLeft] = footprint;
    let withinFrame = 0;
    let weight = 0;
    // Sample the footprint across its image area. The near edge may be much wider than the far edge.
    for (let row = 0; row < sampleCount; row++) {
      const v = (row + 0.5) / sampleCount;
      const leftX = topLeft.x + (bottomLeft.x - topLeft.x) * v;
      const leftY = topLeft.y + (bottomLeft.y - topLeft.y) * v;
      const rightX = topRight.x + (bottomRight.x - topRight.x) * v;
      const rightY = topRight.y + (bottomRight.y - topRight.y) * v;
      const rowWeight = Math.hypot(rightX - leftX, rightY - leftY);
      for (let column = 0; column < sampleCount; column++) {
        const u = (column + 0.5) / sampleCount;
        const sx = Math.floor(leftX + (rightX - leftX) * u);
        const sy = Math.floor(leftY + (rightY - leftY) * u);
        weight += rowWeight;
        const visible = sx >= 0 && sx < canvasWidth && sy >= 0 && sy < canvasHeight && sy > horizon;
        if (visible) withinFrame += rowWeight;
        samples[row * sampleCount + column] = visible && (!floorMask || floorMask[sy * canvasWidth + sx]) ? rowWeight : 0;
      }
    }

    // Score the largest contiguous visible region, so scattered slivers don't count as a usable view.
    let largest = 0;
    for (let i = 0; i < samples.length; i++) {
      if (!samples[i]) continue;
      let total = samples[i];
      let size = 1;
      queue[0] = i;
      samples[i] = 0;
      for (let head = 0; head < size; head++) {
        const index = queue[head];
        const col = index % sampleCount;
        for (const neighbor of [index - sampleCount, index + sampleCount, col > 0 ? index - 1 : -1, col < sampleCount - 1 ? index + 1 : -1]) {
          if (!samples[neighbor]) continue;
          total += samples[neighbor];
          samples[neighbor] = 0;
          queue[size++] = neighbor;
        }
      }
      largest = Math.max(largest, total);
    }
    return Math.min(largest, 0.73 * withinFrame) / Math.max(1, weight);
  };

  const minimumCoverage = preferCoverage ? 0.69 : 0.52;
  const requested = { x: cx, y: cy };
  const requestedCoverage = displayAt(cx, cy);
  if (requestedCoverage >= minimumCoverage) return requested;
  if (previous && displayAt(previous.x, previous.y) >= minimumCoverage) return previous;

  const step = Math.max(1, Math.round(Math.min(canvasWidth, canvasHeight) / 32));
  let nearest = null;
  let nearestDistance = Infinity;
  let best = requested;
  let bestCoverage = requestedCoverage;
  for (let candidateY = Math.round(minY); candidateY < canvasHeight; candidateY += step) {
    for (let candidateX = 0; candidateX < canvasWidth; candidateX += step) {
      const distance = Math.hypot(candidateX - cx, candidateY - cy);
      if (distance >= nearestDistance) continue;
      const coverage = displayAt(candidateX, candidateY);
      if (coverage >= minimumCoverage) {
        nearest = { x: candidateX, y: candidateY };
        nearestDistance = distance;
      } else if (coverage > bestCoverage) {
        best = { x: candidateX, y: candidateY };
        bestCoverage = coverage;
      }
    }
  }
  return nearest ?? best;
}
