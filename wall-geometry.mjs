// Pure mathematical geometry and perspective transitions for Asanat Room Visualizer

export function distanceToSegment(px, py, x1, y1, x2, y2) {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const l2 = dx * dx + dy * dy;
  if (l2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / l2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function insidePolygon(point, quad) {
  if (!quad || quad.length < 3) return false;
  let inside = false;
  for (let i = 0, j = quad.length - 1; i < quad.length; j = i++) {
    const a = quad[i];
    const b = quad[j];
    const crosses = (a.y > point.y) !== (b.y > point.y) && point.x < (b.x - a.x) * (point.y - a.y) / (b.y - a.y) + a.x;
    if (crosses) inside = !inside;
  }
  return inside;
}

export function isPointInProduct(point, quad, mode, canvasWidth = 1200, displayWidth = 1200) {
  if (!quad) return false;
  if (insidePolygon(point, quad)) return true;
  
  // For pictures, allow a tiny edge grab margin (3-6px max) so touches near the frame register accurately without grabbing from far away
  if (mode === 'picture') {
    const scaleRatio = displayWidth > 0 ? canvasWidth / displayWidth : 1;
    const edgePadding = Math.min(6, 3 * scaleRatio);
    for (let i = 0; i < quad.length; i++) {
      const next = (i + 1) % quad.length;
      if (distanceToSegment(point.x, point.y, quad[i].x, quad[i].y, quad[next].x, quad[next].y) <= edgePadding) {
        return true;
      }
    }
  }
  return false;
}

const floorProfileCache = new WeakMap();
const customPlanesCache = new WeakMap();

function fitOLS(pts, startIdx, endIdx) {
  const n = endIdx - startIdx + 1;
  if (n <= 1) {
    return { m: 0, b: pts[startIdx]?.y ?? 0, sse: 0 };
  }
  let sx = 0, sy = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    sx += pts[i].x;
    sy += pts[i].y;
  }
  const mx = sx / n;
  const my = sy / n;
  let sxx = 0, sxy = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const dx = pts[i].x - mx;
    sxx += dx * dx;
    sxy += dx * (pts[i].y - my);
  }
  const m = sxx > 1e-6 ? sxy / sxx : 0;
  const b = my - m * mx;
  let sse = 0;
  for (let i = startIdx; i <= endIdx; i++) {
    const err = pts[i].y - (m * pts[i].x + b);
    sse += err * err;
  }
  return { m, b, sse };
}

function baseboardYawAndVanishing(m, b, width, height, cameraHorizon, segMidX, focalLength = Math.max(width, height) * 1.05) {
  const cx = width * 0.5;
  const f = Number.isFinite(focalLength) && focalLength > 0 ? focalLength : Math.max(width, height) * 1.05;
  const h = floorCameraHorizon(height, cameraHorizon);
  if (!Number.isFinite(m) || Math.abs(m) < 0.025 || Math.abs(m) * width < 12) return { yaw: 0, xv: null };
  const yAtMid = m * segMidX + b;
  if (yAtMid <= h + 2) return { yaw: 0, xv: null };
  const xv = (h - b) / m;
  const rawYaw = m < 0
    ? Math.atan2(f, xv - cx) * (180 / Math.PI)
    : -Math.atan2(f, cx - xv) * (180 / Math.PI);
  if (!Number.isFinite(rawYaw) || Math.abs(rawYaw) < 7) return { yaw: 0, xv: null };
  return { yaw: Math.max(-85, Math.min(85, rawYaw)), xv };
}

function yawFromBaseboard(m, b, width, height, cameraHorizon, segMidX, focalLength) {
  return baseboardYawAndVanishing(m, b, width, height, cameraHorizon, segMidX, focalLength).yaw;
}

function rdpIndices(pts, eps) {
  const n = pts.length;
  if (n <= 2) return n === 2 ? [0, 1] : [0];
  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop();
    if (hi - lo <= 1) continue;
    const ax = pts[lo].x, ay = pts[lo].y;
    const bx = pts[hi].x, by = pts[hi].y;
    const dx = bx - ax, dy = by - ay;
    const len = Math.hypot(dx, dy);
    let maxDist = -1;
    let maxIdx = -1;
    for (let i = lo + 1; i < hi; i++) {
      const dist = len > 1e-6
        ? Math.abs(dy * pts[i].x - dx * pts[i].y + bx * ay - by * ax) / len
        : Math.hypot(pts[i].x - ax, pts[i].y - ay);
      if (dist > maxDist) {
        maxDist = dist;
        maxIdx = i;
      }
    }
    if (maxDist > eps && maxIdx >= 0) {
      keep[maxIdx] = 1;
      stack.push([lo, maxIdx], [maxIdx, hi]);
    }
  }
  const indices = [];
  for (let i = 0; i < n; i++) {
    if (keep[i]) indices.push(i);
  }
  return indices;
}

