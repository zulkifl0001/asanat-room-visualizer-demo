const textures = new WeakMap();
const framedTextures = new WeakMap();
const lighting = new WeakMap();
const fastLighting = new WeakMap();
const pendingLighting = new WeakMap();
const frameColors = new WeakMap();
const layers = new WeakMap();
const softwareScratch = new WeakMap();
const neutralLight = {
  width: 1,
  height: 1,
  data: Uint8Array.of(128, 0, 128, 255),
  ambientTint: [1, 1, 1],
  lightDir: [0, 1],
  grainAmount: 0,
  blackLift: 0,
  contrastScale: 1
};

function computeShadowFloor(hist, total) {
  if (!total) return { blackLift: 0, contrastScale: 1 };
  const target = Math.max(1, total * 0.03);
  let acc = 0;
  let b3 = 0;
  for (let b = 0; b < 256; b++) {
    acc += hist[b];
    if (acc >= target) {
      b3 = b;
      break;
    }
  }
  const p03 = b3 / 255;
  const blackLift = Math.max(0, Math.min(0.085, (p03 - 0.012) * 0.36));
  const contrastScale = Math.max(0.88, Math.min(1, 1 - blackLift * 1.15));
  return { blackLift, contrastScale };
}
let gpu;
let lightingWorker = null;
let lightingMessageId = 0;
const lightingRequests = new Map();

// Quad order is top left, top right, bottom right, bottom left in texture space.
// Return the inverse homography in row-major order for destination pixel sampling.
export function inverseRugTransform(quad) {
  if (quad?.length !== 4 || quad.some(({ x, y }) => !Number.isFinite(x) || !Number.isFinite(y))) return null;
  const [a, b, c, d] = quad;
  const turns = quad.map((point, i) => {
    const next = quad[(i + 1) % 4];
    const end = quad[(i + 2) % 4];
    return (next.x - point.x) * (end.y - next.y) - (next.y - point.y) * (end.x - next.x);
  });
  if (!turns.every(turn => turn > 1e-6) && !turns.every(turn => turn < -1e-6)) return null;

  const dx1 = b.x - c.x;
  const dx2 = d.x - c.x;
  const dy1 = b.y - c.y;
  const dy2 = d.y - c.y;
  const dx3 = a.x - b.x + c.x - d.x;
  const dy3 = a.y - b.y + c.y - d.y;
  const determinant = dx1 * dy2 - dx2 * dy1;
  const g = (dx3 * dy2 - dx2 * dy3) / determinant;
  const h = (dx1 * dy3 - dx3 * dy1) / determinant;
  const x1 = b.x - a.x + g * b.x;
  const x2 = d.x - a.x + h * d.x;
  const y1 = b.y - a.y + g * b.y;
  const y2 = d.y - a.y + h * d.y;
  return [
    y2 - a.y * h, a.x * h - x2, x2 * a.y - a.x * y2,
    a.y * g - y1, x1 - a.x * g, a.x * y1 - x1 * a.y,
    y1 * h - y2 * g, x2 * g - x1 * h, x1 * y2 - x2 * y1
  ];
}

function canvasElement() {
  return document.createElement('canvas');
}

function resize(canvas, width, height) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
}

export function visibleRugBounds({ data, width, height }) {
  let left = width;
  let right = -1;
  let top = height;
  let bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] < 8) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  return right < 0 ? null : { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

function prepareTexture(image) {
  if (textures.has(image)) return textures.get(image);
  const width = image.naturalWidth ?? image.width;
  const height = image.naturalHeight ?? image.height;
  if (!width || !height) return null;
  const source = canvasElement();
  resize(source, width, height);
  const context = source.getContext('2d', { willReadFrequently: true });
  context.drawImage(image, 0, 0);
  const bounds = visibleRugBounds(context.getImageData(0, 0, width, height));
  if (!bounds) {
    textures.set(image, null);
    return null;
  }
  const canvas = canvasElement();
  if (bounds.width === width && bounds.height === height) {
    const texture = { canvas: source };
    textures.set(image, texture);
    return texture;
  }
  resize(canvas, bounds.width, bounds.height);
  canvas.getContext('2d', { willReadFrequently: true }).drawImage(
    source, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height
  );
  const texture = { canvas };
  textures.set(image, texture);
  return texture;
}

export function getCachedRugLighting(room) {
  if (!room) return null;
  return lighting.get(room) ?? null;
}

export function setCachedRugLighting(room, field) {
  if (!room || !field) return field;
  lighting.set(room, field);
  return field;
}

function estimateGrainAmount(room) {
  const { width, height, data } = room;
  if (width < 4 || height < 4 || !data) return 0.01;
  const stepX = Math.max(4, Math.floor(width / 40));
  const stepY = Math.max(4, Math.floor(height / 30));
  let sumRes = 0;
  let count = 0;
  for (let y = 1; y < height - 1; y += stepY) {
    const row = y * width;
    for (let x = 1; x < width - 1; x += stepX) {
      const i = (row + x) * 4;
      const iL = i - 4;
      const iR = i + 4;
      const c = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      const l = 0.2126 * data[iL] + 0.7152 * data[iL + 1] + 0.0722 * data[iL + 2];
      const r = 0.2126 * data[iR] + 0.7152 * data[iR + 1] + 0.0722 * data[iR + 2];
      const lap = Math.abs(c - 0.5 * (l + r));
      if (lap < 24) {
        sumRes += lap;
        count++;
      }
    }
  }
  const meanRes = count > 0 ? sumRes / count : 0;
  return Math.max(0.006, Math.min(0.022, 0.006 + (meanRes / 255) * 0.6));
}

export function fastAmbientLight(room) {
  if (!room || !room.width || !room.height || !room.data) return neutralLight;
  if (lighting.has(room)) return lighting.get(room);
  if (fastLighting.has(room)) return fastLighting.get(room);

  const scale = Math.min(1, 48 / Math.max(room.width, room.height));
  const width = Math.max(1, Math.round(room.width * scale));
  const height = Math.max(1, Math.round(room.height * scale));
  const roomData = room.data;
  const rWidth = room.width;
  const rHeight = room.height;

  const lumGrid = new Float32Array(width * height);
  const warmthGrid = new Float32Array(width * height);
  const lumHist = new Uint32Array(256);
  let sceneLum = 0;
  let sceneR = 0;
  let sceneG = 0;
  let sceneB = 0;

  for (let y = 0; y < height; y++) {
    const sy = Math.min(rHeight - 1, Math.floor((y + 0.5) * rHeight / height));
    const rowOff = sy * rWidth;
    for (let x = 0; x < width; x++) {
      const sx = Math.min(rWidth - 1, Math.floor((x + 0.5) * rWidth / width));
      const idx = (rowOff + sx) * 4;
      const red = roomData[idx];
      const green = roomData[idx + 1];
      const blue = roomData[idx + 2];
      const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      const cell = y * width + x;
      lumGrid[cell] = luma;
      lumHist[luma < 0 ? 0 : luma > 255 ? 255 : luma | 0]++;
      warmthGrid[cell] = red - blue;
      sceneLum += luma;
      sceneR += red;
      sceneG += green;
      sceneB += blue;
    }
  }

  const totalCells = width * height;
  const sceneMean = sceneLum / totalCells;
  const avgGray = (sceneR + sceneG + sceneB) / (3 * totalCells);
  const clampTint = v => Math.max(0.92, Math.min(1.08, v));
  const exposureScale = sceneMean < 105
    ? Math.max(0.36, Math.min(1, 0.36 + 0.64 * (sceneMean - 20) / 85))
    : 1;
  const ambientTint = avgGray > 1
    ? [
        clampTint(1 + ((sceneR / totalCells) / avgGray - 1) * 0.35),
        clampTint(1 + ((sceneG / totalCells) / avgGray - 1) * 0.35),
        clampTint(1 + ((sceneB / totalCells) / avgGray - 1) * 0.35)
      ]
    : [1, 1, 1];
  const reference = Math.max(122, Math.min(182, 70 + sceneMean * 0.62));
  const data = new Uint8Array(totalCells * 4);
  let sumWx = 0;
  let sumWy = 0;
  for (let y = 0; y < height; y++) {
    const ny = (y + 0.5) / height - 0.5;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const luma = lumGrid[i];
      const excess = Math.max(0, luma - sceneMean);
      if (excess > 0) {
        sumWx += ((x + 0.5) / width - 0.5) * excess;
        sumWy += ny * excess;
      }
      const gain = Math.max(0.60, Math.min(1.30, 1 + (luma - reference) * 0.0014));
      const warmth = Math.max(-64, Math.min(64, Math.round(warmthGrid[i] * 0.45)));
      data[i * 4] = Math.max(0, Math.min(255, Math.round(128 + (gain - 1) * 320)));
      data[i * 4 + 1] = 0;
      data[i * 4 + 2] = 128 + warmth;
      data[i * 4 + 3] = 255;
    }
  }
  const dxRaw = -sumWx / Math.max(1, sceneLum);
  const dyRaw = Math.max(0.25, -sumWy / Math.max(1, sceneLum) + 0.65);
  const len = Math.hypot(dxRaw, dyRaw) || 1;
  const { blackLift, contrastScale } = computeShadowFloor(lumHist, totalCells);
  const result = {
    width,
    height,
    data,
    ambientTint,
    exposureScale,
    lightDir: [dxRaw / len, dyRaw / len],
    grainAmount: estimateGrainAmount(room),
    blackLift,
    contrastScale
  };
  fastLighting.set(room, result);
  return result;
}

