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
        for (let dx = 1; dx <= Math.max(1, Math.floor(probe / 2)); dx++) {
          for (const side of [-1, 1]) {
            const neighbor = center + side * dx;
            if (mask[neighbor] && !windows?.[neighbor] &&
                (luminance[neighbor] - luminance[center + side * probe]) * best.polarity >= 17 &&
                Math.abs(luminance[neighbor] - best.seed) <= 50) claims[neighbor] = 1;
          }
        }
      }
    }
  }

  bridgeFrames(claims);
  for (let i = 0; i < claims.length; i++) {
    if (!claims[i]) continue;
    objects[i] = 255;
    mask[i] = 0;
    if (carpets) carpets[i] = 0;
  }
  return result;
}
