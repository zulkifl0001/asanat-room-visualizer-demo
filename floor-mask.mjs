export function components(binary, width, height) {
  const seen = new Uint8Array(binary.length);
  const queue = new Int32Array(binary.length);
  const groups = [];
  for (let start = 0; start < binary.length; start++) {
    if (!binary[start] || seen[start]) continue;
    let head = 0;
    let tail = 1;
    queue[0] = start;
    seen[start] = 1;
    const pixels = [];

    function enqueue(index) {
      if (binary[index] && !seen[index]) {
        seen[index] = 1;
        queue[tail++] = index;
      }
    }

    while (head < tail) {
      const index = queue[head++];
      const x = index % width;
      pixels.push(index);
      if (x > 0) enqueue(index - 1);
      if (x + 1 < width) enqueue(index + 1);
      if (index >= width) enqueue(index - width);
      if (index < (height - 1) * width) enqueue(index + width);
    }
    groups.push(pixels);
  }
  return groups;
}

function hull(points) {
  points.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (a, b, c) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const lower = [];
  const upper = [];
  for (const point of points) {
    while (lower.length > 1 && cross(lower.at(-2), lower.at(-1), point) <= 0) lower.pop();
    lower.push(point);
  }
  for (let i = points.length - 1; i >= 0; i--) {
    const point = points[i];
    while (upper.length > 1 && cross(upper.at(-2), upper.at(-1), point) <= 0) upper.pop();
    upper.push(point);
  }
  return lower.slice(0, -1).concat(upper.slice(0, -1));
}

function fillPolygon(target, polygon, width, height) {
  if (polygon.length < 3) return;
  const minY = Math.max(0, Math.floor(Math.min(...polygon.map(point => point[1]))));
  const maxY = Math.min(height - 1, Math.ceil(Math.max(...polygon.map(point => point[1]))));
  for (let y = minY; y <= maxY; y++) {
    const intersections = [];
    for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
      const a = polygon[i];
      const b = polygon[j];
      if ((a[1] > y) !== (b[1] > y)) {
        intersections.push(a[0] + (y - a[1]) * (b[0] - a[0]) / (b[1] - a[1]));
      }
    }
    intersections.sort((a, b) => a - b);
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      const start = Math.max(0, Math.ceil(intersections[i]));
      const end = Math.min(width, Math.floor(intersections[i + 1]) + 1);
      target.fill(1, y * width + start, y * width + end);
    }
  }
}

function windowProtection(windows, width, height) {
  const blocked = Uint8Array.from(windows, value => Number(Boolean(value)));
  // Fill the interior of each window independently to preserve gaps between windows.
  for (const group of components(windows, width, height)) {
    if (group.length < Math.max(12, width * height * 0.00015)) continue;
    const extrema = new Map();
    for (const index of group) {
      const x = index % width;
      const y = Math.floor(index / width);
      const row = extrema.get(y);
      if (!row) extrema.set(y, [x, x]);
      else {
        row[0] = Math.min(row[0], x);
        row[1] = Math.max(row[1], x);
      }
    }
    const points = [];
    for (const [y, [left, right]] of extrema) points.push([left, y], [right, y]);
    fillPolygon(blocked, hull(points), width, height);
  }
  return blocked;
}

function boxPass(input, output, lineCount, length, lineStride, step, radius, threshold) {
  const clamp = position => Math.max(0, Math.min(length - 1, position));
  for (let line = 0; line < lineCount; line++) {
    const start = line * lineStride;
    let sum = 0;
    for (let offset = -radius; offset <= radius; offset++) {
      sum += input[start + clamp(offset) * step];
    }
    for (let position = 0; position < length; position++) {
      output[start + position * step] = Number(sum >= threshold);
      sum += input[start + clamp(position + radius + 1) * step]
        - input[start + clamp(position - radius) * step];
    }
  }
}

function alphaMask(binary) {
  return Uint8ClampedArray.from(binary, value => value ? 255 : 0);
}