export function createRugLighting(room) {
  if (!room) return neutralLight;
  if (lighting.has(room)) return lighting.get(room);

  const rWidth = room.width;
  const rHeight = room.height;
  const rData = room.data;
  const gridScale = Math.min(1, 512 / Math.max(rWidth, rHeight));
  const width = Math.max(1, Math.round(rWidth * gridScale));
  const height = Math.max(1, Math.round(rHeight * gridScale));
  const stride = width + 1;
  const luminance = new Float64Array((width + 1) * (height + 1));
  const nearClipping = new Float64Array(luminance.length);
  const warmthIntegral = new Float64Array(luminance.length);
  const chroma = new Float32Array(width * height);

  const x0Table = new Int32Array(width);
  const x1Table = new Int32Array(width);
  for (let x = 0; x < width; x++) {
    x0Table[x] = Math.floor(x * rWidth / width);
    x1Table[x] = Math.floor((x + 1) * rWidth / width);
  }

  let sceneR = 0;
  let sceneG = 0;
  let sceneB = 0;

  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * rHeight / height);
    const y1 = Math.floor((y + 1) * rHeight / height);
    const rowsCount = y1 - y0;
    const prevRowOffset = y * stride + 1;
    const currRowOffset = (y + 1) * stride + 1;
    let runningLuma = 0;
    let runningClipping = 0;
    let runningWarmth = 0;
    for (let x = 0; x < width; x++) {
      const x0 = x0Table[x];
      const x1 = x1Table[x];
      let sum = 0;
      let spread = 0;
      let clipped = 0;
      let sumWarmth = 0;
      let sumR = 0;
      let sumG = 0;
      let sumB = 0;
      for (let row = y0; row < y1; row++) {
        let i = (row * rWidth + x0) * 4;
        for (let column = x0; column < x1; column++, i += 4) {
          const red = rData[i];
          const green = rData[i + 1];
          const blue = rData[i + 2];
          const luma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
          const peak = red > green ? (red > blue ? red : blue) : (green > blue ? green : blue);
          const trough = red < green ? (red < blue ? red : blue) : (green < blue ? green : blue);
          sum += luma;
          spread += peak - trough;
          sumWarmth += red - blue;
          sumR += red;
          sumG += green;
          sumB += blue;
          if (peak >= 244 && luma >= 185) clipped++;
        }
      }
      const invSamples = 1 / (rowsCount * (x1 - x0));
      runningLuma += sum * invSamples;
      runningClipping += clipped * invSamples;
      runningWarmth += sumWarmth * invSamples;
      sceneR += sumR * invSamples;
      sceneG += sumG * invSamples;
      sceneB += sumB * invSamples;
      luminance[currRowOffset + x] = luminance[prevRowOffset + x] + runningLuma;
      nearClipping[currRowOffset + x] = nearClipping[prevRowOffset + x] + runningClipping;
      warmthIntegral[currRowOffset + x] = warmthIntegral[prevRowOffset + x] + runningWarmth;
      chroma[y * width + x] = spread * invSamples;
    }
  }

  const localMean = (integral, x, y, radius) => {
    const x0 = x > radius ? x - radius : 0;
    const y0 = y > radius ? y - radius : 0;
    const x1 = x + radius + 1 < width ? x + radius + 1 : width;
    const y1 = y + radius + 1 < height ? y + radius + 1 : height;
    const sum = integral[y1 * stride + x1] - integral[y0 * stride + x1]
      - integral[y1 * stride + x0] + integral[y0 * stride + x0];
    return sum / ((y1 - y0) * (x1 - x0));
  };
  const unit = value => (value <= 0 ? 0 : value >= 1 ? 1 : value);
  const extent = Math.max(width, height);
  const shadowRadius = Math.max(2, Math.round(extent * 0.009));
  const middleRadius = Math.max(2, Math.round(extent * 0.022));
  const broadRadius = Math.max(5, Math.round(extent * 0.079));
  const sunRadius = Math.max(broadRadius + 1, Math.round(extent * 0.15));
  const clippingRadius = Math.max(1, Math.round(extent * 0.007));
  const nearRadius = Math.max(2, Math.round(extent * 0.012));
  const bridgeRadius = Math.max(nearRadius, Math.round(extent * 0.046));
  const totalCells = width * height;
  const sceneMean = luminance[luminance.length - 1] / totalCells;
  const reference = Math.max(122, Math.min(182, 70 + sceneMean * 0.62));
  const data = new Uint8Array(totalCells * 4);
  const seeds = new Float32Array(totalCells);
  const fineLuma = new Float32Array(totalCells);
  const sunBaseline = new Float32Array(totalCells);

  const avgGray = (sceneR + sceneG + sceneB) / (3 * totalCells);
  const clampTint = v => Math.max(0.92, Math.min(1.08, v));
  const exposureScale = sceneMean < 105
    ? Math.max(0.36, Math.min(1, 0.36 + 0.64 * (sceneMean - 20) / 85))
    : 1;
  const ambientTint = avgGray > 1
    ? [
        clampTint(1 + ((sceneR / totalCells) / avgGray - 1) * 0.35),
        clampTint(1 + ((sceneG / totalCells) / avgGray - 1) * 0.35),
        clampTint(1 + ((sceneB / totalCells) / avgGray - 1) * 0.35)
      ]
    : [1, 1, 1];

  const blockW = Math.ceil(width / 16);
  const blockH = Math.ceil(height / 16);
  const blockHasSeed = new Uint8Array(blockW * blockH);

  let sumWx = 0;
  let sumWy = 0;
  const invWidth = 1 / width;
  const invHeight = 1 / height;
  const lumHist = new Uint32Array(256);

  for (let y = 0; y < height; y++) {
    const byOffset = (y >> 4) * blockW;
    const ny = (y + 0.5) * invHeight - 0.5;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const fine = gridScale < 0.85
        ? localMean(luminance, x, y, 0)
        : 0.86 * localMean(luminance, x, y, 0) + 0.14 * localMean(luminance, x, y, 1);
      lumHist[fine < 0 ? 0 : fine > 255 ? 255 : fine | 0]++;
      const narrow = localMean(luminance, x, y, shadowRadius);
      const middle = localMean(luminance, x, y, middleRadius);
      const broad = localMean(luminance, x, y, broadRadius);
      const broadSun = localMean(luminance, x, y, sunRadius);
      const surround = broad < broadSun ? broad : broadSun;
      fineLuma[i] = fine;
      sunBaseline[i] = surround;
      const ambient = (0.68 * broad + 0.32 * middle - reference) * 0.00180;

      const lightEdge = unit((fine - surround - 22) / 52);
      const lightSupport = unit((middle - surround + 4) / 21);
      const lightColor = 1 - 0.50 * unit((chroma[i] - 45) / 75);
      const clipping = unit((localMean(nearClipping, x, y, clippingRadius) - 0.17) / 0.37);
      const darkness = unit((158 - surround) / 26);
      const confidence = unit((clipping * darkness - 0.06) / 0.28);
      const seedVal = unit((fine - 165) / 57) * lightEdge * lightSupport * lightColor * confidence;
      seeds[i] = seedVal;
      if (seedVal > 0) blockHasSeed[byOffset + (x >> 4)] = 1;

      const lumaExcess = fine - sceneMean;
      if (lumaExcess > 0 || seedVal > 0) {
        const w = (lumaExcess > 0 ? lumaExcess : 0) + seedVal * 120;
        sumWx += ((x + 0.5) * invWidth - 0.5) * w;
        sumWy += ny * w;
      }

      const shadeEdge = unit((broad - fine - 10) / 30);
      const broadShadeSupport = unit((broad - middle - 4) / 26);
      const narrowShadeSupport = unit((broad - narrow - 6) / 18);
      const shadeSupport = broadShadeSupport > narrowShadeSupport ? broadShadeSupport : narrowShadeSupport;
      const refMax = reference > broad ? reference : broad;
      const shadow = (refMax > fine ? refMax - fine : 0) * 0.0036 * shadeEdge * shadeSupport;
      const gain = Math.max(0.60, Math.min(1.36, 1 + ambient - shadow));
      const broadWarmth = localMean(warmthIntegral, x, y, broadRadius);
      const warmthBias = Math.max(-64, Math.min(64, Math.round(broadWarmth * 0.58)));
      const p = i * 4;
      data[p] = Math.max(0, Math.min(255, Math.round(128 + (gain - 1) * 320)));
      data[p + 2] = 128 + warmthBias;
      data[p + 3] = 255;
    }
  }

  // Dilate 16x16 block occupancy by nearRadius and bridgeRadius for O(1) zero-seed skips
  const nearBlockReach = new Uint8Array(blockW * blockH);
  const bridgeBlockReach = new Uint8Array(blockW * blockH);
  const nearB = Math.ceil(nearRadius / 16);
  const bridgeB = Math.ceil(bridgeRadius / 16);
  for (let by = 0; by < blockH; by++) {
    for (let bx = 0; bx < blockW; bx++) {
      if (!blockHasSeed[by * blockW + bx]) continue;
      for (let ry = Math.max(0, by - nearB); ry <= Math.min(blockH - 1, by + nearB); ry++) {
        for (let rx = Math.max(0, bx - nearB); rx <= Math.min(blockW - 1, bx + nearB); rx++) {
          nearBlockReach[ry * blockW + rx] = 1;
        }
      }
      for (let ry = Math.max(0, by - bridgeB); ry <= Math.min(blockH - 1, by + bridgeB); ry++) {
        for (let rx = Math.max(0, bx - bridgeB); rx <= Math.min(blockW - 1, bx + bridgeB); rx++) {
          bridgeBlockReach[ry * blockW + rx] = 1;
        }
      }
    }
  }

  // Precompute integer LUTs sorted by descending weight for exact early exit
  const nearEntries = [];
  for (let dy = -nearRadius; dy <= nearRadius; dy++) {
    for (let dx = -nearRadius; dx <= nearRadius; dx++) {
      if (dx === 0 && dy === 0) continue;
      nearEntries.push({
        dx,
        dy,
        w: 1 - 0.20 * (Math.abs(dx) + Math.abs(dy)) / nearRadius
      });
    }
  }
  nearEntries.sort((a, b) => b.w - a.w);
  const nearCount = nearEntries.length;
  const nearDx = new Int16Array(nearCount);
  const nearDy = new Int16Array(nearCount);
  const nearW = new Float32Array(nearCount);
  for (let k = 0; k < nearCount; k++) {
    nearDx[k] = nearEntries[k].dx;
    nearDy[k] = nearEntries[k].dy;
    nearW[k] = nearEntries[k].w;
  }

  const directions = [[1, 0], [0, 1], [1, 0.6], [0.6, 1], [1, -0.6], [-0.6, 1]];
  const dirCount = directions.length;
  const bridgeSx = new Int16Array(dirCount * bridgeRadius);
  const bridgeSy = new Int16Array(dirCount * bridgeRadius);
  const bridgeWeights = new Float32Array(bridgeRadius);
  for (let step = 1; step <= bridgeRadius; step++) {
    bridgeWeights[step - 1] = 1 - 0.29 * step / bridgeRadius;
  }
  for (let d = 0; d < dirCount; d++) {
    const [dx, dy] = directions[d];
    const base = d * bridgeRadius;
    for (let step = 1; step <= bridgeRadius; step++) {
      bridgeSx[base + step - 1] = Math.round(dx * step);
      bridgeSy[base + step - 1] = Math.round(dy * step);
    }
  }

  for (let y = 0; y < height; y++) {
    const byOffset = (y >> 4) * blockW;
    const rowBase = y * width;
    for (let x = 0; x < width; x++) {
      const i = rowBase + x;
      const fine = fineLuma[i];
      if (fine < 74) continue;

      const bIdx = byOffset + (x >> 4);
      if (!bridgeBlockReach[bIdx]) continue;

      let nearby = seeds[i];
      let bridge = 0;

      if (nearby < 1) {
        if (nearBlockReach[bIdx]) {
          if (x >= nearRadius && x < width - nearRadius && y >= nearRadius && y < height - nearRadius) {
            for (let k = 0; k < nearCount; k++) {
              const w = nearW[k];
              if (w <= nearby) break;
              const s = seeds[(y + nearDy[k]) * width + x + nearDx[k]];
              if (s > 0) {
                const v = s * w;
                if (v > nearby) nearby = v;
              }
            }
          } else {
            for (let k = 0; k < nearCount; k++) {
              const w = nearW[k];
              if (w <= nearby) break;
              const col = x + nearDx[k];
              const row = y + nearDy[k];
              if (col >= 0 && col < width && row >= 0 && row < height) {
                const s = seeds[row * width + col];
                if (s > 0) {
                  const v = s * w;
                  if (v > nearby) nearby = v;
                }
              }
            }
          }
        }

        if (nearby < 1) {
          for (let d = 0; d < dirCount; d++) {
            const base = d * bridgeRadius;
            let forward = 0;
            for (let sIdx = 0; sIdx < bridgeRadius; sIdx++) {
              const w = bridgeWeights[sIdx];
              if (w <= bridge) break;
              const fx = x + bridgeSx[base + sIdx];
              const fy = y + bridgeSy[base + sIdx];
              if (fx >= 0 && fx < width && fy >= 0 && fy < height) {
                const val = seeds[fy * width + fx] * w;
                if (val > forward) forward = val;
              }
            }
            if (forward <= bridge) continue;
            let backward = 0;
            for (let sIdx = 0; sIdx < bridgeRadius; sIdx++) {
              const w = bridgeWeights[sIdx];
              if (w <= bridge) break;
              const bx = x - bridgeSx[base + sIdx];
              const by = y - bridgeSy[base + sIdx];
              if (bx >= 0 && bx < width && by >= 0 && by < height) {
                const val = seeds[by * width + bx] * w;
                if (val > backward) {
                  backward = val;
                  if (backward >= forward) break;
                }
              }
            }
            const pair = forward < backward ? forward : backward;
            if (pair > bridge) bridge = pair;
          }
        }
      }

      const maxNB = nearby > bridge ? nearby : bridge;
      const threshold = Math.max(82, sunBaseline[i] * 0.76 + 32) - 14 * unit(bridge / 0.55);
      const intensity = unit((fine - threshold) / 26);
      const sun = Math.max(seeds[i], maxNB * intensity);
      const p = i * 4;
      if (sun > 0) {
        data[p] = Math.min(250, data[p] + Math.round(sun * 94));
        data[p + 1] = Math.round(sun * 90);
      } else if (maxNB > 0.12 && fine < sunBaseline[i] - 5) {
        const castDrop = Math.min(130, Math.round((sunBaseline[i] - fine) * 0.92 * maxNB));
        data[p] = Math.max(0, data[p] - castDrop);
      }
    }
  }

  const dxRaw = -sumWx / Math.max(1, sceneMean * totalCells);
  const dyRaw = Math.max(0.25, -sumWy / Math.max(1, sceneMean * totalCells) + 0.65);
  const dirLen = Math.hypot(dxRaw, dyRaw) || 1;
  const { blackLift, contrastScale } = computeShadowFloor(lumHist, totalCells);
  const result = {
    width,
    height,
    data,
    ambientTint,
    exposureScale,
    lightDir: [dxRaw / dirLen, dyRaw / dirLen],
    grainAmount: estimateGrainAmount(room),
    blackLift,
    contrastScale
  };
  lighting.set(room, result);
  return result;
}

