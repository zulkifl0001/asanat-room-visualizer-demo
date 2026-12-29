import {refineLegs} from './leg-refinement.mjs?v=37';
import {carveHollowTableUnderside, filterSunlitFloorGlare, floorDetailCrop, furnitureContactCrop, inferPatternedCarpet, labelsFromResult, mergeDetailMasks, refineFurnitureEdges, snapObjectBoundaries} from './floor-mask.mjs?v=37';

let modelPromise;

function loadModel(progress) {
  if (!modelPromise) {
    progress('Loading the floor detector… The first use downloads the model.');
    modelPromise = (async () => {
      const {pipeline, env, RawImage} = await import('https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.7.2');
      env.allowLocalModels = false;
      env.backends.onnx.wasm.numThreads = 1;
      const detector = await pipeline('image-segmentation', 'Xenova/segformer-b2-finetuned-ade-512-512', {
        device: 'wasm',
        dtype: 'q8',
      });
      return {detector, RawImage};
    })().catch(error => {
      modelPromise = undefined;
      throw error;
    });
  }
  return modelPromise;
}

async function inspectCrop(pixels, width, crop, detector, RawImage) {
  const data = new Uint8ClampedArray(crop.w * crop.h * 4);
  for (let y = 0; y < crop.h; y++) {
    const start = ((crop.y + y) * width + crop.x) * 4;
    data.set(pixels.subarray(start, start + crop.w * 4), y * crop.w * 4);
  }
  const result = await detector(new RawImage(data, crop.w, crop.h, 4));
  return {crop, labels: labelsFromResult(result, crop.w, crop.h)};
}

async function inspectDeskewedRoom(pixels, width, height, detector, RawImage) {
  // A 45° rotation brings diagonal floor coverings closer to the horizontal or
  // vertical while retaining surrounding floor and furniture as model context.
  const diagonal = Math.SQRT1_2;
  const side = Math.ceil((width + height) * diagonal);
  const center = (side - 1) / 2;
  const centerX = (width - 1) / 2;
  const centerY = (height - 1) / 2;
  const data = new Uint8ClampedArray(side * side * 4);
  for (let y = 0; y < side; y++) {
    for (let x = 0; x < side; x++) {
      const sx = Math.round(centerX + (x + y - 2 * center) * diagonal);
      const sy = Math.round(centerY + (y - x) * diagonal);
      const target = (y * side + x) * 4;
      if (sx < 0 || sx >= width || sy < 0 || sy >= height) {
        data[target] = data[target + 1] = data[target + 2] = 112;
        data[target + 3] = 255;
        continue;
      }
      const source = (sy * width + sx) * 4;
      data[target] = pixels[source];
      data[target + 1] = pixels[source + 1];
      data[target + 2] = pixels[source + 2];
      data[target + 3] = pixels[source + 3];
    }
  }
  const segmentation = await detector(new RawImage(data, side, side, 4));
  const labels = labelsFromResult(segmentation, side, side);

  // The upright scene remains authoritative for furniture and floor boundaries.
  const carpets = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const rx = Math.round(center + ((x - centerX) - (y - centerY)) * diagonal);
      const ry = Math.round(center + ((x - centerX) + (y - centerY)) * diagonal);
      carpets[y * width + x] = labels.carpets[ry * side + rx];
    }
  }
  const crop = {x: 0, y: 0, w: width, h: height};
  const empty = new Uint8Array(carpets.length);
  return {crop, labels: {floor: carpets, carpets, observed: carpets, objects: empty}};
}

function hasCarpet(labels, threshold) {
  let count = 0;
  for (const pixel of labels.carpets) {
    if (pixel && ++count >= threshold) return true;
  }
  return false;
}

export async function detectRoom({pixels, width, height}, {detector, RawImage}, progress, onPreview) {
  progress('Inspecting the room, furniture and windows…');
  const full = await detector(new RawImage(pixels, width, height, 4));
  const base = labelsFromResult(full, width, height);
  const views = [];
  if (onPreview) {
    const {mask, objects, windows, carpets} = mergeDetailMasks(base, views, width, height);
    if (mask.some(Boolean)) onPreview({mask, objects, windows, carpets});
  }
  const crop = floorDetailCrop(base, width, height);
  if (crop) {
    progress('Checking floor edges and furniture…');
    try {
      views.push(await inspectCrop(pixels, width, crop, detector, RawImage));
    } catch {
      // Preserve the full-room result if an optional pass fails.
    }
    const reliableCarpet = Math.max(8, width * height * 0.045);
    if (views.length && !hasCarpet(base, reliableCarpet) && !hasCarpet(views[0].labels, reliableCarpet)) {
      progress('Checking for a rug from another angle…');
      try {
        const deskewed = await inspectDeskewedRoom(pixels, width, height, detector, RawImage);
        if (hasCarpet(deskewed.labels, Math.max(8, width * height * 0.0015))) views.push(deskewed);
      } catch {
        // The standard views still provide floor and furniture masks.
      }
    }
  }
  const contactCrop = furnitureContactCrop(base, width, height);
  if (contactCrop) {
    progress('Refining foreground furniture contacts…');
    try {
      const contactView = await inspectCrop(pixels, width, contactCrop, detector, RawImage);
      contactView.weightMul = 3.5;
      views.push(contactView);
    } catch {
      // Preserve existing detail views if the optional contact crop fails.
    }
  }
  const {mask, objects, windows, carpets, walls, ceiling, doors, tables} = mergeDetailMasks(base, views, width, height);
  if (!mask.some(Boolean)) throw new Error('No clear floor found. Set the room boundary to mark it yourself.');
  const refined = refineFurnitureEdges({mask, objects, windows, carpets, walls, ceiling, doors, tables}, pixels, width, height);
  snapObjectBoundaries(refined, pixels, width, height);
  refineLegs(refined, pixels, width, height);
  carveHollowTableUnderside(refined, pixels, width, height);
  delete refined.tables;
  inferPatternedCarpet(refined, pixels, width, height);
  return filterSunlitFloorGlare(refined, pixels, width, height);
}

if (typeof self !== 'undefined') {
  let pending = Promise.resolve();
  self.onmessage = ({data}) => {
    pending = pending.then(async () => {
      const {id} = data;
      const progress = text => self.postMessage({id, type: 'progress', text});
      const postMasks = (type, masks) => {
        const buffers = Object.values(masks).filter(m => m && m.buffer).map(m => m.buffer);
        self.postMessage({id, type, ...masks}, buffers);
      };
      try {
        const result = await detectRoom(data, await loadModel(progress), progress, masks => postMasks('preview', masks));
        postMasks('complete', result);
      } catch (error) {
        self.postMessage({id, type: 'error', message: error.message || 'Detection failed'});
      }
    });
  };
}