function getInterpolatedFloorProfile(floorMask, width, height, horizon, objectMask = null, wallMask = null) {
  const key = `${width}x${height}@${Math.round(horizon)}`;
  let entry = floorProfileCache.get(floorMask);
  if (entry && entry.key === key && entry.objRef === objectMask && entry.wallRef === wallMask) return entry.profile;

  const step = 4;
  const count = Math.max(1, Math.ceil(width / step));
  const cols = new Float32Array(count);
  const validCols = new Uint8Array(count);
  const startY = Math.max(0, Math.min(height - 1, Math.round(horizon)));
  let firstValid = -1;
  let lastValid = -1;

  for (let c = 0; c < count; c++) {
    const sx = Math.min(width - 1, c * step);
    let found = -1;
    for (let y = startY; y < height; y++) {
      if (floorMask[y * width + sx] >= 128) {
        found = y;
        break;
      }
    }
    if (found >= 0 && objectMask) {
      let objHits = 0;
      let wallHits = 0;
      const yTop = Math.max(0, found - 12);
      const yBot = Math.max(0, found - 2);
      for (let yy = yTop; yy <= yBot; yy++) {
        const idx = yy * width + sx;
        if (objectMask[idx] >= 128) objHits++;
        if (wallMask && wallMask[idx] >= 128) wallHits++;
      }
      if (objHits >= 4 && wallHits < 2) found = -1;
    }
    cols[c] = found;
    if (found >= 0) {
      validCols[c] = 1;
      if (firstValid < 0) firstValid = c;
      lastValid = c;
    }
  }

  if (firstValid < 0) {
    floorProfileCache.set(floorMask, { key, objRef: objectMask, wallRef: wallMask, profile: null });
    return null;
  }

  // Linearly interpolate across interior occluded floor gaps
  let prev = firstValid;
  for (let c = firstValid + 1; c <= lastValid; c++) {
    if (cols[c] >= 0) {
      if (c - prev > 1) {
        const y0 = cols[prev];
        const y1 = cols[c];
        const span = c - prev;
        for (let k = prev + 1; k < c; k++) {
          cols[k] = y0 + (y1 - y0) * ((k - prev) / span);
        }
      }
      prev = c;
    }
  }

  const minY = Math.min(height - 1, horizon + 1);
  const maxExtY = Math.max(minY, height * 1.6);
  const clampY = v => Math.max(minY, Math.min(maxExtY, v));
  const anchorCols = Math.max(6, Math.round((width * 0.10) / step));

  // Linearly extrapolate outer-edge baseboards (allows receding corridor walls to exit bottom of frame)
  if (firstValid > 0) {
    const winEnd = Math.min(lastValid, firstValid + anchorCols);
    const pts = [];
    for (let c = firstValid; c <= winEnd; c++) {
      pts.push({ x: Math.min(width - 1, c * step), y: cols[c] });
    }
    const { m, b } = fitOLS(pts, 0, pts.length - 1);
    for (let c = 0; c < firstValid; c++) {
      cols[c] = clampY(m * (c * step) + b);
    }
  }

  if (lastValid < count - 1) {
    const winStart = Math.max(firstValid, lastValid - anchorCols);
    const pts = [];
    for (let c = winStart; c <= lastValid; c++) {
      pts.push({ x: Math.min(width - 1, c * step), y: cols[c] });
    }
    const { m, b } = fitOLS(pts, 0, pts.length - 1);
    for (let c = lastValid + 1; c < count; c++) {
      cols[c] = clampY(m * Math.min(width - 1, c * step) + b);
    }
  }

  const profileData = { cols, validCols };
  floorProfileCache.set(floorMask, { key, objRef: objectMask, wallRef: wallMask, profile: profileData });
  return profileData;
}

function getCeilingWallProfile(wallMask, ceilingMask, width, height) {
  if (!wallMask || !ceilingMask) return null;
  const total = width * height;
  let ceilPixels = 0;
  for (let i = 0; i < total; i++) {
    if (ceilingMask[i] >= 128) ceilPixels++;
  }
  const ceilingAreaRatio = ceilPixels / Math.max(1, total);
  const step = 4;
  const count = Math.max(1, Math.ceil(width / step));
  const cols = new Float32Array(count);
  const validCols = new Uint8Array(count);
  let validCount = 0;
  let firstValid = -1;
  let lastValid = -1;
  const maxScanY = Math.round(height * 0.85);

  for (let c = 0; c < count; c++) {
    const sx = Math.min(width - 1, c * step);
    let found = -1;
    for (let y = 1; y < maxScanY; y++) {
      if (wallMask[y * width + sx] >= 128) {
        let ceilHits = 0;
        const y0 = Math.max(0, y - 16);
        for (let yy = y0; yy < y; yy++) {
          if (ceilingMask[yy * width + sx] >= 128) ceilHits++;
        }
        if (ceilHits >= 2) found = y;
        break;
      }
    }
    cols[c] = found;
    if (found >= 0) {
      validCols[c] = 1;
      validCount++;
      if (firstValid < 0) firstValid = c;
      lastValid = c;
    }
  }

  if (validCount < Math.max(8, count * 0.20) || firstValid < 0) return null;

  let prev = firstValid;
  for (let c = firstValid + 1; c <= lastValid; c++) {
    if (cols[c] >= 0) {
      if (c - prev > 1) {
        const y0 = cols[prev];
        const y1 = cols[c];
        const span = c - prev;
        for (let k = prev + 1; k < c; k++) {
          cols[k] = y0 + (y1 - y0) * ((k - prev) / span);
        }
      }
      prev = c;
    }
  }

  const anchorCols = Math.max(6, Math.round((width * 0.10) / step));
  const clampCeilY = v => Math.max(-height * 0.4, Math.min(maxScanY, v));
  if (firstValid > 0) {
    const winEnd = Math.min(lastValid, firstValid + anchorCols);
    const pts = [];
    for (let c = firstValid; c <= winEnd; c++) pts.push({ x: Math.min(width - 1, c * step), y: cols[c] });
    const { m, b } = fitOLS(pts, 0, pts.length - 1);
    for (let c = 0; c < firstValid; c++) cols[c] = clampCeilY(m * (c * step) + b);
  }
  if (lastValid < count - 1) {
    const winStart = Math.max(firstValid, lastValid - anchorCols);
    const pts = [];
    for (let c = winStart; c <= lastValid; c++) pts.push({ x: Math.min(width - 1, c * step), y: cols[c] });
    const { m, b } = fitOLS(pts, 0, pts.length - 1);
    for (let c = lastValid + 1; c < count; c++) cols[c] = clampCeilY(m * Math.min(width - 1, c * step) + b);
  }

  return { cols, validCols, coverageRatio: validCount / count, ceilingAreaRatio };
}

function estimateInteriorFocalLength(segs, activePts, width, fallbackF) {
  const cx = width * 0.5;
  let bestLeft = null;
  let bestRight = null;
  for (let idx = 0; idx < segs.length; idx++) {
    const seg = segs[idx];
    if (!Number.isFinite(seg.xv) || Math.abs(seg.yaw) < 7) continue;
    const span = activePts[seg.endIdx].x - activePts[seg.startIdx].x;
    if (seg.yaw > 0 && seg.xv > cx && (seg.segMidX < cx || idx === 0)) {
      if (!bestLeft || span > bestLeft.span) bestLeft = { xv: seg.xv, yaw: seg.yaw, idx, span };
    } else if (seg.yaw < 0 && seg.xv < cx && (seg.segMidX > cx || idx === segs.length - 1)) {
      if (!bestRight || span > bestRight.span) bestRight = { xv: seg.xv, yaw: seg.yaw, idx, span };
    }
  }
  if (!bestLeft || !bestRight || bestLeft.idx >= bestRight.idx) return fallbackF;
  for (let i = bestLeft.idx + 1; i < bestRight.idx; i++) {
    if (Math.abs(segs[i].yaw) < 7) {
      const flatSpan = activePts[segs[i].endIdx].x - activePts[segs[i].startIdx].x;
      if (flatSpan >= width * 0.18) return fallbackF;
    }
  }
  if (Math.abs(bestLeft.xv - bestRight.xv) < width * 0.50) return fallbackF;
  const fEst = Math.sqrt(Math.abs((bestLeft.xv - cx) * (bestRight.xv - cx)));
  if (fEst < width * 0.25) return fallbackF;
  return Math.max(width * 0.65, Math.min(width * 1.15, fEst));
}