function getLightingWorker() {
  if (typeof Worker === 'undefined') return null;
  if (!lightingWorker) {
    const workerUrl = new URL('./lighting-worker.js', import.meta.url);
    lightingWorker = new Worker(workerUrl, { type: 'module' });
    lightingWorker.addEventListener('message', ({ data }) => {
      const pending = lightingRequests.get(data?.id);
      if (!pending) return;
      lightingRequests.delete(data.id);
      if (data.error) {
        pending.reject(new Error(data.error));
      } else {
        pending.resolve({
          width: data.width,
          height: data.height,
          data: new Uint8Array(data.buffer),
          ambientTint: data.ambientTint,
          exposureScale: data.exposureScale ?? 1,
          lightDir: data.lightDir,
          grainAmount: data.grainAmount,
          blackLift: data.blackLift ?? 0,
          contrastScale: data.contrastScale ?? 1
        });
      }
    });
    lightingWorker.addEventListener('error', event => {
      const error = new Error(event?.message || 'Lighting worker error');
      for (const [id, pending] of lightingRequests) {
        lightingRequests.delete(id);
        pending.reject(error);
      }
      lightingWorker.terminate();
      lightingWorker = null;
    });
  }
  return lightingWorker;
}

export function createRugLightingAsync(room) {
  if (!room) return Promise.resolve(neutralLight);
  if (lighting.has(room)) return Promise.resolve(lighting.get(room));
  if (pendingLighting.has(room)) return pendingLighting.get(room);

  if (typeof Worker === 'undefined') {
    const result = createRugLighting(room);
    return Promise.resolve(result);
  }

  const promise = new Promise((resolve, reject) => {
    let worker;
    try {
      worker = getLightingWorker();
    } catch (err) {
      reject(err);
      return;
    }
    if (!worker) {
      resolve(createRugLighting(room));
      return;
    }
    const id = ++lightingMessageId;
    const copy = new Uint8ClampedArray(room.data);
    lightingRequests.set(id, { resolve, reject });
    worker.postMessage(
      { id, width: room.width, height: room.height, buffer: copy.buffer },
      [copy.buffer]
    );
  }).then(field => {
    lighting.set(room, field);
    return field;
  }).catch(() => {
    return createRugLighting(room);
  }).finally(() => {
    pendingLighting.delete(room);
  });

  pendingLighting.set(room, promise);
  return promise;
}

