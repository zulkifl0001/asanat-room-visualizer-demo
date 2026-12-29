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
const wallLabels = new Set(['wall']);
const ceilingLabels = new Set(['ceiling']);
const doorLabels = new Set(['door']);
const tableLabels = new Set(['table', 'coffee table', 'desk', 'dining table', 'side table']);
const structureLabels = new Set(['wall', 'ceiling', 'building', 'house']);
const protectedGroundLabels = new Set(['road', 'sidewalk', 'earth', 'land', 'path', 'step', 'stairs']);

export function labelsFromResult(result, width, height) {
  const size = width * height;
  const floor = new Uint8Array(size);
  const carpets = new Uint8Array(size);
  const windows = new Uint8Array(size);
  const walls = new Uint8Array(size);
  const ceiling = new Uint8Array(size);
  const doors = new Uint8Array(size);
  const objects = new Uint8Array(size);
  const tables = new Uint8Array(size);
  const ground = new Uint8Array(size);
  const observed = new Uint8Array(size);
  for (const {label, mask} of result) {
    const name = label.trim().toLowerCase();
    const carpet = carpetLabels.has(name);
    const isWall = wallLabels.has(name);
    const isCeiling = ceilingLabels.has(name);
    const isDoor = doorLabels.has(name);
    const isTable = tableLabels.has(name);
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
        if (isWall) walls[index] = 1;
        if (isCeiling) ceiling[index] = 1;
        if (isDoor) doors[index] = 1;
        if (isTable) tables[index] = 1;
      }
    }
  }
  return {floor, carpets, windows, walls, ceiling, doors, objects, tables, ground, observed};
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

export function furnitureContactCrop(base, width, height) {
  if (Math.max(width, height) < 640) return null;
  const startY = Math.floor(height * 0.45);
  let minX = width, maxX = -1, minY = height, maxY = -1;
  for (let y = startY; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      const i = row + x;
      if (!base.objects[i] || base.windows?.[i]) continue;
      const touchesFloor = (x > 0 && base.floor[i - 1] && !base.objects[i - 1]) ||
        (x + 1 < width && base.floor[i + 1] && !base.objects[i + 1]) ||
        (y > 0 && base.floor[i - width] && !base.objects[i - width]) ||
        (y + 1 < height && base.floor[i + width] && !base.objects[i + width]);
      if (!touchesFloor) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
  }
  if (maxX < minX || maxY < minY) return null;
  const padX = Math.max(24, Math.round((maxX - minX + 1) * 0.12));
  const padY = Math.max(24, Math.round((maxY - minY + 1) * 0.12));
  const x = Math.max(0, minX - padX);
  const y = Math.max(0, minY - padY);
  const w = Math.min(width, maxX + padX + 1) - x;
  const h = Math.min(height, maxY + padY + 1) - y;
  if (w > width * 0.65 || w < 180 || h < 120) return null;
  return {x, y, w, h};
}

export function mergeDetailMasks(base, views, width, height) {
  const size = width * height;
  const floorScore = new Float32Array(size);
  const objectScore = new Float32Array(size);
  const carpetScore = new Float32Array(size);
  const tableScore = new Float32Array(size);
  const detailObjCoverage = new Float32Array(size);
  for (let i = 0; i < size; i++) {
    if (base.observed && !base.observed[i]) continue;
    floorScore[i] = base.floor[i] ? 1 : -1;
    objectScore[i] = base.objects[i] || base.windows[i] ? 1 : -1;
    carpetScore[i] = base.carpets?.[i] ? 1 : -1;
    if (base.tables) tableScore[i] = base.tables[i] ? 1 : -1;
  }
  for (const view of views) {
    const {crop, labels} = view;
    const baseWeight = view.weightMul ?? 2.5;
    const hasViewObjects = Boolean(labels.objects?.some(Boolean));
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
        const weight = baseWeight * feather;
        const index = (y + crop.y) * width + x + crop.x;
        floorScore[index] += weight * (labels.floor[local] ? 1 : -1);
        objectScore[index] += weight * (labels.objects[local] || labels.windows?.[local] ? 1 : -1);
        if (hasViewObjects) detailObjCoverage[index] += feather;
        if (labels.carpets?.[local]) carpetScore[index] += weight;
        if (labels.tables) tableScore[index] += weight * (labels.tables[local] ? 1 : -1);
      }
    }
  }

  let nearDetailObj = null;
  if (views.length > 0 && Math.max(width, height) >= 640) {
    const detailHits = Uint8Array.from(objectScore, s => Number(s > 0));
    const scratch = new Uint8Array(size);
    nearDetailObj = new Uint8Array(size);
    boxPass(detailHits, scratch, height, width, width, 1, 14, 1);
    boxPass(scratch, nearDetailObj, width, height, 1, width, 14, 1);
  }

  const floor = new Uint8Array(size);
  const protectedPixels = new Uint8Array(size);
  const objects = new Uint8Array(size);
  const tables = new Uint8Array(size);
  const windows = windowProtection(base.windows, width, height);
  for (let i = 0; i < size; i++) {
    let keepBaseObj = Boolean(base.objects[i]);
    if (keepBaseObj && nearDetailObj && detailObjCoverage[i] >= 0.7 && objectScore[i] <= 0 && nearDetailObj[i]) {
      // Only preserve base.objects inside a high-feather detail crop if no crop object exists within 14px.
      const x = i % width;
      const y = (i / width) | 0;
      const y0 = Math.max(0, y - 14);
      const y1 = Math.min(height - 1, y + 14);
      const x0 = Math.max(0, x - 14);
      const x1 = Math.min(width - 1, x + 14);
      let foundNearby = false;
      for (let ny = y0; ny <= y1 && !foundNearby; ny++) {
        const dy = ny - y;
        const maxDx = Math.floor(Math.sqrt(196 - dy * dy));
        const rowStart = ny * width + Math.max(x0, x - maxDx);
        const rowEnd = ny * width + Math.min(x1, x + maxDx);
        for (let n = rowStart; n <= rowEnd; n++) {
          if (objectScore[n] > 0) { foundNearby = true; break; }
        }
      }
      if (foundNearby) keepBaseObj = false;
    }
    objects[i] = Number(Boolean(keepBaseObj || windows[i] || objectScore[i] > 0));
    tables[i] = Number(Boolean(objects[i] && !windows[i] && (base.tables?.[i] || tableScore[i] > 0)));
    protectedPixels[i] = Number(Boolean(objects[i] || base.ground?.[i]));
    floor[i] = Number(floorScore[i] > 0 || carpetScore[i] > 0);
  }
  const {mask, blocked} = refineFloor(floor, protectedPixels, base.windows, width, height);
  const carpets = new Uint8ClampedArray(size);
  for (let i = 0; i < size; i++) {
    if (mask[i] && carpetScore[i] > 0) carpets[i] = 255;
  }
  const minCarpetSpeck = Math.min(150, Math.floor(size * 0.0005));
  if (minCarpetSpeck > 0 && carpets.some(Boolean)) {
    for (const group of components(carpets, width, height)) {
      if (group.length < minCarpetSpeck) {
        for (const idx of group) carpets[idx] = 0;
      }
    }
  }
  const walls = base.walls ? alphaMask(base.walls) : new Uint8ClampedArray(size);
  const ceiling = base.ceiling ? alphaMask(base.ceiling) : new Uint8ClampedArray(size);
  const doors = base.doors ? alphaMask(base.doors) : new Uint8ClampedArray(size);
  return {mask, blocked, objects: alphaMask(objects), windows: alphaMask(windows), carpets, walls, ceiling, doors, tables: alphaMask(tables)};
}