function getCustomMaskPlanes(floorMask, width, height, scanHorizon, cameraHorizon = null, objectMask = null, wallMask = null, ceilingMask = null) {
  const profileData = getInterpolatedFloorProfile(floorMask, width, height, scanHorizon, objectMask, wallMask);
  const profile = profileData?.cols ?? null;
  const validCols = profileData?.validCols ?? null;
  let camH;
  if (Number.isFinite(cameraHorizon)) {
    camH = floorCameraHorizon(height, cameraHorizon);
  } else {
    let minFloorY = Infinity;
    if (profile) {
      for (let i = 0; i < profile.length; i++) {
        if (Number.isFinite(profile[i]) && profile[i] < minFloorY) minFloorY = profile[i];
      }
    }
    if (!Number.isFinite(minFloorY)) minFloorY = height * 0.5;
    if (Number.isFinite(scanHorizon) && scanHorizon < minFloorY - 20) {
      camH = floorCameraHorizon(height, scanHorizon);
    } else {
      const floorTop = minFloorY / height;
      const highAngle = Math.max(0, Math.min(1, (0.52 - floorTop) / 0.38));
      camH = height * Math.max(-0.44, Math.min(0.40, floorTop - 0.21 - 0.23 * highAngle));
    }
  }

  const key = `${width}x${height}@${Math.round(scanHorizon)}:${Math.round(camH)}`;
  let entry = customPlanesCache.get(floorMask);
  if (entry && entry.key === key && entry.objRef === objectMask && entry.wallRef === wallMask && entry.ceilRef === ceilingMask) {
    return entry.planes;
  }

  const fallbackF = Math.max(width, height) * 1.05;

  if (!profile) {
    const planes = [{
      wallId: 'custom-plane-0',
      planeMinX: 0,
      planeMaxX: width,
      snapMinX: 0,
      snapMaxX: width,
      yaw: 0,
      m: 0,
      b: scanHorizon,
      camH,
      horizonRatio: camH / height,
      focalLength: fallbackF
    }];
    customPlanesCache.set(floorMask, { key, objRef: objectMask, wallRef: wallMask, ceilRef: ceilingMask, planes });
    return planes;
  }

  const step = 4;
  const pts = [];
  for (let c = 0; c < profile.length; c++) {
    pts.push({ x: Math.min(width - 1, c * step), y: profile[c] });
  }
  if (pts.length > 0 && pts[pts.length - 1].x < width - 1) {
    pts.push({ x: width - 1, y: profile[profile.length - 1] });
  }

  const ceilData = getCeilingWallProfile(wallMask, ceilingMask, width, height);
  const useCeilingPrior = Boolean(ceilData && ceilData.coverageRatio >= 0.35);
  const allowArchHorizon = !(Math.max(width, height) >= 640 && ceilData && ceilData.ceilingAreaRatio < 0.045);
  const validCeilCols = useCeilingPrior ? ceilData.validCols : null;
  const cPts = useCeilingPrior ? Array.from(ceilData.cols, (y, c) => ({ x: Math.min(width - 1, c * step), y })) : null;
  if (cPts && cPts.length > 0 && cPts[cPts.length - 1].x < width - 1) {
    cPts.push({ x: width - 1, y: ceilData.cols[ceilData.cols.length - 1] });
  }
  const activePts = useCeilingPrior ? cPts : pts;

  const eps = Math.max(useCeilingPrior ? 5 : 4, height * (useCeilingPrior ? 0.015 : 0.012));
  const indices = rdpIndices(activePts, eps);
  let segs = [];
  for (let i = 0; i < indices.length - 1; i++) {
    segs.push({ startIdx: indices[i], endIdx: indices[i + 1] });
  }
  if (!segs.length) segs.push({ startIdx: 0, endIdx: Math.max(0, activePts.length - 1) });

  // Enforce minimum segment span by merging tiny noise segments into better-fitting neighbor
  const minSegW = (useCeilingPrior || objectMask) ? Math.max(60, width * 0.10) : Math.max(40, width * 0.06);
  while (segs.length > 1) {
    let shortIdx = -1;
    let shortSpan = Infinity;
    for (let i = 0; i < segs.length; i++) {
      const span = activePts[segs[i].endIdx].x - activePts[segs[i].startIdx].x;
      if (span < minSegW && span < shortSpan) {
        shortSpan = span;
        shortIdx = i;
      }
    }
    if (shortIdx < 0) break;
    if (shortIdx === 0) {
      segs[1] = { startIdx: segs[0].startIdx, endIdx: segs[1].endIdx };
      segs.splice(0, 1);
    } else if (shortIdx === segs.length - 1) {
      segs[shortIdx - 1] = { startIdx: segs[shortIdx - 1].startIdx, endIdx: segs[shortIdx].endIdx };
      segs.splice(shortIdx, 1);
    } else {
      const leftSSE = fitOLS(activePts, segs[shortIdx - 1].startIdx, segs[shortIdx].endIdx).sse;
      const rightSSE = fitOLS(activePts, segs[shortIdx].startIdx, segs[shortIdx + 1].endIdx).sse;
      if (leftSSE <= rightSSE) {
        segs[shortIdx - 1] = { startIdx: segs[shortIdx - 1].startIdx, endIdx: segs[shortIdx].endIdx };
      } else {
        segs[shortIdx + 1] = { startIdx: segs[shortIdx].startIdx, endIdx: segs[shortIdx + 1].endIdx };
      }
      segs.splice(shortIdx, 1);
    }
  }

  const cx = width * 0.5;
  const columnValidRatio = (maskCols, startIdx, endIdx) => {
    if (!maskCols) return 0;
    const lo = Math.max(0, Math.min(maskCols.length - 1, startIdx));
    const hi = Math.max(lo, Math.min(maskCols.length - 1, endIdx));
    let hits = 0;
    for (let c = lo; c <= hi; c++) {
      if (maskCols[c]) hits++;
    }
    return hits / Math.max(1, hi - lo + 1);
  };
  const fitBaseboardSubset = (startIdx, endIdx) => {
    const lo = Math.max(0, Math.min(pts.length - 1, startIdx));
    const hi = Math.max(lo, Math.min(pts.length - 1, endIdx));
    if (validCols) {
      const subset = [];
      for (let c = lo; c <= hi; c++) {
        if (validCols[c]) subset.push(pts[c]);
      }
      if (subset.length >= 6) return fitOLS(subset, 0, subset.length - 1);
    }
    return fitOLS(pts, lo, hi);
  };
  const refitAll = (focalLength = fallbackF, consensusCamH = null) => segs.map(seg => {
    const fitStart = seg.fitStartIdx ?? seg.startIdx;
    const fitEnd = seg.fitEndIdx ?? seg.endIdx;
    const clampedStart = Math.min(pts.length - 1, fitStart);
    const clampedEnd = Math.min(pts.length - 1, fitEnd);
    let floorFit = fitOLS(pts, clampedStart, clampedEnd);
    const segMidX = (activePts[fitStart].x + activePts[fitEnd].x) * 0.5;
    const hasUnifiedArch = Number.isFinite(consensusCamH);
    const activeCamH = hasUnifiedArch ? consensusCamH : camH;
    const ceilValidRatio = useCeilingPrior ? columnValidRatio(validCeilCols, fitStart, fitEnd) : 0;
    const floorValidRatio = columnValidRatio(validCols, fitStart, fitEnd);
    const ceilFit = useCeilingPrior ? fitOLS(cPts, fitStart, fitEnd) : null;
    let useSegmentCeiling = useCeilingPrior;

    if (useCeilingPrior && ceilValidRatio < 0.25 && floorValidRatio >= 0.30) {
      // Guard against far-edge foreground corner turns reversing the baseboard slope sign
      const touchesLeft = clampedStart <= 1;
      const touchesRight = clampedEnd >= pts.length - 2;
      let bbStart = clampedStart;
      let bbEnd = clampedEnd;
      if (touchesLeft !== touchesRight && clampedEnd - clampedStart >= 12) {
        if (touchesLeft) bbStart = Math.round(clampedStart + (clampedEnd - clampedStart) * 0.30);
        else bbEnd = Math.round(clampedStart + (clampedEnd - clampedStart) * 0.70);
      }
      const innerFloorFit = fitBaseboardSubset(bbStart, bbEnd);
      const hasValidCeilSlope = ceilFit && Number.isFinite(ceilFit.m) && Math.abs(ceilFit.m) >= 0.03;
      const sameSignAsCeil = hasValidCeilSlope && innerFloorFit.m * ceilFit.m >= 0;
      if (!sameSignAsCeil && Math.abs(innerFloorFit.m) >= 0.025) {
        floorFit = innerFloorFit;
        useSegmentCeiling = false;
      }
    }

    if (!useSegmentCeiling) {
      const { yaw, xv } = baseboardYawAndVanishing(floorFit.m, floorFit.b, width, height, activeCamH, segMidX, focalLength);
      return {
        ...seg,
        m: floorFit.m,
        b: floorFit.b,
        segMidX,
        xv,
        yaw,
        planeCamH: activeCamH,
        horizonFromArch: hasUnifiedArch,
        archYInt: null,
        slopeDiff: 0
      };
    }
    if (!Number.isFinite(ceilFit.m) || Math.abs(ceilFit.m) < 0.03) {
      return {
        ...seg,
        m: floorFit.m,
        b: floorFit.b,
        segMidX,
        xv: null,
        yaw: 0,
        planeCamH: activeCamH,
        horizonFromArch: hasUnifiedArch,
        archYInt: null,
        slopeDiff: 0
      };
    }
    let xv;
    let planeCamH = activeCamH;
    let horizonFromArch = hasUnifiedArch;
    let archYInt = seg.archYInt ?? null;
    const slopeDiff = Math.abs(ceilFit.m - floorFit.m);
    if (hasUnifiedArch) {
      xv = (planeCamH - ceilFit.b) / ceilFit.m;
    } else if (allowArchHorizon && ceilFit.m * floorFit.m < -0.0005 && slopeDiff > 1e-4) {
      xv = (floorFit.b - ceilFit.b) / (ceilFit.m - floorFit.m);
      const yInt = ceilFit.m * xv + ceilFit.b;
      if (Number.isFinite(yInt) && yInt >= height * 0.18 && yInt <= height * 0.60) {
        planeCamH = yInt;
        horizonFromArch = true;
        archYInt = yInt;
      } else {
        xv = (camH - ceilFit.b) / ceilFit.m;
      }
    } else {
      xv = (camH - ceilFit.b) / ceilFit.m;
    }
    let rawYaw = ceilFit.m > 0
      ? Math.atan2(focalLength, xv - cx) * (180 / Math.PI)
      : -Math.atan2(focalLength, cx - xv) * (180 / Math.PI);
    if (!Number.isFinite(rawYaw) || Math.abs(rawYaw) < 7) rawYaw = 0;
    else rawYaw = Math.max(-85, Math.min(85, rawYaw));
    return { ...seg, m: floorFit.m, b: floorFit.b, segMidX, xv, yaw: rawYaw, planeCamH, horizonFromArch, archYInt, slopeDiff };
  });

  segs = refitAll(fallbackF);
  const mergeThresh = (useCeilingPrior || objectMask) ? 15 : 12;
  let merged = true;
  while (merged && segs.length > 1) {
    merged = false;
    let bestIdx = -1;
    let bestDiff = mergeThresh;
    for (let i = 0; i < segs.length - 1; i++) {
      const diff = Math.abs(segs[i].yaw - segs[i + 1].yaw);
      if (diff < bestDiff) {
        bestDiff = diff;
        bestIdx = i;
      }
    }
    if (bestIdx >= 0) {
      segs[bestIdx] = { startIdx: segs[bestIdx].startIdx, endIdx: segs[bestIdx + 1].endIdx };
      segs.splice(bestIdx + 1, 1);
      segs = refitAll(fallbackF);
      merged = true;
    }
  }

  if (useCeilingPrior || objectMask) {
    while (segs.length > 4) {
      let bestIdx = 0;
      let bestDiff = Infinity;
      for (let i = 0; i < segs.length - 1; i++) {
        const diff = Math.abs(segs[i].yaw - segs[i + 1].yaw);
        if (diff < bestDiff) {
          bestDiff = diff;
          bestIdx = i;
        }
      }
      segs[bestIdx] = { startIdx: segs[bestIdx].startIdx, endIdx: segs[bestIdx + 1].endIdx };
      segs.splice(bestIdx + 1, 1);
      segs = refitAll(fallbackF);
    }
  }

  // Merge narrow outer-edge 0° slivers (e.g. foreground ceiling exit) into adjacent steep side wall (>= 60°)
  const maxSliverW = width * 0.16;
  while (segs.length > 1) {
    let mergedSliver = false;
    const last = segs.length - 1;
    const firstSpan = activePts[segs[0].endIdx].x - activePts[segs[0].startIdx].x;
    const lastSpan = activePts[segs[last].endIdx].x - activePts[segs[last].startIdx].x;
    if (firstSpan < maxSliverW && Math.abs(segs[0].yaw) < 7 && Math.abs(segs[1].yaw) >= 60) {
      segs[1] = {
        ...segs[1],
        fitStartIdx: segs[1].fitStartIdx ?? segs[1].startIdx,
        fitEndIdx: segs[1].fitEndIdx ?? segs[1].endIdx,
        startIdx: segs[0].startIdx
      };
      segs.splice(0, 1);
      mergedSliver = true;
    } else if (lastSpan < maxSliverW && Math.abs(segs[last].yaw) < 7 && Math.abs(segs[last - 1].yaw) >= 60) {
      segs[last - 1] = {
        ...segs[last - 1],
        fitStartIdx: segs[last - 1].fitStartIdx ?? segs[last - 1].startIdx,
        fitEndIdx: segs[last - 1].fitEndIdx ?? segs[last - 1].endIdx,
        endIdx: segs[last].endIdx
      };
      segs.splice(last, 1);
      mergedSliver = true;
    }
    if (!mergedSliver) break;
  }

  let archCamH = null;
  if (allowArchHorizon && useCeilingPrior && validCols) {
    let weightedSum = 0;
    let weightTotal = 0;
    let fallbackSum = 0;
    let fallbackWeight = 0;
    for (const seg of segs) {
      if (!seg.horizonFromArch || !Number.isFinite(seg.archYInt)) continue;
      const validRatio = columnValidRatio(validCols, seg.fitStartIdx ?? seg.startIdx, seg.fitEndIdx ?? seg.endIdx);
      const slopeWeight = Math.max(0.01, seg.slopeDiff ?? 0);
      const w = validRatio * validRatio * slopeWeight;
      weightedSum += seg.archYInt * w;
      weightTotal += w;
      fallbackSum += seg.archYInt * slopeWeight;
      fallbackWeight += slopeWeight;
    }
    if (weightTotal > 0) archCamH = weightedSum / weightTotal;
    else if (fallbackWeight > 0) archCamH = fallbackSum / fallbackWeight;
  }

  if (Number.isFinite(archCamH)) {
    segs = refitAll(fallbackF, archCamH);
  }

  const f = estimateInteriorFocalLength(segs, activePts, width, fallbackF);
  if (f !== fallbackF) {
    segs = refitAll(f, archCamH);
  }

  const seamHalf = Math.max(6, Math.round(width * 0.008));
  const planes = segs.map((seg, i) => {
    const rawStartX = i === 0 ? 0 : activePts[seg.startIdx].x;
    const rawEndX = i === segs.length - 1 ? width : activePts[seg.endIdx].x;
    let planeMinX = i === 0 ? 0 : rawStartX + seamHalf;
    let planeMaxX = i === segs.length - 1 ? width : rawEndX - seamHalf;
    if (planeMaxX <= planeMinX) {
      const mid = (rawStartX + rawEndX) * 0.5;
      planeMinX = Math.max(0, mid - 1);
      planeMaxX = Math.min(width, mid + 1);
    }
    const planeCamH = seg.planeCamH ?? camH;
    return {
      wallId: `custom-plane-${i}`,
      planeMinX,
      planeMaxX,
      snapMinX: i === 0 ? 0 : rawStartX,
      snapMaxX: i === segs.length - 1 ? width : rawEndX,
      yaw: seg.yaw,
      m: seg.m,
      b: seg.b,
      camH: planeCamH,
      horizonRatio: planeCamH / height,
      ...(seg.horizonFromArch ? { horizonFromArch: true } : {}),
      focalLength: f
    };
  });

  customPlanesCache.set(floorMask, { key, objRef: objectMask, wallRef: wallMask, ceilRef: ceilingMask, planes });
  return planes;
}