function prepareFramedTexture(image) {
  if (!image) return null;
  if (framedTextures.has(image)) return framedTextures.get(image);
  const texture = prepareTexture(image);
  if (!texture) {
    framedTextures.set(image, null);
    return null;
  }
  const { canvas } = texture;
  const { width, height } = canvas;
  if (width < 12 || height < 12) {
    framedTextures.set(image, canvas);
    return canvas;
  }
  const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
  const imgData = ctx2d.getImageData(0, 0, width, height);
  const { data } = imgData;
  const step = Math.max(1, Math.floor(Math.max(width, height) / 96));
  const innerSamples = [];
  const pushSample = (x, y) => {
    const i = (y * width + x) * 4;
    if (data[i + 3] < 128) return;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    innerSamples.push({ r, g, b, luma: 0.2126 * r + 0.7152 * g + 0.0722 * b });
  };
  for (let y = 2; y < height - 2; y += step) {
    pushSample(2, y);
    pushSample(width - 3, y);
  }
  for (let x = 3; x < width - 3; x += step) {
    pushSample(x, 2);
    pushSample(x, height - 3);
  }
  if (innerSamples.length === 0) {
    framedTextures.set(image, canvas);
    return canvas;
  }
  innerSamples.sort((a, b) => a.luma - b.luma);
  const innerMedian = innerSamples[Math.floor((innerSamples.length - 1) * 0.5)];
  const frameLuma = innerMedian.luma;
  if (frameLuma >= 65) {
    framedTextures.set(image, canvas);
    return canvas;
  }

  let hasFringe = false;
  for (let y = 0; y < height && !hasFringe; y++) {
    const fullRow = y < 2 || y >= height - 2;
    const xs = fullRow ? null : [0, 1, width - 2, width - 1];
    const len = fullRow ? width : xs.length;
    for (let k = 0; k < len; k++) {
      const x = fullRow ? k : xs[k];
      const i = (y * width + x) * 4;
      if (data[i + 3] < 8) continue;
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (luma > frameLuma + 22) {
        hasFringe = true;
        break;
      }
    }
  }
  if (!hasFringe) {
    framedTextures.set(image, canvas);
    return canvas;
  }

  const refSample = innerSamples[Math.floor((innerSamples.length - 1) * 0.25)];
  for (let y = 0; y < height; y++) {
    const fullRow = y < 2 || y >= height - 2;
    const xs = fullRow ? null : [0, 1, width - 2, width - 1];
    const len = fullRow ? width : xs.length;
    for (let k = 0; k < len; k++) {
      const x = fullRow ? k : xs[k];
      const i = (y * width + x) * 4;
      if (data[i + 3] < 8) continue;
      const luma = 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
      if (luma > frameLuma + 22 || data[i + 3] < 255) {
        data[i] = refSample.r;
        data[i + 1] = refSample.g;
        data[i + 2] = refSample.b;
        data[i + 3] = 255;
      }
    }
  }
  const cleanCanvas = canvasElement();
  resize(cleanCanvas, width, height);
  cleanCanvas.getContext('2d', { willReadFrequently: true }).putImageData(imgData, 0, 0);
  framedTextures.set(image, cleanCanvas);
  return cleanCanvas;
}