function componentMetrics(group, binary, width, height, pixels, isSurroundingMatch, rejectImageBorder, isDenominator = null, objects = null, windows = null) {
  let perimTotal = 0;
  let perimDenom = 0;
  let perimMatch = 0;
  let perimObj = 0;
  let sumLuma = 0;
  let sumChroma = 0;
  let sumSurroundLuma = 0;
  let sumSurroundChroma = 0;
  const lumas = new Float32Array(group.length);
  for (let i = 0; i < group.length; i++) {
    const idx = group[i];
    const x = idx % width;
    const y = (idx / width) | 0;
    const onBorder = x === 0 || x === width - 1 || y === 0 || y === height - 1;
    if (rejectImageBorder && onBorder) return null;
    const p = idx * 4;
    const r = pixels[p];
    const g = pixels[p + 1];
    const b = pixels[p + 2];
    const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    lumas[i] = luma;
    sumLuma += luma;
    sumChroma += Math.max(r, g, b) - Math.min(r, g, b);
    const neighbors = [
      x > 0 ? idx - 1 : -1,
      x + 1 < width ? idx + 1 : -1,
      y > 0 ? idx - width : -1,
      y + 1 < height ? idx + width : -1,
    ];
    for (const n of neighbors) {
      if (n < 0) {
        perimTotal++;
      } else if (!binary[n]) {
        perimTotal++;
        if (isDenominator && isDenominator(n)) perimDenom++;
        if (objects?.[n] && !windows?.[n]) perimObj++;
        if (isSurroundingMatch(n)) {
          perimMatch++;
          const np = n * 4;
          const nr = pixels[np];
          const ng = pixels[np + 1];
          const nb = pixels[np + 2];
          sumSurroundLuma += 0.2126 * nr + 0.7152 * ng + 0.0722 * nb;
          sumSurroundChroma += Math.max(nr, ng, nb) - Math.min(nr, ng, nb);
        }
      }
    }
  }
  if (perimTotal === 0) return null;
  lumas.sort();
  return {
    matchRatio: perimMatch / perimTotal,
    floorMatchRatio: perimDenom ? perimMatch / perimDenom : 0,
    objPerimRatio: perimObj / perimTotal,
    meanLuma: sumLuma / group.length,
    p80Luma: lumas[Math.min(lumas.length - 1, Math.floor(lumas.length * 0.80))],
    meanChroma: sumChroma / group.length,
    surroundLuma: perimMatch ? sumSurroundLuma / perimMatch : 0,
    surroundChroma: perimMatch ? sumSurroundChroma / perimMatch : 255,
  };
}