function rawWallBaseAtGrid(gridX, width, height, floorMask, horizon, radius, profile) {
  const step = 4;
  const maxCol = profile.length - 1;
  const bases = [];
  const start = Math.max(0, Math.round(gridX - radius));
  const end = Math.min(width - 1, Math.round(gridX + radius));
  const startY = Math.max(0, Math.round(horizon));
  for (let sampleX = start; sampleX <= end; sampleX += 4) {
    let found = -1;
    for (let y = startY; y < height; y++) {
      if (floorMask[y * width + sampleX] >= 128) {
        found = y;
        break;
      }
    }
    if (found >= 0) {
      bases.push(found);
    } else {
      const fc = Math.max(0, Math.min(maxCol, sampleX / step));
      const c0 = Math.floor(fc);
      const c1 = Math.min(maxCol, c0 + 1);
      bases.push(profile[c0] + (profile[c1] - profile[c0]) * (fc - c0));
    }
  }
  if (!bases.length) {
    const fc = Math.max(0, Math.min(maxCol, gridX / step));
    const c0 = Math.floor(fc);
    const c1 = Math.min(maxCol, c0 + 1);
    return profile[c0] + (profile[c1] - profile[c0]) * (fc - c0);
  }
  bases.sort((a, b) => a - b);
  const pos = (bases.length - 1) * 0.25;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return bases[lo] + (bases[hi] - bases[lo]) * (pos - lo);
}