export function refineFloor(floor, protectedPixels, windows, width, height) {
  const blocked = windowProtection(windows, width, height);
  const cleaned = new Uint8Array(floor.length);
  for (let i = 0; i < cleaned.length; i++) {
    if (protectedPixels[i]) blocked[i] = 1;
    cleaned[i] = Number(Boolean(floor[i] && !blocked[i]));
  }

  // Keep isolated patches of visible floor while removing small floating predictions.
  const groups = components(cleaned, width, height);
  const largest = groups.reduce((max, group) => Math.max(max, group.length), 0);
  for (const group of groups) {
    if (group.length < Math.max(8, largest * 0.0015)) {
      for (const index of group) cleaned[index] = 0;
    }
  }

  // Close narrow gaps, then reapply protected pixels so thin furniture stays visible.
  const radius = Math.max(1, Math.round(Math.min(width, height) / 180));
  const scratch = new Uint8Array(cleaned.length);
  const closed = new Uint8Array(cleaned.length);
  const full = radius * 2 + 1;
  boxPass(cleaned, scratch, height, width, width, 1, radius, 1);
  boxPass(scratch, closed, width, height, 1, width, radius, 1);
  boxPass(closed, scratch, height, width, width, 1, radius, full);
  boxPass(scratch, closed, width, height, 1, width, radius, full);
  for (let i = 0; i < closed.length; i++) {
    closed[i] = Number(Boolean((cleaned[i] || closed[i]) && !blocked[i]));
  }
  return {mask: alphaMask(closed), blocked: alphaMask(blocked)};
}

const floorLabels = new Set(['floor', 'flooring']);
const carpetLabels = new Set(['area rug', 'carpet', 'floor mat', 'mat', 'rug']);
const windowLabels = new Set(['window', 'windowpane']);
const structureLabels = new Set(['wall', 'ceiling', 'building', 'house']);
const protectedGroundLabels = new Set(['road', 'sidewalk', 'earth', 'land', 'path', 'step', 'stairs']);

export function labelsFromResult(result, width, height) {
  const size = width * height;
  const floor = new Uint8Array(size);
  const carpets = new Uint8Array(size);
  const windows = new Uint8Array(size);
  const objects = new Uint8Array(size);
  const ground = new Uint8Array(size);
  const observed = new Uint8Array(size);
  for (const {label, mask} of result) {
    const name = label.trim().toLowerCase();
    const carpet = carpetLabels.has(name);
    let target;
    if (carpet || floorLabels.has(name)) target = floor;
    else if (windowLabels.has(name)) target = windows;
    else if (protectedGroundLabels.has(name)) target = ground;
    else if (!structureLabels.has(name)) target = objects;

    const channels = mask.channels || 1;
    const columns = Int32Array.from({length: width}, (_, x) =>
      Math.floor((x + 0.5) * mask.width / width) * channels);
    for (let y = 0; y < height; y++) {
      const sourceRow = Math.floor((y + 0.5) * mask.height / height) * mask.width * channels;
      for (let x = 0; x < width; x++) {
        if (mask.data[sourceRow + columns[x]] <= 127) continue;
        const index = y * width + x;
        observed[index] = 1;
        if (target) target[index] = 1;
        if (carpet) carpets[index] = 1;
      }
    }
  }
  return {floor, carpets, windows, objects, ground, observed};
}

export function buildFloorMask(result, width, height) {
  return mergeDetailMasks(labelsFromResult(result, width, height), [], width, height);
}

export function floorDetailCrop(base, width, height) {
  let support = 0;
  let contacts = 0;
  let firstFloorRow = height;
  for (let y = 0; y < height; y++) {
    let rowSupport = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!base.floor[i]) continue;
      rowSupport++;
      if ((x > 0 && base.objects[i - 1]) || (x + 1 < width && base.objects[i + 1])
        || (y > 0 && base.objects[i - width]) || (y + 1 < height && base.objects[i + width])) contacts++;
    }
    if (rowSupport >= width * 0.06) firstFloorRow = Math.min(firstFloorRow, y);
    support += rowSupport;
  }
  const enoughFloor = support > width * height * 0.04;
  if (enoughFloor && contacts < Math.max(8, Math.min(width, height) * 0.15)) return null;
  const y = Math.floor(enoughFloor
    ? Math.max(height * 0.08, Math.min(height * 0.36, firstFloorRow - height * 0.25))
    : height * 0.33);
  return y > 0 ? {x: 0, y, w: width, h: height - y} : null;
}