export function sampleFrameColor(image) {
  if (!image) return [38, 34, 30];
  if (frameColors.has(image)) return frameColors.get(image);
  const canvas = prepareFramedTexture(image);
  if (!canvas) return [38, 34, 30];
  const { width, height } = canvas;
  const ctx2d = canvas.getContext('2d', { willReadFrequently: true });
  const { data } = ctx2d.getImageData(0, 0, width, height);
  const border = Math.max(1, Math.min(2, Math.floor(Math.min(width, height) * 0.04)));
  const step = Math.max(1, Math.floor(Math.max(width, height) / 96));
  const samples = [];
  const addPixel = (px, py) => {
    const i = (py * width + px) * 4;
    if (data[i + 3] < 128) return;
    const r = data[i];
    const g = data[i + 1];
    const b = data[i + 2];
    samples.push({ r, g, b, luma: 0.2126 * r + 0.7152 * g + 0.0722 * b });
  };
  for (let y = 0; y < height; y += step) {
    for (let x = 0; x < Math.min(width, border); x++) addPixel(x, y);
    for (let x = Math.max(border, width - border); x < width; x++) addPixel(x, y);
  }
  for (let x = border; x < width - border; x += step) {
    for (let y = 0; y < Math.min(height, border); y++) addPixel(x, y);
    for (let y = Math.max(border, height - border); y < height; y++) addPixel(x, y);
  }
  let color = [38, 34, 30];
  if (samples.length > 0) {
    samples.sort((a, b) => a.luma - b.luma);
    const p25 = samples[Math.floor((samples.length - 1) * 0.25)];
    color = [p25.r, p25.g, p25.b];
  }
  frameColors.set(image, color);
  return color;
}

const vertexSource = `#version 300 es
void main() {
  vec2 position = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(position * 2.0 - 1.0, 0.0, 1.0);
}`;

const fragmentSource = `#version 300 es
precision highp float;
uniform vec3 rowU, rowV, rowW, edgeA, edgeB, edgeC, edgeD, ambientTint;
uniform vec2 origin, roomSize;
uniform float tileHeight, grainAmount, softEdge, blackLift, contrastScale;
uniform sampler2D rug, illumination;
out vec4 color;
void main() {
  vec2 pixel = origin + vec2(gl_FragCoord.x, tileHeight - gl_FragCoord.y);
  vec3 point = vec3(pixel, 1.0);
  float distanceToEdge = min(min(dot(edgeA, point), dot(edgeB, point)), min(dot(edgeC, point), dot(edgeD, point)));
  vec2 uv = vec2(dot(rowU, point), dot(rowV, point)) / dot(rowW, point);
  vec4 texel = texture(rug, uv);
  vec3 lighting = texture(illumination, pixel / roomSize).rgb;
  float delta = lighting.r * 255.0 - 128.0;
  float gain = delta < 0.0 ? max(0.45, 1.0 + delta / 255.0) : 1.0 + delta / 320.0;
  float tempBias = (lighting.b * 255.0 - 128.0) / 255.0;
  vec3 tempTint = vec3(1.0 + tempBias * 0.30, 1.0, 1.0 - tempBias * 0.34);
  vec3 lit = min(texel.rgb * gain * ambientTint * tempTint, vec3(texel.a));
  vec3 sunTint = vec3(1.0, 0.96, 0.90);
  lit = mix(lit, vec3(texel.a) * sunTint, lighting.g);
  float edgeAlpha = clamp(distanceToEdge + 0.5, 0.0, 1.0);
  if (softEdge > 0.5) {
    edgeAlpha = smoothstep(-1.1, 1.6, distanceToEdge);
    float rimShade = mix(0.91, 1.0, smoothstep(0.0, 3.0, distanceToEdge));
    lit *= rimShade;
    lit = min(vec3(texel.a), vec3(blackLift * texel.a) + lit * max(0.0, contrastScale - blackLift));
  }
  if (grainAmount > 0.0) {
    float hash = fract(sin(dot(pixel, vec2(12.9898, 78.233))) * 43758.5453);
    lit = clamp(lit + vec3((hash - 0.5) * grainAmount * texel.a), vec3(0.0), vec3(texel.a));
  }
  color = vec4(lit, texel.a) * edgeAlpha;
}`;

function initGpu() {
  const canvas = canvasElement();
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, premultipliedAlpha: true });
  if (!gl) return null;
  const renderer = String(gl.getParameter(gl.RENDERER) || '');
  const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
  const unmasked = debugInfo ? String(gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL) || '') : '';
  if (/Microsoft Basic Render Driver|SwiftShader|llvmpipe|Software/i.test(`${renderer} ${unmasked}`)) {
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return null;
  }
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    gpu = undefined;
  });
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertexSource], [gl.FRAGMENT_SHADER, fragmentSource]]) {
    const shader = gl.createShader(type);
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) return null;
    gl.attachShader(program, shader);
    gl.deleteShader(shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  const locations = Object.fromEntries(
    ['rowU', 'rowV', 'rowW', 'edgeA', 'edgeB', 'edgeC', 'edgeD', 'ambientTint', 'origin', 'roomSize', 'tileHeight', 'grainAmount', 'softEdge', 'blackLift', 'contrastScale', 'rug', 'illumination']
      .map(name => [name, gl.getUniformLocation(program, name)])
  );
  gl.uniform1i(locations.rug, 0);
  gl.uniform1i(locations.illumination, 1);
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic')
    || gl.getExtension('MOZ_EXT_texture_filter_anisotropic')
    || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
  const maxAniso = aniso ? Math.min(16, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 8) : 0;
  return {
    canvas,
    gl,
    locations,
    aniso,
    maxAniso,
    sourceTextures: new WeakMap(),
    lightTextures: new WeakMap(),
    boundSource: null,
    boundLight: null
  };
}