export function wallBaseAtCoordinates(x, width, height, floorMask, floorHorizon, radius = 24) {
  const horizon = Number.isFinite(floorHorizon) ? floorHorizon : height * 0.43;
  const safeX = Number.isFinite(x) ? x : width * 0.5;
  if (!floorMask) return horizon;
  const profile = getInterpolatedFloorProfile(floorMask, width, height, horizon)?.cols;
  if (!profile) return horizon;

  const clampedX = Math.max(0, Math.min(width - 1, safeX));
  const grid0 = Math.floor(clampedX / 4) * 4;
  const grid1 = Math.min(width - 1, grid0 + 4);
  const b0 = rawWallBaseAtGrid(grid0, width, height, floorMask, horizon, radius, profile);
  if (grid1 === grid0) return b0;
  const b1 = rawWallBaseAtGrid(grid1, width, height, floorMask, horizon, radius, profile);
  const t = (clampedX - grid0) / (grid1 - grid0);
  return b0 + (b1 - b0) * t;
}

function resolveWallPlanes(canvasWidth = 1200, canvasHeight = 800, isSampleRoom = true, floorMask = null, floorHorizon = null, presetId = null, cameraHorizon = null, objectMask = null, wallMask = null, ceilingMask = null) {
  const W = Math.max(1, Number.isFinite(canvasWidth) ? canvasWidth : 1200);
  const H = Math.max(1, Number.isFinite(canvasHeight) ? canvasHeight : 800);
  const effectivePreset = presetId || (isSampleRoom ? 'living' : null);
  const sx = W / 1200;

  if (effectivePreset === 'living') {
    return [
      {
        wallId: 'living-chimney',
        planeMinX: 0,
        planeMaxX: 148 * sx,
        snapMinX: 0,
        snapMaxX: 156 * sx,
        yaw: 58,
        horizonRatio: 0.47,
        scaleAt: nx => 0.72 + 0.24 * Math.max(0, Math.min(1, 1 - nx / (148 / 1200)))
      },
      {
        wallId: 'living-left',
        planeMinX: 164 * sx,
        planeMaxX: 226 * sx,
        snapMinX: 156 * sx,
        snapMaxX: 231 * sx,
        yaw: 58,
        horizonRatio: 0.47,
        scaleAt: nx => 0.56 + 0.12 * Math.max(0, Math.min(1, 1 - (nx - 164 / 1200) / (62 / 1200)))
      },
      {
        wallId: 'living-back',
        planeMinX: 236 * sx,
        planeMaxX: 852 * sx,
        snapMinX: 231 * sx,
        snapMaxX: 858 * sx,
        yaw: 0,
        horizonRatio: 0.47,
        scaleAt: () => 0.52
      },
      {
        wallId: 'living-right',
        planeMinX: 864 * sx,
        planeMaxX: W,
        snapMinX: 858 * sx,
        snapMaxX: W,
        yaw: -56,
        horizonRatio: 0.47,
        scaleAt: nx => 0.58 + 0.52 * Math.max(0, Math.min(1, (nx - 864 / 1200) / (336 / 1200)))
      }
    ];
  }

  if (effectivePreset === 'entryway') {
    return [
      {
        wallId: 'entryway-left',
        planeMinX: 0,
        planeMaxX: 424 * sx,
        snapMinX: 0,
        snapMaxX: 431 * sx,
        yaw: 68,
        horizonRatio: 0.49,
        scaleAt: nx => 0.75 + 0.65 * Math.max(0, Math.min(1, 1 - nx / (424 / 1200)))
      },
      {
        wallId: 'entryway-back',
        planeMinX: 438 * sx,
        planeMaxX: 722 * sx,
        snapMinX: 431 * sx,
        snapMaxX: 728 * sx,
        yaw: 0,
        horizonRatio: 0.49,
        scaleAt: () => 0.58
      },
      {
        wallId: 'entryway-right',
        planeMinX: 734 * sx,
        planeMaxX: W,
        snapMinX: 728 * sx,
        snapMaxX: W,
        yaw: -68,
        horizonRatio: 0.49,
        scaleAt: nx => 0.75 + 0.65 * Math.max(0, Math.min(1, (nx - 734 / 1200) / (466 / 1200)))
      }
    ];
  }

  if (effectivePreset === 'dining') {
    return [
      {
        wallId: 'dining-center',
        planeMinX: 312 * sx,
        planeMaxX: 762 * sx,
        snapMinX: 0,
        snapMaxX: 863 * sx,
        yaw: 0,
        horizonRatio: 0.50,
        scaleAt: () => 0.72
      },
      {
        wallId: 'dining-right',
        planeMinX: 964 * sx,
        planeMaxX: 1185 * sx,
        snapMinX: 863 * sx,
        snapMaxX: W,
        yaw: 0,
        horizonRatio: 0.50,
        scaleAt: () => 0.72
      }
    ];
  }

  if (!floorMask || W <= 1 || H <= 1) {
    return [{
      wallId: 'default-front',
      planeMinX: 0,
      planeMaxX: canvasWidth,
      snapMinX: 0,
      snapMaxX: canvasWidth,
      yaw: 0,
      scale: 0.72
    }];
  }

  const horizon = Number.isFinite(floorHorizon) ? floorHorizon : H * 0.43;
  return getCustomMaskPlanes(floorMask, W, H, horizon, cameraHorizon, objectMask, wallMask, ceilingMask);
}

