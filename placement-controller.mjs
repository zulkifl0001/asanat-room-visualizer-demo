// Pure controller logic for placement constraints, window avoidance, and clear wall detection

import {
  floorCameraHorizon,
  wallBaseAtCoordinates,
  insidePolygon,
  getWallPlanes,
  wallGeometryAt,
  computeProductDimensions,
  calculatePictureFrameGeometry
} from './wall-geometry.mjs?v=36';

export const LIVING_ZONES = [
  [[0, 0], [1200, 0], [1200, 195], [858, 242], [770, 246], [386, 210], [235, 185], [145, 125], [0, 125]],
  [[386, 200], [770, 240], [770, 280], [386, 248]],
  [[858, 185], [1162, 185], [1162, 235], [858, 242]],
  [[386, 244], [770, 276], [765, 513], [386, 432]],
  [[770, 235], [858, 235], [858, 535], [770, 535]],
  [[858, 226], [1162, 188], [1162, 570], [858, 514]],
  [[148, 0], [164, 0], [164, 800], [148, 800]],
  [[226, 0], [236, 0], [236, 800], [226, 800]],
  [[852, 0], [864, 0], [864, 800], [852, 800]],
  [[0, 0], [84, 0], [84, 128], [0, 128]],
  [[0, 608], [118, 608], [118, 800], [0, 800]],
  [[148, 425], [486, 425], [568, 494], [568, 800], [148, 800]]
];

export const DINING_ZONES = [
  [[0, 0], [312, 0], [312, 800], [0, 800]],
  [[762, 0], [964, 0], [964, 800], [762, 800]],
  [[0, 0], [1200, 0], [1200, 84], [0, 84]],
  [[555, 350], [725, 350], [725, 435], [555, 435]],
  [[312, 425], [768, 425], [768, 800], [312, 800]],
  [[960, 435], [1200, 435], [1200, 800], [960, 800]],
  [[1185, 0], [1200, 0], [1200, 800], [1185, 800]]
];

export const ENTRYWAY_ZONES = [
  [[0, 0], [1200, 0], [1200, 90], [0, 90]],
  [[315, 0], [476, 0], [476, 800], [315, 800]],
  [[476, 0], [750, 0], [750, 800], [476, 800]],
  [[750, 0], [872, 0], [872, 760], [750, 760]],
  [[866, 425], [930, 425], [930, 535], [866, 535]],
  [[0, 620], [1200, 620], [1200, 800], [0, 800]]
];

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

const scaledZonesCache = new WeakMap();

function getScaledZones(windowZones, canvasWidth, canvasHeight) {
  if (!windowZones || !windowZones.length) return [];
  const key = `${canvasWidth}x${canvasHeight}:${windowZones.length}`;
  let entry = scaledZonesCache.get(windowZones);
  if (entry && entry.key === key) {
    let match = true;
    let cIdx = 0;
    for (let i = 0; i < windowZones.length && match; i++) {
      const z = windowZones[i];
      if (entry.srcRefs[i] !== z || !z || entry.coords[cIdx++] !== z.length) {
        match = false;
        break;
      }
      for (let k = 0; k < z.length; k++) {
        const pt = z[k];
        if (!pt || entry.coords[cIdx++] !== pt[0] || entry.coords[cIdx++] !== pt[1]) {
          match = false;
          break;
        }
      }
    }
    if (match && cIdx === entry.coords.length) return entry.zones;
  }
  const srcRefs = windowZones.slice();
  const coords = [];
  for (let i = 0; i < windowZones.length; i++) {
    const z = windowZones[i];
    coords.push(z?.length ?? 0);
    if (z) {
      for (let k = 0; k < z.length; k++) {
        coords.push(z[k]?.[0], z[k]?.[1]);
      }
    }
  }
  const zones = windowZones.map(rawZone => {
    const points = rawZone.map(([zx, zy]) => ({ x: zx * canvasWidth / 1200, y: zy * canvasHeight / 800 }));
    return { points, bounds: quadBounds(points) };
  });
  scaledZonesCache.set(windowZones, { key, srcRefs, coords, zones });
  return zones;
}

function hitsOtherPictures(bounds, otherPictureBounds) {
  if (!otherPictureBounds || !otherPictureBounds.length) return false;
  for (let i = 0; i < otherPictureBounds.length; i++) {
    const ob = otherPictureBounds[i];
    if (!ob) continue;
    if (bounds.maxX > ob.minX && bounds.minX < ob.maxX &&
        bounds.maxY > ob.minY && bounds.minY < ob.maxY) {
      return true;
    }
  }
  return false;
}

function quadBounds(points) {
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY };
}

function ccw(p1, p2, p3) {
  return (p2.x - p1.x) * (p3.y - p1.y) - (p2.y - p1.y) * (p3.x - p1.x);
}

function onSegment(p, q, r) {
  return q.x <= Math.max(p.x, r.x) + 1e-6 && q.x >= Math.min(p.x, r.x) - 1e-6 &&
         q.y <= Math.max(p.y, r.y) + 1e-6 && q.y >= Math.min(p.y, r.y) - 1e-6;
}

function segmentsIntersect(a, b, c, d) {
  const d1 = ccw(c, d, a);
  const d2 = ccw(c, d, b);
  const d3 = ccw(a, b, c);
  const d4 = ccw(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) &&
      ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) {
    return true;
  }
  if (Math.abs(d1) <= 1e-6 && onSegment(c, a, d)) return true;
  if (Math.abs(d2) <= 1e-6 && onSegment(c, b, d)) return true;
  if (Math.abs(d3) <= 1e-6 && onSegment(a, c, b)) return true;
  if (Math.abs(d4) <= 1e-6 && onSegment(a, d, b)) return true;
  return false;
}

function frameIntersectsPolygon(frontQuad, backQuad, polyObj) {
  const allPts = [...frontQuad, ...backQuad];
  const fb = quadBounds(allPts);
  const pb = polyObj.bounds;
  if (fb.maxX < pb.minX || fb.minX > pb.maxX || fb.maxY < pb.minY || fb.minY > pb.maxY) {
    return false;
  }

  const poly = polyObj.points;
  for (const pt of allPts) {
    if (insidePolygon(pt, poly)) return true;
  }
  for (const q of [frontQuad, backQuad]) {
    for (let i = 0; i < 4; i++) {
      const a = q[i];
      const b = q[(i + 1) % 4];
      const mid = { x: (a.x + b.x) * 0.5, y: (a.y + b.y) * 0.5 };
      if (insidePolygon(mid, poly)) return true;
    }
  }
  const center = {
    x: (fb.minX + fb.maxX) * 0.5,
    y: (fb.minY + fb.maxY) * 0.5
  };
  if (insidePolygon(center, poly)) return true;

  for (const v of poly) {
    if (insidePolygon(v, frontQuad) || insidePolygon(v, backQuad)) return true;
  }

  for (const q of [frontQuad, backQuad]) {
    for (let i = 0; i < 4; i++) {
      const a = q[i];
      const b = q[(i + 1) % 4];
      for (let j = 0; j < poly.length; j++) {
        const c = poly[j];
        const d = poly[(j + 1) % poly.length];
        if (segmentsIntersect(a, b, c, d)) return true;
      }
    }
  }

  return false;
}