function drawGpu(ctx, source, transform, edges, light, bounds, width, height, softEdge = true) {
  if (gpu && gpu.gl.isContextLost()) gpu = undefined;
  if (gpu === undefined) gpu = initGpu();
  if (!gpu || gpu.gl.isContextLost()) return false;
  const { canvas, gl, locations } = gpu;
  const tileWidth = Math.max(canvas.width, Math.ceil(bounds.width / 64) * 64);
  const tileHeight = Math.max(canvas.height, Math.ceil(bounds.height / 64) * 64);
  resize(canvas, tileWidth, tileHeight);

  gl.activeTexture(gl.TEXTURE0);
  let sourceTex = gpu.sourceTextures.get(source);
  if (!sourceTex) {
    sourceTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (gpu.aniso && gpu.maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, gpu.aniso.TEXTURE_MAX_ANISOTROPY_EXT, gpu.maxAniso);
    }
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (gl.getError() !== gl.NO_ERROR) {
      gl.deleteTexture(sourceTex);
      return false;
    }
    gpu.sourceTextures.set(source, sourceTex);
    gpu.boundSource = sourceTex;
  } else if (gpu.boundSource !== sourceTex) {
    gl.bindTexture(gl.TEXTURE_2D, sourceTex);
    gpu.boundSource = sourceTex;
  }

  gl.activeTexture(gl.TEXTURE1);
  let lightTex = gpu.lightTextures.get(light);
  if (!lightTex) {
    lightTex = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, lightTex);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, light.width, light.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, light.data);
    gpu.lightTextures.set(light, lightTex);
    gpu.boundLight = lightTex;
  } else if (gpu.boundLight !== lightTex) {
    gl.bindTexture(gl.TEXTURE_2D, lightTex);
    gpu.boundLight = lightTex;
  }

  const expScale = light.exposureScale ?? 1;
  const [rawTintR, rawTintG, rawTintB] = light.ambientTint ?? [1, 1, 1];
  const tintR = rawTintR * expScale;
  const tintG = rawTintG * expScale;
  const tintB = rawTintB * expScale;
  gl.viewport(0, 0, bounds.width, bounds.height);
  gl.uniform3f(locations.rowU, transform[0], transform[1], transform[2]);
  gl.uniform3f(locations.rowV, transform[3], transform[4], transform[5]);
  gl.uniform3f(locations.rowW, transform[6], transform[7], transform[8]);
  gl.uniform3fv(locations.edgeA, edges[0]);
  gl.uniform3fv(locations.edgeB, edges[1]);
  gl.uniform3fv(locations.edgeC, edges[2]);
  gl.uniform3fv(locations.edgeD, edges[3]);
  gl.uniform3f(locations.ambientTint, tintR, tintG, tintB);
  gl.uniform2f(locations.origin, bounds.x, bounds.y);
  gl.uniform2f(locations.roomSize, width, height);
  gl.uniform1f(locations.tileHeight, bounds.height);
  gl.uniform1f(locations.grainAmount, light.grainAmount ?? 0);
  gl.uniform1f(locations.softEdge, softEdge ? 1 : 0);
  gl.uniform1f(locations.blackLift, light.blackLift ?? 0);
  gl.uniform1f(locations.contrastScale, light.contrastScale ?? 1);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  ctx.drawImage(canvas, 0, tileHeight - bounds.height, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
  return true;
}

function getScratchImageData(ctx, width, height) {
  let cache = softwareScratch.get(ctx);
  if (!cache) {
    cache = new Map();
    softwareScratch.set(ctx, cache);
  }
  const key = width * 65536 + height;
  let img = cache.get(key);
  if (!img) {
    img = ctx.createImageData(width, height);
    if (cache.size >= 8) {
      cache.delete(cache.keys().next().value);
    }
    cache.set(key, img);
  }
  return img;
}

function prepareSoftwareTexture(texture) {
  if (texture.data) return;
  const { canvas } = texture;
  const { data } = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 0; i < data.length; i += 4) {
    const alpha = data[i + 3] / 255;
    data[i] *= alpha;
    data[i + 1] *= alpha;
    data[i + 2] *= alpha;
  }
  texture.data = data;
}