export function getWallPlanes({ canvasWidth = 1200, canvasHeight = 800, isSampleRoom = true, floorMask = null, floorHorizon = null, presetId = null, cameraHorizon = null, objectMask = null, wallMask = null, ceilingMask = null } = {}) {
  const planes = resolveWallPlanes(canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId, cameraHorizon, objectMask, wallMask, ceilingMask);
  return planes.map(p => ({
    wallId: p.wallId,
    planeMinX: p.planeMinX,
    planeMaxX: p.planeMaxX,
    snapMinX: p.snapMinX,
    snapMaxX: p.snapMaxX,
    yaw: p.yaw,
    ...(p.horizonRatio != null ? { horizonRatio: p.horizonRatio } : {}),
    ...(p.horizonFromArch ? { horizonFromArch: true } : {}),
    ...(p.focalLength != null ? { focalLength: p.focalLength } : {}),
    ...(typeof p.scale === 'number' ? { scale: p.scale } : {})
  }));
}

export function wallGeometryAt(x, canvasWidth = 1200, canvasHeight = 800, isSampleRoom = true, floorMask = null, floorHorizon = null, presetId = null, cameraHorizon = null, objectMask = null, wallMask = null, ceilingMask = null) {
  const W = Math.max(1, Number.isFinite(canvasWidth) ? canvasWidth : 1200);
  const H = Math.max(1, Number.isFinite(canvasHeight) ? canvasHeight : 800);
  const safeX = Number.isFinite(x) ? Math.max(0, Math.min(W, x)) : W * 0.5;
  const planes = resolveWallPlanes(canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId, cameraHorizon, objectMask, wallMask, ceilingMask);
  const plane = planes.find(p => safeX <= p.snapMaxX) ?? planes[planes.length - 1];

  let scale = plane.scale ?? 0.72;
  if (typeof plane.scaleAt === 'function') {
    scale = plane.scaleAt(safeX / W);
  } else if (typeof plane.m === 'number') {
    const depthHorizon = Number.isFinite(plane.camH)
      ? plane.camH
      : (Number.isFinite(cameraHorizon) ? floorCameraHorizon(H, cameraHorizon) : H * 0.40);
    const xClamped = Math.max(plane.planeMinX, Math.min(plane.planeMaxX, safeX));
    const yLine = Math.max(depthHorizon + 1, Math.min(H - 1, plane.m * xClamped + plane.b));
    const depth = Math.max(0, Math.min(1, (yLine - depthHorizon) / Math.max(1, H - depthHorizon)));
    scale = Math.max(0.35, Math.min(1.35, 1.30 * depth));
  }

  return {
    wallId: plane.wallId,
    planeMinX: plane.planeMinX,
    planeMaxX: plane.planeMaxX,
    yaw: Number.isFinite(plane.yaw) ? plane.yaw : 0,
    scale: Number.isFinite(scale) ? scale : 0.72,
    ...(plane.horizonRatio != null ? { horizonRatio: plane.horizonRatio } : {}),
    ...(plane.horizonFromArch ? { horizonFromArch: true } : {}),
    ...(plane.focalLength != null ? { focalLength: plane.focalLength } : {})
  };
}