export function mergeDetailMasks(base, views, width, height) {
  const size = width * height;
  const floorScore = new Float32Array(size);
  const objectScore = new Float32Array(size);
  const carpetScore = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    if (base.observed && !base.observed[i]) continue;
    floorScore[i] = base.floor[i] ? 1 : -1;
    objectScore[i] = base.objects[i] || base.windows[i] ? 1 : -1;
    carpetScore[i] = base.carpets?.[i] ? 1 : -1;
  }
  for (const {crop, labels} of views) {
    for (let y = 0; y < crop.h; y++) {
      let yWeight = 1;
      if (crop.y > 0) yWeight = Math.min(yWeight, y / (crop.h * 0.14));
      if (crop.y + crop.h < height) yWeight = Math.min(yWeight, (crop.h - 1 - y) / (crop.h * 0.14));
      for (let x = 0; x < crop.w; x++) {
        const local = y * crop.w + x;
        if (labels.observed && !labels.observed[local]) continue;
        let feather = yWeight;
        if (crop.x > 0) feather = Math.min(feather, x / (crop.w * 0.14));
        if (crop.x + crop.w < width) feather = Math.min(feather, (crop.w - 1 - x) / (crop.w * 0.14));
        const weight = 2.5 * feather;
        const index = (y + crop.y) * width + x + crop.x;
        floorScore[index] += weight * (labels.floor[local] ? 1 : -1);
        objectScore[index] += weight * (labels.objects[local] || labels.windows?.[local] ? 1 : -1);
        if (labels.carpets?.[local]) carpetScore[index] += weight;
      }
    }
  }

  const floor = new Uint8Array(size);
  const protectedPixels = new Uint8Array(size);
  const objects = new Uint8Array(size);
  const windows = windowProtection(base.windows, width, height);
  for (let i = 0; i < size; i++) {
    // Keep full-room furniture and windows even when a crop misses them.
    objects[i] = Number(Boolean(base.objects[i] || windows[i] || objectScore[i] > 0));
    protectedPixels[i] = Number(Boolean(objects[i] || base.ground?.[i]));
    floor[i] = Number(floorScore[i] > 0 || carpetScore[i] > 0);
  }
  const {mask, blocked} = refineFloor(floor, protectedPixels, base.windows, width, height);
  const carpets = new Uint8ClampedArray(size);
  for (let i = 0; i < size; i++) {
    if (mask[i] && carpetScore[i] > 0) carpets[i] = 255;
  }
  return {mask, blocked, objects: alphaMask(objects), windows: alphaMask(windows), carpets};
}

export function refineFurnitureEdges(result, pixels, width, height) {
  const {mask, objects, windows, carpets} = result;
  if (!objects.some(Boolean)) return result;
  const luminance = new Uint8Array(mask.length);
  for (let i = 0; i < luminance.length; i++) {
    const p = i * 4;
    luminance[i] = Math.round(pixels[p] * 0.2126 + pixels[p + 1] * 0.7152 + pixels[p + 2] * 0.0722);
  }

  // Continue a detected furniture edge only along a narrow light or dark ridge.
  // A paired contrast check rejects broad cast shadows and ordinary floor edges.
  const radius = Math.max(2, Math.round(Math.min(width, height) / 420));
  const directions = [1, width, width + 1, width - 1];
  const maxSteps = Math.max(2, Math.min(5, Math.round(Math.min(width, height) / 140)));
  for (let step = 0; step < maxSteps; step++) {
    const additions = [];
    for (let y = radius; y < height - radius; y++) {
      for (let x = radius; x < width - radius; x++) {
        const i = y * width + x;
        if (!mask[i] || windows[i]) continue;
        const value = luminance[i];
        let seed = false;
        for (const direction of directions) {
          for (const j of [i - direction, i + direction]) {
            if (objects[j] && !windows[j] && Math.abs(value - luminance[j]) <= 18) seed = true;
          }
          if (seed) break;
        }
        if (!seed) continue;
        for (const direction of directions) {
          const a = i - direction * radius;
          const b = i + direction * radius;
          if (!mask[a] || !mask[b] || Math.abs(luminance[a] - luminance[b]) > 25) continue;
          if ((value + 24 <= luminance[a] && value + 24 <= luminance[b])
            || (value - 24 >= luminance[a] && value - 24 >= luminance[b])) {
            additions.push(i);
            break;
          }
        }
      }
    }
    if (!additions.length) break;
    for (const index of additions) {
      objects[index] = 255;
      mask[index] = 0;
      carpets[index] = 0;
    }
  }
  return result;
}

