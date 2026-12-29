// Recover only slender floor occluders that continue a visible, segmented furniture edge.
export function refineLegs(result, pixels, width, height) {
  const { mask, objects, carpets, windows } = result;
  if (!objects.some(Boolean)) return result;
  const span = Math.min(width, height);
  const probe = Math.max(2, Math.round(span / 170));
  const anchorRows = Math.max(5, Math.round(span * 0.014));
  const requiredAnchors = Math.ceil(anchorRows * 0.7);
  const minimumRun = Math.max(12, Math.round(span * 0.023));
  const maximumRun = Math.max(minimumRun, Math.round(span * 0.15));
  const maxGap = Math.max(2, Math.round(span / 145));
  const seedGap = Math.max(maxGap, Math.round(span * 0.013));
  const maxOccluder = Math.max(anchorRows, Math.round(span * 0.05));
  const slopes = [0, -0.035, 0.035, -0.07, 0.07, -0.11, 0.11, -0.16, 0.16, -0.22, 0.22, -0.29, 0.29];
  const luminance = new Uint8Array(mask.length);
  for (let i = 0; i < luminance.length; i++) {
    const p = i * 4;
    luminance[i] = Math.round(pixels[p] * 0.2126 + pixels[p + 1] * 0.7152 + pixels[p + 2] * 0.0722);
  }

  function edgeAt(index, normal = probe) {
    if (windows?.[index]) return 0;
    const left = luminance[index] - luminance[index - normal];
    const right = luminance[index] - luminance[index + normal];
    const balance = Math.min(Math.abs(left), Math.abs(right));
    if (left * right <= 0 || balance < 15 || Math.abs(left - right) > 2 * balance + 14) return 0;
    return left > 0 ? balance : -balance;
  }

  function repeatsOnCarpet(index, polarity) {
    const x = index % width;
    if (!carpets?.[index] || x < probe * 5 || x >= width - probe * 5) return false;
    let repeats = 0;
    for (const side of [-1, 1]) {
      let insideRidge = false;
      for (let distance = probe + 1; distance <= probe * 4; distance++) {
        const neighbor = index + side * distance;
        const similar = carpets[neighbor] && edgeAt(neighbor) * polarity >= 15 &&
          Math.abs(luminance[neighbor] - luminance[index]) <= 26;
        if (similar && !insideRidge && ++repeats >= 2) return true;
        insideRidge = similar;
      }
    }
    return false;
  }

  function trace(x, y, slope, polarity, seed) {
    let anchored = 0;
    let lastAnchor = 0;
    let openRows = 0;
    // Search past a short segmented crossbar, but never bridge an unsupported stretch of floor.
    for (let dy = -1; dy >= -anchorRows - maxOccluder && y + dy >= 0; dy--) {
      const index = (y + dy) * width + x + Math.round(slope * dy);
      if (windows?.[index]) break;
      if (!objects[index]) {
        if (++openRows > seedGap) break;
        continue;
      }
      openRows = 0;
      if (anchored && lastAnchor - dy >= anchorRows) break;
      if (edgeAt(index) * polarity > 0 && Math.abs(luminance[index] - seed) < 47) {
        if (!anchored) lastAnchor = dy;
        if (++anchored >= requiredAnchors) break;
      }
    }
    if (anchored < requiredAnchors) return null;

    const rows = [];
    let strength = 0;
    let hits = 0;
    let gap = 0;
    let last = 0;
    let repeated = 0;
    let color = seed;
    for (let dy = 0; dy < maximumRun && y + dy < height; dy++) {
      const column = x + Math.round(slope * dy);
      if (column < probe + 1 || column >= width - probe - 1) break;
      const nominal = (y + dy) * width + column;
      if (windows?.[nominal] || (!mask[nominal] && !objects[nominal])) break;
      let index = nominal;
      let edge = edgeAt(index) * polarity;
      for (const neighbor of [nominal - 1, nominal + 1]) {
        if (!mask[neighbor] && !objects[neighbor]) continue;
        const score = edgeAt(neighbor) * polarity;
        if (score >= edge + 12 && Math.abs(luminance[neighbor] - color) <= 31 &&
            Math.abs(luminance[neighbor] - seed) <= 52) {
          index = neighbor;
          edge = score;
        }
      }
      rows.push(index);
      if (edge < 15 || Math.abs(luminance[index] - color) > 31 || Math.abs(luminance[index] - seed) > 52) {
        if (++gap > maxGap) break;
        continue;
      }
      color = color * 0.87 + luminance[index] * 0.13;
      strength += Math.min(48, edge);
      hits++;
      if (repeatsOnCarpet(index, polarity)) repeated++;
      gap = 0;
      last = rows.length;
    }
    if (last < minimumRun || hits < last * 0.75 || repeated > hits * 0.30) return null;
    return { rows: rows.slice(0, last), strength: strength / last * Math.sqrt(hits), polarity, seed };
  }

  function bridgeFrames(claims) {
    const maxBridge = Math.max(5, Math.round(span * 0.035));
    const directions = [[1, 0], [1, .25], [1, -.25], [1, .5], [1, -.5], [1, .75], [1, -.75],
      [1, 1], [1, -1], [.5, 1], [-.5, 1], [.25, 1], [-.25, 1], [0, 1]];
    // Require matching image edges on each side of a short hole as well as inside it.
    const lines = directions.map(([dx, dy]) => ({
      normal: Math.round(-dy * probe) + Math.round(dx * probe) * width,
      offsets: Array.from({length: maxBridge + 7}, (_, i) => Math.round((i - 3) * dx) + Math.round((i - 3) * dy) * width)
    }));
    const margin = maxBridge + probe + 3;
    for (let y = margin; y < height - margin; y++) {
      for (let x = margin; x < width - margin; x++) {
        const index = y * width + x;
        if (!mask[index] || claims[index] || windows?.[index] ||
            !(objects[index - 1] || objects[index + 1] || objects[index - width] || objects[index + width] ||
              objects[index - width - 1] || objects[index - width + 1] || objects[index + width - 1] || objects[index + width + 1])) continue;
        for (const {normal, offsets} of lines) {
          const polarity = Math.sign(edgeAt(index, normal));
          if (!polarity || !objects[index + offsets[2]]) continue;
          const supportsLine = point => edgeAt(point, normal) * polarity >= 15 && Math.abs(luminance[point] - luminance[index]) <= 34;
          if (![0, 1, 2].every(step => objects[index + offsets[step]] && supportsLine(index + offsets[step]))) continue;
          let step = 3;
          for (; step < maxBridge + 3; step++) {
            const point = index + offsets[step];
            if (!mask[point] || objects[point] || !supportsLine(point)) break;
          }
          if (![step, step + 1, step + 2].every(next => objects[index + offsets[next]] && supportsLine(index + offsets[next]))) continue;
          for (let next = 3; next < step; next++) claims[index + offsets[next]] = 1;
        }
      }
    }
  }

  const claims = new Uint8Array(mask.length);
  for (let y = anchorRows; y + minimumRun < height; y++) {
    for (let x = probe + 2; x < width - probe - 2; x++) {
      const index = y * width + x;
      if (!mask[index] || claims[index] || windows?.[index]) continue;
      let nearObject = false;
      for (let dy = 1; dy <= seedGap + 1; dy++) {
        const previous = index - dy * width;
        if (objects[previous - 1] || objects[previous] || objects[previous + 1]) { nearObject = true; break; }
      }
      if (!nearObject) continue;
      const edge = edgeAt(index);
      if (Math.abs(edge) < 19) continue;
      const polarity = Math.sign(edge);
      const seed = luminance[index];
      let best = null;
      for (const slope of slopes) {
        const candidate = trace(x, y, slope, polarity, seed);
        if (candidate && (!best || candidate.strength > best.strength)) best = candidate;
      }
      if (!best) continue;
      for (const center of best.rows) {
        if (mask[center]) claims[center] = 1;
        if (edgeAt(center) * best.polarity < 15) continue;
        const cp = center * 4;
        const chroma = Math.max(pixels[cp], pixels[cp + 1], pixels[cp + 2]) - Math.min(pixels[cp], pixels[cp + 1], pixels[cp + 2]);
        const isDarkOrMetallic = best.polarity < 0 || chroma <= 28;
        const maxSide = Math.max(1, Math.floor(probe / 2));
        for (const side of [-1, 1]) {
          const outer = center + side * probe;
          for (let dx = 1; dx <= maxSide; dx++) {
            const neighbor = center + side * dx;
            if (!mask[neighbor] || windows?.[neighbor]) break;
            const np = neighbor * 4;
            const colorDiff = Math.abs(pixels[np] - pixels[cp]) + Math.abs(pixels[np + 1] - pixels[cp + 1]) + Math.abs(pixels[np + 2] - pixels[cp + 2]);
            const localLumaDiff = Math.abs(luminance[neighbor] - luminance[center]);
            const seedLumaDiff = Math.abs(luminance[neighbor] - best.seed);
            const outerLumaDiff = Math.abs(luminance[neighbor] - luminance[outer]);
            if (isDarkOrMetallic) {
              if ((luminance[neighbor] - luminance[outer]) * best.polarity < 17 ||
                  localLumaDiff > 10 || seedLumaDiff > 18 || colorDiff > 24 ||
                  localLumaDiff >= outerLumaDiff * 0.40) break;
            } else {
              if ((luminance[neighbor] - luminance[outer]) * best.polarity < 17 ||
                  localLumaDiff > 16 || seedLumaDiff > 24 || colorDiff > 30 ||
                  localLumaDiff >= outerLumaDiff * 0.65) break;
            }
            claims[neighbor] = 1;
          }
        }
      }
      recoverCasterAtTerminus(best);
    }
  }

  function recoverCasterAtTerminus(best) {
    if (best.polarity <= 0 || best.rows.length >= maximumRun) return;
    const sample = best.rows[best.rows.length >> 1] * 4;
    const spokeChroma = Math.max(pixels[sample], pixels[sample + 1], pixels[sample + 2]) -
      Math.min(pixels[sample], pixels[sample + 1], pixels[sample + 2]);
    if (spokeChroma > 28) return;

    const term = best.rows[best.rows.length - 1];
    const tx = term % width;
    const ty = (term / width) | 0;
    const ringR = Math.max(8, Math.round(span * 0.03));
    let floorSum = 0;
    let floorCount = 0;
    for (let dy = -ringR; dy <= ringR; dy++) {
      const ny = ty + dy;
      if (ny < 0 || ny >= height) continue;
      for (let dx = -ringR; dx <= ringR; dx++) {
        if (Math.abs(dx) < 4 && Math.abs(dy) < 4) continue;
        const nx = tx + dx;
        if (nx < 0 || nx >= width) continue;
        const idx = ny * width + nx;
        if (mask[idx] && !objects[idx] && !claims[idx] && !windows?.[idx] && luminance[idx] > 90) {
          floorSum += luminance[idx];
          floorCount++;
        }
      }
    }
    if (floorCount < 8) return;
    const floorLuma = floorSum / floorCount;
    if (floorLuma < 105) return;

    const maxLuma = Math.min(78, floorLuma - 42);
    const maxRad = Math.max(8, Math.round(span * 0.03));
    const maxArea = Math.max(64, Math.round(span * span * 0.0008));
    const isCasterPixel = idx => {
      if (!mask[idx] || windows?.[idx] || luminance[idx] > maxLuma) return false;
      const p = idx * 4;
      return Math.max(pixels[p], pixels[p + 1], pixels[p + 2]) - Math.min(pixels[p], pixels[p + 1], pixels[p + 2]) <= 32;
    };

    const seen = new Set();
    const queue = [];
    for (let dy = 0; dy <= 3 && ty + dy < height; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const nx = tx + dx;
        if (nx < 0 || nx >= width) continue;
        const idx = (ty + dy) * width + nx;
        if (!seen.has(idx) && isCasterPixel(idx)) {
          seen.add(idx);
          queue.push(idx);
        }
      }
    }
    if (!queue.length) {
      let bestIdx = -1;
      let bestDist = Infinity;
      for (let dy = 0; dy <= 8 && ty + dy < height; dy++) {
        for (let dx = -6; dx <= 6; dx++) {
          const nx = tx + dx;
          if (nx < 0 || nx >= width) continue;
          const idx = (ty + dy) * width + nx;
          const d = dx * dx + dy * dy;
          if (d < bestDist && isCasterPixel(idx)) {
            bestDist = d;
            bestIdx = idx;
          }
        }
      }
      if (bestIdx >= 0) {
        seen.add(bestIdx);
        queue.push(bestIdx);
      }
    }
    if (!queue.length) return;

    const blob = [];
    let minX = width, maxX = -1, minY = height, maxY = -1;
    for (let head = 0; head < queue.length && blob.length <= maxArea; head++) {
      const idx = queue[head];
      blob.push(idx);
      const x = idx % width;
      const y = (idx / width) | 0;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
        if (Math.abs(nx - tx) > maxRad || ny < ty - 1 || ny > ty + maxRad * 2 + 8) continue;
        const nIdx = ny * width + nx;
        if (!seen.has(nIdx) && isCasterPixel(nIdx)) {
          seen.add(nIdx);
          queue.push(nIdx);
        }
      }
    }
    if (blob.length < 4 || blob.length > maxArea) return;
    const cW = maxX - minX + 1;
    const cH = maxY - minY + 1;
    if (cW < 2 || cH < 2 || Math.max(cW, cH) > Math.min(cW, cH) * 2.5 + 3) return;
    for (const idx of blob) claims[idx] = 1;
  }

  function sobelX(x, y) {
    const top = (y - 1) * width + x;
    const mid = y * width + x;
    const bot = (y + 1) * width + x;
    return ((luminance[top + 1] + 2 * luminance[mid + 1] + luminance[bot + 1])
      - (luminance[top - 1] + 2 * luminance[mid - 1] + luminance[bot - 1])) * 0.25;
  }

  function pairedSobelEdge(left, right, y, polarity) {
    const sxLs = [sobelX(left - 1, y), sobelX(left, y)];
    const sxRs = [sobelX(right, y), sobelX(right + 1, y)];
    let bestScore = 0;
    let bestPol = polarity;
    for (const pol of (polarity ? [polarity] : [1, -1])) {
      let maxL = 0;
      let maxR = 0;
      for (const v of sxLs) if (v * pol >= 9 && Math.abs(v) > maxL) maxL = Math.abs(v);
      for (const v of sxRs) if (v * (-pol) >= 9 && Math.abs(v) > maxR) maxR = Math.abs(v);
      const score = Math.min(maxL, maxR);
      if (score > bestScore) {
        bestScore = score;
        bestPol = pol;
      }
    }
    return { score: bestScore, polarity: bestPol };
  }

  function continueVerticalWoodLegs() {
    const maxWoodRun = Math.max(32, Math.round(span * 0.25));
    const minFreeRun = Math.max(8, Math.round(span * 0.02));
    const maxLegWidth = Math.max(18, Math.round(span * 0.03));
    const rowRuns = new Array(height);
    for (let y = 0; y < height; y++) {
      const runs = [];
      const base = y * width;
      let x = 2;
      while (x <= width - 3) {
        if (!objects[base + x] || windows?.[base + x]) { x++; continue; }
        const start = x;
        while (x < width && objects[base + x] && !windows?.[base + x]) x++;
        const end = x - 1;
        const w = end - start + 1;
        if (start >= 2 && end <= width - 3 && w >= 4 && w <= maxLegWidth) runs.push([start, end]);
      }
      rowRuns[y] = runs;
    }

    for (let y = anchorRows; y < height - 4; y++) {
      for (const [x0, x1] of rowRuns[y]) {
        const w = x1 - x0 + 1;
        let openBelow = 0;
        for (let x = x0; x <= x1; x++) {
          const below = (y + 1) * width + x;
          if (mask[below] && !objects[below] && !claims[below] && !windows?.[below]) openBelow++;
        }
        if (openBelow < Math.ceil(w * 0.5)) continue;

        let anchorHits = 0;
        let posAnchors = 0;
        let negAnchors = 0;
        const rs = [], gs = [], bs = [];
        for (let dy = 0; dy <= anchorRows; dy++) {
          const ay = y - dy;
          let matched = null;
          for (const [ax0, ax1] of rowRuns[ay]) {
            const aw = ax1 - ax0 + 1;
            if (ax1 >= x0 && ax0 <= x1 && Math.abs(aw - w) <= 3 && Math.abs((ax0 + ax1) - (x0 + x1)) <= 4) {
              matched = [ax0, ax1];
              break;
            }
          }
          if (!matched) continue;
          if (dy > 0) anchorHits++;
          for (let x = matched[0]; x <= matched[1]; x++) {
            const p = (ay * width + x) * 4;
            rs.push(pixels[p]);
            gs.push(pixels[p + 1]);
            bs.push(pixels[p + 2]);
          }
          if (ay >= 1 && ay < height - 1) {
            const edge = pairedSobelEdge(matched[0], matched[1], ay, 0);
            if (edge.score >= 9) {
              if (edge.polarity > 0) posAnchors++;
              else negAnchors++;
            }
          }
        }
        if (anchorHits < requiredAnchors || rs.length < 8) continue;

        rs.sort((a, b) => a - b);
        gs.sort((a, b) => a - b);
        bs.sort((a, b) => a - b);
        const mid = rs.length >> 1;
        const legR = rs[mid], legG = gs[mid], legB = bs[mid];
        let polarity = 0;
        if (posAnchors >= 2 && posAnchors > negAnchors * 2) polarity = 1;
        else if (negAnchors >= 2 && negAnchors > posAnchors * 2) polarity = -1;

        let prevLumSum = 0;
        for (let x = x0; x <= x1; x++) prevLumSum += luminance[y * width + x];
        let prevMeanLum = prevLumSum / w;

        let curL = x0;
        let curR = x1;
        let gap = 0;
        let hits = 0;
        let last = 0;
        let reconnected = false;
        const traced = [];

        for (let step = 1; step <= maxWoodRun && y + step < height - 1; step++) {
          const ny = y + step;
          let objHits = 0;
          let winHits = 0;
          for (let x = curL; x <= curR; x++) {
            const idx = ny * width + x;
            if (objects[idx]) objHits++;
            if (windows?.[idx]) winHits++;
          }
          if (winHits > 0) break;
          if (objHits >= Math.ceil((curR - curL + 1) * 0.7)) {
            if (traced.length > 0) reconnected = true;
            break;
          }

          let bestMove = null;
          for (const dL of [-1, 0, 1]) {
            for (const dR of [-1, 0, 1]) {
              const nextL = curL + dL;
              const nextR = curR + dR;
              const nextW = nextR - nextL + 1;
              if (nextL < 2 || nextR > width - 3 || nextW < 4 || nextW > maxLegWidth) continue;
              if (Math.abs(nextW - w) > 3 || Math.abs((nextL + nextR) - (curL + curR)) > 2) continue;
              if (Math.abs(((nextL + nextR) - (x0 + x1)) * 0.5) > Math.max(2, step * 0.35)) continue;
              const edge = pairedSobelEdge(nextL, nextR, ny, polarity);
              const bonus = (dL === 0 && dR === 0) ? 0.5 : 0;
              if (!bestMove || edge.score + bonus > bestMove.score) {
                bestMove = { nextL, nextR, nextW, edgeScore: edge.score, score: edge.score + bonus, edgePol: edge.polarity };
              }
            }
          }
          if (!bestMove) break;

          const { nextL, nextR, nextW, edgeScore, edgePol } = bestMove;
          let matchCount = 0;
          let maskCount = 0;
          let lumSum = 0;
          for (let x = nextL; x <= nextR; x++) {
            const idx = ny * width + x;
            lumSum += luminance[idx];
            if (mask[idx] || objects[idx]) maskCount++;
            const p = idx * 4;
            const cDiff = Math.abs(pixels[p] - legR) + Math.abs(pixels[p + 1] - legG) + Math.abs(pixels[p + 2] - legB);
            if ((mask[idx] || objects[idx]) && !windows?.[idx] && cDiff <= 36) matchCount++;
          }
          if (maskCount < Math.ceil(nextW * 0.5)) break;
          const rowMeanLum = lumSum / nextW;
          if (Math.abs(rowMeanLum - prevMeanLum) > 22) break;

          const validRow = edgeScore >= 9 &&
            matchCount >= Math.ceil(nextW * 0.75) &&
            Math.abs(rowMeanLum - prevMeanLum) <= 14;

          traced.push({ row: ny, left: nextL, right: nextR });
          if (validRow) {
            if (!polarity) polarity = edgePol;
            curL = nextL;
            curR = nextR;
            prevMeanLum = rowMeanLum;
            hits++;
            gap = 0;
            last = traced.length;
          } else {
            if (++gap > 1) break;
          }
        }

        const minNeeded = reconnected ? 2 : minFreeRun;
        if (last < minNeeded || hits < last * 0.80) continue;
        for (let i = 0; i < last; i++) {
          const { row, left, right } = traced[i];
          for (let x = left; x <= right; x++) {
            const idx = row * width + x;
            const p = idx * 4;
            const cDiff = Math.abs(pixels[p] - legR) + Math.abs(pixels[p + 1] - legG) + Math.abs(pixels[p + 2] - legB);
            if (mask[idx] && !windows?.[idx] && cDiff <= 36) claims[idx] = 1;
          }
        }
      }
    }
  }

  function medianColor(indices) {
    const rs = [], gs = [], bs = [];
    for (const idx of indices) {
      const p = idx * 4;
      rs.push(pixels[p]);
      gs.push(pixels[p + 1]);
      bs.push(pixels[p + 2]);
    }
    rs.sort((a, b) => a - b);
    gs.sort((a, b) => a - b);
    bs.sort((a, b) => a - b);
    const mid = rs.length >> 1;
    return [rs[mid], gs[mid], bs[mid]];
  }

  function rgbDist(idx, rgb) {
    const p = idx * 4;
    return Math.hypot(pixels[p] - rgb[0], pixels[p + 1] - rgb[1], pixels[p + 2] - rgb[2]);
  }

  function smoothSlenderLegBites() {
    const maxLegWidth = Math.max(24, Math.round(span * 0.042));
    const maxBiteHeight = Math.max(16, Math.round(span * 0.035));
    const maxPinchSpan = Math.max(36, Math.round(span * 0.05));
    const minAnchorW = Math.max(4, Math.round(span * 0.006));
    const allSlenderRuns = () => {
      const rows = new Array(height);
      const wideFlag = new Uint8Array(height);
      for (let y = 0; y < height; y++) {
        const runs = [];
        const base = y * width;
        let x = 0;
        while (x < width) {
          if (!objects[base + x] || windows?.[base + x]) { x++; continue; }
          const start = x;
          while (x < width && objects[base + x] && !windows?.[base + x]) x++;
          const end = x - 1;
          const w = end - start + 1;
          if (w > maxLegWidth) wideFlag[y] = 1;
          else if (start >= 2 && end <= width - 3) runs.push([start, end]);
        }
        rows[y] = runs;
      }
      return { rows, wideFlag };
    };

    // Pass A: Bridge tapered/slanted slender leg gaps & severe pinches (up to maxPinchSpan vertically).
    const { rows: initRows } = allSlenderRuns();
    const pinchFills = [];
    for (let yTop = 2; yTop < height - 4; yTop++) {
      for (const [topL, topR] of initRows[yTop]) {
        const topW = topR - topL + 1;
        if (topW < minAnchorW) continue;
        // Require a clean 2-row upper anchor.
        const prevAnchor = initRows[yTop - 1].find(([a, b]) => b >= topL && a <= topR &&
          (b - a + 1) >= minAnchorW && Math.abs(a - topL) <= 2 && Math.abs(b - topR) <= 2);
        if (!prevAnchor) continue;

        const topCenter = (topL + topR) * 0.5;
        let bestBot = null;
        for (let dy = 3; dy <= maxPinchSpan && yTop + dy < height - 1; dy++) {
          const yBot = yTop + dy;
          const maxShift = Math.max(4, dy * 0.5);
          for (const [botL, botR] of initRows[yBot]) {
            const botW = botR - botL + 1;
            if (botW < Math.max(minAnchorW, topW * 0.45) || botW > topW + 1 || Math.abs(botW - topW) > 5 || botW > maxLegWidth) continue;
            const botCenter = (botL + botR) * 0.5;
            if (Math.abs(botCenter - topCenter) > maxShift ||
                Math.abs(botL - topL) > dy * 0.25 ||
                Math.abs(botR - topR) > dy * 0.25) continue;
            const nextBot = initRows[yBot + 1].find(([a, b]) => b >= botL && a <= botR &&
              (b - a + 1) >= Math.max(minAnchorW, botW * 0.6) && Math.abs(a - botL) <= 2 && Math.abs(b - botR) <= 2);
            if (!nextBot) continue;

            // Verify minimum leg width somewhere in [yTop + 2 .. yBot - 1] drops below 0.78 * interpolated width.
            let minMidRatio = 1;
            let blockedByWide = false;
            for (let y = yTop + 1; y < yBot; y++) {
              const t = (y - yTop) / (yBot - yTop);
              const il = Math.round(topL + (botL - topL) * t);
              const ir = Math.round(topR + (botR - topR) * t);
              if ((il > 0 && objects[y * width + il - 1] && !initRows[y].some(([a, b]) => a <= il && b >= il)) ||
                  (ir + 1 < width && objects[y * width + ir + 1] && !initRows[y].some(([a, b]) => a <= ir && b >= ir))) {
                blockedByWide = true;
                break;
              }
              let midObj = 0;
              for (let x = il; x <= ir; x++) {
                if (windows?.[y * width + x]) { blockedByWide = true; break; }
                if (objects[y * width + x]) midObj++;
              }
              if (blockedByWide) break;
              if (y >= yTop + 2) minMidRatio = Math.min(minMidRatio, midObj / Math.max(1, ir - il + 1));
            }
            if (!blockedByWide && minMidRatio < 0.78) {
              bestBot = { yBot, botL, botR };
              break;
            }
          }
          if (bestBot) break;
        }
        if (!bestBot) continue;

        const { yBot, botL, botR } = bestBot;
        const legSamples = [];
        for (let x = topL; x <= topR; x++) legSamples.push(yTop * width + x);
        for (let x = botL; x <= botR; x++) legSamples.push(yBot * width + x);
        const leftFloorSamples = [];
        const rightFloorSamples = [];
        for (let y = yTop; y <= yBot; y++) {
          const t = (y - yTop) / (yBot - yTop);
          const il = Math.round(topL + (botL - topL) * t);
          const ir = Math.round(topR + (botR - topR) * t);
          for (let fx = Math.max(0, il - 6); fx < il; fx++) {
            const idx = y * width + fx;
            if (mask[idx] && !objects[idx] && !windows?.[idx]) leftFloorSamples.push(idx);
          }
          for (let fx = ir + 1; fx <= Math.min(width - 1, ir + 6); fx++) {
            const idx = y * width + fx;
            if (mask[idx] && !objects[idx] && !windows?.[idx]) rightFloorSamples.push(idx);
          }
        }
        const allFloorSamples = leftFloorSamples.concat(rightFloorSamples);
        if (legSamples.length < 4 || allFloorSamples.length < 4) continue;

        const legRgb = medianColor(legSamples);
        const legLum = 0.2126 * legRgb[0] + 0.7152 * legRgb[1] + 0.0722 * legRgb[2];
        const allBgRgb = medianColor(allFloorSamples);
        const leftBgRgb = leftFloorSamples.length >= 4 ? medianColor(leftFloorSamples) : allBgRgb;
        const rightBgRgb = rightFloorSamples.length >= 4 ? medianColor(rightFloorSamples) : allBgRgb;

        for (let y = yTop + 1; y < yBot; y++) {
          const t = (y - yTop) / (yBot - yTop);
          const il = Math.round(topL + (botL - topL) * t);
          const ir = Math.round(topR + (botR - topR) * t);
          const midX = (il + ir) * 0.5;
          for (let x = il; x <= ir; x++) {
            const idx = y * width + x;
            if (!mask[idx] || objects[idx] || windows?.[idx]) continue;
            const bgRgb = x <= midX ? leftBgRgb : rightBgRgb;
            const bgLum = 0.2126 * bgRgb[0] + 0.7152 * bgRgb[1] + 0.0722 * bgRgb[2];
            const dLeg = rgbDist(idx, legRgb);
            const dBg = rgbDist(idx, bgRgb);
            if (dLeg <= 42 && (dLeg < dBg || Math.abs(luminance[idx] - legLum) < Math.abs(luminance[idx] - bgLum))) {
              pinchFills.push(idx);
            }
          }
        }
      }
    }
    for (const idx of pinchFills) {
      objects[idx] = 255;
      mask[idx] = 0;
      if (carpets) carpets[idx] = 0;
    }

    // Pass B: Smooth remaining 1-8px concave side-bite notches on continuous/slanted slender legs.
    const { rows: rowRuns } = allSlenderRuns();
    const maxBiteDepth = 8;
    const findAlignedAnchor = (y, dir, x0, x1, isLeft) => {
      for (let dy = 1; dy <= maxBiteHeight; dy++) {
        const y1 = y + dir * dy;
        const y2 = y + dir * (dy + 1);
        if (y1 < 0 || y1 >= height || y2 < 0 || y2 >= height) break;
        const maxSlant = Math.max(2, dy * 0.5);
        const r1 = rowRuns[y1].find(([a, b]) => b >= x0 - maxSlant && a <= x1 + maxSlant && (b - a + 1) >= 4 &&
          (isLeft ? (Math.abs(b - x1) <= maxSlant && x0 - a >= 1 && x0 - a <= maxBiteDepth + maxSlant)
            : (Math.abs(a - x0) <= maxSlant && b - x1 >= 1 && b - x1 <= maxBiteDepth + maxSlant)));
        if (!r1) continue;
        const r2 = rowRuns[y2].find(([a, b]) => b >= r1[0] && a <= r1[1] && (b - a + 1) >= 4 &&
          (isLeft ? (Math.abs(b - r1[1]) <= 2 && Math.abs(a - r1[0]) <= 2)
            : (Math.abs(a - r1[0]) <= 2 && Math.abs(b - r1[1]) <= 2)));
        if (r2) return { row: y1, run: r1 };
      }
      return null;
    };

    const fills = [];
    const fillSideBite = (y, x0, x1, isLeft) => {
      const up = findAlignedAnchor(y, -1, x0, x1, isLeft);
      const dn = up ? findAlignedAnchor(y, 1, x0, x1, isLeft) : null;
      const edgeIdx = isLeft ? 0 : 1;
      if (!up || !dn) return;
      const spanY = dn.row - up.row;
      if (spanY < 2 || Math.abs(up.run[edgeIdx] - dn.run[edgeIdx]) > Math.max(3, spanY * 0.5)) return;
      const t = (y - up.row) / spanY;
      const expected = Math.round(up.run[edgeIdx] + (dn.run[edgeIdx] - up.run[edgeIdx]) * t);
      const depth = isLeft ? (x0 - expected) : (expected - x1);
      const newWidth = isLeft ? (x1 - expected + 1) : (expected - x0 + 1);
      if (depth < 1 || depth > maxBiteDepth || newWidth > maxLegWidth) return;

      const legSamples = [];
      const pushEdge = (row, a, b) => {
        const s = isLeft ? a : Math.max(a, b - 4);
        const e = isLeft ? Math.min(b, a + 4) : b;
        for (let x = s; x <= e; x++) legSamples.push(row * width + x);
      };
      pushEdge(y, x0, x1);
      pushEdge(up.row, up.run[0], up.run[1]);
      pushEdge(dn.row, dn.run[0], dn.run[1]);

      const floorSamples = [];
      const fx0 = isLeft ? Math.max(0, expected - 6) : expected + 1;
      const fx1 = isLeft ? expected - 1 : Math.min(width - 1, expected + 6);
      for (let fy = Math.max(0, y - 2); fy <= Math.min(height - 1, y + 2); fy++) {
        for (let fx = fx0; fx <= fx1; fx++) {
          const idx = fy * width + fx;
          if (mask[idx] && !objects[idx] && !windows?.[idx]) floorSamples.push(idx);
        }
      }
      if (legSamples.length < 4 || floorSamples.length < 4) return;
      const legRgb = medianColor(legSamples);
      const floorRgb = medianColor(floorSamples);
      const step = isLeft ? -1 : 1;
      const startX = isLeft ? x0 - 1 : x1 + 1;
      for (let x = startX; isLeft ? x >= expected : x <= expected; x += step) {
        const idx = y * width + x;
        if (!mask[idx] || windows?.[idx]) break;
        const dLeg = rgbDist(idx, legRgb);
        if (dLeg < rgbDist(idx, floorRgb) && dLeg <= 36) fills.push(idx);
        else break;
      }
    };

    for (let y = 2; y < height - 2; y++) {
      for (const [x0, x1] of rowRuns[y]) {
        if (x1 - x0 + 1 < 2) continue;
        fillSideBite(y, x0, x1, true);
        fillSideBite(y, x0, x1, false);
      }
    }
    for (const idx of fills) {
      objects[idx] = 255;
      mask[idx] = 0;
      if (carpets) carpets[idx] = 0;
    }
  }

  function recoverChromeCasters() {
    const startY = Math.floor(height * 0.55);
    const maxRad = Math.max(12, Math.round(span * 0.045));
    const visited = new Uint8Array(mask.length);
    const isChrome = idx => {
      if (!objects[idx] || windows?.[idx] || luminance[idx] < 95) return false;
      if (objects[idx - 1] && objects[idx + 1] && objects[idx - width] && objects[idx + width]) return false;
      const p = idx * 4;
      return Math.max(pixels[p], pixels[p + 1], pixels[p + 2]) - Math.min(pixels[p], pixels[p + 1], pixels[p + 2]) <= 34;
    };
    const localFloorLuma = (sx, sy) => {
      let sum = 0;
      let cnt = 0;
      for (let dy = -10; dy <= 10; dy += 2) {
        const ny = sy + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -10; dx <= 10; dx += 2) {
          if (Math.abs(dx) < 5 && Math.abs(dy) < 5) continue;
          const nx = sx + dx;
          if (nx < 0 || nx >= width) continue;
          const nIdx = ny * width + nx;
          if (mask[nIdx] && !objects[nIdx] && !windows?.[nIdx] && luminance[nIdx] > 80) {
            sum += luminance[nIdx];
            cnt++;
          }
        }
      }
      return cnt >= 6 ? sum / cnt : 0;
    };
    const isDarkWheel = (idx, floorLuma) => {
      if (!mask[idx] || objects[idx] || windows?.[idx]) return false;
      const lum = luminance[idx];
      if (lum > 110) return false;
      if (lum > 95 && (floorLuma < 120 || floorLuma - lum < 35)) return false;
      const p = idx * 4;
      return Math.max(pixels[p], pixels[p + 1], pixels[p + 2]) - Math.min(pixels[p], pixels[p + 1], pixels[p + 2]) <= 30;
    };

    for (let y = startY; y < height - 2; y++) {
      for (let x = 2; x < width - 2; x++) {
        const idx = y * width + x;
        if (!isChrome(idx)) continue;
        for (let dy = -2; dy <= 7; dy++) {
          const sy = y + dy;
          if (sy < 0 || sy >= height) continue;
          for (let dx = -6; dx <= 6; dx++) {
            const sx = x + dx;
            if (sx < 0 || sx >= width) continue;
            const sIdx = sy * width + sx;
            if (visited[sIdx] || !mask[sIdx] || objects[sIdx] || windows?.[sIdx] || luminance[sIdx] > 110) continue;
            const sp = sIdx * 4;
            if (Math.max(pixels[sp], pixels[sp + 1], pixels[sp + 2]) - Math.min(pixels[sp], pixels[sp + 1], pixels[sp + 2]) > 30) {
              visited[sIdx] = 1;
              continue;
            }
            const floorLuma = localFloorLuma(sx, sy);
            if (!isDarkWheel(sIdx, floorLuma)) {
              visited[sIdx] = 1;
              continue;
            }

            // Flood-fill compact dark wheel blob near chrome boundary.
            const queue = [sIdx];
            visited[sIdx] = 1;
            let minX = sx, maxX = sx, minY = sy, maxY = sy;
            for (let head = 0; head < queue.length && queue.length <= 605; head++) {
              const cur = queue[head];
              const cx = cur % width;
              const cy = (cur / width) | 0;
              if (cx < minX) minX = cx;
              if (cx > maxX) maxX = cx;
              if (cy < minY) minY = cy;
              if (cy > maxY) maxY = cy;
              for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
                const nx = cx + ox;
                const ny = cy + oy;
                if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
                if (Math.abs(nx - sx) > maxRad || Math.abs(ny - sy) > maxRad) continue;
                const nIdx = ny * width + nx;
                if (!visited[nIdx] && isDarkWheel(nIdx, floorLuma)) {
                  visited[nIdx] = 1;
                  queue.push(nIdx);
                }
              }
            }
            const cW = maxX - minX + 1;
            const cH = maxY - minY + 1;
            if (queue.length >= 8 && queue.length <= 600 &&
                Math.max(cW, cH) <= Math.min(cW, cH) * 2.5) {
              for (const wIdx of queue) {
                objects[wIdx] = 255;
                mask[wIdx] = 0;
                if (carpets) carpets[wIdx] = 0;
              }
            }
          }
        }
      }
    }
  }

  function fitLinearEdge(pts) {
    let sy = 0, sv = 0, syy = 0, syv = 0;
    const n = pts.length;
    for (const [y, v] of pts) {
      sy += y;
      sv += v;
      syy += y * y;
      syv += y * v;
    }
    const denom = n * syy - sy * sy;
    const b = Math.abs(denom) > 1e-6 ? (n * syv - sy * sv) / denom : 0;
    const a = (sv - b * sy) / n;
    return y => a + b * y;
  }

  function trimSlenderLegFootFlares() {
    const maxLegWidth = Math.max(24, Math.round(span * 0.042));
    const maxFlareWidth = Math.round(maxLegWidth * 2.5);
    const runsByRow = new Array(height);
    for (let y = 0; y < height; y++) {
      const runs = [];
      const base = y * width;
      let x = 0;
      while (x < width) {
        if (!objects[base + x] || windows?.[base + x]) { x++; continue; }
        const start = x;
        while (x < width && objects[base + x] && !windows?.[base + x]) x++;
        const end = x - 1;
        if (end - start + 1 <= maxFlareWidth) runs.push([start, end]);
      }
      runsByRow[y] = runs;
    }

    const used = runsByRow.map(r => new Uint8Array(r.length));
    const trims = [];
    for (let y = 2; y < height - 12; y++) {
      for (let ri = 0; ri < runsByRow[y].length; ri++) {
        if (used[y][ri]) continue;
        const [l0, r0] = runsByRow[y][ri];
        const w0 = r0 - l0 + 1;
        if (w0 < 4 || w0 > maxLegWidth) continue;

        const shaft = [{ y, l: l0, r: r0 }];
        used[y][ri] = 1;
        let curY = y;
        let prevL = l0, prevR = r0, prevW = w0;
        while (curY + 1 < height - 1) {
          const ny = curY + 1;
          let matchIdx = -1;
          for (let nri = 0; nri < runsByRow[ny].length; nri++) {
            const [nl, nr] = runsByRow[ny][nri];
            const nw = nr - nl + 1;
            if (nr >= prevL && nl <= prevR && nw >= 4 && nw <= maxLegWidth &&
                Math.abs(nl - prevL) <= 2 && Math.abs(nr - prevR) <= 2 && Math.abs(nw - prevW) <= 3) {
              matchIdx = nri;
              break;
            }
          }
          if (matchIdx < 0) break;
          const [nl, nr] = runsByRow[ny][matchIdx];
          used[ny][matchIdx] = 1;
          shaft.push({ y: ny, l: nl, r: nr });
          curY = ny;
          prevL = nl;
          prevR = nr;
          prevW = nr - nl + 1;
        }
        if (shaft.length < 12) continue;

        const widths = shaft.map(s => s.r - s.l + 1).sort((a, b) => a - b);
        const shaftW = widths[widths.length >> 1];
        const fitSlice = shaft.slice(-Math.min(24, shaft.length));
        const predL = fitLinearEdge(fitSlice.map(s => [s.y, s.l]));
        const predR = fitLinearEdge(fitSlice.map(s => [s.y, s.r]));

        const flareRows = [];
        for (let dy = 1; dy <= 28 && curY + dy < height - 1; dy++) {
          const fy = curY + dy;
          const expL = predL(fy);
          const expR = predR(fy);
          const match = runsByRow[fy].find(([fl, fr]) => fr >= expL - 2 && fl <= expR + 2);
          if (!match) break;
          flareRows.push({ y: fy, l: match[0], r: match[1], expL, expR });
        }
        if (!flareRows.length || !flareRows.some(f => (f.r - f.l + 1) > shaftW * 1.25 + 2)) continue;
        // Require the flare to be terminal (ends on floor within bottom 28px).
        const afterY = flareRows[flareRows.length - 1].y + 1;
        if (afterY < height) {
          const ax0 = Math.max(0, Math.floor(predL(afterY)) - 2);
          const ax1 = Math.min(width - 1, Math.ceil(predR(afterY)) + 2);
          let hitsBelow = false;
          for (let ax = ax0; ax <= ax1; ax++) {
            if (objects[afterY * width + ax]) { hitsBelow = true; break; }
          }
          if (hitsBelow) continue;
        }

        const floorSamples = [];
        for (const s of fitSlice.concat(flareRows)) {
          const sl = Math.round(s.expL ?? s.l);
          const sr = Math.round(s.expR ?? s.r);
          for (let fx = Math.max(0, sl - 10); fx <= Math.max(0, sl - 2); fx++) {
            const idx = s.y * width + fx;
            if (mask[idx] && !objects[idx] && !windows?.[idx]) floorSamples.push(idx);
          }
          for (let fx = Math.min(width - 1, sr + 2); fx <= Math.min(width - 1, sr + 10); fx++) {
            const idx = s.y * width + fx;
            if (mask[idx] && !objects[idx] && !windows?.[idx]) floorSamples.push(idx);
          }
        }
        const hasFloorRgb = floorSamples.length >= 4;
        const floorRgb = hasFloorRgb ? medianColor(floorSamples) : null;

        for (const { y: fy, l: fl, r: fr, expL, expR } of flareRows) {
          if ((fr - fl + 1) <= shaftW * 1.25 + 2) continue;
          const keepL = Math.max(0, Math.round(expL) - 1);
          const keepR = Math.min(width - 1, Math.round(expR) + 1);
          for (let x = fl; x <= fr; x++) {
            if (x >= keepL && x <= keepR) continue;
            const idx = fy * width + x;
            const matchesFloor = hasFloorRgb && rgbDist(idx, floorRgb) <= 38;
            const weakEdge = (x <= 1 || x >= width - 2) ||
              (Math.abs(sobelX(x, fy)) < 9 && Math.abs(sobelX(x - 1, fy)) < 9 && Math.abs(sobelX(x + 1, fy)) < 9);
            if (matchesFloor || (weakEdge && (!hasFloorRgb || rgbDist(idx, floorRgb) <= 68))) trims.push(idx);
          }
        }
      }
    }
    for (const idx of trims) {
      objects[idx] = 0;
      mask[idx] = 255;
    }
  }

  continueVerticalWoodLegs();
  bridgeFrames(claims);
  for (let i = 0; i < claims.length; i++) {
    if (!claims[i]) continue;
    objects[i] = 255;
    mask[i] = 0;
    if (carpets) carpets[i] = 0;
  }
  recoverChromeCasters();
  smoothSlenderLegBites();
  trimSlenderLegFootFlares();
  return result;
}