function rgbLuma(r, g, b) {
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function localGrad(pixels, width, height, idx) {
  const x = idx % width;
  const y = (idx / width) | 0;
  if (x === 0 || x === width - 1 || y === 0 || y === height - 1) return 0;
  const l = (i) => {
    const p = i * 4;
    return rgbLuma(pixels[p], pixels[p + 1], pixels[p + 2]);
  };
  const c = l(idx);
  return (Math.abs(c - l(idx - 1)) + Math.abs(c - l(idx + 1)) +
    Math.abs(c - l(idx - width)) + Math.abs(c - l(idx + width))) * 0.25;
}

function medianLocalGrad(indices, pixels, width, height, maxSamples = 200) {
  if (!indices.length) return 0;
  const grads = [];
  const step = Math.max(1, Math.floor(indices.length / maxSamples));
  for (let i = 0; i < indices.length; i += step) {
    grads.push(localGrad(pixels, width, height, indices[i]));
  }
  grads.sort((a, b) => a - b);
  return grads[grads.length >> 1];
}

export function filterSunlitFloorGlare(result, pixels, width, height) {
  const {mask, objects, windows, carpets, blocked} = result;
  if (!mask?.some(Boolean)) return result;

  if (objects?.some(Boolean)) {
    const maxObjArea = width * height * 0.035;
    const interiorObj = new Uint8Array(objects.length);
    for (let i = 0; i < objects.length; i++) {
      if (objects[i] && !windows?.[i]) interiorObj[i] = 1;
    }
    for (const group of components(interiorObj, width, height)) {
      if (group.length < 12 || group.length >= maxObjArea) continue;
      const stats = componentMetrics(group, interiorObj, width, height, pixels, n => mask[n] >= 128, true);
      if (!stats || stats.matchRatio < 0.80 || stats.meanChroma > 45) continue;
      const isMullionGlare = stats.p80Luma >= 175 && stats.meanLuma >= 135 && stats.surroundChroma <= 45;
      if (stats.meanLuma >= 180 || isMullionGlare) {
        for (const idx of group) {
          objects[idx] = 0;
          mask[idx] = 255;
          if (blocked) blocked[idx] = 0;
        }
      }
    }
  }

  // Heal small interior non-window holes in floor mask (even in blocked or unlabeled pixels).
  const maxHoleArea = width * height * 0.025;
  const maxTinySpeckArea = Math.min(900, width * height * 0.002);
  const holes = new Uint8Array(mask.length);
  for (let i = 0; i < mask.length; i++) {
    if (mask[i] < 128 && !windows?.[i]) holes[i] = 1;
  }
  for (const group of components(holes, width, height)) {
    if (group.length < 4 || group.length >= maxHoleArea) continue;
    const stats = componentMetrics(group, holes, width, height, pixels, n => mask[n] >= 128, true);
    if (!stats || stats.matchRatio < 0.80 || stats.meanChroma > 45) continue;
    let hasObjects = false;
    let hMinX = width, hMaxX = -1, hMinY = height, hMaxY = -1;
    for (const idx of group) {
      if (objects?.[idx]) hasObjects = true;
      const x = idx % width;
      const y = (idx / width) | 0;
      if (x < hMinX) hMinX = x;
      if (x > hMaxX) hMaxX = x;
      if (y < hMinY) hMinY = y;
      if (y > hMaxY) hMaxY = y;
    }
    const isTinyConcreteSpeck = group.length < maxTinySpeckArea &&
      hMaxX - hMinX + 1 <= 36 && hMaxY - hMinY + 1 <= 36 &&
      stats.matchRatio >= 0.85 && stats.meanChroma <= 35 &&
      stats.meanLuma >= Math.max(95, stats.surroundLuma - 28);
    const isMullionGlare = stats.p80Luma >= 175 && stats.meanLuma >= 135 && stats.surroundChroma <= 45;
    const heal = isTinyConcreteSpeck || (hasObjects
      ? (stats.meanLuma >= 180 || isMullionGlare ||
          (stats.meanLuma >= 155 && Math.abs(stats.meanLuma - stats.surroundLuma) <= 35 && stats.surroundChroma <= 45))
      : (stats.meanLuma >= 155 || isMullionGlare));
    if (heal) {
      for (const idx of group) {
        mask[idx] = 255;
        if (objects) objects[idx] = 0;
        if (blocked) blocked[idx] = 0;
      }
    }
  }

  // Strip sunlit concrete / bare-floor false positives from carpets.
  if (carpets?.some(Boolean)) {
    let floorArea = 0;
    const bareIndices = [];
    for (let i = 0; i < mask.length; i++) {
      if (mask[i] < 128) continue;
      floorArea++;
      if (!carpets[i] && !objects?.[i] && !windows?.[i]) bareIndices.push(i);
    }

    let bareMedian = null;
    let bareLuma = 0;
    let bareChroma = 255;
    if (bareIndices.length >= 64) {
      const bareSamples = {r: [], g: [], b: []};
      const step = Math.max(1, Math.floor(bareIndices.length / 400));
      for (let i = 0; i < bareIndices.length; i += step) {
        pushSample(bareSamples, pixels, bareIndices[i]);
      }
      bareMedian = medianRgb(bareSamples);
      bareLuma = rgbLuma(bareMedian[0], bareMedian[1], bareMedian[2]);
      bareChroma = Math.max(...bareMedian) - Math.min(...bareMedian);
    }
    const bareTex = bareIndices.length >= 64 ? medianLocalGrad(bareIndices, pixels, width, height, 400) : 0;
    const smoothThresh = Math.max(3.5, Math.min(6.5, bareTex * 1.45 + 1.8));
    const peelGradThresh = bareTex * 1.8 + 4;
    const isBareFloor = n => mask[n] >= 128 && !carpets[n] && !objects?.[n] && !windows?.[n];

    // 1. Peel sunlit concrete protrusions attached to a real rug (e.g. Room 05) while preserving woven fibers.
    if (bareMedian && bareChroma <= 40) {
      const carpetGrad = idx => {
        const x = idx % width;
        const y = (idx / width) | 0;
        const p = idx * 4;
        const c = rgbLuma(pixels[p], pixels[p + 1], pixels[p + 2]);
        let sum = 0;
        let cnt = 0;
        for (const n of [x > 0 ? idx - 1 : -1, x + 1 < width ? idx + 1 : -1, y > 0 ? idx - width : -1, y + 1 < height ? idx + width : -1]) {
          if (n >= 0 && carpets[n] >= 128) {
            const np = n * 4;
            sum += Math.abs(c - rgbLuma(pixels[np], pixels[np + 1], pixels[np + 2]));
            cnt++;
          }
        }
        return cnt ? sum / cnt : 0;
      };
      const isConcreteGlare = idx => {
        const p = idx * 4;
        const r = pixels[p];
        const g = pixels[p + 1];
        const b = pixels[p + 2];
        const luma = rgbLuma(r, g, b);
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        if (chroma > 22 || luma < Math.max(168, bareLuma + 10)) return false;
        if (Math.abs((r - b) - (bareMedian[0] - bareMedian[2])) > 24 ||
            Math.abs((r - g) - (bareMedian[0] - bareMedian[1])) > 18) return false;
        return carpetGrad(idx) <= peelGradThresh;
      };
      const seen = new Uint8Array(carpets.length);
      const queue = [];
      for (let i = 0; i < carpets.length; i++) {
        if (carpets[i] < 128 || !isConcreteGlare(i)) continue;
        const x = i % width;
        const y = (i / width) | 0;
        if ((x > 0 && isBareFloor(i - 1)) || (x + 1 < width && isBareFloor(i + 1)) ||
            (y > 0 && isBareFloor(i - width)) || (y + 1 < height && isBareFloor(i + width))) {
          seen[i] = 1;
          queue.push(i);
        }
      }
      for (let head = 0; head < queue.length; head++) {
        const idx = queue[head];
        const x = idx % width;
        const y = (idx / width) | 0;
        for (const n of [x > 0 ? idx - 1 : -1, x + 1 < width ? idx + 1 : -1, y > 0 ? idx - width : -1, y + 1 < height ? idx + width : -1]) {
          if (n >= 0 && !seen[n] && carpets[n] >= 128 && isConcreteGlare(n)) {
            seen[n] = 1;
            queue.push(n);
          }
        }
      }
      const maxPeelArea = Math.min(floorArea * 0.06, 15000);
      for (const peelGroup of components(seen, width, height)) {
        if (peelGroup.length < 16 || peelGroup.length >= maxPeelArea) continue;
        if (medianLocalGrad(peelGroup, pixels, width, height, 200) <= smoothThresh) {
          for (const idx of peelGroup) carpets[idx] = 0;
        }
      }

      // Trim residual narrow stalks/nicks (<= 14px) protruding into bare concrete without touching furniture-anchored rugs.
      const maxStalk = 14;
      const nearFurniture = idx => {
        if (!objects) return false;
        const x = idx % width;
        const y = (idx / width) | 0;
        for (let dy = -2; dy <= 2; dy++) {
          const ny = y + dy;
          if (ny < 0 || ny >= height) continue;
          for (let dx = -2; dx <= 2; dx++) {
            const nx = x + dx;
            if (nx >= 0 && nx < width && objects[ny * width + nx] && !windows?.[ny * width + nx]) return true;
          }
        }
        return false;
      };
      const isConcreteStalkPixel = idx => {
        if (nearFurniture(idx)) return false;
        const p = idx * 4;
        const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
        const luma = rgbLuma(r, g, b);
        const chroma = Math.max(r, g, b) - Math.min(r, g, b);
        return chroma <= 24 && luma >= 148 &&
          Math.abs((r - b) - (bareMedian[0] - bareMedian[2])) <= 24 &&
          Math.abs((r - g) - (bareMedian[0] - bareMedian[1])) <= 18;
      };
      for (let pass = 0; pass < 3; pass++) {
        const trim = [];
        for (let y = 1; y < height - 1; y++) {
          let x = 1;
          while (x < width - 1) {
            if (carpets[y * width + x] < 128) { x++; continue; }
            const start = x;
            while (x < width - 1 && carpets[y * width + x] >= 128) x++;
            const end = x - 1;
            if (end - start + 1 <= maxStalk && isBareFloor(y * width + start - 1) && isBareFloor(y * width + end + 1)) {
              for (let tx = start; tx <= end; tx++) {
                if (isConcreteStalkPixel(y * width + tx)) trim.push(y * width + tx);
              }
            }
          }
        }
        for (let x = 1; x < width - 1; x++) {
          let y = 1;
          while (y < height - 1) {
            if (carpets[y * width + x] < 128) { y++; continue; }
            const start = y;
            while (y < height - 1 && carpets[y * width + x] >= 128) y++;
            const end = y - 1;
            if (end - start + 1 <= maxStalk && isBareFloor((start - 1) * width + x) && isBareFloor((end + 1) * width + x)) {
              for (let ty = start; ty <= end; ty++) {
                if (isConcreteStalkPixel(ty * width + x)) trim.push(ty * width + x);
              }
            }
          }
        }
        if (!trim.length) break;
        for (const idx of trim) carpets[idx] = 0;
      }
    }

    // 2. Strip small detached sunlit patches, tiny smooth bare-floor carpet noise, and standalone bright neutral concrete false carpets.
    const maxSmallPatch = floorArea * 0.015;
    const maxBarePatch = floorArea * 0.12;
    const maxTinyImgCarpet = width * height * 0.0055;
    const isHiResFrame = Math.max(width, height) >= 640;
    const carpetBinary = Uint8Array.from(carpets, v => Number(v >= 128));
    const isFloorMask = n => mask[n] >= 128;
    const groupMeanRgb = (group) => {
      let sumR = 0, sumG = 0, sumB = 0;
      for (const idx of group) {
        const p = idx * 4;
        sumR += pixels[p];
        sumG += pixels[p + 1];
        sumB += pixels[p + 2];
      }
      return [sumR / group.length, sumG / group.length, sumB / group.length];
    };
    for (const group of components(carpetBinary, width, height)) {
      if (group.length < 4) continue;
      const stats = componentMetrics(group, carpetBinary, width, height, pixels, isBareFloor, false, isFloorMask, objects, windows);
      if (!stats) continue;
      const isMullionGlare = stats.p80Luma >= 175 && stats.meanLuma >= 135 && stats.surroundChroma <= 45;
      if (group.length < maxSmallPatch && stats.matchRatio >= 0.80 && stats.meanChroma <= 45 &&
          (stats.meanLuma >= 155 || isMullionGlare)) {
        for (const idx of group) carpets[idx] = 0;
        continue;
      }
      if (group.length >= floorArea * 0.025 && stats.objPerimRatio >= 0.12 && stats.meanLuma < 205) {
        continue;
      }
      if (isHiResFrame && group.length < maxTinyImgCarpet) {
        if (stats.objPerimRatio < 0.05 && stats.matchRatio >= 0.70) {
          for (const idx of group) carpets[idx] = 0;
          continue;
        }
        if (bareMedian && medianLocalGrad(group, pixels, width, height, 200) <= smoothThresh * 1.4) {
          const [mR, mG, mB] = groupMeanRgb(group);
          if (rgbDist(mR, mG, mB, bareMedian) <= 32) {
            for (const idx of group) carpets[idx] = 0;
            continue;
          }
        }
      }
      if (bareMedian && group.length < maxBarePatch &&
          medianLocalGrad(group, pixels, width, height, 200) <= smoothThresh) {
        const [mR, mG, mB] = groupMeanRgb(group);
        const isTinyBareNoise = group.length < maxSmallPatch && stats.objPerimRatio < 0.05 &&
          rgbDist(mR, mG, mB, bareMedian) <= 28;
        if (isTinyBareNoise) {
          for (const idx of group) carpets[idx] = 0;
          continue;
        }
        if (stats.matchRatio >= 0.45 || stats.floorMatchRatio >= 0.75) {
          const matchesNeutralConcrete = bareChroma <= 42 && stats.meanChroma <= 36 &&
            (stats.meanLuma >= 160 || isMullionGlare) &&
            Math.abs((mR - mB) - (bareMedian[0] - bareMedian[2])) <= 26 &&
            Math.abs((mR - mG) - (bareMedian[0] - bareMedian[1])) <= 20;
          const matchesAnySunlitGlare =
            (stats.meanLuma >= 190 && stats.meanChroma <= 22) ||
            (stats.meanLuma >= 158 && stats.meanChroma <= 26 &&
              (stats.floorMatchRatio >= 0.75 || Math.abs(stats.meanLuma - bareLuma) <= 45));
          if (matchesNeutralConcrete || matchesAnySunlitGlare) {
            for (const idx of group) carpets[idx] = 0;
          }
        }
      }
    }
  }
  return result;
}

function medianRgb(samples) {
  const rs = samples.r.slice().sort((a, b) => a - b);
  const gs = samples.g.slice().sort((a, b) => a - b);
  const bs = samples.b.slice().sort((a, b) => a - b);
  const mid = rs.length >> 1;
  return [rs[mid], gs[mid], bs[mid]];
}

function rgbDist(r, g, b, target) {
  return Math.hypot(r - target[0], g - target[1], b - target[2]);
}

function pushSample(samples, pixels, idx) {
  const p = idx * 4;
  samples.r.push(pixels[p]);
  samples.g.push(pixels[p + 1]);
  samples.b.push(pixels[p + 2]);
}

function buildFloorPalette(bareIndices, carpetIndices, pixels) {
  const baseEntries = [];
  const addFromPool = (indices, isCarpet, quota) => {
    if (!indices.length) return;
    const step = Math.max(1, Math.floor(indices.length / quota));
    for (let i = 0; i < indices.length; i += step) {
      const p = indices[i] * 4;
      const r = pixels[p];
      const g = pixels[p + 1];
      const b = pixels[p + 2];
      let dup = false;
      for (const e of baseEntries) {
        if (e.isCarpet === isCarpet && rgbDist(r, g, b, e.base) < 10) {
          dup = true;
          break;
        }
      }
      if (!dup) {
        const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        baseEntries.push({ base: [r, g, b], baseLuma: luma, isCarpet });
        if (baseEntries.length >= 32) break;
      }
    }
  };
  addFromPool(carpetIndices, true, 24);
  addFromPool(bareIndices, false, 16);
  if (!baseEntries.length) return [];

  const palette = [];
  for (const { base, baseLuma, isCarpet } of baseEntries) {
    for (const scale of [1.0, 0.85, 0.70, 0.55, 0.42, 0.30, 0.22, 0.15]) {
      palette.push({
        rgb: [Math.round(base[0] * scale), Math.round(base[1] * scale), Math.round(base[2] * scale)],
        baseLuma,
        isCarpet,
      });
    }
  }
  return palette;
}

/**
 * Reclaim hollow floor/carpet cavities beneath tables bounded on left and right by solid legs.
 */
export function carveHollowTableUnderside(result, pixels, width, height) {
  const {mask, objects, tables, carpets, windows, blocked} = result;
  if (!tables?.some(Boolean) || !objects?.some(Boolean) || !mask?.some(Boolean)) return result;

  const tableBinary = Uint8Array.from(tables, (v, i) => Number(Boolean(v && objects[i] && !windows?.[i])));
  const minTableArea = Math.max(40, Math.round(width * height * 0.0008));
  const band = Math.max(8, Math.round(Math.min(width, height) * 0.04));

  for (const group of components(tableBinary, width, height)) {
    if (group.length < minTableArea) continue;
    let minX = width, maxX = -1, minY = height, maxY = -1;
    for (const idx of group) {
      const x = idx % width;
      const y = (idx / width) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const boxW = maxX - minX + 1;
    const boxH = maxY - minY + 1;
    if (boxW < 10 || boxH < 10) continue;
    if (maxY < height * 0.5 || (minY + maxY) * 0.5 < height * 0.45) continue;

    const inGroup = new Uint8Array(boxW * boxH);
    const rowObjCount = new Int32Array(boxH);
    for (const idx of group) {
      const gx = idx % width;
      const gy = (idx / width) | 0;
      inGroup[(gy - minY) * boxW + (gx - minX)] = 1;
      rowObjCount[gy - minY]++;
    }

    // Detect apron underside row via object width drop OR pixel-luminance drop into dark under-table shadow.
    let cavityTopY = Math.max(minY + 2, Math.floor(maxY - boxH * 0.55));
    const upperCounts = [];
    let peakY = minY;
    let peakCount = 0;
    const scanStart = Math.floor(boxH * 0.15);
    const scanEnd = Math.floor(boxH * 0.55);
    for (let ry = scanStart; ry <= scanEnd; ry++) {
      upperCounts.push(rowObjCount[ry]);
      if (rowObjCount[ry] >= peakCount) {
        peakCount = rowObjCount[ry];
        peakY = minY + ry;
      }
    }
    if (upperCounts.length >= 4) {
      upperCounts.sort((a, b) => a - b);
      const upperMedianW = upperCounts[Math.floor(upperCounts.length * 0.75)];
      const dropThresh = upperMedianW * 0.68;
      for (let y = peakY + 1; y <= maxY - 3; y++) {
        if (rowObjCount[y - minY] < dropThresh && rowObjCount[y + 1 - minY] < dropThresh) {
          cavityTopY = Math.max(minY + Math.max(2, Math.floor(boxH * 0.25)), Math.min(cavityTopY, y));
          break;
        }
      }
    }

    // Pixel-luminance apron underside edge detection across middle 50% of [minX, maxX].
    const midX0 = Math.floor(minX + boxW * 0.25);
    const midX1 = Math.ceil(minX + boxW * 0.75);
    const rowMedLumas = [];
    for (let ry = scanStart; ry <= scanEnd; ry++) {
      const y = minY + ry;
      const rowL = [];
      for (let x = midX0; x <= midX1; x++) {
        if (inGroup[ry * boxW + (x - minX)]) {
          const p = (y * width + x) * 4;
          rowL.push(rgbLuma(pixels[p], pixels[p + 1], pixels[p + 2]));
        }
      }
      if (rowL.length >= 3) {
        rowL.sort((a, b) => a - b);
        rowMedLumas.push({ y, luma: rowL[rowL.length >> 1] });
      }
    }
    if (rowMedLumas.length >= 5) {
      const upperPortion = rowMedLumas
        .filter(r => r.y <= minY + Math.floor(boxH * 0.42))
        .map(r => r.luma)
        .sort((a, b) => a - b);
      const apronRefLuma = upperPortion.length
        ? upperPortion[Math.floor(upperPortion.length * 0.75)]
        : rowMedLumas[0].luma;
      const minApronY = minY + Math.floor(boxH * 0.26);
      for (let i = 0; i + 1 < rowMedLumas.length; i++) {
        if (rowMedLumas[i].y < minApronY) continue;
        if (rowMedLumas[i].luma <= apronRefLuma - 22 && rowMedLumas[i + 1].luma <= apronRefLuma - 20) {
          cavityTopY = Math.max(minY + Math.floor(boxH * 0.28), Math.min(cavityTopY, rowMedLumas[i].y + 2));
          break;
        }
      }
    }
    if (cavityTopY >= maxY - 2) continue;

    const bareIndices = [];
    const carpetIndices = [];
    const allFloorSamples = {r: [], g: [], b: []};
    const sampleFloor = idx => {
      if (mask[idx] < 128 || objects[idx] || windows?.[idx]) return;
      pushSample(allFloorSamples, pixels, idx);
      if (carpets?.[idx]) carpetIndices.push(idx);
      else bareIndices.push(idx);
    };

    const bx0 = Math.max(0, minX - band);
    const bx1 = Math.min(width - 1, maxX + band);
    for (let y = maxY + 1; y <= Math.min(height - 1, maxY + band); y++) {
      for (let x = bx0; x <= bx1; x++) sampleFloor(y * width + x);
    }
    for (let y = cavityTopY; y <= maxY; y++) {
      for (let x = bx0; x < minX; x++) sampleFloor(y * width + x);
      for (let x = maxX + 1; x <= bx1; x++) sampleFloor(y * width + x);
    }
    if (allFloorSamples.r.length < 8) continue;

    const adjMedian = medianRgb(allFloorSamples);
    const adjLuma = rgbLuma(adjMedian[0], adjMedian[1], adjMedian[2]);
    const palette = buildFloorPalette(bareIndices, carpetIndices, pixels);
    if (!palette.length) continue;

    const upperSamples = {r: [], g: [], b: []};
    const legSamples = {r: [], g: [], b: []};
    const legBand = Math.max(2, Math.min(6, Math.round(boxW * 0.04)));
    for (const idx of group) {
      if (((idx / width) | 0) < cavityTopY) pushSample(upperSamples, pixels, idx);
    }
    if (upperSamples.r.length < 8) continue;
    const upperMedian = medianRgb(upperSamples);
    const upperLuma = rgbLuma(upperMedian[0], upperMedian[1], upperMedian[2]);

    const rowBounds = new Array(maxY - cavityTopY + 1);
    for (let y = cavityTopY; y <= maxY; y++) {
      let left = -1;
      let right = -1;
      for (let x = minX; x <= maxX; x++) {
        if (objects[y * width + x]) {
          if (left < 0) left = x;
          right = x;
        }
      }
      rowBounds[y - cavityTopY] = [left, right];
      if (left >= 0 && right - left >= legBand * 2 + 2) {
        for (let x = left; x < left + legBand; x++) {
          if (inGroup[(y - minY) * boxW + (x - minX)]) pushSample(legSamples, pixels, y * width + x);
        }
        for (let x = right - legBand + 1; x <= right; x++) {
          if (inGroup[(y - minY) * boxW + (x - minX)]) pushSample(legSamples, pixels, y * width + x);
        }
      }
    }
    const legMedian = legSamples.r.length >= 6 ? medianRgb(legSamples) : null;
    const useLegMedian = legMedian &&
      rgbDist(legMedian[0], legMedian[1], legMedian[2], upperMedian) > 45 &&
      rgbDist(legMedian[0], legMedian[1], legMedian[2], adjMedian) > 35;

    const distToTable = (r, g, b) => {
      const dUpper = rgbDist(r, g, b, upperMedian);
      return useLegMedian ? Math.min(dUpper, rgbDist(r, g, b, legMedian)) : dUpper;
    };
    const nearestFloorMatch = (r, g, b) => {
      let bestDist = Infinity;
      let bestEntry = palette[0];
      for (const entry of palette) {
        const d = rgbDist(r, g, b, entry.rgb);
        if (d < bestDist) {
          bestDist = d;
          bestEntry = entry;
        }
      }
      return { dist: bestDist, isCarpet: bestEntry.isCarpet, rgb: bestEntry.rgb, baseLuma: bestEntry.baseLuma };
    };

    const margin = 18;
    const legGuard = 2;
    const candidates = new Uint8Array(mask.length);
    const rowMatch = new Uint8Array(boxW);

    for (let y = cavityTopY; y <= maxY; y++) {
      const [rowLeft, rowRight] = rowBounds[y - cavityTopY];
      if (rowLeft < 0 || rowRight - rowLeft < legGuard * 2 + 3) continue;
      rowMatch.fill(0);
      for (let x = rowLeft; x <= rowRight; x++) {
        if (!inGroup[(y - minY) * boxW + (x - minX)]) continue;
        const idx = y * width + x;
        const p = idx * 4;
        const r = pixels[p];
        const g = pixels[p + 1];
        const b = pixels[p + 2];
        const {dist: dFloor, rgb: floorRgb, baseLuma} = nearestFloorMatch(r, g, b);
        const dTable = distToTable(r, g, b);
        const pixLuma = rgbLuma(r, g, b);
        const isDeepShadowUnderApron = pixLuma <= upperLuma - 25;
        const maxFloorDist = isDeepShadowUnderApron ? 115 : 95;
        const closerToFloor = isDeepShadowUnderApron
          ? (dFloor + 8 < dTable && dFloor * 1.15 < dTable)
          : (dFloor + margin < dTable && dFloor * 1.35 < dTable);
        if (dFloor <= maxFloorDist &&
            pixLuma <= baseLuma + 35 &&
            Math.abs((r - b) - (floorRgb[0] - floorRgb[2])) <= 45 &&
            Math.abs((r - g) - (floorRgb[0] - floorRgb[1])) <= 35 &&
            closerToFloor) {
          rowMatch[x - minX] = 1;
        }
      }

      for (let x = rowLeft + legGuard; x <= rowRight - legGuard; x++) {
        if (!inGroup[(y - minY) * boxW + (x - minX)] || !rowMatch[x - minX]) continue;
        const idx = y * width + x;
        let leftSolid = 0;
        let rightSolid = 0;
        for (let lx = rowLeft; lx < x; lx++) {
          if (objects[y * width + lx] && !rowMatch[lx - minX] && ++leftSolid >= 2) break;
        }
        if (leftSolid < 2) continue;
        for (let rx = x + 1; rx <= rowRight; rx++) {
          if (objects[y * width + rx] && !rowMatch[rx - minX] && ++rightSolid >= 2) break;
        }
        if (rightSolid >= 2) candidates[idx] = 1;
      }
    }

    const minCavityArea = Math.max(12, Math.round(boxW * boxH * 0.012));
    for (const cavGroup of components(candidates, width, height)) {
      if (cavGroup.length < minCavityArea) continue;
      let cMinX = width, cMaxX = -1, cMinY = height, cMaxY = -1;
      for (const idx of cavGroup) {
        const x = idx % width;
        const y = (idx / width) | 0;
        if (x < cMinX) cMinX = x;
        if (x > cMaxX) cMaxX = x;
        if (y < cMinY) cMinY = y;
        if (y > cMaxY) cMaxY = y;
      }
      if (cMaxX - cMinX + 1 < 3 || cMaxY - cMinY + 1 < 3) continue;
      for (const idx of cavGroup) {
        mask[idx] = 255;
        objects[idx] = 0;
        if (blocked) blocked[idx] = 0;
        if (carpets) {
          const p = idx * 4;
          const {isCarpet} = nearestFloorMatch(pixels[p], pixels[p + 1], pixels[p + 2]);
          carpets[idx] = isCarpet ? 255 : 0;
        }
      }

      // Climb upward from cMinY - 1 up to apron underside while cavity stays in deep shadow.
      let innerL = width, innerR = -1;
      for (const idx of cavGroup) {
        if (((idx / width) | 0) <= cMinY + 2) {
          const x = idx % width;
          if (x < innerL) innerL = x;
          if (x > innerR) innerR = x;
        }
      }
      if (innerR - innerL >= 4) {
        const lumas = [];
        for (let x = innerL; x <= innerR; x++) {
          const p = (cMinY * width + x) * 4;
          lumas.push(rgbLuma(pixels[p], pixels[p + 1], pixels[p + 2]));
        }
        lumas.sort((a, b) => a - b);
        let prevMedLuma = lumas[lumas.length >> 1];
        const minClimbY = minY + Math.floor(boxH * 0.28);
        for (let y = cMinY - 1; y >= minClimbY; y--) {
          let rLeft = -1, rRight = -1;
          for (let x = minX; x <= maxX; x++) {
            if (objects[y * width + x]) {
              if (rLeft < 0) rLeft = x;
              rRight = x;
            }
          }
          if (rLeft < 0 || rRight - rLeft < legGuard * 2 + 4) break;
          const curL = Math.max(rLeft + legGuard, innerL);
          const curR = Math.min(rRight - legGuard, innerR);
          if (curR - curL < 3) break;

          let leftSolid = 0, rightSolid = 0;
          for (let lx = rLeft; lx < curL; lx++) {
            if (objects[y * width + lx] && ++leftSolid >= 2) break;
          }
          for (let rx = curR + 1; rx <= rRight; rx++) {
            if (objects[y * width + rx] && ++rightSolid >= 2) break;
          }
          if (leftSolid < 2 || rightSolid < 2) break;

          const rowL = [];
          const strip = [];
          for (let x = curL; x <= curR; x++) {
            if (inGroup[(y - minY) * boxW + (x - minX)] && objects[y * width + x]) {
              const idx = y * width + x;
              const p = idx * 4;
              const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
              if (useLegMedian && rgbDist(r, g, b, legMedian) <= 28) continue;
              rowL.push(rgbLuma(r, g, b));
              strip.push(idx);
            }
          }
          if (strip.length < (curR - curL + 1) * 0.5 || rowL.length < 3) break;
          rowL.sort((a, b) => a - b);
          const rowMedLuma = rowL[rowL.length >> 1];
          if (rowMedLuma > upperLuma - 18 || rowMedLuma - prevMedLuma >= 20) break;

          for (const idx of strip) {
            mask[idx] = 255;
            objects[idx] = 0;
            if (blocked) blocked[idx] = 0;
            if (carpets && carpetIndices.length >= 8) {
              const p = idx * 4;
              const {isCarpet} = nearestFloorMatch(pixels[p], pixels[p + 1], pixels[p + 2]);
              carpets[idx] = isCarpet ? 255 : 0;
            }
          }
          prevMedLuma = rowMedLuma;
        }
      }

      // Reclaim residual deep-shadow carpet blotches between confirmed distinct front legs below apronBottomY.
      if (cavGroup.length >= 60) {
        const legLeftEnds = [];
        const legRightStarts = [];
        for (let y = Math.max(cavityTopY, cMinY); y <= Math.min(maxY, cMaxY); y++) {
          let rL = -1, rR = -1;
          for (let x = minX; x <= maxX; x++) {
            if (objects[y * width + x]) {
              if (rL < 0) rL = x;
              rR = x;
            }
          }
          if (rL < 0) continue;
          let lx = rL;
          while (lx <= rR && objects[y * width + lx]) lx++;
          let rx = rR;
          while (rx >= rL && objects[y * width + rx]) rx--;
          const leftEnd = lx - 1;
          const rightStart = rx + 1;
          if (leftEnd >= rL + 1 && rightStart <= rR - 1 && rightStart - leftEnd >= boxW * 0.35) {
            legLeftEnds.push(leftEnd);
            legRightStarts.push(rightStart);
          }
        }
        if (legLeftEnds.length >= 3) {
          legLeftEnds.sort((a, b) => a - b);
          legRightStarts.sort((a, b) => a - b);
          const leftLegRightX = legLeftEnds[legLeftEnds.length >> 1];
          const rightLegLeftX = legRightStarts[legRightStarts.length >> 1];
          if (rightLegLeftX - leftLegRightX >= boxW * 0.35 && rightLegLeftX - leftLegRightX >= 6) {
            const x0 = leftLegRightX + 2;
            const x1 = rightLegLeftX - 2;
            const scanStartY = minY + Math.floor(boxH * 0.22);
            const statStartY = Math.max(minY, scanStartY - 3);
            const statEndY = Math.min(maxY, cMinY + 1);
            const rowLumas = new Float32Array(statEndY - statStartY + 1);
            const rowRBs = new Float32Array(statEndY - statStartY + 1);
            const rowValid = new Uint8Array(statEndY - statStartY + 1);
            for (let y = statStartY; y <= statEndY; y++) {
              const ls = [];
              const rbs = [];
              for (let x = x0; x <= x1; x++) {
                if (inGroup[(y - minY) * boxW + (x - minX)]) {
                  const p = (y * width + x) * 4;
                  ls.push(rgbLuma(pixels[p], pixels[p + 1], pixels[p + 2]));
                  rbs.push(pixels[p] - pixels[p + 2]);
                }
              }
              if (ls.length >= 3) {
                ls.sort((a, b) => a - b);
                rbs.sort((a, b) => a - b);
                rowLumas[y - statStartY] = ls[ls.length >> 1];
                rowRBs[y - statStartY] = rbs[rbs.length >> 1];
                rowValid[y - statStartY] = 1;
              }
            }

            let apronBottomY = -1;
            const upperRB = upperMedian[0] - upperMedian[2];
            for (let y = scanStartY; y <= cMinY; y++) {
              const yi = y - statStartY;
              if (!rowValid[yi]) continue;
              const rowLuma = rowLumas[yi];
              const rowRB = rowRBs[yi];
              let prevSum = 0, prevCnt = 0;
              for (let py = Math.max(statStartY, y - 3); py < y; py++) {
                if (rowValid[py - statStartY]) {
                  prevSum += rowLumas[py - statStartY];
                  prevCnt++;
                }
              }
              const prev3Luma = prevCnt ? prevSum / prevCnt : upperLuma;
              const staysDarkNext = y + 1 > statEndY || !rowValid[y + 1 - statStartY] ||
                (prev3Luma - rowLumas[y + 1 - statStartY] >= 14);
              const isDropTransition = prevCnt > 0 && (prev3Luma - rowLuma >= 18) && staysDarkNext;
              const isDarkNeutralShift = rowLuma <= upperLuma - 28 && rowRB <= upperRB - 14;
              if (isDropTransition || isDarkNeutralShift) {
                apronBottomY = y - 1;
                break;
              }
            }
            if (apronBottomY < 0) {
              apronBottomY = Math.max(minY + Math.floor(boxH * 0.20), Math.min(cMinY - 1, minY + Math.floor(boxH * 0.56)));
            }

            // Preserve thin contiguous vertical back-leg wood columns anchored to apronBottomY + 1.
            const refWood = useLegMedian ? legMedian : upperMedian;
            const edgeBand = Math.max(4, Math.round((x1 - x0) * 0.16));
            const minBackLegRows = Math.max(4, Math.round((maxY - apronBottomY) * 0.20));
            const backLegCols = new Int16Array(x1 - x0 + 1).fill(-1);
            const anchorY = apronBottomY + 1;
            if (anchorY < maxY) {
              for (let x = x0; x <= x1; x++) {
                if ((x - x0 >= edgeBand) && (x1 - x >= edgeBand)) continue;
                const aIdx = anchorY * width + x;
                const ap = aIdx * 4;
                if (!objects[aIdx] || rgbDist(pixels[ap], pixels[ap + 1], pixels[ap + 2], refWood) > 34) continue;
                let endY = anchorY;
                for (let y = apronBottomY + 2; y <= maxY; y++) {
                  const idx = y * width + x;
                  if (!objects[idx]) break;
                  const p = idx * 4;
                  if (rgbDist(pixels[p], pixels[p + 1], pixels[p + 2], refWood) > 34 ||
                      localGrad(pixels, width, height, idx) > 12) break;
                  endY = y;
                }
                if (endY - anchorY >= minBackLegRows) backLegCols[x - x0] = endY;
              }
            }
            // Keep 1px side wood edge adjacent to a verified interior back-leg column.
            const backLegEnd = new Int16Array(backLegCols);
            for (let i = 0; i < backLegCols.length; i++) {
              if (backLegCols[i] >= 0) continue;
              const adjEnd = Math.max(i > 0 ? backLegCols[i - 1] : -1, i + 1 < backLegCols.length ? backLegCols[i + 1] : -1);
              if (adjEnd < 0) continue;
              const x = x0 + i;
              let endY = anchorY;
              for (let y = apronBottomY + 2; y <= adjEnd; y++) {
                const idx = y * width + x;
                const p = idx * 4;
                if (!objects[idx] || rgbDist(pixels[p], pixels[p + 1], pixels[p + 2], refWood) > 34) break;
                endY = y;
              }
              if (endY - anchorY >= minBackLegRows) backLegEnd[i] = endY;
            }

            const preferCarpet = carpetIndices.length > bareIndices.length;
            for (let y = apronBottomY + 2; y <= maxY; y++) {
              for (let x = x0; x <= x1; x++) {
                if (y <= backLegEnd[x - x0]) continue;
                if (!inGroup[(y - minY) * boxW + (x - minX)]) continue;
                const idx = y * width + x;
                if (!objects[idx]) continue;
                const p = idx * 4;
                const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
                const pixLuma = rgbLuma(r, g, b);
                const chroma = Math.max(r, g, b) - Math.min(r, g, b);
                const {dist: dFloor, isCarpet} = nearestFloorMatch(r, g, b);
                // Keep bright/highly saturated tucked non-floor objects (baskets, boxes) untouched.
                if (pixLuma > Math.max(upperLuma, adjLuma) + 45 || (dFloor > 135 && chroma > 95)) continue;
                mask[idx] = 255;
                objects[idx] = 0;
                if (blocked) blocked[idx] = 0;
                if (carpets && carpetIndices.length >= 8) {
                  carpets[idx] = (isCarpet || preferCarpet) ? 255 : 0;
                }
              }
            }
          }
        }
      }
    }

    // Interior cavity hole-fill between inner left and right solid oak leg columns for small dark speckles.
    const holeFills = [];
    for (let y = cavityTopY; y <= maxY; y++) {
      const [rowLeft, rowRight] = rowBounds[y - cavityTopY];
      if (rowLeft < 0 || rowRight - rowLeft < legGuard * 2 + 4) continue;
      const rowSpan = rowRight - rowLeft + 1;
      const maxSpeckleW = Math.max(4, Math.floor(rowSpan * 0.25));
      let x = rowLeft + legGuard;
      while (x <= rowRight - legGuard) {
        const idx = y * width + x;
        if (!inGroup[(y - minY) * boxW + (x - minX)] || !objects[idx]) { x++; continue; }
        const start = x;
        while (x <= rowRight - legGuard && inGroup[(y - minY) * boxW + (x - minX)] && objects[y * width + x]) x++;
        const end = x - 1;
        if (end - start + 1 > maxSpeckleW) continue;
        // Must be strictly interior (bounded by carved/visible floor on both left and right).
        const openLeft = mask[y * width + start - 1] >= 128 && !objects[y * width + start - 1];
        const openRight = mask[y * width + end + 1] >= 128 && !objects[y * width + end + 1];
        if (!openLeft || !openRight) continue;
        let allDarkShadow = true;
        for (let sx = start; sx <= end; sx++) {
          const sIdx = y * width + sx;
          const sp = sIdx * 4;
          const sr = pixels[sp], sg = pixels[sp + 1], sb = pixels[sp + 2];
          if (rgbLuma(sr, sg, sb) > upperLuma - 12 ||
              (useLegMedian && rgbDist(sr, sg, sb, legMedian) <= 28)) {
            allDarkShadow = false;
            break;
          }
        }
        if (allDarkShadow) {
          for (let sx = start; sx <= end; sx++) holeFills.push(y * width + sx);
        }
      }
    }
    for (const idx of holeFills) {
      mask[idx] = 255;
      objects[idx] = 0;
      if (blocked) blocked[idx] = 0;
      if (carpets && carpetIndices.length >= 8) {
        const p = idx * 4;
        const {isCarpet} = nearestFloorMatch(pixels[p], pixels[p + 1], pixels[p + 2]);
        carpets[idx] = isCarpet ? 255 : 0;
      }
    }
  }
  return result;
}

export function snapObjectBoundaries(result, pixels, width, height) {
  if (Math.max(width, height) < 640) return result;
  const {mask, objects, windows, carpets} = result;
  if (!objects?.some(Boolean) || !mask?.some(Boolean)) return result;

  const isBoundary = new Uint8Array(mask.length);
  for (let y = 2; y < height - 2; y++) {
    const row = y * width;
    for (let x = 2; x < width - 2; x++) {
      const i = row + x;
      if (!objects[i] || windows?.[i]) continue;
      if ((mask[i - 1] >= 128 && !objects[i - 1]) || (mask[i + 1] >= 128 && !objects[i + 1]) ||
          (mask[i - width] >= 128 && !objects[i - width]) || (mask[i + width] >= 128 && !objects[i + width])) {
        isBoundary[i] = 1;
      }
    }
  }

  const band = new Uint8Array(mask.length);
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      if (!isBoundary[y * width + x]) continue;
      for (let dy = -2; dy <= 2; dy++) {
        const ny = y + dy;
        if (ny < 2 || ny >= height - 2) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const nx = x + dx;
          if (nx >= 2 && nx < width - 2) band[ny * width + nx] = 1;
        }
      }
    }
  }

  const toFloor = [];
  const toObj = [];
  const objSamples = {r: [], g: [], b: []};
  const floorSamples = {r: [], g: [], b: []};
  for (let y = 2; y < height - 2; y++) {
    for (let x = 2; x < width - 2; x++) {
      const i = y * width + x;
      if (!band[i] || windows?.[i] || (!objects[i] && mask[i] < 128)) continue;
      objSamples.r.length = objSamples.g.length = objSamples.b.length = 0;
      floorSamples.r.length = floorSamples.g.length = floorSamples.b.length = 0;
      const y0 = Math.max(0, y - 5), y1 = Math.min(height - 1, y + 5);
      const x0 = Math.max(0, x - 5), x1 = Math.min(width - 1, x + 5);
      for (let sy = y0; sy <= y1; sy++) {
        for (let sx = x0; sx <= x1; sx++) {
          const ni = sy * width + sx;
          if (windows?.[ni]) continue;
          if (objects[ni]) pushSample(objSamples, pixels, ni);
          else if (mask[ni] >= 128) pushSample(floorSamples, pixels, ni);
        }
      }
      if (objSamples.r.length < 6 || floorSamples.r.length < 6) continue;
      const objMed = medianRgb(objSamples);
      const floorMed = medianRgb(floorSamples);
      if (rgbDist(objMed[0], objMed[1], objMed[2], floorMed) < 24) continue;
      const p = i * 4;
      const r = pixels[p], g = pixels[p + 1], b = pixels[p + 2];
      const dObj = rgbDist(r, g, b, objMed);
      const dFloor = rgbDist(r, g, b, floorMed);
      if (objects[i] && dFloor + 4 < dObj) toFloor.push(i);
      else if (!objects[i] && mask[i] >= 128 && dObj + 4 < dFloor) toObj.push(i);
    }
  }
  for (const i of toFloor) {
    objects[i] = 0;
    mask[i] = 255;
  }
  for (const i of toObj) {
    objects[i] = 255;
    mask[i] = 0;
    if (carpets) carpets[i] = 0;
  }
  return result;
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
