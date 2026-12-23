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

export function wallBaseAtCoordinates(x, width, height, floorMask, floorHorizon, radius = 24) {
  const horizon = floorHorizon ?? height * 0.43;
  if (!floorMask) return horizon;
  const bases = [];
  const start = Math.max(0, Math.round(x - radius));
  const end = Math.min(width - 1, Math.round(x + radius));
  for (let sampleX = start; sampleX <= end; sampleX += 4) {
    for (let y = Math.max(0, Math.round(horizon)); y < height; y++) {
      if (floorMask[y * width + sampleX] >= 128) {
        bases.push(y);
        break;
      }
    }
  }
  if (!bases.length) return horizon;
  bases.sort((a, b) => a - b);
  return bases[Math.floor((bases.length - 1) * 0.25)];
}

export function wallGeometryAt(x, canvasWidth = 1200, canvasHeight = 800, isSampleRoom = true, floorMask = null, floorHorizon = null, presetId = null) {
  const effectivePreset = presetId || (isSampleRoom ? 'living' : null);
  const nx = Math.max(0, Math.min(1, x / Math.max(1, canvasWidth)));

  if (effectivePreset === 'living') {
    if (nx < 0.30) {
      return { yaw: 58, scale: 0.72 + 0.50 * (1 - nx / 0.30), horizonRatio: 0.47 };
    }
    if (nx <= 0.73) {
      return { yaw: 0, scale: 0.52, horizonRatio: 0.47 };
    }
    return { yaw: -56, scale: 0.58 + 0.52 * ((nx - 0.73) / 0.27), horizonRatio: 0.47 };
  }

  if (effectivePreset === 'dining') {
    return { yaw: 0, scale: 0.72, horizonRatio: 0.50 };
  }

  if (effectivePreset === 'entryway') {
    if (nx < 0.35) {
      return { yaw: 68, scale: 0.75 + 0.65 * (1 - nx / 0.35), horizonRatio: 0.49 };
    }
    if (nx <= 0.61) {
      return { yaw: 0, scale: 0.58, horizonRatio: 0.49 };
    }
    return { yaw: -68, scale: 0.75 + 0.65 * ((nx - 0.61) / 0.39), horizonRatio: 0.49 };
  }

  const horizon = floorHorizon ?? canvasHeight * 0.43;
  if (!floorMask) return { scale: 0.72, yaw: 0 };
  const span = Math.max(32, canvasWidth * 0.055);
  const base = wallBaseAtCoordinates(x, canvasWidth, canvasHeight, floorMask, horizon, span * 0.45);
  const left = wallBaseAtCoordinates(x - span, canvasWidth, canvasHeight, floorMask, horizon, span * 0.45);
  const right = wallBaseAtCoordinates(x + span, canvasWidth, canvasHeight, floorMask, horizon, span * 0.45);
  const depth = Math.max(0, Math.min(1, (base - horizon) / Math.max(1, canvasHeight - horizon)));
  const boundarySlope = (right - left) / (span * 2);

  // Negative sign correctly maps rising wall-floor boundary slope to perspective depth yaw
  const rawYaw = -Math.atan(boundarySlope) * (180 / Math.PI) * 1.5;
  const clampedYaw = Math.max(-65, Math.min(65, rawYaw));
  const yaw = Math.abs(clampedYaw) < 10 ? 0 : clampedYaw;
  // Calibrated depth power law harmonized with rug distance scaling
  const rawScale = 0.36 + 0.88 * Math.pow(depth, 0.82);
  const scale = Math.max(0.35, Math.min(1.35, rawScale));

  return {
    scale: isFinite(scale) ? scale : 0.72,
    yaw: isFinite(yaw) ? yaw : 0
  };
}

export function floorCameraHorizon(canvasHeight, floorHorizon = null) {
  return Math.max(-canvasHeight, Math.min(canvasHeight * 0.75, floorHorizon ?? canvasHeight * 0.40));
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
  const { quad, fit } = projectRug({
    x, y, widthCm: rect.widthCm ?? product.widthCm * scale / 100,
    heightCm: rect.heightCm ?? product.heightCm * scale / 100,
    angle: rotation * Math.PI / 180 + floorDirection * Math.PI / 180,
    canvasWidth, canvasHeight, floorHorizon, perspectiveValue: rect.perspectiveValue ?? perspective
  });
  return {
    fit,
    quad: quad.map((point, index) => ({
      x: point.x + (cornerOffsets[index]?.x ?? 0),
      y: point.y + (cornerOffsets[index]?.y ?? 0)
    }))
  };
}

export function computeProductDimensions({ mode, product, scaleValue = 100, perspectiveValue = 65, x, y, canvasWidth = 1200, canvasHeight = 800, isSampleRoom = true, floorMask = null, floorHorizon = null, presetId = null }) {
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
    const wallGeom = wallGeometryAt(x, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId);
    // Standard reference 60 cm for physical size proportionality across products
    const refCm = 60;
    const base = Math.min(canvasWidth, canvasHeight) * 0.175;
    const pixelScale = (base / refCm) * (scaleValue / 100) * wallGeom.scale;
    const width = product.widthCm * pixelScale;
    const height = product.heightCm * pixelScale;
    return { width, height, planeHeight: height, depth: 1, aspect, wallGeom };
  }
}

export function calculateProductQuad({ mode, product, rect, scale = 100, rotation = 0, perspective = 65, x, y, cornerOffsets = [{x:0,y:0},{x:0,y:0},{x:0,y:0},{x:0,y:0}], canvasWidth = 1200, canvasHeight = 800, floorDirection = 0, isSampleRoom = true, floorMask = null, floorHorizon = null, presetId = null, wallYawOverride = null }) {
  if (!rect) return null;
  const rotRad = rotation * Math.PI / 180;

  if (mode === 'rug') {
    return calculateRugProjection({
      product, rect, scale, rotation, perspective, x, y, cornerOffsets, canvasWidth, canvasHeight, floorDirection, floorHorizon
    }).quad;
  }

  if (mode === 'picture') {
    const wall = rect.wallGeom ?? wallGeometryAt(x, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon, presetId);
    const cx = canvasWidth / 2;
    const h = wall.horizonRatio != null
      ? canvasHeight * wall.horizonRatio
      : floorCameraHorizon(canvasHeight, floorHorizon);
    const f = Math.max(canvasWidth, canvasHeight) * 1.05;
    const yawDeg = wallYawOverride !== null && wallYawOverride !== undefined ? wallYawOverride : wall.yaw;
    const yawRad = yawDeg * Math.PI / 180;
    const cosYaw = Math.cos(yawRad);
    const sinYaw = Math.sin(yawRad);
    const cosRot = Math.cos(rotRad);
    const sinRot = Math.sin(rotRad);
    const X0 = x - cx;
    const Y0 = y - h;
    const Z0 = f;
    const hw = rect.width / 2;
    const hh = rect.height / 2;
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