function getCeilingFloor(canvasHeight, isSampleRoom, presetId) {
  return canvasHeight * (presetId === 'living' ? 0.14 : isSampleRoom ? 0.27 : 0.16);
}

function getWallBottomAt(x, canvasWidth, canvasHeight, floorMask, floorHorizon, presetId) {
  const base = floorMask
    ? wallBaseAtCoordinates(x, canvasWidth, canvasHeight, floorMask, floorHorizon, canvasWidth * 0.035)
    : (floorHorizon ?? canvasHeight * 0.58);
  if (presetId === 'living' && x < canvasWidth * (148 / 1200)) {
    return Math.max(base, canvasHeight * 0.745);
  }
  if (presetId === 'entryway' && (x < canvasWidth * (320 / 1200) || x > canvasWidth * (870 / 1200))) {
    return Math.max(base, canvasHeight * 0.77);
  }
  return base;
}

function computePictureFrameAt({
  x,
  y,
  product = null,
  rect = null,
  rotation = 0,
  wallYaw = null,
  wallScaleFn = null,
  canvasWidth = 1200,
  canvasHeight = 800,
  isSampleRoom = true,
  floorMask = null,
  floorHorizon = null,
  cameraHorizon = null,
  presetId = null,
  objectMask = null,
  wallMask = null,
  ceilingMask = null
}) {
  const rawGeom = wallGeometryAt(x, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId, cameraHorizon, objectMask, wallMask, ceilingMask);
  const custom = typeof wallScaleFn === 'function' ? wallScaleFn(x) : null;
  const effScale = typeof custom === 'number'
    ? custom
    : (custom && typeof custom.scale === 'number' ? custom.scale : rawGeom.scale);
  const effYaw = wallYaw !== null && wallYaw !== undefined
    ? wallYaw
    : (custom && typeof custom.yaw === 'number' ? custom.yaw : rawGeom.yaw);

  let localRect;
  if (rect?.wallGeom?.scale > 0) {
    const ratio = effScale / rect.wallGeom.scale;
    localRect = {
      ...rect,
      width: rect.width * ratio,
      height: rect.height * ratio,
      wallGeom: { ...rawGeom, scale: effScale, yaw: effYaw }
    };
  } else if (product && !rect) {
    const dims = computeProductDimensions({
      mode: 'picture',
      product,
      scaleValue: 100,
      x,
      y,
      canvasWidth,
      canvasHeight,
      isSampleRoom,
      floorMask,
      floorHorizon,
      cameraHorizon,
      presetId,
      objectMask,
      wallMask,
      ceilingMask
    });
    const ratio = rawGeom.scale > 0 ? effScale / rawGeom.scale : 1;
    localRect = {
      ...dims,
      width: dims.width * ratio,
      height: dims.height * ratio,
      wallGeom: { ...rawGeom, scale: effScale, yaw: effYaw }
    };
  } else {
    const scaleFactor = typeof wallScaleFn === 'function' ? effScale : 1;
    const w = (rect?.width ?? Math.round(canvasWidth * 0.056)) * scaleFactor;
    const h = (rect?.height ?? Math.round(canvasHeight * 0.077)) * scaleFactor;
    localRect = {
      width: w,
      height: h,
      wallGeom: {
        ...rawGeom,
        scale: rawGeom.scale,
        yaw: effYaw
      }
    };
  }

  const fg = calculatePictureFrameGeometry({
    product,
    rect: localRect,
    scale: 100,
    rotation,
    x,
    y,
    canvasWidth,
    canvasHeight,
    isSampleRoom,
    floorMask,
    floorHorizon,
    cameraHorizon,
    presetId,
    wallYawOverride: effYaw,
    depthCm: 3.2,
    objectMask,
    wallMask,
    ceilingMask
  });
  const bounds = quadBounds([...fg.frontQuad, ...fg.backQuad]);
  return {
    fg,
    bounds,
    rect: localRect,
    wallId: rawGeom.wallId ?? 'default-front',
    planeMinX: rawGeom.planeMinX ?? 0,
    planeMaxX: rawGeom.planeMaxX ?? canvasWidth,
    leftExt: Math.max(4, x - bounds.minX),
    rightExt: Math.max(4, bounds.maxX - x),
    topExt: Math.max(4, y - bounds.minY),
    bottomExt: Math.max(4, bounds.maxY - y)
  };
}