function drawSoftware(ctx, texture, matrix, edges, light, bounds, width, height, softEdge = true) {
  prepareSoftwareTexture(texture);
  const bWidth = bounds.width;
  const bHeight = bounds.height;
  const bX = bounds.x;
  const bY = bounds.y;
  const output = getScratchImageData(ctx, bWidth, bHeight);
  const outData = output.data;
  const { width: sw, height: sh } = texture.canvas;
  const swMax = sw - 1;
  const shMax = sh - 1;
  const swStride = sw * 4;
  const data = texture.data;
  const [uX, uY, u0, vX, vY, v0, wX, wY, w0] = matrix;
  const [a0, a1, a2] = edges[0];
  const [b0, b1, b2] = edges[1];
  const [c0, c1, c2] = edges[2];
  const [d0, d1, d2] = edges[3];

  const lWidth = light.width;
  const lHeight = light.height;
  const lWidthMax = lWidth - 1;
  const lHeightMax = lHeight - 1;
  const lwStride = lWidth * 4;
  const lxScale = lWidth / width;
  const lyScale = lHeight / height;
  const lightingData = light.data;
  const expScale = light.exposureScale ?? 1;
  const [rawTintR, rawTintG, rawTintB] = light.ambientTint ?? [1, 1, 1];
  const tintR = rawTintR * expScale;
  const tintG = rawTintG * expScale;
  const tintB = rawTintB * expScale;
  const grainScale = (light.grainAmount ?? 0) * 255;
  const blackLift = softEdge ? (light.blackLift ?? 0) : 0;
  const contrastScale = softEdge ? (light.contrastScale ?? 1) : 1;
  const blackLift255 = blackLift * 255;
  const toneSlope = Math.max(0, contrastScale - blackLift);
  const applyTone = softEdge && (blackLift255 > 0 || toneSlope !== 1);

  for (let row = 0; row < bHeight; row++) {
    const y = row + bY + 0.5;
    const lyRaw = y * lyScale - 0.5;
    const ly = lyRaw < 0 ? 0 : (lyRaw > lHeightMax ? lHeightMax : lyRaw);
    const lrow0 = ly | 0;
    const lrow1 = lrow0 < lHeightMax ? lrow0 + 1 : lrow0;
    const lfy = ly - lrow0;
    const oneMinusLfy = 1 - lfy;
    const lRow0Base = lrow0 * lwStride;
    const lRow1Base = lrow1 * lwStride;
    const edgeA = a1 * y + a2;
    const edgeB = b1 * y + b2;
    const edgeC = c1 * y + c2;
    const edgeD = d1 * y + d2;
    const uRow = uY * y + u0;
    const vRow = vY * y + v0;
    const wRow = wY * y + w0;
    const iyHash = Math.imul((bY + row) | 0, 374761393);
    let pixel = row * bWidth * 4;

    for (let col = 0; col < bWidth; col++, pixel += 4) {
      const x = col + bX + 0.5;
      const distA = a0 * x + edgeA;
      const distB = b0 * x + edgeB;
      const distC = c0 * x + edgeC;
      const distD = d0 * x + edgeD;
      const min1 = distA < distB ? distA : distB;
      const min2 = distC < distD ? distC : distD;
      const minDist = min1 < min2 ? min1 : min2;
      let coverage;
      if (softEdge) {
        const edgeDist = minDist + 1.1;
        if (edgeDist <= 0) {
          outData[pixel + 3] = 0;
          continue;
        }
        if (edgeDist >= 2.7) {
          coverage = 1;
        } else {
          const t = edgeDist * 0.37037037;
          coverage = t * t * (3 - 2 * t);
        }
      } else {
        const edgeDist = minDist + 0.5;
        if (edgeDist <= 0) {
          outData[pixel + 3] = 0;
          continue;
        }
        coverage = edgeDist > 1 ? 1 : edgeDist;
      }
      const invDiv = 1 / (wX * x + wRow);
      const u = (uX * x + uRow) * invDiv;
      const v = (vX * x + vRow) * invDiv;

      const sxRaw = u * sw - 0.5;
      const syRaw = v * sh - 0.5;
      const sx = sxRaw < 0 ? 0 : (sxRaw > swMax ? swMax : sxRaw);
      const sy = syRaw < 0 ? 0 : (syRaw > shMax ? shMax : syRaw);
      const ix = sx | 0;
      const iy = sy | 0;
      const fx = sx - ix;
      const fy = sy - iy;
      const oneMinusFx = 1 - fx;
      const oneMinusFy = 1 - fy;
      const a00 = oneMinusFx * oneMinusFy;
      const a10 = fx * oneMinusFy;
      const a01 = oneMinusFx * fy;
      const a11 = fx * fy;
      const i00 = (iy * sw + ix) * 4;
      const i10 = i00 + (ix < swMax ? 4 : 0);
      const i01 = i00 + (iy < shMax ? swStride : 0);
      const i11 = i10 + i01 - i00;

      const alpha = data[i00 + 3] * a00 + data[i10 + 3] * a10 + data[i01 + 3] * a01 + data[i11 + 3] * a11;
      if (alpha <= 0) {
        outData[pixel + 3] = 0;
        continue;
      }

      const lxRaw = x * lxScale - 0.5;
      const lx = lxRaw < 0 ? 0 : (lxRaw > lWidthMax ? lWidthMax : lxRaw);
      const lcol = lx | 0;
      const ld = lcol < lWidthMax ? 4 : 0;
      const lfx = lx - lcol;
      const oneMinusLfx = 1 - lfx;
      const la = oneMinusLfx * oneMinusLfy;
      const lb = lfx * oneMinusLfy;
      const lc = oneMinusLfx * lfy;
      const le = lfx * lfy;
      const lOffset = lcol * 4;
      const lightTop = lRow0Base + lOffset;
      const lightBottom = lRow1Base + lOffset;

      const red = lightingData[lightTop] * la + lightingData[lightTop + ld] * lb
        + lightingData[lightBottom] * lc + lightingData[lightBottom + ld] * le;
      const green = lightingData[lightTop + 1] * la + lightingData[lightTop + ld + 1] * lb
        + lightingData[lightBottom + 1] * lc + lightingData[lightBottom + ld + 1] * le;
      const blue = lightingData[lightTop + 2] * la + lightingData[lightTop + ld + 2] * lb
        + lightingData[lightBottom + 2] * lc + lightingData[lightBottom + ld + 2] * le;

      const delta = red - 128;
      const gain = delta < 0 ? Math.max(0.45, 1 + delta / 255) : 1 + delta * 0.003125;
      const sunlight = green * 0.00392156862745098;
      const tempBias = (blue - 128) * 0.00392156862745098;
      const invAlpha = alpha === 255 ? 1 : 255 / alpha;
      const scaleR = invAlpha * gain * tintR * (1 + tempBias * 0.30);
      const scaleG = invAlpha * gain * tintG;
      const scaleB = invAlpha * gain * tintB * (1 - tempBias * 0.34);

      const cR = data[i00] * a00 + data[i10] * a10 + data[i01] * a01 + data[i11] * a11;
      const cG = data[i00 + 1] * a00 + data[i10 + 1] * a10 + data[i01 + 1] * a01 + data[i11 + 1] * a11;
      const cB = data[i00 + 2] * a00 + data[i10 + 2] * a10 + data[i01 + 2] * a01 + data[i11 + 2] * a11;

      let litR = cR * scaleR; if (litR > 255) litR = 255;
      let litG = cG * scaleG; if (litG > 255) litG = 255;
      let litB = cB * scaleB; if (litB > 255) litB = 255;

      if (sunlight > 0) {
        litR += (255 - litR) * sunlight;
        litG += (244.8 - litG) * sunlight;
        litB += (229.5 - litB) * sunlight;
      }

      if (softEdge && minDist < 3.0) {
        const rt = minDist <= 0 ? 0 : minDist / 3.0;
        const rimShade = 0.91 + 0.09 * rt * rt * (3 - 2 * rt);
        litR *= rimShade;
        litG *= rimShade;
        litB *= rimShade;
      }

      if (applyTone) {
        litR = blackLift255 + litR * toneSlope;
        litG = blackLift255 + litG * toneSlope;
        litB = blackLift255 + litB * toneSlope;
      }

      if (grainScale > 0) {
        let h = Math.imul(((bX + col) | 0) ^ iyHash, 668265263);
        h = Math.imul(h ^ (h >>> 13), 1274126177);
        const grain = ((h >>> 0) * 2.3283064365386963e-10 - 0.5) * grainScale;
        litR += grain;
        litG += grain;
        litB += grain;
      }

      outData[pixel] = litR;
      outData[pixel + 1] = litG;
      outData[pixel + 2] = litB;
      outData[pixel + 3] = alpha * coverage;
    }
  }
  ctx.putImageData(output, 0, 0);
}

function cropBounds(quad, width, height, padding) {
  const x = Math.max(0, Math.floor(Math.min(...quad.map(p => p.x)) - padding));
  const y = Math.max(0, Math.floor(Math.min(...quad.map(p => p.y)) - padding));
  const right = Math.min(width, Math.ceil(Math.max(...quad.map(p => p.x)) + padding));
  const bottom = Math.min(height, Math.ceil(Math.max(...quad.map(p => p.y)) + padding));
  return { x, y, width: right - x, height: bottom - y };
}

function inwardEdges(quad) {
  const [a, b, c] = quad;
  const direction = Math.sign((b.x - a.x) * (c.y - b.y) - (b.y - a.y) * (c.x - b.x));
  return quad.map((point, i) => {
    const next = quad[(i + 1) % 4];
    const dx = next.x - point.x;
    const dy = next.y - point.y;
    const length = Math.hypot(dx, dy);
    const nx = -dy * direction / length;
    const ny = dx * direction / length;
    return [nx, ny, -nx * point.x - ny * point.y];
  });
}

function drawContactShadow(ctx, rug, silhouette, blur, strength, lightDir = [0, 1]) {
  silhouette.clearRect(0, 0, rug.width, rug.height);
  silhouette.drawImage(rug, 0, 0);
  silhouette.globalCompositeOperation = 'source-in';
  silhouette.fillRect(0, 0, rug.width, rug.height);
  silhouette.globalCompositeOperation = 'source-over';

  const [ldx = 0, ldy = 1] = lightDir || [0, 1];
  const ox = ldx * blur * 0.45;
  const oy = Math.max(0.3, ldy) * blur * 0.65;

  ctx.save();
  if ('filter' in ctx) {
    ctx.globalAlpha = strength * .28;
    ctx.filter = `blur(${blur * 1.35}px)`;
    ctx.drawImage(silhouette.canvas, ox, oy);
    ctx.globalAlpha = strength * .50;
    ctx.filter = `blur(${blur * .35}px)`;
    ctx.drawImage(silhouette.canvas, ox * 0.35, oy * 0.30);
  } else {
    ctx.shadowColor = `rgba(0, 0, 0, ${strength * .55})`;
    ctx.shadowBlur = blur * 1.5;
    ctx.shadowOffsetY = rug.height + blur;
    ctx.drawImage(silhouette.canvas, 0, -rug.height - blur * .5);
  }
  ctx.restore();
}