export function floorCameraHorizon(canvasHeight, floorHorizon = null) {
  const h = Number.isFinite(floorHorizon) ? floorHorizon : canvasHeight * 0.40;
  return Math.max(-canvasHeight, Math.min(canvasHeight * 0.75, h));
}

export function floorCamera(canvasWidth, canvasHeight, floorHorizon, perspectiveValue) {
  const centerX = canvasWidth / 2;
  const centerY = canvasHeight / 2;
  const focalLength = Math.max(canvasWidth, canvasHeight) * 0.95 * 65 / Math.max(25, Math.min(100, perspectiveValue));
  const horizon = floorCameraHorizon(canvasHeight, floorHorizon);
  const pitch = Math.atan((centerY - horizon) / focalLength);
  // Use a conservative scale prior for steep shots and narrow portrait crops.
  const overhead = 110 * Math.max(0, Math.min(1, (0.24 - horizon / canvasHeight) / 0.68));
  const portrait = 65 * Math.max(0, Math.min(1, (0.88 - canvasWidth / canvasHeight) / 0.32));
  const cameraHeight = 180 + Math.min(130, overhead + portrait);
  return { centerX, centerY, focalLength, horizon, cameraHeight, cosPitch: Math.cos(pitch), sinPitch: Math.sin(pitch) };
}

function unprojectFloorPoint(x, y, camera) {
  const { centerX, centerY, focalLength, cosPitch, sinPitch, horizon, cameraHeight } = camera;
  if (y <= horizon) return null;
  const depth = cameraHeight * focalLength / (cosPitch * (y - horizon));
  const rayY = (y - centerY) / focalLength;
  return { x: depth * (x - centerX) / focalLength, y: depth * (rayY * sinPitch - cosPitch) };
}

export function floorPointAt({ x, y, canvasWidth = 1200, canvasHeight = 800, floorHorizon = null, perspectiveValue = 65 }) {
  return unprojectFloorPoint(x, y, floorCamera(canvasWidth, canvasHeight, floorHorizon, perspectiveValue));
}

function projectRug({ x, y, widthCm, heightCm, angle, canvasWidth, canvasHeight, floorHorizon, perspectiveValue }) {
  const camera = floorCamera(canvasWidth, canvasHeight, floorHorizon, perspectiveValue);
  const { centerX, centerY, focalLength, cosPitch, sinPitch, horizon, cameraHeight } = camera;
  const center = unprojectFloorPoint(x, Math.max(horizon + 1, y), camera);
  const depth = cameraHeight * sinPitch - center.y * cosPitch;
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const maxDepthOffset = (Math.abs(widthCm * sin) + Math.abs(heightCm * cos)) * cosPitch / 2;
  // Keep the entire rug in front of the camera at extreme sizes. Shrink both axes together.
  const fit = Math.min(1, depth * 0.42 / Math.max(1, maxDepthOffset));
  const halfWidth = widthCm * fit / 2;
  const halfHeight = heightCm * fit / 2;
  const quad = [
    [-halfWidth, -halfHeight], [halfWidth, -halfHeight],
    [halfWidth, halfHeight], [-halfWidth, halfHeight]
  ].map(([localX, localY]) => {
    const groundX = center.x + localX * cos - localY * sin;
    const groundY = center.y + localX * sin + localY * cos;
    const cameraY = cameraHeight * cosPitch + groundY * sinPitch;
    const cameraZ = cameraHeight * sinPitch - groundY * cosPitch;
    return { x: centerX + focalLength * groundX / cameraZ, y: centerY + focalLength * cameraY / cameraZ };
  });
  return { quad, fit };
}

export function calculateRugProjection({ product, rect, scale = 100, rotation = 0, perspective = 65, x, y, cornerOffsets = [], canvasWidth = 1200, canvasHeight = 800, floorDirection = 0, floorHorizon = null }) {
  if (!rect) return null;
  const safeX = Number.isFinite(x) ? x : canvasWidth * 0.5;
  const safeY = Number.isFinite(y) ? y : canvasHeight * 0.7;
  const rawW = rect.widthCm ?? (product?.widthCm ?? 160) * scale / 100;
  const rawH = rect.heightCm ?? (product?.heightCm ?? 230) * scale / 100;
  const rawPersp = rect.perspectiveValue ?? perspective;
  const rawRot = (Number.isFinite(rotation) ? rotation : 0) + (Number.isFinite(floorDirection) ? floorDirection : 0);
  const { quad, fit } = projectRug({
    x: safeX,
    y: safeY,
    widthCm: Number.isFinite(rawW) && rawW > 0 ? rawW : 160,
    heightCm: Number.isFinite(rawH) && rawH > 0 ? rawH : 230,
    angle: rawRot * Math.PI / 180,
    canvasWidth,
    canvasHeight,
    floorHorizon: Number.isFinite(floorHorizon) ? floorHorizon : null,
    perspectiveValue: Number.isFinite(rawPersp) ? rawPersp : 65
  });
  return {
    fit,
    quad: quad.map((point, index) => ({
      x: point.x + (cornerOffsets[index]?.x ?? 0),
      y: point.y + (cornerOffsets[index]?.y ?? 0)
    }))
  };
}

export function computeProductDimensions({ mode, product, scaleValue = 100, perspectiveValue = 65, x, y, canvasWidth = 1200, canvasHeight = 800, isSampleRoom = true, floorMask = null, floorHorizon = null, cameraHorizon = null, presetId = null, objectMask = null, wallMask = null, ceilingMask = null }) {
  if (!product) return null;
  const aspect = product.widthCm / product.heightCm;

  if (mode === 'rug') {
    const widthCm = product.widthCm * scaleValue / 100;
    const heightCm = product.heightCm * scaleValue / 100;
    const { quad: [topLeft, topRight, bottomRight, bottomLeft] } = projectRug({
      x, y, widthCm, heightCm, angle: 0, canvasWidth, canvasHeight, floorHorizon, perspectiveValue
    });
    const width = (topRight.x - topLeft.x + bottomRight.x - bottomLeft.x) / 2;
    const height = bottomRight.y - topRight.y;
    const horizon = floorCameraHorizon(canvasHeight, floorHorizon);
    const depth = Math.max(0, (y - horizon) / Math.max(1, canvasHeight - horizon));
    return { width, height, planeHeight: width / aspect, depth, aspect, widthCm, heightCm, perspectiveValue };
  } else {
    const wallGeom = wallGeometryAt(x, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId, cameraHorizon, objectMask, wallMask, ceilingMask);
    // Standard reference 60 cm for physical size proportionality across products
    const refCm = 60;
    const base = Math.min(canvasWidth, canvasHeight) * 0.175;
    const pixelScale = (base / refCm) * (scaleValue / 100) * wallGeom.scale;
    const width = product.widthCm * pixelScale;
    const height = product.heightCm * pixelScale;
    return { width, height, planeHeight: height, depth: 1, aspect, wallGeom };
  }
}

