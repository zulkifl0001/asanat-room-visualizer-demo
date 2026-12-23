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

export function wallGeometryAt(x, canvasWidth = 1200, canvasHeight = 800, isSampleRoom = true, floorMask = null, floorHorizon = null) {
  if (isSampleRoom) {
    const px = Math.max(0, Math.min(1200, x * 1200 / Math.max(1, canvasWidth)));
    // Calibrated continuous smoothstep spline nodes: [px, scale, yaw]
    const nodes = [
      [0,    1.25,  48],
      [190,  0.63,  48],
      [250,  0.50,   0],
      [730,  0.48,   0],
      [790,  0.54, -34],
      [1110, 0.58, -34],
      [1170, 1.10, -48],
      [1200, 1.16, -48]
    ];
    for (let i = 0; i < nodes.length - 1; i++) {
      const [x0, s0, y0] = nodes[i];
      const [x1, s1, y1] = nodes[i + 1];
      if (px <= x1 || i === nodes.length - 2) {
        const t = Math.max(0, Math.min(1, (px - x0) / Math.max(1, x1 - x0)));
        const s = t * t * (3 - 2 * t); // Hermite smoothstep for C1 continuity
        return {
          scale: s0 + (s1 - s0) * s,
          yaw: y0 + (y1 - y0) * s
        };
      }
    }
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
  const yaw = Math.max(-55, Math.min(55, rawYaw));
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

export function computeProductDimensions({ mode, product, scaleValue = 100, perspectiveValue = 65, x, y, canvasWidth = 1200, canvasHeight = 800, isSampleRoom = true, floorMask = null, floorHorizon = null }) {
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
    const wallGeom = wallGeometryAt(x, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon);
    // Standard reference 60 cm for physical size proportionality across products
    const refCm = 60;
    const base = Math.min(canvasWidth, canvasHeight) * 0.175;
    const pixelScale = (base / refCm) * (scaleValue / 100) * wallGeom.scale;
    const width = product.widthCm * pixelScale;
    const height = product.heightCm * pixelScale;
    return { width, height, planeHeight: height, depth: 1, aspect, wallGeom };
  }
}

export function calculateProductQuad({ mode, product, rect, scale = 100, rotation = 0, perspective = 65, x, y, cornerOffsets = [{x:0,y:0},{x:0,y:0},{x:0,y:0},{x:0,y:0}], canvasWidth = 1200, canvasHeight = 800, floorDirection = 0, isSampleRoom = true, floorMask = null, floorHorizon = null }) {
  if (!rect) return null;
  const rotRad = rotation * Math.PI / 180;

  if (mode === 'rug') {
    return calculateRugProjection({
      product, rect, scale, rotation, perspective, x, y, cornerOffsets, canvasWidth, canvasHeight, floorDirection, floorHorizon
    }).quad;
  }

  if (mode === 'picture') {
    const wall = rect.wallGeom ?? wallGeometryAt(x, canvasWidth, canvasHeight, isSampleRoom, floorMask, floorHorizon);
    const yawRad = wall.yaw * Math.PI / 180;
    const focalLength = Math.max(canvasWidth, canvasHeight) * 1.15;
    // Width-dependent projective depth factor k
    const k = Math.max(-0.40, Math.min(0.40, (rect.width * Math.sin(yawRad)) / (2 * focalLength)));
    const leftHeight = rect.height / (1 - k);
    const rightHeight = rect.height / (1 + k);
    const cosYaw = Math.max(0.20, Math.cos(yawRad));
    const projectedWidth = (rect.width * cosYaw) / Math.max(0.20, 1 - k * k);

    const local = [
      [-projectedWidth / 2, -leftHeight / 2],
      [projectedWidth / 2, -rightHeight / 2],
      [projectedWidth / 2, rightHeight / 2],
      [-projectedWidth / 2, leftHeight / 2]
    ];
    const c = Math.cos(rotRad);
    const s = Math.sin(rotRad);
    return local.map(([lx, ly], index) => ({
      x: x + lx * c - ly * s + (cornerOffsets[index]?.x ?? 0),
      y: y + lx * s + ly * c + (cornerOffsets[index]?.y ?? 0)
    }));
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