export function findClearWallPosition({
  canvasWidth = 1200,
  canvasHeight = 800,
  rect = null,
  isSampleRoom = true,
  floorMask = null,
  floorHorizon = null,
  cameraHorizon = null,
  windowZones = [],
  windowMaskData = null,
  occlusionMaskData = null,
  existingPictures = [],
  product = null,
  presetId = null,
  wallScaleFn = null,
  wallMask = null,
  ceilingMask = null,
  doorMask = null,
  objectMask = null
}) {
  const baseW = rect?.width ?? Math.round(canvasWidth * 0.056);
  const baseH = rect?.height ?? Math.round(canvasHeight * 0.077);
  const margin = Math.max(10, canvasWidth * 0.008);
  const minGalleryDist = 180 * (canvasWidth / 1200);

  const frameAt = (cx, cy, scaleMul = 1) => {
    const baseRect = product ? null : rect;
    const scaledRect = baseRect && scaleMul !== 1
      ? { ...baseRect, width: baseRect.width * scaleMul, height: baseRect.height * scaleMul }
      : baseRect;
    if (product && scaleMul !== 1) {
      const dims = computeProductDimensions({
        mode: 'picture',
        product,
        scaleValue: 100 * scaleMul,
        x: cx,
        y: cy,
        canvasWidth,
        canvasHeight,
        isSampleRoom,
        floorMask,
        floorHorizon,
        presetId
      });
      return computePictureFrameAt({
        x: cx,
        y: cy,
        product,
        rect: dims,
        wallScaleFn,
        canvasWidth,
        canvasHeight,
        isSampleRoom,
        floorMask,
        floorHorizon,
        cameraHorizon,
        presetId,
        objectMask,
        wallMask,
        ceilingMask
      });
    }
    return computePictureFrameAt({
      x: cx,
      y: cy,
      product,
      rect: scaledRect,
      wallScaleFn,
      canvasWidth,
      canvasHeight,
      isSampleRoom,
      floorMask,
      floorHorizon,
      cameraHorizon,
      presetId,
      objectMask,
      wallMask,
      ceilingMask
    });
  };

  const scaledZoneObjs = getScaledZones(windowZones, canvasWidth, canvasHeight);
  const planes = getWallPlanes({ canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId, cameraHorizon, objectMask, wallMask, ceilingMask });

  // Preferred reference X for spacing multiple pictures across the room
  const preferredX = presetId === 'living'
    ? (existingPictures.length === 1 ? canvasWidth * 0.23 : canvasWidth * 0.065)
    : existingPictures.length === 1
      ? canvasWidth * 0.81
      : existingPictures.length >= 2
        ? canvasWidth * 0.42
        : canvasWidth * 0.25;

  const ceilingFloor = getCeilingFloor(canvasHeight, isSampleRoom, presetId);
  const ceilingLimit = Math.max(margin, ceilingFloor);
  const seamPad = Math.max(36, canvasWidth * 0.032);
  const isMaskDrivenRoom = !presetId || (presetId !== 'living' && presetId !== 'dining' && presetId !== 'entryway');
  const cleanPlaneInfo = new Map();
  if (isMaskDrivenRoom) {
    const probeEyeY = Math.max(
      Math.round(ceilingLimit + canvasHeight * 0.08),
      Math.min(canvasHeight - 1, Math.round((cameraHorizon ?? canvasHeight * 0.48) - canvasHeight * 0.06))
    );
    const broadMinW = 350 * (canvasWidth / 1200);
    for (const plane of planes) {
      const pLeft = Math.max(margin, plane.planeMinX);
      const pRight = Math.min(canvasWidth - margin, plane.planeMaxX);
      const pSpan = pRight - pLeft;
      if (pSpan <= broadMinW) continue;
      const scanL = Math.round(pLeft + (plane.planeMinX > 0 ? seamPad * 0.5 : 0));
      const scanR = Math.round(pRight - (plane.planeMaxX < canvasWidth ? seamPad * 0.5 : 0));
      const step = Math.max(4, (scanR - scanL) / 32);
      let bestStart = scanL, bestEnd = scanR, bestLen = 0;
      let curStart = null;
      for (let sx = scanL; sx <= scanR; sx += step) {
        const cx = Math.min(canvasWidth - 1, Math.max(0, Math.round(sx)));
        const pIdx = probeEyeY * canvasWidth + cx;
        const isClean =
          (!wallMask || wallMask[pIdx] >= 128) &&
          (!ceilingMask || ceilingMask[pIdx] <= 127) &&
          (!doorMask || doorMask[pIdx] <= 127) &&
          (!windowMaskData || windowMaskData[pIdx * 4 + 3] <= 30) &&
          (!occlusionMaskData || occlusionMaskData[pIdx * 4 + 3] <= 30);
        if (isClean) {
          if (curStart === null) curStart = cx;
          if (cx - curStart > bestLen) {
            bestLen = cx - curStart;
            bestStart = curStart;
            bestEnd = cx;
          }
        } else {
          curStart = null;
        }
      }
      cleanPlaneInfo.set(plane.wallId, bestLen >= 220 * (canvasWidth / 1200)
        ? { cleanMid: (bestStart + bestEnd) * 0.5, cleanSpan: bestLen }
        : { cleanMid: (pLeft + pRight) * 0.5, cleanSpan: pSpan });
    }
  }

  const stepX = Math.max(8, Math.round(canvasWidth / 64));
  const xSet = new Set();
  for (let x = Math.round(margin); x <= Math.round(canvasWidth - margin); x += stepX) {
    xSet.add(x);
  }
  xSet.add(Math.round(preferredX));

  for (const plane of planes) {
    const pLeft = Math.max(margin, plane.planeMinX);
    const pRight = Math.min(canvasWidth - margin, plane.planeMaxX);
    if (pRight <= pLeft) continue;
    const midX = (pLeft + pRight) * 0.5;
    xSet.add(Math.round(midX));
    const cInfo = cleanPlaneInfo.get(plane.wallId);
    if (cInfo) {
      xSet.add(Math.round(cInfo.cleanMid));
      xSet.add(Math.round(cInfo.cleanMid - cInfo.cleanSpan * 0.17));
      xSet.add(Math.round(cInfo.cleanMid + cInfo.cleanSpan * 0.17));
    }
    const lFrame = frameAt(Math.min(pRight, pLeft + Math.min(40, (pRight - pLeft) * 0.4)), canvasHeight * 0.30);
    const rFrame = frameAt(Math.max(pLeft, pRight - Math.min(40, (pRight - pLeft) * 0.4)), canvasHeight * 0.30);
    xSet.add(Math.ceil(pLeft + lFrame.leftExt));
    xSet.add(Math.floor(pRight - rFrame.rightExt));
  }

  for (const zoneObj of scaledZoneObjs) {
    const rProbe = Math.min(canvasWidth - margin, zoneObj.bounds.maxX + 40);
    const lProbe = Math.max(margin, zoneObj.bounds.minX - 40);
    const rFrame = frameAt(rProbe, canvasHeight * 0.30);
    const lFrame = frameAt(lProbe, canvasHeight * 0.30);
    xSet.add(Math.ceil(zoneObj.bounds.maxX + rFrame.leftExt + 1));
    xSet.add(Math.floor(zoneObj.bounds.minX - lFrame.rightExt - 1));
  }

  const candidateXs = Array.from(xSet).sort((a, b) => a - b);

  // Precompute existing picture projected footprints at their respective wall positions
  const existingFootprints = (existingPictures || []).map(ep => {
    const epFrame = computePictureFrameAt({
      x: ep.x,
      y: ep.y,
      product: ep.product ?? null,
      rect: ep.rect ?? (ep.product ? null : { width: baseW, height: baseH }),
      wallYaw: ep.wallYaw ?? null,
      canvasWidth,
      canvasHeight,
      isSampleRoom,
      floorMask,
      floorHorizon,
      cameraHorizon,
      presetId,
      objectMask,
      wallMask,
      ceilingMask
    });
    return {
      x: ep.x,
      y: ep.y,
      wallId: epFrame.wallId,
      bounds: epFrame.bounds,
      halfW: epFrame.rect.width / 2,
      halfH: epFrame.rect.height / 2
    };
  });

  const stepY = Math.max(12, Math.round(canvasHeight / 40));
  const wallTopYAt = (wallMask || ceilingMask) ? (() => {
    const cache = new Int32Array(canvasWidth).fill(-2);
    const maxCeilY = Math.round(canvasHeight * 0.85);
    return (colX) => {
      const cx = Math.max(0, Math.min(canvasWidth - 1, Math.round(colX)));
      if (cache[cx] !== -2) return cache[cx];
      let topY = -1;
      if (wallMask) {
        for (let sy = 0; sy < canvasHeight; sy++) {
          const pIdx = sy * canvasWidth + cx;
          if (wallMask[pIdx] >= 128 && (!ceilingMask || ceilingMask[pIdx] <= 127)) {
            topY = sy;
            break;
          }
        }
      } else {
        let seenCeil = false;
        for (let sy = 0; sy < maxCeilY; sy++) {
          const isCeil = ceilingMask[sy * canvasWidth + cx] > 127;
          if (isCeil) {
            seenCeil = true;
          } else if (seenCeil) {
            topY = sy;
            break;
          }
        }
        if (!seenCeil) topY = 0;
      }
      cache[cx] = topY;
      return topY;
    };
  })() : null;

  const evaluateCandidates = (scaleMul) => {
    const list = [];
    for (const x of candidateXs) {
      const probeFrame = frameAt(x, canvasHeight * 0.30, scaleMul);
      const planeLeft = Math.max(margin, probeFrame.planeMinX);
      const planeRight = Math.min(canvasWidth - margin, probeFrame.planeMaxX);
      if (probeFrame.bounds.minX < planeLeft - 0.05 || probeFrame.bounds.maxX > planeRight + 0.05) continue;

      const wallBottom = getWallBottomAt(x, canvasWidth, canvasHeight, floorMask, floorHorizon, presetId);
      const wallTop = ceilingLimit + probeFrame.topExt;
      const maxCenterY = wallBottom - probeFrame.bottomExt - 2;
      if (maxCenterY <= wallTop) continue;

      const idealY = isMaskDrivenRoom
        ? Math.round(Math.max(
            wallTop + (maxCenterY - wallTop) * 0.15,
            Math.min(maxCenterY - (maxCenterY - wallTop) * 0.12, (cameraHorizon ?? canvasHeight * 0.48) - canvasHeight * 0.06)
          ))
        : Math.round(wallTop + (maxCenterY - wallTop) * 0.22);
      const ySet = new Set([idealY, Math.round(wallTop), Math.round(maxCenterY)]);
      for (let y = Math.round(wallTop); y <= Math.round(maxCenterY); y += stepY) {
        ySet.add(y);
      }

      for (const y of ySet) {
        const frame = frameAt(x, y, scaleMul);
        if (frame.bounds.minX < planeLeft - 0.05 || frame.bounds.maxX > planeRight + 0.05) continue;
        if (frame.bounds.minY < ceilingLimit - 0.5) continue;
        if (frame.bounds.maxY > wallBottom + 0.5) continue;

        let windowHits = 0;
        let occlusionHits = 0;
        let doorHits = 0;
        let ceilHits = 0;
        let nonWallHits = 0;
        let samples = 0;
        let trimWinHits = 0;
        let trimDoorHits = 0;
        let trimSamples = 0;
        const trimPad = Math.max(10, Math.round(canvasWidth * 0.020));

        if (windowMaskData || occlusionMaskData || wallMask || doorMask || ceilingMask) {
          const spanW = frame.bounds.maxX - frame.bounds.minX;
          const spanH = frame.bounds.maxY - frame.bounds.minY;
          const stepSample = Math.max(6, Math.round(Math.min(spanW, spanH) * 0.18));
          for (let sy = Math.round(frame.bounds.minY); sy <= Math.round(frame.bounds.maxY); sy += stepSample) {
            for (let sx = Math.round(frame.bounds.minX); sx <= Math.round(frame.bounds.maxX); sx += stepSample) {
              samples++;
              if (sx < 0 || sy < 0 || sx >= canvasWidth || sy >= canvasHeight) {
                windowHits += 2;
                nonWallHits++;
                continue;
              }
              const pIdx = sy * canvasWidth + sx;
              const idx = pIdx * 4;
              if (windowMaskData && windowMaskData[idx + 3] > 30) windowHits++;
              if (occlusionMaskData && occlusionMaskData[idx + 3] > 30) occlusionHits++;
              if (doorMask && doorMask[pIdx] > 127) doorHits++;
              if (ceilingMask && ceilingMask[pIdx] > 127) ceilHits++;
              if (wallMask && wallMask[pIdx] < 128) nonWallHits++;
            }
          }

          if (windowMaskData || doorMask) {
            const tMinX = Math.max(0, Math.round(frame.bounds.minX - trimPad));
            const tMaxX = Math.min(canvasWidth - 1, Math.round(frame.bounds.maxX + trimPad));
            const tMinY = Math.max(0, Math.round(frame.bounds.minY - trimPad));
            const tMaxY = Math.min(canvasHeight - 1, Math.round(frame.bounds.maxY + trimPad));
            for (let sy = tMinY; sy <= tMaxY; sy += stepSample) {
              for (let sx = tMinX; sx <= tMaxX; sx += stepSample) {
                trimSamples++;
                const pIdx = sy * canvasWidth + sx;
                if (windowMaskData && windowMaskData[pIdx * 4 + 3] > 30) trimWinHits++;
                if (doorMask && doorMask[pIdx] > 127) trimDoorHits++;
              }
            }
          }
        }

        const absYaw = Math.abs(frame.rect?.wallGeom?.yaw ?? 0);
        let slopedEavePenalty = 0;
        let eaveSlopeReject = false;
        if ((wallMask || ceilingMask) && absYaw >= 65) {
          const uMinX = Math.max(0, Math.round(frame.bounds.minX - trimPad));
          const uMaxX = Math.min(canvasWidth - 1, Math.round(frame.bounds.maxX + trimPad));
          const uMinY = Math.max(0, Math.round(frame.bounds.minY - trimPad));
          const fMinX = Math.max(0, Math.round(frame.bounds.minX));
          const fMaxX = Math.min(canvasWidth - 1, Math.round(frame.bounds.maxX));
          const fMinY = Math.max(0, Math.round(frame.bounds.minY));

          let eaveCornerHit = false;
          for (const [px, py] of [[uMinX, uMinY], [uMaxX, uMinY], [fMinX, uMinY], [fMaxX, uMinY]]) {
            const pIdx = py * canvasWidth + px;
            if ((ceilingMask && ceilingMask[pIdx] > 127) || (wallMask && wallMask[pIdx] < 128)) {
              eaveCornerHit = true;
              break;
            }
          }
          if (!eaveCornerHit && ceilingMask) {
            for (const [px, py] of [[uMinX, fMinY], [uMaxX, fMinY]]) {
              if (ceilingMask[py * canvasWidth + px] > 127) {
                eaveCornerHit = true;
                break;
              }
            }
          }

          const rawProbeL = Math.max(Math.round(planeLeft), uMinX);
          const rawProbeR = Math.min(Math.round(planeRight), uMaxX);
          const probeL = rawProbeR > rawProbeL ? rawProbeL : fMinX;
          const probeR = rawProbeR > rawProbeL ? rawProbeR : fMaxX;
          const topYLeft = wallTopYAt(probeL);
          const topYRight = wallTopYAt(probeR);
          const probeSpanW = Math.max(1, probeR - probeL);
          const topSlope = (topYLeft >= 0 && topYRight >= 0) ? Math.abs(topYLeft - topYRight) / probeSpanW : Infinity;
          const outerDownward = topYLeft >= 0 && topYRight >= 0 && (
            (x < canvasWidth * 0.5 && topYLeft - topYRight >= Math.max(8, probeSpanW * 0.25)) ||
            (x >= canvasWidth * 0.5 && topYRight - topYLeft >= Math.max(8, probeSpanW * 0.25))
          );
          const nearSteepTop = topYLeft >= 0 && topYRight >= 0 &&
            topSlope >= 0.35 &&
            Math.abs(topYLeft - topYRight) >= 10 &&
            Math.max(topYLeft, topYRight) >= fMinY - trimPad * 2;
          const steepInwardEave = topYLeft >= 0 && topYRight >= 0 &&
            topSlope >= 0.55 &&
            Math.abs(topYLeft - topYRight) >= 12;

          if (eaveCornerHit || topYLeft < 0 || topYRight < 0 || outerDownward || nearSteepTop || steepInwardEave) {
            eaveSlopeReject = true;
            slopedEavePenalty = 4000;
          }
        }

        let kneeWallPenalty = 0;
        if (windowMaskData && y > (cameraHorizon ?? canvasHeight * 0.48) + canvasHeight * 0.06) {
          const probeX = Math.max(0, Math.min(canvasWidth - 1, Math.round(x)));
          const probeEndY = Math.min(canvasHeight - 1, Math.round(frame.bounds.minY));
          for (let py = Math.round(ceilingLimit); py <= probeEndY; py += 8) {
            if (windowMaskData[(py * canvasWidth + probeX) * 4 + 3] > 30) {
              kneeWallPenalty = 6000;
              break;
            }
          }
        }

        let inWindowPolygon = false;
        for (const zoneObj of scaledZoneObjs) {
          if (frameIntersectsPolygon(frame.fg.frontQuad, frame.fg.backQuad, zoneObj)) {
            inWindowPolygon = true;
            break;
          }
        }

        let pictureOverlapPenalty = 0;
        let rowAlignPenalty = 0;
        const planeSpan = Math.max(1, planeRight - planeLeft);
        const minEdgeGapX = Math.max(18, canvasWidth * 0.025);
        const adaptiveGalleryDist = Math.min(minGalleryDist, planeSpan * 0.40);
        for (const ep of existingFootprints) {
          const dx = Math.abs(x - ep.x);
          const dy = Math.abs(y - ep.y);
          const centerDist = Math.hypot(dx, dy);
          const overlapX = frame.bounds.maxX > ep.bounds.minX - 6 && frame.bounds.minX < ep.bounds.maxX + 6;
          const overlapY = frame.bounds.maxY > ep.bounds.minY - 6 && frame.bounds.minY < ep.bounds.maxY + 6;
          if (overlapX && overlapY) {
            pictureOverlapPenalty += 3000;
          }
          if (!presetId && ep.wallId === frame.wallId) {
            rowAlignPenalty += dy * 3.0;
            const gapX = Math.max(frame.bounds.minX - ep.bounds.maxX, ep.bounds.minX - frame.bounds.maxX);
            if (gapX < minEdgeGapX) {
              if (centerDist < adaptiveGalleryDist) {
                pictureOverlapPenalty += 1500 + (adaptiveGalleryDist - centerDist) * 5;
              } else {
                pictureOverlapPenalty += 1500 + (minEdgeGapX - gapX) * 15;
              }
            } else if (dx < adaptiveGalleryDist) {
              pictureOverlapPenalty += (adaptiveGalleryDist - dx) * 2.0;
            }
          } else if (centerDist < minGalleryDist) {
            pictureOverlapPenalty += 1500 + (minGalleryDist - centerDist) * 5;
          }
        }

        const shinThresholdY = Math.max(idealY + canvasHeight * 0.06, wallTop + (maxCenterY - wallTop) * 0.62);
        const shinHeightPenalty = (isMaskDrivenRoom && y > shinThresholdY) ? 900 + (y - shinThresholdY) * 4 : 0;

        let cornerSeamPenalty = 0;
        if (isMaskDrivenRoom && planeRight - planeLeft > 220 * (canvasWidth / 1200)) {
          if (frame.planeMinX > 0) {
            const leftGap = frame.bounds.minX - frame.planeMinX;
            if (leftGap < seamPad) cornerSeamPenalty += (seamPad - leftGap) * 0.8 + 4;
          }
          if (frame.planeMaxX < canvasWidth) {
            const rightGap = frame.planeMaxX - frame.bounds.maxX;
            if (rightGap < seamPad) cornerSeamPenalty += (seamPad - rightGap) * 0.8 + 4;
          }
        }

        let furnHaloPenalty = 0;
        let furnHaloRatio = 0;
        if (isMaskDrivenRoom && occlusionMaskData) {
          const furnPadY = Math.max(18, Math.round(canvasHeight * 0.028));
          const furnPadX = Math.max(12, Math.round(canvasWidth * 0.012));
          const fMinX = Math.round(frame.bounds.minX);
          const fMaxX = Math.round(frame.bounds.maxX);
          const fMinY = Math.round(frame.bounds.minY);
          const fMaxY = Math.round(frame.bounds.maxY);
          const hMinX = Math.max(0, fMinX - furnPadX);
          const hMaxX = Math.min(canvasWidth - 1, fMaxX + furnPadX);
          const hMaxY = Math.min(canvasHeight - 1, fMaxY + furnPadY);
          const fStep = Math.max(4, Math.min(8, Math.round(Math.min(furnPadX, furnPadY) * 0.45)));
          let furnHaloHits = 0;
          let furnHaloSamples = 0;

          for (let sy = Math.max(0, fMinY); sy <= Math.min(canvasHeight - 1, fMaxY); sy += fStep) {
            for (let sx = hMinX; sx < fMinX; sx += fStep) {
              furnHaloSamples++;
              if (occlusionMaskData[(sy * canvasWidth + sx) * 4 + 3] > 30) furnHaloHits++;
            }
            for (let sx = fMaxX + 1; sx <= hMaxX; sx += fStep) {
              furnHaloSamples++;
              if (occlusionMaskData[(sy * canvasWidth + sx) * 4 + 3] > 30) furnHaloHits++;
            }
          }
          for (let sy = fMaxY + 1; sy <= hMaxY; sy += fStep) {
            for (let sx = hMinX; sx <= hMaxX; sx += fStep) {
              furnHaloSamples++;
              if (occlusionMaskData[(sy * canvasWidth + sx) * 4 + 3] > 30) furnHaloHits++;
            }
          }
          if (furnHaloSamples > 0 && furnHaloHits > 0) {
            furnHaloRatio = furnHaloHits / furnHaloSamples;
            furnHaloPenalty = 120 + furnHaloRatio * 2400;
          }
        }

        let targetX = preferredX;
        const cleanInfo = isMaskDrivenRoom ? cleanPlaneInfo.get(frame.wallId) : null;
        if (cleanInfo) {
          const frameW = Math.max(24, frame.bounds.maxX - frame.bounds.minX);
          const idealPairGap = Math.min(
            cleanInfo.cleanSpan * 0.34,
            Math.max(minGalleryDist, frameW * 1.9 + 50 * (canvasWidth / 1200))
          );
          if (existingFootprints.length === 0) {
            targetX = cleanInfo.cleanMid - idealPairGap * 0.5;
          } else if (existingFootprints.length === 1) {
            const ep = existingFootprints[0];
            if (ep.wallId === frame.wallId) {
              targetX = ep.x <= cleanInfo.cleanMid
                ? ep.x + idealPairGap
                : ep.x - idealPairGap;
            } else {
              targetX = cleanInfo.cleanMid;
            }
          } else {
            targetX = cleanInfo.cleanMid;
          }
        }

        const winRatio = samples ? windowHits / samples : 0;
        const occRatio = samples ? occlusionHits / samples : 0;
        const doorRatio = samples ? doorHits / samples : 0;
        const ceilRatio = samples ? ceilHits / samples : 0;
        const nonWallRatio = samples ? nonWallHits / samples : 0;
        const trimWinRatio = trimSamples ? trimWinHits / trimSamples : 0;
        const trimDoorRatio = trimSamples ? trimDoorHits / trimSamples : 0;
        const projWidth = Math.abs(frame.fg.frontQuad[1].x - frame.fg.frontQuad[0].x);
        const minSliverW = isMaskDrivenRoom ? Math.max(24, canvasWidth * 0.045) : Math.max(8, canvasWidth * 0.024);
        const yawPenalty = isMaskDrivenRoom ? (absYaw > 70 ? 220 : absYaw > 50 ? 60 : absYaw > 20 ? 15 : 0) : 0;
        const tightPlanePenalty = (planeRight - planeLeft) - (frame.bounds.maxX - frame.bounds.minX) < 18 * (canvasWidth / 1200) ? 180 : 0;
        const strictReject = projWidth < minSliverW || winRatio > 0.02 || doorRatio > 0.02 || trimWinRatio > 0.04 || trimDoorRatio > 0.04 || ceilRatio > 0.02 || occRatio > 0.08 || furnHaloRatio > 0.15 || (wallMask && nonWallRatio > 0.15) || kneeWallPenalty > 0 || eaveSlopeReject;

        let score = (strictReject ? 100000 : 0) + kneeWallPenalty + slopedEavePenalty + yawPenalty + tightPlanePenalty + cornerSeamPenalty + rowAlignPenalty + shinHeightPenalty + furnHaloPenalty + (winRatio * 3000) + (doorRatio * 3000) + (trimWinRatio * 1800) + (trimDoorRatio * 1800) + (ceilRatio * 3000) + (nonWallRatio * 1500) + (inWindowPolygon ? 3000 : 0) + pictureOverlapPenalty + (occRatio * 3000);
        score += Math.abs(x - targetX) * (isMaskDrivenRoom ? 0.015 : 0.005) + Math.abs(y - idealY) * 0.002;

        list.push({ x, y, score, winRatio, occRatio });
      }
    }
    list.sort((a, b) => a.score - b.score);
    return list;
  };

  const candidates = evaluateCandidates(1);
  if (candidates.length && candidates[0].score < 800) {
    return { x: candidates[0].x, y: candidates[0].y };
  }

  for (const fitMul of [0.85, 0.72, 0.58]) {
    const scaledCandidates = evaluateCandidates(fitMul);
    if (scaledCandidates.length && scaledCandidates[0].score < 800) {
      return { x: scaledCandidates[0].x, y: scaledCandidates[0].y };
    }
  }

  if (candidates.length) {
    return { x: candidates[0].x, y: candidates[0].y };
  }

  // Fallback staggered positions across the room avoiding existing pictures
  const fallbacks = [
    { x: Math.round(canvasWidth * 0.12), y: Math.round(canvasHeight * 0.28) },
    { x: Math.round(canvasWidth * 0.52), y: Math.round(canvasHeight * 0.32) },
    { x: Math.round(canvasWidth * 0.84), y: Math.round(canvasHeight * 0.30) }
  ];
  for (const fb of fallbacks) {
    if (existingFootprints.every(ep => Math.hypot(fb.x - ep.x, fb.y - ep.y) >= minGalleryDist * 0.8)) {
      return fb;
    }
  }
  return fallbacks[Math.min(existingPictures.length, fallbacks.length - 1)];
}