export function inferPatternedCarpet(result, pixels, width, height) {
  const {mask, objects, windows, carpets} = result;
  let floorCount = 0;
  let existingCarpetCount = 0;
  for (let i = 0; i < mask.length; i++) {
    if (!mask[i] || objects[i] || windows[i]) continue;
    floorCount++;
    if (carpets[i]) existingCarpetCount++;
  }
  if (existingCarpetCount >= Math.max(250, floorCount * 0.025)) return result;

  const tile = Math.max(8, Math.round(Math.min(width, height) / 46));
  const columns = Math.floor(width / tile);
  const rows = Math.floor(height / tile);
  if (columns < 12 || rows < 12) return result;

  const stride = width + 1;
  const energy = new Float32Array(stride * (height + 1));
  const count = new Uint32Array(energy.length);
  const luminance = new Uint8Array(mask.length);
  for (let i = 0; i < luminance.length; i++) {
    const p = i * 4;
    luminance[i] = Math.round(pixels[p] * 0.2126 + pixels[p + 1] * 0.7152 + pixels[p + 2] * 0.0722);
  }
  const offset = Math.max(1, Math.round(Math.min(width, height) / 260));
  const vertical = width * offset;
  for (let y = 0; y < height; y++) {
    let rowEnergy = 0;
    let rowCount = 0;
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (x >= offset && x < width - offset && y >= offset && y < height - offset
        && mask[i] && mask[i - offset] && mask[i + offset] && mask[i - vertical] && mask[i + vertical]) {
        const horizontalChange = Math.abs(2 * luminance[i] - luminance[i - offset] - luminance[i + offset]);
        const verticalChange = Math.abs(2 * luminance[i] - luminance[i - vertical] - luminance[i + vertical]);
        rowEnergy += Math.min(24, horizontalChange, verticalChange);
        rowCount++;
      }
      const cell = (y + 1) * stride + x + 1;
      energy[cell] = energy[cell - stride] + rowEnergy;
      count[cell] = count[cell - stride] + rowCount;
    }
  }

  function total(integral, left, top, right, bottom) {
    return integral[bottom * stride + right] - integral[top * stride + right]
      - integral[bottom * stride + left] + integral[top * stride + left];
  }

  const tileCount = columns * rows;
  const scores = new Float32Array(tileCount);
  const eligibleTile = new Uint8Array(tileCount);
  const tileHasObject = new Uint8Array(tileCount);
  const brightness = new Float32Array(tileCount);
  const warmth = new Float32Array(tileCount);
  const redGreen = new Float32Array(tileCount);
  const eligible = [];
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const bounds = [x * tile, y * tile, (x + 1) * tile, (y + 1) * tile];
      const samples = total(count, ...bounds);
      const i = y * columns + x;
      let sampled = 0;
      let objHits = 0;
      for (let yy = bounds[1]; yy < bounds[3]; yy += 2) {
        for (let xx = bounds[0]; xx < bounds[2]; xx += 2) {
          const p = yy * width + xx;
          if (objects[p] && !windows[p]) objHits++;
          if (!mask[p] || objects[p] || windows[p]) continue;
          brightness[i] += luminance[p];
          warmth[i] += pixels[p * 4] - pixels[p * 4 + 2];
          redGreen[i] += pixels[p * 4] - pixels[p * 4 + 1];
          sampled++;
        }
      }
      if (objHits > 0) tileHasObject[i] = 1;
      if (samples < tile * tile * 0.32 || !sampled) continue;
      eligibleTile[i] = 1;
      scores[i] = total(energy, ...bounds) / samples;
      eligible.push(scores[i]);
      brightness[i] /= sampled;
      warmth[i] /= sampled;
      redGreen[i] /= sampled;
    }
  }
  if (eligible.length < 35) return result;
  eligible.sort((a, b) => a - b);
  const median = eligible[Math.floor(eligible.length * 0.5)];
  const lowTail = eligible[Math.floor(eligible.length * 0.08)];
  let background = median;
  if (median > Math.max(6.0, lowTail * 1.55) && lowTail <= 5.5) {
    // Only treat the low tail as bare floor if smooth tiles form coherent regions, not scattered blips.
    const smoothMask = Uint8Array.from(scores, (s, i) => Number(eligibleTile[i] && s <= 5.5));
    const smoothGroups = components(smoothMask, columns, rows);
    const maxSmooth = smoothGroups.reduce((m, g) => Math.max(m, g.length), 0);
    const coherentSmooth = smoothGroups.reduce((sum, g) => sum + (g.length >= 4 ? g.length : 0), 0);
    if (maxSmooth >= 6 && coherentSmooth >= Math.max(12, eligible.length * 0.05)) background = lowTail;
  }
  const threshold = Math.max(7.1, background * 1.6, background + 3.1);

  const bridgeDirs = [[1, 0], [0, 1], [1, 1], [1, -1]];
  function selectComponents(strong, isBareFloor, minHighRatio, surroundFactor) {
    const connected = new Uint8Array(strong);
    for (let y = 1; y < rows - 1; y++) {
      for (let x = 1; x < columns - 1; x++) {
        const i = y * columns + x;
        if (connected[i]) continue;
        if ((strong[i - 1] && strong[i + 1]) || (strong[i - columns] && strong[i + columns])
          || (strong[i - columns - 1] && strong[i + columns + 1])
          || (strong[i - columns + 1] && strong[i + columns - 1])) {
          connected[i] = 1;
          continue;
        }
        // Bridge up to 5-tile furniture-occluded gaps between strong rug tiles of matching appearance.
        if (!eligibleTile[i] && tileHasObject[i]) {
          for (const [dx, dy] of bridgeDirs) {
            let d1 = 0;
            let d2 = 0;
            let p1 = -1;
            let p2 = -1;
            for (let step = 1; step <= 5; step++) {
              const xx = x - dx * step;
              const yy = y - dy * step;
              if (xx < 0 || xx >= columns || yy < 0 || yy >= rows) break;
              const ni = yy * columns + xx;
              if (strong[ni]) { d1 = step; p1 = ni; break; }
              if (eligibleTile[ni] || !tileHasObject[ni]) break;
            }
            if (!d1) continue;
            for (let step = 1; step <= 5; step++) {
              const xx = x + dx * step;
              const yy = y + dy * step;
              if (xx < 0 || xx >= columns || yy < 0 || yy >= rows) break;
              const ni = yy * columns + xx;
              if (strong[ni]) { d2 = step; p2 = ni; break; }
              if (eligibleTile[ni] || !tileHasObject[ni]) break;
            }
            if (d2 && d1 + d2 <= 6 && Math.abs(brightness[p1] - brightness[p2]) <= 65
              && Math.abs(warmth[p1] - warmth[p2]) <= 40) {
              connected[i] = 1;
              break;
            }
          }
        }
      }
    }

    const selected = new Uint8Array(tileCount);
    const envelope = new Uint8Array(tileCount);
    let selectedTiles = 0;
    for (const group of components(connected, columns, rows)) {
      let activeCount = 0;
      let left = columns, right = 0, top = rows, bottom = 0, highTexture = 0;
      const surround = new Set();
      for (const i of group) {
        if (eligibleTile[i]) activeCount++;
        const x = i % columns;
        const y = Math.floor(i / columns);
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
        highTexture += strong[i];
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            if (!dx && !dy) continue;
            for (let mult = 1; mult <= 3; mult++) {
              const nx = x + dx * mult;
              const ny = y + dy * mult;
              if (nx < 0 || nx >= columns || ny < 0 || ny >= rows) break;
              const neighbor = ny * columns + nx;
              if (connected[neighbor]) break;
              if (eligibleTile[neighbor]) {
                if (isBareFloor(neighbor)) surround.add(neighbor);
                break;
              }
              if (!tileHasObject[neighbor]) break;
            }
          }
        }
      }
      if (activeCount < Math.max(12, tileCount * 0.0055) || activeCount >= eligible.length * 0.88) continue;
      if (right - left < 3 || bottom - top < 3 || highTexture < activeCount * minHighRatio
        || surround.size < Math.max(8, Math.sqrt(activeCount) * surroundFactor)) continue;
      for (const i of group) {
        if (eligibleTile[i] || connected[i]) selected[i] = 1;
      }
      const anchors = group.filter(i => strong[i]).map(i => [i % columns, Math.floor(i / columns)]);
      fillPolygon(envelope, hull(anchors), columns, rows);
      selectedTiles += highTexture;
    }
    return {selected, envelope, selectedTiles};
  }

  let {selected, envelope, selectedTiles} = selectComponents(
    Uint8Array.from(scores, (score, i) => Number(eligibleTile[i] && score >= threshold)),
    n => scores[n] <= threshold - 2.1,
    0.6,
    1.3
  );
  let tonalMode = false;

  if (background <= 5.5 && selectedTiles < Math.max(24, tileCount * 0.012, eligible.length * 0.04)) {
    // Stage 2: Tonal/color-contrast region fallback for low-contrast or solid rugs.
    const eligibleIndices = [];
    for (let i = 0; i < tileCount; i++) {
      if (eligibleTile[i]) eligibleIndices.push(i);
    }
    const feats = i => [brightness[i], 1.5 * warmth[i], 1.2 * redGreen[i]];
    let bestAxis = 0;
    let bestSpread = -1;
    let p10Val = 0;
    let p90Val = 0;
    for (let axis = 0; axis < 3; axis++) {
      const vals = eligibleIndices.map(i => feats(i)[axis]).sort((a, b) => a - b);
      const lo = vals[Math.floor(vals.length * 0.1)];
      const hi = vals[Math.floor(vals.length * 0.9)];
      if (hi - lo > bestSpread) {
        bestSpread = hi - lo;
        bestAxis = axis;
        p10Val = lo;
        p90Val = hi;
      }
    }
    let cA = [0, 0, 0];
    let cB = [0, 0, 0];
    let seedA = eligibleIndices[0];
    let seedB = eligibleIndices[0];
    let bestDiffA = Infinity;
    let bestDiffB = Infinity;
    for (const i of eligibleIndices) {
      const v = feats(i)[bestAxis];
      if (Math.abs(v - p10Val) < bestDiffA) { bestDiffA = Math.abs(v - p10Val); seedA = i; }
      if (Math.abs(v - p90Val) < bestDiffB) { bestDiffB = Math.abs(v - p90Val); seedB = i; }
    }
    cA = feats(seedA);
    cB = feats(seedB);

    const cluster = new Int8Array(tileCount).fill(-1);
    for (let iter = 0; iter < 8; iter++) {
      const sumA = [0, 0, 0];
      const sumB = [0, 0, 0];
      let cntA = 0;
      let cntB = 0;
      for (const i of eligibleIndices) {
        const f = feats(i);
        const dA = (f[0] - cA[0]) ** 2 + (f[1] - cA[1]) ** 2 + (f[2] - cA[2]) ** 2;
        const dB = (f[0] - cB[0]) ** 2 + (f[1] - cB[1]) ** 2 + (f[2] - cB[2]) ** 2;
        if (dA <= dB) {
          cluster[i] = 0;
          sumA[0] += f[0]; sumA[1] += f[1]; sumA[2] += f[2]; cntA++;
        } else {
          cluster[i] = 1;
          sumB[0] += f[0]; sumB[1] += f[1]; sumB[2] += f[2]; cntB++;
        }
      }
      if (!cntA || !cntB) break;
      cA = [sumA[0] / cntA, sumA[1] / cntA, sumA[2] / cntA];
      cB = [sumB[0] / cntB, sumB[1] / cntB, sumB[2] / cntB];
    }

    let cntA = 0, cntB = 0, sumEA = 0, sumEB = 0, objA = 0, objB = 0, borderA = 0, borderB = 0;
    let stepDistSum = 0, stepCount = 0;
    for (const i of eligibleIndices) {
      const x = i % columns;
      const y = Math.floor(i / columns);
      const isBorder = x === 0 || x === columns - 1 || y === 0 || y === rows - 1;
      let nearObj = tileHasObject[i];
      if (!nearObj) {
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          const nx = x + dx;
          const ny = y + dy;
          if (nx >= 0 && nx < columns && ny >= 0 && ny < rows && tileHasObject[ny * columns + nx]) {
            nearObj = 1;
            break;
          }
        }
      }
      if (cluster[i] === 0) {
        cntA++; sumEA += scores[i]; objA += nearObj; if (isBorder) borderA++;
      } else {
        cntB++; sumEB += scores[i]; objB += nearObj; if (isBorder) borderB++;
      }
      for (const [dx, dy] of [[1, 0], [0, 1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= columns || ny >= rows) continue;
        const ni = ny * columns + nx;
        if (eligibleTile[ni] && cluster[ni] !== cluster[i]) {
          const f1 = feats(i);
          const f2 = feats(ni);
          stepDistSum += Math.hypot(f1[0] - f2[0], f1[1] - f2[1], f1[2] - f2[2]);
          stepCount++;
        }
      }
    }

    const minCluster = Math.max(10, Math.floor(eligible.length * 0.05));
    const centroidDist = Math.hypot(cA[0] - cB[0], cA[1] - cB[1], cA[2] - cB[2]);
    const meanEA = cntA ? sumEA / cntA : 0;
    const meanEB = cntB ? sumEB / cntB : 0;
    const warmDiff = Math.abs(cA[1] - cB[1]) / 1.5;
    const texContrast = Math.max(meanEA, meanEB) >= Math.min(meanEA, meanEB) * 1.35 + 1.2;
    const meanStep = stepCount ? stepDistSum / stepCount : 0;

    if (cntA >= minCluster && cntB >= minCluster && centroidDist >= 58
      && (warmDiff >= 22 || texContrast) && meanStep >= 0.55 * centroidDist) {
      let rugCluster;
      if (meanEA >= meanEB * 1.25) rugCluster = 0;
      else if (meanEB >= meanEA * 1.25) rugCluster = 1;
      else {
        const scoreA = (objA / cntA) - 0.5 * (borderA / cntA);
        const scoreB = (objB / cntB) - 0.5 * (borderB / cntB);
        rugCluster = scoreA >= scoreB ? 0 : 1;
      }
      const tonalStrong = Uint8Array.from({length: tileCount}, (_, i) => Number(eligibleTile[i] && cluster[i] === rugCluster));
      const tonalResult = selectComponents(tonalStrong, n => cluster[n] !== rugCluster, 0.5, 1.1);
      if (tonalResult.selectedTiles >= Math.max(12, tileCount * 0.0055)) {
        selected = tonalResult.selected;
        envelope = tonalResult.envelope;
        selectedTiles = tonalResult.selectedTiles;
        tonalMode = true;
      }
    }
  }

  if (!tonalMode && selectedTiles < Math.max(24, tileCount * 0.012, eligible.length * 0.04)) return result;

  // Grow through weaker texture only where it touches the detected pattern. A
  // longer interruption needs evidence on both sides, as around furniture legs.
  const extended = new Uint8Array(selected);
  const supportedGap = new Uint8Array(tileCount);
  const directions = [[1, 0], [0, 1], [1, 1], [1, -1]];
  const weakThreshold = Math.max(4.2, threshold - 2.8, background + 0.35);
  function distanceToRug(x, y, dx, dy) {
    for (let distance = 1; distance <= 4; distance++) {
      const xx = x + dx * distance;
      const yy = y + dy * distance;
      if (xx < 0 || xx >= columns || yy < 0 || yy >= rows) break;
      if (selected[yy * columns + xx]) return distance;
    }
    return Infinity;
  }
  function resemblesRug(x, y, i) {
    let rug = Infinity;
    let floor = Infinity;
    for (let yy = Math.max(0, y - 5); yy <= Math.min(rows - 1, y + 5); yy++) {
      for (let xx = Math.max(0, x - 5); xx <= Math.min(columns - 1, x + 5); xx++) {
        const neighbor = yy * columns + xx;
        if (neighbor === i || !eligibleTile[neighbor]) continue;
        const difference = Math.abs(brightness[i] - brightness[neighbor])
          + 1.5 * Math.abs(warmth[i] - warmth[neighbor]) + 2 * Math.hypot(x - xx, y - yy);
        if (selected[neighbor]) rug = Math.min(rug, difference);
        else if (tonalMode || scores[neighbor] <= background) floor = Math.min(floor, difference);
      }
    }
    return rug <= 32 && rug + 2 < floor;
  }
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      if (selected[i]) continue;
      let opposing = 0;
      let adjacent = 0;
      let nearest = Infinity;
      for (const [dx, dy] of directions) {
        const before = distanceToRug(x, y, -dx, -dy);
        const after = distanceToRug(x, y, dx, dy);
        if (before + after <= 6) opposing++;
        adjacent += Number(before === 1) + Number(after === 1);
        nearest = Math.min(nearest, before, after);
      }
      if (envelope[i] && nearest <= 3 && (opposing || (x > 0 && x < columns - 1 && y > 0 && y < rows - 1
        && envelope[i - 1] && envelope[i + 1] && envelope[i - columns] && envelope[i + columns]))) {
        extended[i] = 1;
        supportedGap[i] = 2;
        continue;
      }
      if (!opposing && adjacent < 2) continue;
      if (opposing >= 2 || ((tonalMode || scores[i] >= weakThreshold) && eligibleTile[i] && resemblesRug(x, y, i))) {
        extended[i] = 1;
        supportedGap[i] = 1;
      }
    }
  }

  // Mark 8-adjacent fringe tiles outside extended for pixel-level edge snapping.
  const fringe = new Uint8Array(tileCount);
  for (let y = 0; y < rows; y++) {
    for (let x = 0; x < columns; x++) {
      const i = y * columns + x;
      if (extended[i]) continue;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(rows - 1, y + 1); yy++) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(columns - 1, x + 1); xx++) {
          if (extended[yy * columns + xx]) { fringe[i] = 1; break; }
        }
        if (fringe[i]) break;
      }
    }
  }

  // Cache local rug vs bare-floor color prototypes per border/fringe tile.
  const protoCache = new Map();
  function localPrototypes(tx, ty) {
    const key = ty * columns + tx;
    if (protoCache.has(key)) return protoCache.get(key);
    let rL = 0, rW = 0, rG = 0, rN = 0;
    let fL = 0, fW = 0, fG = 0, fN = 0;
    for (let yy = Math.max(0, ty - 4); yy <= Math.min(rows - 1, ty + 4); yy++) {
      for (let xx = Math.max(0, tx - 4); xx <= Math.min(columns - 1, tx + 4); xx++) {
        const ni = yy * columns + xx;
        if (!eligibleTile[ni]) continue;
        if (extended[ni]) {
          rL += brightness[ni]; rW += warmth[ni]; rG += redGreen[ni]; rN++;
        } else {
          fL += brightness[ni]; fW += warmth[ni]; fG += redGreen[ni]; fN++;
        }
      }
    }
    const val = (rN && fN) ? {
      rug: [rL / rN, 1.5 * (rW / rN), 1.2 * (rG / rN)],
      floor: [fL / fN, 1.5 * (fW / fN), 1.2 * (fG / fN)]
    } : null;
    if (val) {
      val.sep = Math.hypot(val.rug[0] - val.floor[0], val.rug[1] - val.floor[1], val.rug[2] - val.floor[2]);
    }
    protoCache.set(key, val);
    return val;
  }

  const candidateCarpets = new Uint8ClampedArray(mask.length);
  const borderRadius = Math.max(3, Math.round(tile * 0.40));
  const localThreshold = Math.max(5.5, threshold - 1.45);
  let recoveredCount = 0;
  for (let y = 0; y < height; y++) {
    const ty = Math.min(rows - 1, Math.floor(y / tile));
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (!mask[i] || windows[i] || objects[i]) continue;
      const tx = Math.min(columns - 1, Math.floor(x / tile));
      const cell = ty * columns + tx;
      if (!extended[cell] && !fringe[cell]) continue;
      const interior = extended[cell] && tx > 0 && tx < columns - 1 && ty > 0 && ty < rows - 1
        && selected[cell - 1] && selected[cell + 1] && selected[cell - columns] && selected[cell + columns];
      if (interior) {
        candidateCarpets[i] = 255;
        recoveredCount++;
        continue;
      }
      const proto = localPrototypes(tx, ty);
      const p4 = i * 4;
      const pL = luminance[i];
      const pW = 1.5 * (pixels[p4] - pixels[p4 + 2]);
      const pG = 1.2 * (pixels[p4] - pixels[p4 + 1]);
      const closerToRug = proto
        ? ((pL - proto.rug[0]) ** 2 + (pW - proto.rug[1]) ** 2 + (pG - proto.rug[2]) ** 2)
          < ((pL - proto.floor[0]) ** 2 + (pW - proto.floor[1]) ** 2 + (pG - proto.floor[2]) ** 2)
        : false;
      if (tonalMode) {
        if (proto ? closerToRug : extended[cell]) {
          candidateCarpets[i] = 255;
          recoveredCount++;
        }
        continue;
      }
      const bounds = [Math.max(0, x - borderRadius), Math.max(0, y - borderRadius),
        Math.min(width, x + borderRadius + 1), Math.min(height, y + borderRadius + 1)];
      const samples = total(count, ...bounds);
      if (fringe[cell]) {
        if (samples >= borderRadius * borderRadius * 0.55 && total(energy, ...bounds) >= localThreshold * samples
          && (!proto || proto.sep < 45 || closerToRug)) {
          candidateCarpets[i] = 255;
          recoveredCount++;
        }
      } else {
        const minimum = supportedGap[cell] === 2 ? 1.5
          : supportedGap[cell] ? Math.max(3.6, background * 0.92) : localThreshold;
        if (samples >= borderRadius * borderRadius * 0.35 && total(energy, ...bounds) >= minimum * samples) {
          candidateCarpets[i] = 255;
          recoveredCount++;
        }
      }
    }
  }

  if (recoveredCount < Math.max(250, floorCount * 0.025) && existingCarpetCount > 0) return result;
  if (existingCarpetCount > 0 && existingCarpetCount < floorCount * 0.005) {
    carpets.set(candidateCarpets);
  } else {
    for (let i = 0; i < carpets.length; i++) {
      if (candidateCarpets[i]) carpets[i] = 255;
    }
  }

  // A smooth patch enclosed by the same rug is still carpet. Leave gaps that
  // lead to ordinary floor or a structural boundary open.
  const gaps = Uint8Array.from(mask, (value, i) => Number(Boolean(value && !carpets[i] && !objects[i] && !windows[i])));
  for (const group of components(gaps, width, height)) {
    if (group.length > tile * tile * 20) continue;
    let rugEdges = 0;
    let otherEdges = 0;
    let open = false;
    for (const i of group) {
      const x = i % width;
      if (x === 0 || x === width - 1 || i < width || i >= width * (height - 1)) {
        open = true;
        break;
      }
      for (const j of [i - 1, i + 1, i - width, i + width]) {
        if (gaps[j]) continue;
        if (carpets[j]) rugEdges++;
        else if (objects[j] && !windows[j]) otherEdges++;
        else open = true;
      }
      if (open) break;
    }
    if (!open && rugEdges >= otherEdges * 2) {
      for (const i of group) carpets[i] = 255;
    }
  }
  return result;
}