function resolvePictureProjection({ rect, x, y, rotation, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, cameraHorizon, presetId, wallYawOverride }) {
  const wall = rect.wallGeom ?? wallGeometryAt(x, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId, cameraHorizon);
  const effectivePreset = presetId || (isSampleRoom ? 'living' : null);
  const defaultFocal = Math.max(canvasWidth, canvasHeight) * 1.05;
  const cx = canvasWidth / 2;
  const h = (wall.horizonRatio != null && (effectivePreset || wall.horizonFromArch || !Number.isFinite(cameraHorizon)))
    ? canvasHeight * wall.horizonRatio
    : floorCameraHorizon(canvasHeight, cameraHorizon);
  const f = effectivePreset ? defaultFocal : (wall.focalLength ?? defaultFocal);
  const yawDeg = wallYawOverride !== null && wallYawOverride !== undefined ? wallYawOverride : wall.yaw;
  const yawRad = yawDeg * Math.PI / 180;
  const rotRad = rotation * Math.PI / 180;
  return {
    cx,
    h,
    f,
    yawDeg,
    cosYaw: Math.cos(yawRad),
    sinYaw: Math.sin(yawRad),
    cosRot: Math.cos(rotRad),
    sinRot: Math.sin(rotRad),
    X0: x - cx,
    Y0: y - h,
    Z0: f,
    hw: rect.width / 2,
    hh: rect.height / 2
  };
}

export function calculateProductQuad({ mode, product, rect, scale = 100, rotation = 0, perspective = 65, x, y, cornerOffsets = [{x:0,y:0},{x:0,y:0},{x:0,y:0},{x:0,y:0}], canvasWidth = 1200, canvasHeight = 800, floorDirection = 0, isSampleRoom = true, floorMask = null, floorHorizon = null, cameraHorizon = null, presetId = null, wallYawOverride = null }) {
  if (!rect) return null;
  const rotRad = rotation * Math.PI / 180;

  if (mode === 'rug') {
    return calculateRugProjection({
      product, rect, scale, rotation, perspective, x, y, cornerOffsets, canvasWidth, canvasHeight, floorDirection, floorHorizon
    }).quad;
  }

  if (mode === 'picture') {
    const { cx, h, f, cosYaw, sinYaw, cosRot, sinRot, X0, Y0, Z0, hw, hh } = resolvePictureProjection({
      rect, x, y, rotation, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, cameraHorizon, presetId, wallYawOverride
    });
    const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
    return corners.map(([lx, ly], index) => {
      const u = lx * cosRot - ly * sinRot;
      const v = lx * sinRot + ly * cosRot;
      const X = X0 + u * cosYaw;
      const Y = Y0 + v;
      const Z = Math.max(f * 0.25, Z0 + u * sinYaw);
      return {
        x: cx + f * (X / Z) + (cornerOffsets[index]?.x ?? 0),
        y: h + f * (Y / Z) + (cornerOffsets[index]?.y ?? 0)
      };
    });
  }

  const local = [
    [-rect.width / 2, -rect.height / 2],
    [rect.width / 2, -rect.height / 2],
    [rect.width / 2, rect.height / 2],
    [-rect.width / 2, rect.height / 2]
  ];
  const c = Math.cos(rotRad);
  const s = Math.sin(rotRad);
  return local.map(([lx, ly], index) => ({
    x: x + lx * c - ly * s + (cornerOffsets[index]?.x ?? 0),
    y: y + lx * s + ly * c + (cornerOffsets[index]?.y ?? 0)
  }));
}

function quadSignedArea2(quad) {
  let area2 = 0;
  for (let i = 0; i < quad.length; i++) {
    const a = quad[i];
    const b = quad[(i + 1) % quad.length];
    area2 += a.x * b.y - b.x * a.y;
  }
  return area2;
}

export function calculatePictureFrameGeometry({
  product,
  rect,
  scale = 100,
  rotation = 0,
  x,
  y,
  cornerOffsets = [],
  canvasWidth = 1200,
  canvasHeight = 800,
  isSampleRoom = true,
  floorMask = null,
  floorHorizon = null,
  cameraHorizon = null,
  presetId = null,
  wallYawOverride = null,
  depthCm = 3.2
}) {
  if (!rect) return null;
  const { cx, h, f, yawDeg, cosYaw, sinYaw, cosRot, sinRot, X0, Y0, Z0, hw, hh } = resolvePictureProjection({
    rect, x, y, rotation, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, cameraHorizon, presetId, wallYawOverride
  });

  const pxPerCm = product?.widthCm > 0
    ? rect.width / product.widthCm
    : (product?.heightCm > 0 ? rect.height / product.heightCm : rect.width / 60);
  const depthPx = Math.max(0, depthCm) * pxPerCm;

  const corners = [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]];
  const backQuad = [];
  const frontQuad = [];

  for (let index = 0; index < corners.length; index++) {
    const [lx, ly] = corners[index];
    const u = lx * cosRot - ly * sinRot;
    const v = lx * sinRot + ly * cosRot;
    const X = X0 + u * cosYaw;
    const Y = Y0 + v;
    const Z = Math.max(f * 0.25, Z0 + u * sinYaw);
    const ox = cornerOffsets[index]?.x ?? 0;
    const oy = cornerOffsets[index]?.y ?? 0;

    backQuad.push({
      x: cx + f * (X / Z) + ox,
      y: h + f * (Y / Z) + oy
    });

    const Xf = X + depthPx * sinYaw;
    const Zf = Math.max(f * 0.25, Z - depthPx * cosYaw);
    frontQuad.push({
      x: cx + f * (Xf / Zf) + ox,
      y: h + f * (Y / Zf) + oy
    });
  }

  const sides = [];
  if (depthPx > 0) {
    const edgeSpecs = [
      [0, 1, 'top'],
      [1, 2, 'side'],
      [2, 3, 'bottom'],
      [3, 0, 'side']
    ];
    for (const [i, j, shade] of edgeSpecs) {
      const sideQuad = [backQuad[i], backQuad[j], frontQuad[j], frontQuad[i]];
      if (quadSignedArea2(sideQuad) > 0.5) {
        sides.push({ quad: sideQuad, shade });
      }
    }
  }

  return { frontQuad, backQuad, sides, yaw: yawDeg };
}