export function constrainPosition({
  mode,
  x,
  y,
  rect,
  quad = null,
  rotation = 0,
  canvasWidth = 1200,
  canvasHeight = 800,
  isSampleRoom = true,
  floorMask = null,
  floorHorizon = null,
  cameraHorizon = null,
  windowZones = [],
  otherPictureBounds = [],
  projectAt = null,
  previous = null,
  preferCoverage = false,
  presetId = null,
  wallYaw = null,
  product = null,
  objectMask = null,
  wallMask = null,
  ceilingMask = null
}) {
  const reqX = Number.isFinite(x) ? x : canvasWidth * 0.5;
  const reqY = Number.isFinite(y) ? y : canvasHeight * 0.5;
  let cx = reqX;
  let cy = reqY;

  if (mode === 'picture') {
    const margin = Math.max(8, canvasWidth * 0.008);
    const ceilingFloor = getCeilingFloor(canvasHeight, isSampleRoom, presetId);
    const ceilingLimit = Math.max(margin, ceilingFloor);
    const planes = getWallPlanes({ canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId, cameraHorizon, objectMask, wallMask, ceilingMask });

    const wallBottomAt = (px) => getWallBottomAt(px, canvasWidth, canvasHeight, floorMask, floorHorizon, presetId);

    const frameAt = (px, py) => computePictureFrameAt({
      x: px,
      y: py,
      product,
      rect,
      rotation,
      wallYaw,
      canvasWidth,
      canvasHeight,
      isSampleRoom,
      floorMask,
      floorHorizon,
      cameraHorizon,
      presetId,
      objectMask,
      wallMask,
      ceilingMask
    });

    const clampToPlane = (px, py) => {
      const clampedInCanvas = Math.max(margin, Math.min(canvasWidth - margin, px));
      const plane = planes.find(p => clampedInCanvas <= p.snapMaxX) ?? planes[planes.length - 1];
      const planeLeft = Math.max(margin, plane.planeMinX);
      const planeRight = Math.min(canvasWidth - margin, plane.planeMaxX);
      let nx = Math.max(planeLeft, Math.min(planeRight, clampedInCanvas));
      for (let iter = 0; iter < 3; iter++) {
        const info = frameAt(nx, py);
        const minX = planeLeft + info.leftExt;
        const maxX = planeRight - info.rightExt;
        if (minX <= maxX) {
          const nextX = Math.max(minX, Math.min(maxX, nx));
          if (Math.abs(nextX - nx) < 0.05) { nx = nextX; break; }
          nx = nextX;
        } else {
          nx = (planeLeft + planeRight) * 0.5;
          break;
        }
      }
      const infoX = frameAt(nx, py);
      if (infoX.bounds.minX < planeLeft && planeRight - planeLeft >= infoX.leftExt + infoX.rightExt) {
        nx = Math.min(planeRight - infoX.rightExt, nx + (planeLeft - infoX.bounds.minX));
      } else if (infoX.bounds.maxX > planeRight && planeRight - planeLeft >= infoX.leftExt + infoX.rightExt) {
        nx = Math.max(planeLeft + infoX.leftExt, nx - (infoX.bounds.maxX - planeRight));
      }
      const infoFinalX = frameAt(nx, py);
      const localMinY = ceilingLimit + infoFinalX.topExt;
      const localMaxY = Math.max(localMinY, wallBottomAt(nx) - infoFinalX.bottomExt);
      const ny = Math.max(localMinY, Math.min(localMaxY, py));
      return { x: nx, y: ny, info: frameAt(nx, ny) };
    };

    const clamped = clampToPlane(cx, cy);
    cx = clamped.x;
    cy = clamped.y;

    const scaledZones = getScaledZones(windowZones, canvasWidth, canvasHeight);
    const hitsAnyZone = (info) =>
      scaledZones.some(z => frameIntersectsPolygon(info.fg.frontQuad, info.fg.backQuad, z));

    const isValidClear = (px, py) => {
      const info = frameAt(px, py);
      const pLeft = Math.max(margin, info.planeMinX);
      const pRight = Math.min(canvasWidth - margin, info.planeMaxX);
      if (info.bounds.minX < pLeft - 0.05 || info.bounds.maxX > pRight + 0.05) return false;
      if (info.bounds.minY < ceilingLimit - 0.5) return false;
      if (info.bounds.maxY > wallBottomAt(px) + 0.5) return false;
      if (hitsOtherPictures(info.bounds, otherPictureBounds)) return false;
      return !hitsAnyZone(info);
    };

    if (scaledZones.length > 0 || otherPictureBounds.length > 0) {
      const blockers = [
        ...scaledZones.map(z => ({ type: 'zone', obj: z, bounds: z.bounds, pad: 3 })),
        ...otherPictureBounds.filter(Boolean).map(ob => ({ type: 'pic', obj: ob, bounds: ob, pad: 2 }))
      ];

      const hitsBlocker = (info, b) =>
        b.type === 'zone'
          ? frameIntersectsPolygon(info.fg.frontQuad, info.fg.backQuad, b.obj)
          : (info.bounds.maxX > b.bounds.minX && info.bounds.minX < b.bounds.maxX &&
             info.bounds.maxY > b.bounds.minY && info.bounds.minY < b.bounds.maxY);

      for (let pass = 0; pass < 3; pass++) {
        let moved = false;
        for (let bi = 0; bi < blockers.length; bi++) {
          const blk = blockers[bi];
          const currInfo = frameAt(cx, cy);
          if (!hitsBlocker(currInfo, blk)) continue;

          const pad = blk.pad;
          const rawCandidates = [
            { x: blk.bounds.minX - currInfo.rightExt - pad, y: cy, dir: 'left' },
            { x: blk.bounds.maxX + currInfo.leftExt + pad, y: cy, dir: 'right' },
            { x: cx, y: blk.bounds.minY - currInfo.bottomExt - pad, dir: 'top' },
            { x: cx, y: blk.bounds.maxY + currInfo.topExt + pad, dir: 'bottom' }
          ];

          const expanded = [...rawCandidates];
          for (const cand of rawCandidates) {
            let px = cand.x;
            let py = cand.y;
            for (let hop = 0; hop < blockers.length; hop++) {
              const probe = frameAt(px, py);
              const other = blockers.find((b, idx) => idx !== bi && hitsBlocker(probe, b));
              if (!other) break;
              if (cand.dir === 'left') px = other.bounds.minX - probe.rightExt - other.pad;
              else if (cand.dir === 'right') px = other.bounds.maxX + probe.leftExt + other.pad;
              else if (cand.dir === 'top') py = other.bounds.minY - probe.bottomExt - other.pad;
              else py = other.bounds.maxY + probe.topExt + other.pad;
            }
            if (px !== cand.x || py !== cand.y) {
              expanded.push({ x: px, y: py, dir: cand.dir });
            }
          }

          // Also include plane-clamped versions of edge-pushed candidates
          const withPlaneClamp = [];
          for (const cand of expanded) {
            withPlaneClamp.push(cand);
            const cp = clampToPlane(cand.x, cand.y);
            if (Math.hypot(cp.x - cand.x, cp.y - cand.y) > 0.5) {
              withPlaneClamp.push({ x: cp.x, y: cp.y, dir: cand.dir });
            }
          }

          let best = null;
          let bestCost = Infinity;
          for (const cand of withPlaneClamp) {
            const cInfo = frameAt(cand.x, cand.y);
            const pLeft = Math.max(margin, cInfo.planeMinX);
            const pRight = Math.min(canvasWidth - margin, cInfo.planeMaxX);
            if (cInfo.bounds.minX < pLeft - 0.05 || cInfo.bounds.maxX > pRight + 0.05) continue;
            if (cInfo.bounds.minY < ceilingLimit - 0.5) continue;
            if (cInfo.bounds.maxY > wallBottomAt(cand.x) + 0.5) continue;
            if (hitsBlocker(cInfo, blk)) continue;
            const hitsOther = blockers.some((b, idx) => idx !== bi && hitsBlocker(cInfo, b));
            const cost = Math.hypot(cand.x - cx, cand.y - cy) + (hitsOther ? 10000 : 0);
            if (cost < bestCost) {
              bestCost = cost;
              best = cand;
            }
          }

          if (best) {
            cx = best.x;
            cy = best.y;
            moved = true;
          }
        }
        if (!moved) break;
      }

      const finalClamped = clampToPlane(cx, cy);
      cx = finalClamped.x;
      cy = finalClamped.y;
    }

    if (!isValidClear(cx, cy)) {
      if (previous && isValidClear(previous.x, previous.y)) {
        return { x: previous.x, y: previous.y };
      }
      const gxSet = new Set();
      const stepX = Math.max(12, Math.round(canvasWidth / 48));
      const stepY = Math.max(12, Math.round(canvasHeight / 36));
      for (let gx = Math.round(margin); gx <= Math.round(canvasWidth - margin); gx += stepX) {
        gxSet.add(gx);
      }
      for (const plane of planes) {
        const pLeft = Math.max(margin, plane.planeMinX);
        const pRight = Math.min(canvasWidth - margin, plane.planeMaxX);
        if (pRight <= pLeft) continue;
        gxSet.add(Math.round((pLeft + pRight) * 0.5));
        const lInfo = frameAt(Math.min(pRight, pLeft + Math.min(30, (pRight - pLeft) * 0.4)), cy);
        const rInfo = frameAt(Math.max(pLeft, pRight - Math.min(30, (pRight - pLeft) * 0.4)), cy);
        gxSet.add(Math.ceil(pLeft + lInfo.leftExt));
        gxSet.add(Math.floor(pRight - rInfo.rightExt));
      }
      for (const z of scaledZones) {
        const rInfo = frameAt(Math.min(canvasWidth - margin, z.bounds.maxX + 40), cy);
        const lInfo = frameAt(Math.max(margin, z.bounds.minX - 40), cy);
        gxSet.add(Math.ceil(z.bounds.maxX + rInfo.leftExt + 3));
        gxSet.add(Math.floor(z.bounds.minX - lInfo.rightExt - 3));
      }
      for (const ob of otherPictureBounds) {
        if (!ob) continue;
        const rInfo = frameAt(Math.min(canvasWidth - margin, ob.maxX + 40), cy);
        const lInfo = frameAt(Math.max(margin, ob.minX - 40), cy);
        gxSet.add(Math.ceil(ob.maxX + rInfo.leftExt + 2));
        gxSet.add(Math.floor(ob.minX - lInfo.rightExt - 2));
      }

      let bestPt = null;
      let bestDist = Infinity;
      for (const gx of gxSet) {
        const probe = frameAt(gx, ceilingLimit + 20);
        const pLeft = Math.max(margin, probe.planeMinX);
        const pRight = Math.min(canvasWidth - margin, probe.planeMaxX);
        if (probe.bounds.minX < pLeft - 0.05 || probe.bounds.maxX > pRight + 0.05) continue;
        const localMinY = ceilingLimit + probe.topExt;
        const localMaxY = Math.max(localMinY, wallBottomAt(gx) - probe.bottomExt);
        const gySet = new Set([Math.round(localMinY), Math.round(localMaxY)]);
        for (let gy = Math.round(localMinY); gy <= Math.round(localMaxY); gy += stepY) {
          gySet.add(gy);
        }
        for (const gy of gySet) {
          const dist = Math.hypot(gx - reqX, gy - reqY);
          if (dist >= bestDist) continue;
          if (isValidClear(gx, gy)) {
            bestDist = dist;
            bestPt = { x: gx, y: gy };
          }
        }
      }
      if (bestPt) {
        return bestPt;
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

export function fitPictureToWall({
  x,
  y,
  rawRect = null,
  scale = 100,
  rotation = 0,
  canvasWidth = 1200,
  canvasHeight = 800,
  isSampleRoom = true,
  floorMask = null,
  floorHorizon = null,
  cameraHorizon = null,
  windowZones = [],
  otherPictureBounds = [],
  previous = null,
  presetId = null,
  wallYaw = null,
  product = null,
  objectMask = null,
  wallMask = null,
  ceilingMask = null
}) {
  const resolvedRect = rawRect ?? (product ? computeProductDimensions({
    mode: 'picture',
    product,
    scaleValue: scale,
    x,
    y,
    canvasWidth,
    canvasHeight,
    isSampleRoom,
    floorMask,
    floorHorizon,
    cameraHorizon,
    presetId,
    objectMask,
    wallMask,
    ceilingMask
  }) : null);
  if (!resolvedRect) return { x, y, fit: 1 };

  const margin = Math.max(8, canvasWidth * 0.008);
  const ceilingFloor = getCeilingFloor(canvasHeight, isSampleRoom, presetId);
  const ceilingLimit = Math.max(margin, ceilingFloor);
  const scaledZones = getScaledZones(windowZones, canvasWidth, canvasHeight);

  const isFrameValidAt = (px, py, rect) => {
    const info = computePictureFrameAt({
      x: px,
      y: py,
      product,
      rect,
      rotation,
      wallYaw,
      canvasWidth,
      canvasHeight,
      isSampleRoom,
      floorMask,
      floorHorizon,
      cameraHorizon,
      presetId,
      objectMask,
      wallMask,
      ceilingMask
    });
    const pLeft = Math.max(margin, info.planeMinX);
    const pRight = Math.min(canvasWidth - margin, info.planeMaxX);
    if (info.bounds.minX < pLeft - 0.05 || info.bounds.maxX > pRight + 0.05) return false;
    if (info.bounds.minY < ceilingLimit - 0.5) return false;
    const bottom = getWallBottomAt(px, canvasWidth, canvasHeight, floorMask, floorHorizon, presetId);
    if (info.bounds.maxY > bottom + 0.5) return false;
    if (hitsOtherPictures(info.bounds, otherPictureBounds)) return false;
    return !scaledZones.some(z => frameIntersectsPolygon(info.fg.frontQuad, info.fg.backQuad, z));
  };

  const minRect = {
    ...resolvedRect,
    width: resolvedRect.width * 0.25,
    height: resolvedRect.height * 0.25
  };
  const maxJumpX = canvasWidth * 0.08;
  const localMinPos = constrainPosition({
    mode: 'picture',
    x,
    y,
    rect: minRect,
    rotation,
    canvasWidth,
    canvasHeight,
    isSampleRoom,
    floorMask,
    floorHorizon,
    cameraHorizon,
    windowZones,
    otherPictureBounds,
    previous,
    presetId,
    wallYaw,
    product,
    objectMask,
    wallMask,
    ceilingMask
  });
  const anchorIsLocalPocket = isFrameValidAt(x, y, minRect) ||
    (isFrameValidAt(localMinPos.x, localMinPos.y, minRect) && Math.abs(localMinPos.x - x) <= maxJumpX);
  const anchorGeom = wallGeometryAt(
    localMinPos.x, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId, cameraHorizon, objectMask, wallMask, ceilingMask
  );
  const pathCrossesZone = (px, py, rect) => {
    if (!scaledZones.length) return false;
    const bx0 = Math.min(x, px);
    const bx1 = Math.max(x, px);
    const by0 = py - rect.height * 0.4;
    const by1 = py + rect.height * 0.4;
    return scaledZones.some(z => z.bounds.maxX > bx0 && z.bounds.minX < bx1 && z.bounds.maxY > by0 && z.bounds.minY < by1);
  };
  const acceptsPosition = (px, py, rect) => {
    if (!isFrameValidAt(px, py, rect)) return false;
    if (!anchorIsLocalPocket || Math.abs(px - x) <= maxJumpX) return true;
    const candGeom = wallGeometryAt(
      px, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId, cameraHorizon, objectMask, wallMask, ceilingMask
    );
    const edgeStopReach = Math.max(maxJumpX, rect.width * 0.55 + margin + 12);
    return candGeom.wallId === anchorGeom.wallId &&
      Math.abs(px - x) <= edgeStopReach &&
      !pathCrossesZone(px, py, rect);
  };

  const fullPos = constrainPosition({
    mode: 'picture',
    x,
    y,
    rect: resolvedRect,
    rotation,
    canvasWidth,
    canvasHeight,
    isSampleRoom,
    floorMask,
    floorHorizon,
    cameraHorizon,
    windowZones,
    otherPictureBounds,
    previous,
    presetId,
    wallYaw,
    product,
    objectMask,
    wallMask,
    ceilingMask
  });
  if (acceptsPosition(fullPos.x, fullPos.y, resolvedRect)) {
    return { x: fullPos.x, y: fullPos.y, fit: 1 };
  }

  // Binary search largest fit in [0.25, 1.0] where the picture clears all boundaries
  let lo = 0.25;
  let hi = 1.0;
  let bestFit = lo;
  let bestPos = null;

  for (let iter = 0; iter < 12; iter++) {
    const mid = (lo + hi) * 0.5;
    const midRect = {
      ...resolvedRect,
      width: resolvedRect.width * mid,
      height: resolvedRect.height * mid
    };
    const pos = constrainPosition({
      mode: 'picture',
      x,
      y,
      rect: midRect,
      rotation,
      canvasWidth,
      canvasHeight,
      isSampleRoom,
      floorMask,
      floorHorizon,
      cameraHorizon,
      windowZones,
      otherPictureBounds,
      previous,
      presetId,
      wallYaw,
      product,
      objectMask,
      wallMask,
      ceilingMask
    });
    if (acceptsPosition(pos.x, pos.y, midRect)) {
      bestFit = mid;
      bestPos = pos;
      lo = mid;
    } else {
      hi = mid;
    }
  }

  if (bestPos) {
    return { x: bestPos.x, y: bestPos.y, fit: bestFit };
  }

  if (isFrameValidAt(localMinPos.x, localMinPos.y, minRect)) {
    return { x: localMinPos.x, y: localMinPos.y, fit: 0.25 };
  }

  if (previous) {
    if (isFrameValidAt(previous.x, previous.y, resolvedRect)) {
      return { x: previous.x, y: previous.y, fit: 1 };
    }
    let pLo = 0.25;
    let pHi = 1.0;
    let pBest = null;
    for (let iter = 0; iter < 10; iter++) {
      const pMid = (pLo + pHi) * 0.5;
      const pRect = { ...resolvedRect, width: resolvedRect.width * pMid, height: resolvedRect.height * pMid };
      if (isFrameValidAt(previous.x, previous.y, pRect)) {
        pBest = pMid;
        pLo = pMid;
      } else {
        pHi = pMid;
      }
    }
    if (pBest !== null) {
      return { x: previous.x, y: previous.y, fit: pBest };
    }
  }

  return { x: localMinPos.x, y: localMinPos.y, fit: 0.25 };
}