export function drawRug(ctx, {
  image,
  quad,
  roomPixels,
  floorMaskLayer,
  furnitureAoLayer = null,
  furnitureMaskLayer = null,
  light = null,
  opacity = 1,
  shadow = 0,
  softEdge = true
}) {
  const inverse = inverseRugTransform(quad);
  if (!image || !inverse || opacity <= 0) return;
  const { width, height } = ctx.canvas;
  const blur = Math.max(1, Math.min(width, height) * .006);
  const bounds = cropBounds(quad, width, height, shadow > 0 ? 4 * blur : 1);
  if (bounds.width <= 0 || bounds.height <= 0) return;
  const texture = prepareTexture(image);
  if (!texture) return;
  if (!layers.has(ctx)) layers.set(ctx, Array.from({ length: 3 }, () => canvasElement().getContext('2d')));
  const [rug, composite, silhouette] = layers.get(ctx);
  const needsComposite = shadow > 0 || floorMaskLayer || furnitureAoLayer || furnitureMaskLayer;
  resize(rug.canvas, bounds.width, bounds.height);
  rug.clearRect(0, 0, bounds.width, bounds.height);
  if (needsComposite) {
    resize(composite.canvas, bounds.width, bounds.height);
    resize(silhouette.canvas, bounds.width, bounds.height);
    composite.clearRect(0, 0, bounds.width, bounds.height);
  }
  const resolvedLight = light ?? getCachedRugLighting(roomPixels) ?? createRugLighting(roomPixels);
  const edges = inwardEdges(quad);
  if (!drawGpu(rug, texture.canvas, inverse, edges, resolvedLight, bounds, width, height, softEdge)) {
    drawSoftware(rug, texture, inverse, edges, resolvedLight, bounds, width, height, softEdge);
  }
  if (!needsComposite) {
    if (opacity < 1) {
      ctx.save();
      ctx.globalAlpha = opacity;
      ctx.drawImage(rug.canvas, bounds.x, bounds.y);
      ctx.restore();
    } else {
      ctx.drawImage(rug.canvas, bounds.x, bounds.y);
    }
    return;
  }
  if (furnitureAoLayer) {
    rug.save();
    rug.globalCompositeOperation = 'source-atop';
    rug.globalAlpha = 0.68;
    rug.drawImage(furnitureAoLayer, -bounds.x, -bounds.y);
    rug.restore();
  } else if (furnitureMaskLayer) {
    silhouette.clearRect(0, 0, bounds.width, bounds.height);
    silhouette.drawImage(furnitureMaskLayer, -bounds.x, -bounds.y);
    silhouette.globalCompositeOperation = 'source-in';
    silhouette.fillStyle = '#0c0a08';
    silhouette.fillRect(0, 0, bounds.width, bounds.height);
    silhouette.globalCompositeOperation = 'source-over';
    rug.save();
    rug.globalCompositeOperation = 'source-atop';
    rug.globalAlpha = 0.30;
    rug.drawImage(silhouette.canvas, 0, 0);
    rug.restore();
  }
  if (shadow > 0) drawContactShadow(composite, rug.canvas, silhouette, blur, shadow * opacity, resolvedLight.lightDir);
  composite.save();
  composite.globalAlpha = opacity;
  composite.drawImage(rug.canvas, 0, 0);
  if (floorMaskLayer) {
    composite.globalAlpha = 1;
    composite.globalCompositeOperation = 'destination-in';
    composite.drawImage(floorMaskLayer, -bounds.x, -bounds.y);
  }
  composite.restore();
  ctx.drawImage(composite.canvas, bounds.x, bounds.y);
}

export function drawWallPicture(ctx, {
  image,
  quad,
  roomPixels,
  light = null,
  frameGeometry = null,
  frameColor = null,
  opacity = 1
}) {
  const artQuad = frameGeometry?.frontQuad ?? quad;
  if (!image || !artQuad || opacity <= 0) return;
  const resolvedLight = light ?? getCachedRugLighting(roomPixels) ?? createRugLighting(roomPixels);
  const exposureScale = resolvedLight.exposureScale ?? 1;
  const framedSource = prepareFramedTexture(image) ?? image;
  const [baseR, baseG, baseB] = frameColor ?? sampleFrameColor(image);
  const [tintR, tintG, tintB] = resolvedLight.ambientTint ?? [1, 1, 1];
  const frameLuma = 0.2126 * baseR + 0.7152 * baseG + 0.0722 * baseB;

  if (frameGeometry?.sides?.length) {
    const strokeShade = frameLuma < 65 ? 0.50 : 0.82;
    ctx.save();
    ctx.globalAlpha = opacity;
    ctx.lineWidth = 0.75;
    for (const side of frameGeometry.sides) {
      const sideQuad = side.quad;
      if (!sideQuad || sideQuad.length < 3) continue;
      const shadeMul = side.shade === 'side' ? 0.70 : side.shade === 'top' ? 0.62 : 0.58;
      const r = Math.max(0, Math.min(255, Math.round(baseR * shadeMul * tintR * exposureScale)));
      const g = Math.max(0, Math.min(255, Math.round(baseG * shadeMul * tintG * exposureScale)));
      const b = Math.max(0, Math.min(255, Math.round(baseB * shadeMul * tintB * exposureScale)));
      ctx.fillStyle = `rgb(${r}, ${g}, ${b})`;
      ctx.strokeStyle = `rgb(${Math.round(r * strokeShade)}, ${Math.round(g * strokeShade)}, ${Math.round(b * strokeShade)})`;
      ctx.beginPath();
      ctx.moveTo(sideQuad[0].x, sideQuad[0].y);
      for (let i = 1; i < sideQuad.length; i++) ctx.lineTo(sideQuad[i].x, sideQuad[i].y);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
    ctx.restore();
  }

  drawRug(ctx, {
    image: framedSource,
    quad: artQuad,
    roomPixels,
    floorMaskLayer: null,
    light: resolvedLight,
    opacity,
    shadow: 0,
    softEdge: false
  });

  ctx.save();
  ctx.globalAlpha = opacity;
  ctx.beginPath();
  ctx.moveTo(artQuad[0].x, artQuad[0].y);
  for (let i = 1; i < artQuad.length; i++) ctx.lineTo(artQuad[i].x, artQuad[i].y);
  ctx.closePath();
  if (frameLuma < 65) {
    ctx.lineWidth = 1.25;
    const sr = Math.max(0, Math.min(255, Math.round(baseR * tintR * exposureScale)));
    const sg = Math.max(0, Math.min(255, Math.round(baseG * tintG * exposureScale)));
    const sb = Math.max(0, Math.min(255, Math.round(baseB * tintB * exposureScale)));
    ctx.strokeStyle = `rgb(${sr}, ${sg}, ${sb})`;
    if (typeof ctx.clip === 'function') ctx.clip();
  } else {
    ctx.lineWidth = 0.85;
    ctx.strokeStyle = `rgba(0,0,0,${+(0.14 * exposureScale).toFixed(3)})`;
  }
  ctx.stroke();
  ctx.restore();
}
