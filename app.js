import {estimateCamera} from './scene-camera.mjs?v=39';
import {
  drawRug,
  drawWallPicture,
  createRugLighting,
  createRugLightingAsync,
  getCachedRugLighting,
  setCachedRugLighting,
  fastAmbientLight,
  sampleFrameColor
} from './rug-renderer.mjs?v=39';
import {
  floorCamera,
  floorPointAt,
  distanceToSegment,
  insidePolygon,
  isPointInProduct,
  wallBaseAtCoordinates,
  wallGeometryAt as computeWallGeometryAt,
  computeProductDimensions,
  calculateProductQuad,
  calculatePictureFrameGeometry,
  calculateRugProjection
} from './wall-geometry.mjs?v=39';
import {
  getPolygonBounds,
  findClearWallPosition,
  constrainPosition,
  fitPictureToWall
} from './placement-controller.mjs?v=39';

const canvas = document.querySelector('#canvas');
const ctx = canvas.getContext('2d');
const emptyState = document.querySelector('#emptyState');
const status = document.querySelector('#status');
const controls = ['scale', 'rotation', 'perspective', 'opacity', 'shadow'];
const makeCanvas = () => document.createElement('canvas');
const productLayer = makeCanvas();
const foregroundLayer = makeCanvas();
const roomLayer = makeCanvas();
const occlusionMask = makeCanvas();
const furnitureMaskLayer = makeCanvas();
const furnitureAoLayer = makeCanvas();
const rugCacheLayer = makeCanvas();
const shadowScratch = makeCanvas();
const carpetMaskLayer = makeCanvas();
const floorMaskLayer = makeCanvas();
const windowMaskLayer = makeCanvas();
const manualProtect = makeCanvas();
const manualErase = makeCanvas();
const effectiveFloor = makeCanvas();
// Keep only built-in scenes in memory. Uploaded photos never enter this cache.
const presetMasks = new Map();
const imageCache = new Map();
const objectIds = new WeakMap();
let nextObjectId = 1;
const getObjectId = obj => {
  if (!obj) return 0;
  let id = objectIds.get(obj);
  if (!id) {
    id = nextObjectId++;
    objectIds.set(obj, id);
  }
  return id;
};
let maskVersion = 0;
let rugCacheKey = '';
let rugCacheFit = 1;
const progressBadge = document.querySelector('#roomProgress');
let roomRequest = 0;
let rugRequest = 0;
let pictureRequest = 0;
let pendingPictureAdds = 0;
let pendingFrame = 0;
function scheduleRender() {
  if (!pendingFrame) pendingFrame = requestAnimationFrame(() => {
    pendingFrame = 0;
    render();
  });
}

const state = {
  room: null,
  roomPixels: null,
  sampleRoom: false,
  floorMask: null,
  objectMask: null,
  windowMask: null,
  wallMask: null,
  ceilingMask: null,
  doorMask: null,
  windowZones: [],
  floorHorizon: null,
  floorDirection: 0,
  detector: null,
  detectionId: 0,
  lightingPending: false,
  mode: 'rug', // 'rug' or 'picture'
  editMode: 'move', // 'move', 'corners', 'protect', 'unprotect'
  selected: true,
  products: [],
  
  // Rug state
  rugProduct: null,
  rugImage: null,
  rugCarpetLayering: 'under', // 'over' or 'under' (default 'under' per client demo spec)
  x: 600,
  y: 470,
  scale: 100,
  rotation: 0,
  perspective: 65,
  opacity: 100,
  shadow: 35,
  cornerOffsets: Array.from({length: 4}, () => ({x: 0, y: 0})),
  placementTouched: false,
  roomScale: 1,
  reference: null,
  cameraHeightCm: null,

  // Multi-picture state (up to 3 pictures)
  pictures: [],
  activePictureIndex: 0,

  dragCorner: -1,
  lastPointer: null,
  exporting: false,
  comparing: false,
  lang: 'en',
  dragging: false,
  rotating: false,
  rotationStartAngle: 0,
  rotationStartValue: 0,
  painting: false,
  lastPaint: null,
  offsetX: 0,
  offsetY: 0
};

// Expose state for automated inspection
window.__visualizerState = state;

const I18N = {
  en: {
    appTitle: 'Room Visualizer',
    emptyTitle: 'Start with a room photograph',
    emptySubtitle: 'Use a clear view of the floor or wall.',
    choosePhotoBtn: 'Upload photo',
    takePhotoBtn: 'Take photo',
    presetLabel: 'Or choose a preset room:',
    roomLiving: 'Living room',
    roomBedroom: 'Minimalist bedroom',
    roomLounge: 'Moody lounge',
    roomLivingShort: 'Living room',
    roomBedroomShort: 'Bedroom',
    roomLoungeShort: 'Moody lounge',
    compareBtn: 'Hold to compare',
    resetBtn: 'Reset',
    downloadBtn: 'Download PNG',
    step1Title: 'Placement type',
    modeRug: 'Rug',
    modePicture: 'Wall picture',
    carpetLayerLabel: 'Existing carpet placement',
    layerOver: 'Over existing carpet',
    layerUnder: 'Under existing carpet',
    pictureSlotsLabel: 'Placed pictures (up to 3)',
    addPictureBtn: '+ Add picture',
    removePictureBtn: '✕ Remove',
    step2TitleRug: 'Select rug',
    step2TitlePicture: 'Select wall picture',
    step3Title: 'Adjust',
    sizeLabel: 'Size',
    rotationLabel: 'Rotation',
    wallAngleLabel: 'Wall angle',
    wallAngleAutoBtn: 'Auto wall angle',
    wallAngleAutoPrefix: 'Auto',
    advancedTools: 'Advanced tools',
    perspectiveLabel: 'Perspective',
    blendLabel: 'Blend',
    shadowLabel: 'Shadow',
    alignBtn: 'Auto-align to room direction',
    cornersBtn: 'Edit perspective corners',
    scaleEstimated: 'Room scale is estimated.',
    knownLengthSummary: 'Set a known floor length',
    knownLengthHelp: 'Enter the distance between two points on the floor, then mark them in the photo.',
    lengthCmLabel: 'Length in cm',
    markTwoPointsBtn: 'Mark two points',
    cameraHeightSummary: 'Use camera height',
    cameraHeightHelp: 'Enter how high the camera lens was above the floor when you took the photo.',
    cameraHeightLabel: 'Camera height in cm',
    applyCameraHeightBtn: 'Apply camera height',
    scaleFitHint: 'The projection reduced the rug to fit this view.',
    clearReferenceBtn: 'Clear reference',
    foregroundTitle: 'Foreground objects',
    detectBtn: 'Detect floor and objects',
    editMoveBtn: 'Move',
    editProtectBtn: 'Protect',
    editEraseBtn: 'Erase',
    brushSizeLabel: 'Brush size',
    resetMaskBtn: 'Reset mask edits',
    pictureSlotPrefix: 'Picture',
    readyRug: 'Drag the rug to place it',
    readyPicture: 'Drag the wall picture to place it',
    loadedSuffix: 'loaded'
  },
  tr: {
    appTitle: 'Oda Görselleştirici',
    emptyTitle: 'Bir oda fotoğrafıyla başlayın',
    emptySubtitle: 'Zeminin veya duvarın net göründüğü bir fotoğraf seçin.',
    choosePhotoBtn: 'Fotoğraf yükle',
    takePhotoBtn: 'Fotoğraf çek',
    presetLabel: 'Veya hazır bir oda seçin:',
    roomLiving: 'Oturma odası',
    roomBedroom: 'Minimalist yatak odası',
    roomLounge: 'Akşam salonu',
    roomLivingShort: 'Oturma odası',
    roomBedroomShort: 'Yatak odası',
    roomLoungeShort: 'Akşam salonu',
    compareBtn: 'Karşılaştır (Basılı tut)',
    resetBtn: 'Sıfırla',
    downloadBtn: 'PNG İndir',
    step1Title: 'Yerleşim türü',
    modeRug: 'Halı',
    modePicture: 'Duvar tablosu',
    carpetLayerLabel: 'Mevcut halı yerleşimi',
    layerOver: 'Mevcut halının üstünde',
    layerUnder: 'Mevcut halının altında',
    pictureSlotsLabel: 'Yerleştirilen tablolar (en fazla 3)',
    addPictureBtn: '+ Tablo ekle',
    removePictureBtn: '✕ Kaldır',
    step2TitleRug: 'Halı seçin',
    step2TitlePicture: 'Duvar tablosu seçin',
    step3Title: 'Ayarla',
    sizeLabel: 'Boyut',
    rotationLabel: 'Döndürme',
    wallAngleLabel: 'Duvar açısı',
    wallAngleAutoBtn: 'Otomatik duvar açısı',
    wallAngleAutoPrefix: 'Otomatik',
    advancedTools: 'Gelişmiş araçlar',
    perspectiveLabel: 'Perspektif',
    blendLabel: 'Karışım',
    shadowLabel: 'Gölge',
    alignBtn: 'Oda yönüne otomatik hizala',
    cornersBtn: 'Perspektif köşelerini düzenle',
    scaleEstimated: 'Oda ölçeği tahmini olarak hesaplandı.',
    knownLengthSummary: 'Bilinen bir zemin uzunluğu girin',
    knownLengthHelp: 'Zeminde iki nokta arasındaki mesafeyi girin ve fotoğrafta işaretleyin.',
    lengthCmLabel: 'Uzunluk (cm)',
    markTwoPointsBtn: 'İki nokta işaretle',
    cameraHeightSummary: 'Kamera yüksekliği kullan',
    cameraHeightHelp: 'Fotoğrafı çekerken kameranın yerden yüksekliğini girin.',
    cameraHeightLabel: 'Kamera yüksekliği (cm)',
    applyCameraHeightBtn: 'Kamera yüksekliğini uygula',
    scaleFitHint: 'Perspektif, halıyı görünüme sığdırmak için küçülttü.',
    clearReferenceBtn: 'Referansı temizle',
    foregroundTitle: 'Ön plan nesneleri',
    detectBtn: 'Zemini ve nesneleri algıla',
    editMoveBtn: 'Taşı',
    editProtectBtn: 'Koru',
    editEraseBtn: 'Sil',
    brushSizeLabel: 'Fırça boyutu',
    resetMaskBtn: 'Maske düzenlemelerini sıfırla',
    pictureSlotPrefix: 'Tablo',
    readyRug: 'Yerleştirmek için halıyı sürükleyin',
    readyPicture: 'Yerleştirmek için tabloyu sürükleyin',
    loadedSuffix: 'yüklendi'
  }
};

function t(key) {
  return I18N[state.lang]?.[key] ?? I18N.en[key] ?? key;
}

function productName(product) {
  return state.lang === 'tr' && product?.nameTr ? product.nameTr : (product?.name ?? '');
}

function applyLanguage(lang) {
  state.lang = lang === 'tr' ? 'tr' : 'en';
  document.documentElement.lang = state.lang;
  document.querySelectorAll('.lang-btn').forEach(btn => {
    btn.classList.toggle('selected', btn.dataset.lang === state.lang);
  });
  document.querySelectorAll('[data-i18n]').forEach(el => {
    const key = el.dataset.i18n;
    if (key === 'step2TitleRug' || key === 'step2TitlePicture') {
      el.textContent = state.mode === 'rug' ? t('step2TitleRug') : t('step2TitlePicture');
    } else {
      el.textContent = t(key);
    }
  });
  updatePictureSlotsUI();
  syncWallAngleUI();
  drawProducts();
  if (state.currentPresetId && ROOM_PRESETS[state.currentPresetId]) {
    const preset = ROOM_PRESETS[state.currentPresetId];
    const roomLabel = state.lang === 'tr' ? preset.nameTr : preset.name;
    status.textContent = `${roomLabel} ${t('loadedSuffix')}`;
  }
}

const loadImage = src => new Promise((resolve, reject) => {
  const image = new Image();
  image.onload = () => resolve(image);
  image.onerror = reject;
  image.src = src;
});

function loadCachedImage(src) {
  if (!src) return Promise.reject(new Error('Missing image source'));
  if (imageCache.has(src)) return imageCache.get(src);
  const promise = loadImage(src).catch(err => {
    imageCache.delete(src);
    throw err;
  });
  imageCache.set(src, promise);
  return promise;
}

function getActivePicture() {
  if (!state.pictures.length) return null;
  const idx = Math.max(0, Math.min(state.pictures.length - 1, state.activePictureIndex));
  return state.pictures[idx];
}

function values() {
  return Object.fromEntries(controls.map(id => [id, Number(document.querySelector(`#${id}`).value)]));
}

let lastWallAngleSlider = '';
let lastWallAngleOutput = '';

function syncWallAngleUI(pic = getActivePicture()) {
  const slider = document.querySelector('#wallAngle');
  const output = document.querySelector('#wallAngleOutput');
  if (!slider || !output) return;
  if (!pic) {
    const nextOut = t('wallAngleAutoPrefix');
    if (lastWallAngleSlider !== '0') { slider.value = 0; lastWallAngleSlider = '0'; }
    if (lastWallAngleOutput !== nextOut) { output.value = nextOut; lastWallAngleOutput = nextOut; }
    return;
  }
  const autoYaw = Math.round(wallGeometryAt(pic.x).yaw);
  const activeYaw = pic.wallYaw !== null && pic.wallYaw !== undefined ? Math.round(pic.wallYaw) : autoYaw;
  const nextSlider = String(activeYaw);
  const nextOut = pic.wallYaw !== null && pic.wallYaw !== undefined
    ? `${activeYaw}°`
    : `${t('wallAngleAutoPrefix')} (${autoYaw}°)`;
  if (lastWallAngleSlider !== nextSlider) { slider.value = activeYaw; lastWallAngleSlider = nextSlider; }
  if (lastWallAngleOutput !== nextOut) { output.value = nextOut; lastWallAngleOutput = nextOut; }
}

function syncControlsFromActive() {
  const rotationWrap = document.querySelector('#rotationWrap');
  if (rotationWrap) rotationWrap.style.display = state.mode === 'rug' ? '' : 'none';
  if (state.mode === 'rug') {
    document.querySelector('#scale').value = state.scale;
    document.querySelector('#rotation').value = state.rotation;
    document.querySelector('#perspective').value = state.perspective;
    document.querySelector('#opacity').value = state.opacity;
    document.querySelector('#shadow').value = state.shadow;
  } else {
    const pic = getActivePicture();
    if (pic) {
      pic.rotation = 0;
      document.querySelector('#scale').value = pic.scale;
      document.querySelector('#rotation').value = 0;
      document.querySelector('#perspective').value = pic.perspective;
      document.querySelector('#opacity').value = pic.opacity;
      document.querySelector('#shadow').value = pic.shadow;
    }
    syncWallAngleUI(pic);
  }
  updateOutputs();
}

function fitRoom(image, { skipRender = false } = {}) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const maxDim = 2000;
  const ratio = Math.min(maxDim / Math.max(image.width, image.height), Math.max(1.25, dpr));
  canvas.width = Math.round(image.width * ratio);
  canvas.height = Math.round(image.height * ratio);
  canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
  for (const layer of [productLayer, foregroundLayer, roomLayer, occlusionMask, furnitureMaskLayer, furnitureAoLayer, rugCacheLayer, carpetMaskLayer, floorMaskLayer, windowMaskLayer, manualProtect, manualErase, effectiveFloor]) {
    layer.width = canvas.width;
    layer.height = canvas.height;
  }
  rugCacheKey = '';
  rugCacheFit = 1;
  maskVersion++;
  const roomContext = roomLayer.getContext('2d');
  roomContext.drawImage(image, 0, 0, canvas.width, canvas.height);
  const roomPixels = roomContext.getImageData(0, 0, canvas.width, canvas.height);
  state.roomPixels = roomPixels;
  if (getCachedRugLighting(roomPixels)) {
    state.lightingPending = false;
  } else {
    state.lightingPending = true;
    createRugLightingAsync(roomPixels).then(() => {
      if (state.roomPixels === roomPixels) {
        state.lightingPending = false;
        scheduleRender();
      }
    }).catch(() => {
      if (state.roomPixels === roomPixels) {
        state.lightingPending = false;
      }
    });
  }
  state.placementMask = null;
  state.detectionId++;
  state.cancelDetection?.();
  progressBadge.hidden = true;
  state.floorDirection = 0;
  state.rugFloorHorizon = null;
  state.carpetMask = null;
  clearReference();
  state.placementTouched = false;
  document.querySelector('#detectButton').disabled = false;
  if (state.mode === 'picture') {
    state.x = canvas.width * .5;
    state.y = canvas.height * .8;
    state.cornerOffsets = Array.from({length:4}, () => ({x:0, y:0}));
  }
  resetPlacement({ skipRender });
}

function maskToCanvas(mask, target, color = [255, 255, 255]) {
  const targetContext = target.getContext('2d');
  const image = targetContext.createImageData(canvas.width, canvas.height);

  for (let index = 0; index < mask.length; index++) {
    image.data[index * 4] = color[0];
    image.data[index * 4 + 1] = color[1];
    image.data[index * 4 + 2] = color[2];
    image.data[index * 4 + 3] = mask[index];
  }
  targetContext.putImageData(image, 0, 0);
}

function detectedHorizon(mask) {
  for (let y = 0; y < canvas.height; y++) {
    let count = 0;
    for (let x = 0; x < canvas.width; x++) if (mask[y * canvas.width + x] > 127) count++;
    if (count > canvas.width * .015) return y;
  }
  return Math.round(canvas.height * .43);
}

function wallBaseAt(x, radius = 24) {
  return wallBaseAtCoordinates(x, canvas.width, canvas.height, state.floorMask, state.floorHorizon, radius);
}

function wallGeometryAt(x) {
  return computeWallGeometryAt(x, canvas.width, canvas.height, state.sampleRoom, state.floorMask, state.floorHorizon, state.currentPresetId, state.rugFloorHorizon, state.objectMask, state.wallMask, state.ceilingMask);
}

function rebuildOcclusionMask() {
  const occCtx = occlusionMask.getContext('2d');
  occCtx.clearRect(0, 0, canvas.width, canvas.height);
  // True furniture (sofas, tables, painted protection) always occludes
  occCtx.drawImage(furnitureMaskLayer, 0, 0);
  occCtx.globalCompositeOperation = 'destination-out';
  occCtx.drawImage(manualErase, 0, 0);
  occCtx.globalCompositeOperation = 'source-over';
  occCtx.drawImage(manualProtect, 0, 0);

  // Pre-blur dual-tier furniture ambient occlusion layer (tight leg contact + broad under-furniture canopy)
  const aoCtx = furnitureAoLayer.getContext('2d');
  aoCtx.clearRect(0, 0, canvas.width, canvas.height);
  aoCtx.save();
  if ('filter' in aoCtx) {
    aoCtx.globalAlpha = 0.55;
    aoCtx.filter = `blur(${Math.max(8, Math.round(canvas.width * 0.026))}px)`;
    aoCtx.drawImage(occlusionMask, 0, Math.round(canvas.height * 0.005));
    aoCtx.globalAlpha = 0.85;
    aoCtx.filter = `blur(${Math.max(3, Math.round(canvas.width * 0.006))}px)`;
    aoCtx.drawImage(occlusionMask, 0, 0);
  } else {
    aoCtx.drawImage(occlusionMask, 0, 0);
  }
  aoCtx.filter = 'none';
  aoCtx.globalAlpha = 1;
  aoCtx.globalCompositeOperation = 'source-in';
  aoCtx.fillStyle = '#0c0a08';
  aoCtx.fillRect(0, 0, canvas.width, canvas.height);
  aoCtx.restore();

  // Erase can also restore floor incorrectly excluded by segmentation.
  const support = effectiveFloor.getContext('2d');
  support.clearRect(0, 0, canvas.width, canvas.height);
  support.drawImage(floorMaskLayer, 0, 0);
  support.drawImage(manualErase, 0, 0);

  // If user selected 'under existing carpet', composite the existing carpet over the rug
  if (state.rugCarpetLayering === 'under') {
    occCtx.drawImage(carpetMaskLayer, 0, 0);
  }

  // Pre-composite feathered foreground layer once per mask change (avoids per-frame full-canvas blur)
  const fgCtx = foregroundLayer.getContext('2d');
  fgCtx.clearRect(0, 0, canvas.width, canvas.height);
  fgCtx.drawImage(roomLayer, 0, 0);
  fgCtx.save();
  fgCtx.globalCompositeOperation = 'destination-in';
  if ('filter' in fgCtx) {
    fgCtx.filter = 'blur(0.35px)';
  }
  fgCtx.drawImage(occlusionMask, 0, 0);
  fgCtx.restore();

  maskVersion++;
  if (!state.painting) updatePlacementMask();
}

function updatePlacementMask() {
  if (!state.floorMask) { state.placementMask = null; return; }
  // Sample only when the scene or the edits change, never on a rug drag.
  const {width, height} = canvas;
  const floor = effectiveFloor.getContext('2d').getImageData(0,0,width,height).data;
  const blocked = occlusionMask.getContext('2d').getImageData(0,0,width,height).data;
  const visible = new Uint8ClampedArray(width * height);
  for (let i = 0, a = 3; i < visible.length; i++, a += 4) {
    visible[i] = blocked[a] < 128 ? floor[a] : 0;
  }
  state.placementMask = visible;
}

function scaleMaskArray(mask, srcW, srcH, dstW, dstH) {
  if (!mask || (srcW === dstW && srcH === dstH)) return mask;
  const srcCanvas = makeCanvas();
  srcCanvas.width = srcW;
  srcCanvas.height = srcH;
  const srcCtx = srcCanvas.getContext('2d');
  const imgData = srcCtx.createImageData(srcW, srcH);
  for (let i = 0; i < mask.length; i++) {
    imgData.data[i * 4 + 3] = mask[i];
  }
  srcCtx.putImageData(imgData, 0, 0);
  const dstCanvas = makeCanvas();
  dstCanvas.width = dstW;
  dstCanvas.height = dstH;
  const dstCtx = dstCanvas.getContext('2d');
  dstCtx.drawImage(srcCanvas, 0, 0, dstW, dstH);
  const scaledData = dstCtx.getImageData(0, 0, dstW, dstH).data;
  const out = new Uint8ClampedArray(dstW * dstH);
  for (let i = 0; i < out.length; i++) out[i] = scaledData[i * 4 + 3];
  return out;
}

function applyDetection(result, preview = false) {
  const srcW = result.width || canvas.width;
  const srcH = result.height || canvas.height;
  const mask = scaleMaskArray(result.mask, srcW, srcH, canvas.width, canvas.height);
  const carpets = scaleMaskArray(result.carpets, srcW, srcH, canvas.width, canvas.height);
  const objects = scaleMaskArray(result.objects, srcW, srcH, canvas.width, canvas.height);
  const windows = result.windows ? scaleMaskArray(result.windows, srcW, srcH, canvas.width, canvas.height) : null;
  const walls = result.walls ? scaleMaskArray(result.walls, srcW, srcH, canvas.width, canvas.height) : null;
  const ceiling = result.ceiling ? scaleMaskArray(result.ceiling, srcW, srcH, canvas.width, canvas.height) : null;
  const doors = result.doors ? scaleMaskArray(result.doors, srcW, srcH, canvas.width, canvas.height) : null;
  state.floorMask = mask;
  state.carpetMask = carpets;
  state.objectMask = objects;
  state.windowMask = windows;
  state.wallMask = walls;
  state.ceilingMask = ceiling;
  state.doorMask = doors;
  state.floorHorizon = detectedHorizon(mask);
  maskToCanvas(mask, floorMaskLayer);
  maskToCanvas(objects, furnitureMaskLayer, [213, 45, 79]);
  maskToCanvas(carpets, carpetMaskLayer, [213, 45, 79]);
  if (windows) {
    maskToCanvas(windows, windowMaskLayer, [0, 150, 255]);
  } else {
    windowMaskLayer.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  }
  rebuildOcclusionMask();
  const mayPlace = !state.placementTouched && !state.dragging && !state.rotating && state.dragCorner < 0;
  if (!state.currentPresetId && (mayPlace || state.cameraHeightCm !== null)) {
    const camera = estimateCamera({ roomPixels: state.roomPixels, floorMask: mask,
      objects, carpets, wallMask: walls, ceilingMask: ceiling });
    state.rugFloorHorizon = camera.horizon;
    if (mayPlace) {
      state.floorDirection = camera.direction;
      // Start from the same reference position for preview and final analysis.
      // Otherwise a temporary hole in the first mask can displace the final rug.
      state.x = canvas.width * .5;
      state.y = canvas.height * .8;
    }
    updateReference();
  }
  if (mayPlace) constrainRugPosition();
}

async function detectScene(useCache = false) {
  if (!state.roomPixels) return;
  const detectionStatus = document.querySelector('#detectionStatus');
  const detectButton = document.querySelector('#detectButton');
  detectButton.disabled = true;
  const id = ++state.detectionId;
  const current = () => id === state.detectionId;
  const cached = useCache === true && presetMasks.get(state.currentPresetId);
  if (cached) {
    applyDetection(cached);
    detectButton.disabled = false;
    detectionStatus.textContent = 'Floor and furniture masks restored for this room.';
    render();
    return;
  }
  const showProgress = text => {
    detectionStatus.textContent = text;
    progressBadge.textContent = text;
    progressBadge.hidden = false;
  };
  showProgress('Finding the floor and furniture…');
  render();
  const detScale = Math.min(1, 1200 / Math.max(canvas.width, canvas.height));
  const detW = Math.round(canvas.width * detScale);
  const detH = Math.round(canvas.height * detScale);
  let pixels;
  if (detScale < 1) {
    const detCanvas = makeCanvas();
    detCanvas.width = detW;
    detCanvas.height = detH;
    detCanvas.getContext('2d').drawImage(roomLayer, 0, 0, detW, detH);
    pixels = new Uint8ClampedArray(detCanvas.getContext('2d').getImageData(0, 0, detW, detH).data);
  } else {
    pixels = new Uint8ClampedArray(state.roomPixels.data);
  }
  try {
    const worker = state.detector ??= new Worker('detection-worker.js?v=34', { type: 'module' });
    let result = await new Promise((resolve, reject) => {
      state.cancelDetection = () => {
        worker.terminate();
        state.detector = null;
        cleanup();
        resolve(null);
      };
      const cleanup = () => {
        state.cancelDetection = null;
        worker.removeEventListener('message', receive);
        worker.removeEventListener('error', fail);
      };
      function fail(event) {
        cleanup();
        if (state.detector === worker) state.detector = null;
        reject(new Error(event.message || 'Detector failed to start'));
      }
      function receive({data}) {
        if (data.id !== id) return;
        if (data.type === 'preview') {
          if (current() && !state.floorMask) {
            applyDetection({ ...data, width: detW, height: detH }, true);
            render();
          }
          return;
        }
        if (data.type === 'progress') {
          if (current()) showProgress(data.text);
          return;
        }
        cleanup();
        if (data.type === 'complete') resolve(data);
        else reject(new Error(data.message));
      }
      worker.addEventListener('message', receive);
      worker.addEventListener('error', fail);
      worker.postMessage({ id, pixels, width: detW, height: detH }, [pixels.buffer]);
    });
    if (!current()) return;
    if (result) result = { ...result, width: detW, height: detH };
    if (state.currentPresetId) presetMasks.set(state.currentPresetId, result);
    applyDetection(result);
    if (state.mode === 'picture') {
      const placedSoFar = [];
      state.pictures.forEach(pic => {
        if (!pic.placementTouched) {
          placePictureOnClearWall(pic, placedSoFar);
          placedSoFar.push(pic);
        }
      });
    }
    detectionStatus.textContent = state.mode === 'rug'
      ? 'Floor and foreground objects detected. Drag the rug toward the back to see it shrink.'
      : 'Wall boundary and foreground objects detected. Wall pictures adapt to the wall plane.';
    render();
  } catch (error) {
    if (!current()) return;
    detectionStatus.textContent = `Automatic detection unavailable: ${error.message}. Manual Protect still works.`;
  } finally {
    if (current()) {
      progressBadge.hidden = true;
      detectButton.disabled = false;
      render();
    }
  }
}

function fillMaskPolygon(points, target = occlusionMask, color = '#d52d4f') {
  const maskContext = target.getContext('2d');
  maskContext.fillStyle = color;
  maskContext.beginPath();
  maskContext.moveTo(points[0][0] * canvas.width / 1200, points[0][1] * canvas.height / 800);
  points.slice(1).forEach(([x, y]) => maskContext.lineTo(x * canvas.width / 1200, y * canvas.height / 800));
  maskContext.closePath();
  maskContext.fill();
}

function applySampleOcclusionPreset() {
  furnitureMaskLayer.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  carpetMaskLayer.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  windowMaskLayer.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);

  // Reference coordinates for the bundled 1200 x 800 living-room photograph.
  const floor = [[170,555],[760,490],[855,498],[1200,593],[1200,800],[177,800]];
  fillMaskPolygon(floor, floorMaskLayer, '#fff');
  const sofa = [[150,425],[486,425],[568,494],[558,548],[367,573],[284,800],[150,800]];
  const bench = [[602,692],[628,626],[649,597],[671,594],[727,605],[741,623],[724,617],[706,635],[677,721]];
  const basket = [[555,488],[637,495],[623,536],[584,538],[579,549],[551,547]];
  for (const shape of [sofa, bench, basket, [[547,546],[553,546],[552,568],[547,568]],
    [[647,489],[668,490],[665,512],[652,510]]]) fillMaskPolygon(shape, furnitureMaskLayer);
  const existingCarpet = [[394,561],[627,507],[913,688],[519,800],[346,800]];
  fillMaskPolygon(existingCarpet, carpetMaskLayer);
  const pixels = floorMaskLayer.getContext('2d').getImageData(0,0,canvas.width,canvas.height).data;
  state.floorMask = new Uint8ClampedArray(canvas.width * canvas.height);
  for (let i = 0; i < state.floorMask.length; i++) state.floorMask[i] = pixels[4*i+3];
  state.floorHorizon = detectedHorizon(state.floorMask);
  document.querySelector('#detectionStatus').textContent = 'Living room preset loaded. Use Detect to run automatic analysis.';

  // Structural & glazing exclusions: ceiling soffit, window headers, corner seam, vent, fireplace, sofa, windows & radiator
  const ceilingSoffit = [[0, 0], [1200, 0], [1200, 195], [858, 242], [770, 246], [386, 210], [235, 185], [145, 125], [0, 125]];
  const winHeader1 = [[386, 200], [770, 240], [770, 280], [386, 248]];
  const winHeader2 = [[858, 185], [1162, 185], [1162, 235], [858, 242]];
  const cornerSeam = [[148, 0], [164, 0], [164, 800], [148, 800]];
  const backLeftCornerSeam = [[226, 0], [236, 0], [236, 800], [226, 800]];
  const backRightCornerSeam = [[852, 0], [864, 0], [864, 800], [852, 800]];
  const vent = [[0, 0], [84, 0], [84, 128], [0, 128]];
  const fireplace = [[0, 608], [118, 608], [118, 800], [0, 800]];
  const sofaBack = [[148, 425], [486, 425], [568, 494], [568, 800], [148, 800]];
  const win1 = [[386, 244], [770, 276], [765, 513], [386, 432]];
  const radiator = [[770, 235], [858, 235], [858, 535], [770, 535]];
  const win2 = [[858, 226], [1162, 188], [1162, 570], [858, 514]];
  state.windowZones = [
    ceilingSoffit,
    winHeader1,
    winHeader2,
    cornerSeam,
    backLeftCornerSeam,
    backRightCornerSeam,
    vent,
    fireplace,
    sofaBack,
    win1,
    radiator,
    win2
  ];
  for (const poly of [ceilingSoffit, winHeader1, winHeader2, cornerSeam, backLeftCornerSeam, backRightCornerSeam, vent, fireplace, win1, radiator, win2]) {
    fillMaskPolygon(poly, windowMaskLayer, '#0096ff');
  }

  rebuildOcclusionMask();
}

function autoAlignToRoom(announce = true) {
  if (!state.roomPixels) return;
  if (state.mode === 'picture') {
    autoAlignPictureToWall(announce);
    return;
  }
  if (!state.currentPresetId && state.floorMask) {
    const camera = estimateCamera({ roomPixels: state.roomPixels, floorMask: state.floorMask,
      objects: state.objectMask, carpets: state.carpetMask });
    state.rugFloorHorizon = camera.horizon;
    state.floorDirection = camera.direction;
    updateReference();
    state.rotation = 0;
    state.cornerOffsets = Array.from({length:4}, () => ({x:0,y:0}));
    constrainRugPosition();
    syncControlsFromActive();
    render();
    if (announce) status.textContent = 'Aligned to the estimated floor plane.';
    return;
  }
  const pixels = state.roomPixels.data;
  const width = canvas.width;
  const height = canvas.height;
  const histogram = new Float64Array(180);
  const luminance = index => .2126 * pixels[index] + .7152 * pixels[index + 1] + .0722 * pixels[index + 2];
  for (let y = Math.max(2, Math.round((state.floorHorizon ?? height * .43) + 8)); y < height - 2; y += 3) {
    for (let x = 2; x < width - 2; x += 3) {
      const pixel = y * width + x;
      if (state.floorMask && state.floorMask[pixel] < 128) continue;
      const gx = luminance((pixel + 1) * 4) - luminance((pixel - 1) * 4);
      const gy = luminance((pixel + width) * 4) - luminance((pixel - width) * 4);
      const magnitude = Math.hypot(gx, gy);
      if (magnitude < 18) continue;
      let lineAngle = Math.atan2(gy, gx) * 180 / Math.PI + 90;
      while (lineAngle >= 90) lineAngle -= 180;
      while (lineAngle < -90) lineAngle += 180;
      if (Math.abs(lineAngle) < 12 || Math.abs(lineAngle) > 78) continue;
      histogram[Math.round(lineAngle + 90) % 180] += Math.min(180, magnitude);
    }
  }
  let bestIndex = -1;
  let bestScore = 0;
  for (let index = 0; index < histogram.length; index++) {
    let score = 0;
    for (let offset = -3; offset <= 3; offset++) score += histogram[(index + offset + 180) % 180];
    if (score > bestScore) { bestScore = score; bestIndex = index; }
  }
  if (bestIndex < 0 || bestScore < 100) {
    if (announce) status.textContent = 'No reliable floor direction found. Use rotation or corner handles.';
    return;
  }
  const floorLineAngle = bestIndex - 90;
  let direction = floorLineAngle;
  while (direction > 90) direction -= 180;
  while (direction < -90) direction += 180;
  state.floorDirection = Math.max(-28, Math.min(28, direction));
  state.rotation = 0;
  state.cornerOffsets = Array.from({length: 4}, () => ({x: 0, y: 0}));
  syncControlsFromActive();
  render();
  if (announce) status.textContent = `Perspective aligned to the floor (${Math.round(state.floorDirection)}° convergence).`;
}

function autoAlignPictureToWall(announce = true) {
  const pic = getActivePicture();
  if (pic) {
    pic.rotation = 0;
    pic.wallYaw = null;
    pic.cornerOffsets = Array.from({length: 4}, () => ({x: 0, y: 0}));
  }
  syncControlsFromActive();
  render();
  if (announce) status.textContent = 'Picture aligned to the detected wall plane.';
}

function placePictureOnClearWall(pic = getActivePicture(), existingList = null) {
  if (!pic) return;
  pic.fit = 1;
  const rect = computePictureRect(pic, { ignoreFit: true });
  const winData = windowMaskLayer.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const occData = occlusionMask.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const otherPics = (existingList ?? state.pictures.filter(p => p !== pic)).map(p => ({
    ...p,
    rect: p.rect ?? computePictureRect(p)
  }));
  const pos = findClearWallPosition({
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    rect,
    isSampleRoom: state.sampleRoom,
    floorMask: state.floorMask,
    floorHorizon: state.floorHorizon,
    cameraHorizon: state.rugFloorHorizon,
    windowZones: state.windowZones,
    windowMaskData: winData,
    occlusionMaskData: occData,
    existingPictures: otherPics,
    product: pic.product,
    presetId: state.currentPresetId,
    wallMask: state.wallMask,
    ceilingMask: state.ceilingMask,
    doorMask: state.doorMask,
    objectMask: state.objectMask
  });
  pic.x = pos.x;
  pic.y = pos.y;
  constrainPicturePosition(pic);
  pic.rect = computePictureRect(pic);
}

function resetPlacement(options = {}) {
  const skipRender = Boolean(options && options.skipRender);
  state.selected = true;
  if (state.mode === 'rug') state.placementTouched = false;

  if (state.mode === 'rug') {
    const initial = ROOM_PRESETS[state.currentPresetId]?.rugInitial;
    state.x = canvas.width * (initial?.x ?? .5);
    state.y = canvas.height * (initial?.y ?? .8);
    state.scale = initial?.scale ?? 100;
    state.rotation = initial?.rotation ?? 0;
    state.perspective = initial?.perspective ?? 65;
    updateReference();
    state.opacity = 100;
    state.shadow = 35;
    state.cornerOffsets = Array.from({length: 4}, () => ({x: 0, y: 0}));
    if (!skipRender) constrainRugPosition();
  } else {
    const placedSoFar = [];
    state.pictures.forEach(pic => {
      pic.scale = 100;
      pic.fit = 1;
      pic.rotation = 0;
      pic.perspective = 100;
      pic.opacity = 96;
      pic.shadow = 35;
      pic.wallYaw = null;
      pic._lastAutoYaw = undefined;
      pic.cornerOffsets = Array.from({length: 4}, () => ({x: 0, y: 0}));
      pic.placementTouched = false;
      if (!skipRender) {
        placePictureOnClearWall(pic, placedSoFar);
        placedSoFar.push(pic);
      }
    });
  }

  syncControlsFromActive();
  if (!skipRender) render();
}

function computeRugRect(x = state.x, y = state.y) {
  if (!state.rugProduct || !state.rugImage) return null;
  return computeProductDimensions({
    mode: 'rug',
    product: state.rugProduct,
    scaleValue: state.scale * state.roomScale,
    perspectiveValue: state.perspective,
    x,
    y,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    floorHorizon: state.rugFloorHorizon
  });
}

function computeRugProjection(x = state.x, y = state.y) {
  const rect = computeRugRect(x, y);
  return calculateRugProjection({
    product: state.rugProduct,
    rect,
    scale: state.scale,
    rotation: state.rotation,
    perspective: state.perspective,
    x,
    y,
    cornerOffsets: state.cornerOffsets,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    floorDirection: state.floorDirection,
    floorHorizon: state.rugFloorHorizon
  });
}

function computeRugQuad(x = state.x, y = state.y) {
  return computeRugProjection(x, y)?.quad ?? null;
}

function computePictureRect(pic, { ignoreFit = false } = {}) {
  if (!pic || !pic.product || !pic.productImage) return null;
  const fit = ignoreFit ? 1 : (pic.fit ?? 1);
  const dims = computeProductDimensions({
    mode: 'picture',
    product: pic.product,
    scaleValue: pic.scale * fit,
    perspectiveValue: pic.perspective,
    x: pic.x,
    y: pic.y,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    isSampleRoom: state.sampleRoom,
    floorMask: state.floorMask,
    floorHorizon: state.floorHorizon,
    cameraHorizon: state.rugFloorHorizon,
    presetId: state.currentPresetId,
    objectMask: state.objectMask,
    wallMask: state.wallMask,
    ceilingMask: state.ceilingMask
  });
  if (!dims) return null;
  return {
    ...dims,
    rotation: pic.rotation * Math.PI / 180
  };
}

function computePictureQuad(pic) {
  const rect = computePictureRect(pic);
  if (!rect) return null;
  return calculateProductQuad({
    mode: 'picture',
    product: pic.product,
    rect,
    scale: pic.scale,
    rotation: pic.rotation,
    perspective: pic.perspective,
    x: pic.x,
    y: pic.y,
    cornerOffsets: pic.cornerOffsets,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    isSampleRoom: state.sampleRoom,
    floorMask: state.floorMask,
    floorHorizon: state.floorHorizon,
    cameraHorizon: state.rugFloorHorizon,
    presetId: state.currentPresetId,
    wallYawOverride: pic.wallYaw ?? null
  });
}

function bilinear(quad, u, v) {
  const top = { x: quad[0].x + (quad[1].x - quad[0].x) * u, y: quad[0].y + (quad[1].y - quad[0].y) * u };
  const bottom = { x: quad[3].x + (quad[2].x - quad[3].x) * u, y: quad[3].y + (quad[2].y - quad[3].y) * u };
  return { x: top.x + (bottom.x - top.x) * v, y: top.y + (bottom.y - top.y) * v };
}

function drawImageTriangle(image, source, destination, target = ctx) {
  const [s0, s1, s2] = source;
  const [d0, d1, d2] = destination;
  const denominator = s0.x * (s1.y - s2.y) + s1.x * (s2.y - s0.y) + s2.x * (s0.y - s1.y);
  if (Math.abs(denominator) < 1e-6) return;
  const a = (d0.x * (s1.y - s2.y) + d1.x * (s2.y - s0.y) + d2.x * (s0.y - s1.y)) / denominator;
  const c = (d0.x * (s2.x - s1.x) + d1.x * (s0.x - s2.x) + d2.x * (s1.x - s0.x)) / denominator;
  const e = (d0.x * (s1.x * s2.y - s2.x * s1.y) + d1.x * (s2.x * s0.y - s0.x * s2.y) + d2.x * (s0.x * s1.y - s1.x * s0.y)) / denominator;
  const b = (d0.y * (s1.y - s2.y) + d1.y * (s2.y - s0.y) + d2.y * (s0.y - s1.y)) / denominator;
  const d = (d0.y * (s2.x - s1.x) + d1.y * (s0.x - s2.x) + d2.y * (s1.x - s0.x)) / denominator;
  const f = (d0.y * (s1.x * s2.y - s2.x * s1.y) + d1.y * (s2.x * s0.y - s0.x * s2.y) + d2.y * (s0.x * s1.y - s1.x * s0.y)) / denominator;
  target.save();
  target.beginPath();
  target.moveTo(d0.x, d0.y);
  target.lineTo(d1.x, d1.y);
  target.lineTo(d2.x, d2.y);
  target.closePath();
  target.clip();
  target.setTransform(a, b, c, d, e, f);
  target.drawImage(image, 0, 0);
  target.restore();
}

function drawImageQuad(image, quad, target = ctx) {
  const columns = 16;
  const rows = 24;
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      const u0 = column / columns;
      const u1 = (column + 1) / columns;
      const v0 = row / rows;
      const v1 = (row + 1) / rows;
      const s00 = { x: image.width * u0, y: image.height * v0 };
      const s10 = { x: image.width * u1, y: image.height * v0 };
      const s11 = { x: image.width * u1, y: image.height * v1 };
      const s01 = { x: image.width * u0, y: image.height * v1 };
      const d00 = bilinear(quad, u0, v0);
      const d10 = bilinear(quad, u1, v0);
      const d11 = bilinear(quad, u1, v1);
      const d01 = bilinear(quad, u0, v1);
      drawImageTriangle(image, [s00, s10, s11], [d00, d10, d11], target);
      drawImageTriangle(image, [s00, s11, s01], [d00, d11, d01], target);
    }
  }
}

function drawWallPictureShadow(quad, strength, yaw = 0, lightDir = [0, 1], targetCtx = ctx) {
  if (!quad || strength <= 0) return;
  const shadowAlpha = 0.35 * Math.max(0.1, strength);

  // Directional shadow combining wall angle with dominant room light direction
  const yawRad = (yaw || 0) * Math.PI / 180;
  const [ldx = 0, ldy = 1] = lightDir || [0, 1];
  const scaleFactor = Math.max(0.6, canvas.width / 1200);
  const offsetX = (-Math.sin(yawRad) * 4 + ldx * 6 + 1.5) * scaleFactor;
  const offsetY = (Math.cos(yawRad) * 3.5 + Math.max(0.25, ldy) * 5) * scaleFactor;

  const blur1 = Math.max(3, canvas.width * 0.007);
  const blur2 = Math.max(1.2, canvas.width * 0.002);
  const pad = Math.ceil(blur1 * 3);

  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const pt of quad) {
    for (const mul of [0.42, 1.5]) {
      const sx = pt.x + offsetX * mul;
      const sy = pt.y + offsetY * mul;
      if (sx < minX) minX = sx;
      if (sy < minY) minY = sy;
      if (sx > maxX) maxX = sx;
      if (sy > maxY) maxY = sy;
    }
  }

  const cropX = Math.max(0, Math.floor(minX - pad));
  const cropY = Math.max(0, Math.floor(minY - pad));
  const cropRight = Math.min(canvas.width, Math.ceil(maxX + pad));
  const cropBottom = Math.min(canvas.height, Math.ceil(maxY + pad));
  const cropW = cropRight - cropX;
  const cropH = cropBottom - cropY;
  if (cropW <= 0 || cropH <= 0) return;

  if (shadowScratch.width < cropW) shadowScratch.width = cropW;
  if (shadowScratch.height < cropH) shadowScratch.height = cropH;
  const sCtx = shadowScratch.getContext('2d');
  sCtx.clearRect(0, 0, Math.min(shadowScratch.width, cropW + 4), Math.min(shadowScratch.height, cropH + 4));

  sCtx.save();

  // Layer 1: Soft ambient wall occlusion shadow
  sCtx.filter = `blur(${blur1}px)`;
  sCtx.fillStyle = `rgba(18, 16, 14, ${shadowAlpha * 0.65})`;
  sCtx.beginPath();
  sCtx.moveTo(quad[0].x + offsetX * 1.5 - cropX, quad[0].y + offsetY * 1.5 - cropY);
  for (let i = 1; i < quad.length; i++) {
    sCtx.lineTo(quad[i].x + offsetX * 1.5 - cropX, quad[i].y + offsetY * 1.5 - cropY);
  }
  sCtx.closePath();
  sCtx.fill();

  // Layer 2: Tight wall-crease contact umbra right behind backQuad
  sCtx.filter = `blur(${blur2}px)`;
  sCtx.fillStyle = `rgba(10, 8, 6, ${shadowAlpha * 0.95})`;
  sCtx.beginPath();
  sCtx.moveTo(quad[0].x + offsetX * 0.42 - cropX, quad[0].y + offsetY * 0.45 - cropY);
  for (let i = 1; i < quad.length; i++) {
    sCtx.lineTo(quad[i].x + offsetX * 0.42 - cropX, quad[i].y + offsetY * 0.45 - cropY);
  }
  sCtx.closePath();
  sCtx.fill();

  sCtx.restore();

  targetCtx.drawImage(shadowScratch, 0, 0, cropW, cropH, cropX, cropY, cropW, cropH);
}

function getPictureCacheBounds(frameGeometry, strength, lightDir) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const pt of frameGeometry.frontQuad) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  for (const pt of frameGeometry.backQuad) {
    if (pt.x < minX) minX = pt.x;
    if (pt.y < minY) minY = pt.y;
    if (pt.x > maxX) maxX = pt.x;
    if (pt.y > maxY) maxY = pt.y;
  }
  minX -= 4;
  minY -= 4;
  maxX += 4;
  maxY += 4;
  if (strength > 0) {
    const yawRad = (frameGeometry.yaw || 0) * Math.PI / 180;
    const [ldx = 0, ldy = 1] = lightDir || [0, 1];
    const scaleFactor = Math.max(0.6, canvas.width / 1200);
    const offsetX = (-Math.sin(yawRad) * 4 + ldx * 6 + 1.5) * scaleFactor;
    const offsetY = (Math.cos(yawRad) * 3.5 + Math.max(0.25, ldy) * 5) * scaleFactor;
    const pad = Math.ceil(Math.max(3, canvas.width * 0.007) * 3) + 2;
    for (const pt of frameGeometry.backQuad) {
      for (const mul of [0.42, 1.5]) {
        const sx = pt.x + offsetX * mul;
        const sy = pt.y + offsetY * mul;
        if (sx - pad < minX) minX = sx - pad;
        if (sy - pad < minY) minY = sy - pad;
        if (sx + pad > maxX) maxX = sx + pad;
        if (sy + pad > maxY) maxY = sy + pad;
      }
    }
  }
  const x = Math.max(0, Math.floor(minX));
  const y = Math.max(0, Math.floor(minY));
  const right = Math.min(canvas.width, Math.ceil(maxX));
  const bottom = Math.min(canvas.height, Math.ceil(maxY));
  return { x, y, width: right - x, height: bottom - y };
}

function applyRoomLighting(layerContext) {
  if (!state.roomPixels) return;
  const productPixels = layerContext.getImageData(0, 0, canvas.width, canvas.height);
  const product = productPixels.data;
  const room = state.roomPixels.data;
  for (let index = 0; index < product.length; index += 4) {
    if (!product[index + 3]) continue;
    const luminance = .2126 * room[index] + .7152 * room[index + 1] + .0722 * room[index + 2];
    const illumination = Math.max(.48, Math.min(1.18, luminance / 178));
    const shading = .64 + .36 * illumination;
    const roomAverage = Math.max(1, (room[index] + room[index + 1] + room[index + 2]) / 3);
    product[index] = Math.min(255, product[index] * shading * (.94 + .06 * room[index] / roomAverage));
    product[index + 1] = Math.min(255, product[index + 1] * shading * (.94 + .06 * room[index + 1] / roomAverage));
    product[index + 2] = Math.min(255, product[index + 2] * shading * (.94 + .06 * room[index + 2] / roomAverage));
  }
  layerContext.putImageData(productPixels, 0, 0);
}

function compositeForeground() {
  ctx.drawImage(foregroundLayer, 0, 0);
  if (state.editMode === 'protect' || state.editMode === 'unprotect') {
    ctx.save();
    ctx.globalAlpha = .34;
    ctx.drawImage(occlusionMask, 0, 0);
    ctx.restore();
  }
}

function drawCornerHandles(quad) {
  if (!state.selected || state.editMode !== 'corners' || state.exporting) return;
  ctx.save();
  ctx.setLineDash([7, 6]);
  ctx.lineWidth = 2;
  ctx.strokeStyle = 'rgba(255,255,255,.95)';
  ctx.beginPath();
  ctx.moveTo(quad[0].x, quad[0].y);
  quad.slice(1).forEach(point => ctx.lineTo(point.x, point.y));
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
  quad.forEach((point, index) => {
    ctx.beginPath();
    ctx.arc(point.x, point.y, 10, 0, Math.PI * 2);
    ctx.fillStyle = '#fff';
    ctx.fill();
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#9e2a2b';
    ctx.stroke();
    ctx.fillStyle = '#171717';
    ctx.font = 'bold 10px system-ui';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(index + 1), point.x, point.y + .5);
  });
  ctx.restore();
}

function rotationHandle(quad, centerX, centerY) {
  if (!quad) return null;
  const top = {
    x: (quad[0].x + quad[1].x) / 2,
    y: (quad[0].y + quad[1].y) / 2
  };
  const dx = top.x - centerX;
  const dy = top.y - centerY;
  const length = Math.max(1, Math.hypot(dx, dy));
  return { anchor: top, x: top.x + dx / length * 42, y: top.y + dy / length * 42 };
}

function drawRotationHandle(quad, centerX, centerY) {
  if (state.mode === 'picture' || !state.selected || state.editMode !== 'move' || state.exporting) return;
  const handle = rotationHandle(quad, centerX, centerY);
  if (!handle) return;
  ctx.save();
  ctx.lineWidth = 3;
  ctx.strokeStyle = 'rgba(255,255,255,.95)';
  ctx.beginPath();
  ctx.moveTo(handle.anchor.x, handle.anchor.y);
  ctx.lineTo(handle.x, handle.y);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(handle.x, handle.y, 16, 0, Math.PI * 2);
  ctx.fillStyle = '#fff';
  ctx.fill();
  ctx.lineWidth = 4;
  ctx.strokeStyle = '#9e2a2b';
  ctx.stroke();
  ctx.fillStyle = '#171717';
  ctx.font = 'bold 18px system-ui';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText('↻', handle.x, handle.y - 1);
  ctx.restore();
}

function render() {
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  if (!state.room) {
    ctx.fillStyle = '#d9d3ca';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    return;
  }
  ctx.drawImage(state.room, 0, 0, canvas.width, canvas.height);
  if (state.comparing) return;

  // 1. Render Rug (on floor plane, cached when static during picture edits)
  const waitingForFloor = !state.floorMask && !progressBadge.hidden;
  document.querySelector('#downloadButton').disabled = waitingForFloor;
  const light = state.roomPixels
    ? (getCachedRugLighting(state.roomPixels) ?? fastAmbientLight(state.roomPixels))
    : null;
  let projectionFit = 1;
  if (state.rugProduct && state.rugImage && !waitingForFloor) {
    const cornerKey = state.cornerOffsets.map(c => `${c.x},${c.y}`).join(';');
    const nextRugKey = `${state.rugProduct.id}|${getObjectId(state.rugImage)}|${getObjectId(light)}|${state.x}|${state.y}|${state.scale}|${state.rotation}|${state.perspective}|${state.opacity}|${state.shadow}|${state.rugCarpetLayering}|${state.roomScale}|${state.floorDirection}|${state.rugFloorHorizon}|${state.floorMask ? 1 : 0}|${maskVersion}|${cornerKey}|${canvas.width}x${canvas.height}`;
    if (rugCacheKey !== nextRugKey) {
      const rugCtx = rugCacheLayer.getContext('2d');
      rugCtx.clearRect(0, 0, rugCacheLayer.width, rugCacheLayer.height);
      const projection = computeRugProjection();
      if (projection) {
        rugCacheFit = projection.fit;
        drawRug(rugCtx, {
          image: state.rugImage,
          quad: projection.quad,
          roomPixels: state.roomPixels,
          floorMaskLayer: state.floorMask ? effectiveFloor : null,
          furnitureAoLayer,
          light,
          opacity: state.opacity / 100,
          shadow: state.shadow / 100
        });
      } else {
        rugCacheFit = 1;
      }
      rugCacheKey = nextRugKey;
    }
    projectionFit = rugCacheFit;
    ctx.drawImage(rugCacheLayer, 0, 0);
  }
  scaleFitHint.hidden = !(hasReference() && projectionFit < 1);

  // 2. Render Wall Pictures (up to 3, caching stationary pictures tightly)
  const interactingPicIdx = (state.mode === 'picture' && (state.dragging || state.rotating || state.dragCorner >= 0))
    ? state.activePictureIndex
    : -1;
  for (let i = 0; i < state.pictures.length; i++) {
    const pic = state.pictures[i];
    if (!pic.product || !pic.productImage) continue;

    if (i === interactingPicIdx || state.exporting) {
      pic._cacheKey = '';
      const rect = computePictureRect(pic);
      if (!rect) continue;
      pic.rect = rect;
      const frameGeometry = calculatePictureFrameGeometry({
        product: pic.product,
        rect,
        scale: pic.scale,
        rotation: pic.rotation,
        x: pic.x,
        y: pic.y,
        cornerOffsets: pic.cornerOffsets,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        isSampleRoom: state.sampleRoom,
        floorMask: state.floorMask,
        floorHorizon: state.floorHorizon,
        cameraHorizon: state.rugFloorHorizon,
        presetId: state.currentPresetId,
        wallYawOverride: pic.wallYaw ?? null,
        depthCm: 2.2,
        objectMask: state.objectMask,
        wallMask: state.wallMask,
        ceilingMask: state.ceilingMask
      });
      if (!frameGeometry) continue;
      drawWallPictureShadow(
        frameGeometry.backQuad,
        pic.shadow / 100,
        frameGeometry.yaw,
        light?.lightDir
      );
      const frameColor = sampleFrameColor(pic.productImage);
      drawWallPicture(ctx, {
        image: pic.productImage,
        quad: frameGeometry.frontQuad,
        roomPixels: state.roomPixels,
        light,
        frameGeometry,
        frameColor,
        opacity: pic.opacity / 100
      });
      continue;
    }

    const picCornerKey = pic.cornerOffsets.map(c => `${c.x},${c.y}`).join(';');
    const nextPicKey = `${pic.product.id}|${getObjectId(pic.productImage)}|${getObjectId(state.room)}|${getObjectId(state.roomPixels)}|${getObjectId(light)}|${pic.x}|${pic.y}|${pic.scale}|${pic.fit ?? 1}|${pic.rotation}|${pic.perspective}|${pic.opacity}|${pic.shadow}|${pic.wallYaw ?? 'auto'}|${state.currentPresetId ?? ''}|${state.sampleRoom ? 1 : 0}|${state.floorHorizon ?? ''}|${state.rugFloorHorizon ?? ''}|${state.floorMask ? 1 : 0}|${maskVersion}|${picCornerKey}|${canvas.width}x${canvas.height}`;
    if (pic._cacheKey === nextPicKey && pic._cacheCanvas && pic._cacheBounds) {
      if (pic._cacheBounds.width > 0 && pic._cacheBounds.height > 0) {
        ctx.drawImage(pic._cacheCanvas, pic._cacheBounds.x, pic._cacheBounds.y);
      }
      continue;
    }

    const rect = computePictureRect(pic);
    if (!rect) continue;
    pic.rect = rect;

    const frameGeometry = calculatePictureFrameGeometry({
      product: pic.product,
      rect,
      scale: pic.scale,
      rotation: pic.rotation,
      x: pic.x,
      y: pic.y,
      cornerOffsets: pic.cornerOffsets,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      isSampleRoom: state.sampleRoom,
      floorMask: state.floorMask,
      floorHorizon: state.floorHorizon,
      cameraHorizon: state.rugFloorHorizon,
      presetId: state.currentPresetId,
      wallYawOverride: pic.wallYaw ?? null,
      depthCm: 2.2,
      objectMask: state.objectMask,
      wallMask: state.wallMask,
      ceilingMask: state.ceilingMask
    });
    if (!frameGeometry) continue;

    const bounds = getPictureCacheBounds(frameGeometry, pic.shadow / 100, light?.lightDir);
    if (bounds.width <= 0 || bounds.height <= 0) continue;
    if (!pic._cacheCanvas) pic._cacheCanvas = makeCanvas();
    if (pic._cacheCanvas.width !== bounds.width) pic._cacheCanvas.width = bounds.width;
    if (pic._cacheCanvas.height !== bounds.height) pic._cacheCanvas.height = bounds.height;
    const cCtx = pic._cacheCanvas.getContext('2d');
    cCtx.clearRect(0, 0, bounds.width, bounds.height);

    const pCtx = productLayer.getContext('2d');
    pCtx.clearRect(bounds.x, bounds.y, bounds.width, bounds.height);
    drawWallPictureShadow(
      frameGeometry.backQuad,
      pic.shadow / 100,
      frameGeometry.yaw,
      light?.lightDir,
      pCtx
    );
    const frameColor = sampleFrameColor(pic.productImage);
    drawWallPicture(pCtx, {
      image: pic.productImage,
      quad: frameGeometry.frontQuad,
      roomPixels: state.roomPixels,
      light,
      frameGeometry,
      frameColor,
      opacity: pic.opacity / 100
    });
    cCtx.drawImage(productLayer, bounds.x, bounds.y, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
    pic._cacheBounds = bounds;
    pic._cacheKey = nextPicKey;
    ctx.drawImage(pic._cacheCanvas, bounds.x, bounds.y);
  }

  // 3. Composite foreground furniture / occluders (sofa, coffee table, manual protect)
  compositeForeground();

  if (state.measuring && !state.exporting) {
    if (state.measureStart) {
      ctx.save();
      ctx.fillStyle = '#9e2a2b';
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(state.measureStart.x, state.measureStart.y, 8, 0, 2 * Math.PI);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }
    return;
  }
  // 4. Draw Transform Handles for active item
  if (state.selected && !(state.mode === 'rug' && waitingForFloor)) {
    if (state.mode === 'rug') {
      const rugQuad = computeRugQuad();
      if (rugQuad) {
        drawCornerHandles(rugQuad);
        drawRotationHandle(rugQuad, state.x, state.y);
      }
    } else {
      const activePic = getActivePicture();
      if (activePic) {
        const picQuad = computePictureQuad(activePic);
        if (picQuad) {
          drawCornerHandles(picQuad);
        }
      }
    }
  }
}

function updateOutputs() {
  const v = values();
  document.querySelector('#scaleOutput').value = `${v.scale}%`;
  document.querySelector('#rotationOutput').value = `${v.rotation}°`;
  document.querySelector('#perspectiveOutput').value = `${v.perspective}%`;
  document.querySelector('#opacityOutput').value = `${v.opacity}%`;
  document.querySelector('#shadowOutput').value = `${v.shadow}%`;
}

function updatePictureSlotsUI() {
  const slotsContainer = document.querySelector('#pictureSlots');
  const slotButtons = slotsContainer.querySelectorAll('.picture-slot');
  const addBtn = document.querySelector('#addPictureButton');
  const removeBtn = document.querySelector('#removePictureButton');

  slotButtons.forEach((btn, idx) => {
    if (idx < state.pictures.length) {
      btn.style.display = '';
      btn.classList.toggle('selected', idx === state.activePictureIndex);
      btn.textContent = `${t('pictureSlotPrefix')} ${idx + 1}`;
    } else {
      btn.style.display = 'none';
      btn.classList.remove('selected');
    }
  });

  addBtn.style.display = state.pictures.length < 3 ? '' : 'none';
  removeBtn.style.display = state.pictures.length >= 1 ? '' : 'none';

  const activePic = getActivePicture();
  if (activePic) {
    status.textContent = `${productName(activePic.product)} · ${activePic.product.widthCm} × ${activePic.product.heightCm} cm (${t('pictureSlotPrefix')} ${state.activePictureIndex + 1} / ${state.pictures.length})`;
    document.querySelectorAll('.product').forEach(b => b.classList.toggle('selected', b.dataset.id === activePic.product.id));
  }
}

async function addPicture(preferredProduct = null) {
  if (state.pictures.length + pendingPictureAdds >= 3) return;
  pendingPictureAdds++;
  try {
    const pictureProducts = state.products.filter(p => p.mode === 'picture');
    const slotOffset = state.pictures.length + pendingPictureAdds - 1;
    const nextProduct = preferredProduct || pictureProducts[slotOffset % pictureProducts.length];
    const nextImage = await loadCachedImage(nextProduct.image);
    if (state.pictures.length >= 3) return;

    const newPic = {
      id: `pic-${Date.now()}`,
      product: nextProduct,
      productImage: nextImage,
      x: 600,
      y: 300,
      scale: 100,
      fit: 1,
      rotation: 0,
      perspective: 100,
      opacity: 96,
      shadow: 35,
      wallYaw: null,
      cornerOffsets: Array.from({length: 4}, () => ({x: 0, y: 0})),
      placementTouched: false
    };

    placePictureOnClearWall(newPic);
    state.pictures.push(newPic);
    state.activePictureIndex = state.pictures.length - 1;
    state.selected = true;

    updatePictureSlotsUI();
    syncControlsFromActive();
    render();
  } finally {
    pendingPictureAdds = Math.max(0, pendingPictureAdds - 1);
  }
}

function removeActivePicture() {
  if (!state.pictures.length) return;
  state.pictures.splice(state.activePictureIndex, 1);
  if (state.activePictureIndex >= state.pictures.length) {
    state.activePictureIndex = Math.max(0, state.pictures.length - 1);
  }
  updatePictureSlotsUI();
  syncControlsFromActive();
  render();
}

async function selectProduct(product) {
  if (state.mode === 'rug') {
    const id = ++rugRequest;
    const image = await loadCachedImage(product.image);
    if (id !== rugRequest || state.mode !== 'rug') return;
    state.rugProduct = product;
    state.rugImage = image;
    if (!state.placementTouched) constrainRugPosition();
    status.textContent = `${productName(product)} · ${product.widthCm} × ${product.heightCm} cm`;
  } else {
    let pic = getActivePicture();
    if (!pic) {
      await addPicture(product);
      return;
    }
    const id = ++pictureRequest;
    const targetPic = pic;
    const image = await loadCachedImage(product.image);
    if (id !== pictureRequest || state.mode !== 'picture' || !state.pictures.includes(targetPic)) return;
    targetPic.product = product;
    targetPic.productImage = image;
    targetPic.fit = 1;
    constrainPicturePosition(targetPic);
    syncWallAngleUI(targetPic);
    status.textContent = `${productName(product)} · ${product.widthCm} × ${product.heightCm} cm (${t('pictureSlotPrefix')} ${state.activePictureIndex + 1} / ${state.pictures.length})`;
  }
  state.selected = true;
  document.querySelectorAll('.product').forEach(button => button.classList.toggle('selected', button.dataset.id === product.id));
  render();
}

async function drawProducts() {
  const root = document.querySelector('#products');
  root.replaceChildren();
  const matching = state.products.filter(product => product.mode === state.mode);
  const activeProduct = state.mode === 'rug' ? state.rugProduct : getActivePicture()?.product;

  for (const product of matching) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'product';
    button.dataset.id = product.id;
    if (activeProduct && product.id === activeProduct.id) button.classList.add('selected');
    const thumbSrc = product.thumbnail || product.image;
    button.innerHTML = `<img src="${thumbSrc}" alt="" loading="lazy" decoding="async"><strong>${productName(product)}</strong>`;
    button.addEventListener('click', () => selectProduct(product));
    root.append(button);
  }
}

async function setRoom(file) {
  if (!file) return;
  const url = URL.createObjectURL(file);
  try {
    const request = ++roomRequest;
    const image = await loadImage(url);
    if (request !== roomRequest) return;
    state.room = image;
    state.currentPresetId = null;
    document.querySelectorAll('[data-room-preset]').forEach(btn => btn.classList.remove('selected'));
    state.sampleRoom = false;
    state.floorMask = null;
    state.objectMask = null;
    state.windowMask = null;
    state.wallMask = null;
    state.ceilingMask = null;
    state.doorMask = null;
    state.windowZones = [];
    state.floorHorizon = null;
    state.pictures = [];
    updatePictureSlotsUI();
    windowMaskLayer.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    fitRoom(state.room);
    emptyState.hidden = true;
    document.querySelector('#downloadButton').disabled = false;
    status.textContent = file.name;
    detectScene();
  } finally {
    URL.revokeObjectURL(url);
  }
}

const ROOM_PRESETS = {
  living: {
    id: 'living',
    name: 'Living room',
    nameTr: 'Oturma odası',
    image: 'assets/sample-room.jpg',
    isSample: true,
    rugInitial: { x: 0.58, y: 0.72, scale: 100, rotation: 0, perspective: 65 }
  },
  bedroom: {
    id: 'bedroom',
    name: 'Minimalist bedroom',
    nameTr: 'Minimalist yatak odası',
    image: 'assets/room-bedroom.webp',
    isSample: false,
    masks: {
      floor: 'assets/masks/bedroom-floor.png',
      objects: 'assets/masks/bedroom-objects.png',
      carpets: 'assets/masks/bedroom-carpets.png',
      walls: 'assets/masks/bedroom-walls.png',
      ceiling: 'assets/masks/bedroom-ceiling.png',
      windows: 'assets/masks/bedroom-windows.png',
      doors: 'assets/masks/bedroom-doors.png'
    },
    rugInitial: { x: 0.5077, y: 0.8385, scale: 100, rotation: 0, perspective: 65 }
  },
  lounge: {
    id: 'lounge',
    name: 'Moody lounge',
    nameTr: 'Akşam salonu',
    image: 'assets/room-lounge.webp',
    isSample: false,
    masks: {
      floor: 'assets/masks/lounge-floor.png',
      objects: 'assets/masks/lounge-objects.png',
      carpets: 'assets/masks/lounge-carpets.png',
      walls: 'assets/masks/lounge-walls.png',
      ceiling: 'assets/masks/lounge-ceiling.png',
      windows: 'assets/masks/lounge-windows.png',
      doors: 'assets/masks/lounge-doors.png'
    },
    rugInitial: { x: 0.4865, y: 0.7962, scale: 100, rotation: 0, perspective: 65 }
  }
};

const maskScratchLayer = makeCanvas();

function readAlphaMask(img, targetLayer, tint = null) {
  const layerCtx = targetLayer.getContext('2d');
  layerCtx.clearRect(0, 0, canvas.width, canvas.height);
  layerCtx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const imgData = layerCtx.getImageData(0, 0, canvas.width, canvas.height);
  const mask = new Uint8ClampedArray(canvas.width * canvas.height);
  for (let i = 0; i < mask.length; i++) {
    const a = imgData.data[i * 4 + 3];
    mask[i] = a;
    if (tint && a > 0) {
      imgData.data[i * 4] = tint[0];
      imgData.data[i * 4 + 1] = tint[1];
      imgData.data[i * 4 + 2] = tint[2];
    }
  }
  if (tint) layerCtx.putImageData(imgData, 0, 0);
  return mask;
}

async function loadBundledPresetMasks(preset, request) {
  const loadOpt = url => url ? loadImage(url) : Promise.resolve(null);
  const [floorImg, objImg, carpImg, wallImg, ceilImg, winImg, doorImg] = await Promise.all([
    loadImage(preset.masks.floor),
    loadImage(preset.masks.objects),
    loadImage(preset.masks.carpets),
    loadOpt(preset.masks.walls),
    loadOpt(preset.masks.ceiling),
    loadOpt(preset.masks.windows),
    loadOpt(preset.masks.doors)
  ]);
  if (request !== roomRequest) return false;
  maskScratchLayer.width = canvas.width;
  maskScratchLayer.height = canvas.height;
  state.floorMask = readAlphaMask(floorImg, floorMaskLayer);
  state.objectMask = readAlphaMask(objImg, furnitureMaskLayer, [213, 45, 79]);
  state.carpetMask = readAlphaMask(carpImg, carpetMaskLayer, [213, 45, 79]);
  state.wallMask = wallImg ? readAlphaMask(wallImg, maskScratchLayer) : null;
  state.ceilingMask = ceilImg ? readAlphaMask(ceilImg, maskScratchLayer) : null;
  state.windowMask = winImg ? readAlphaMask(winImg, windowMaskLayer) : null;
  state.doorMask = doorImg ? readAlphaMask(doorImg, maskScratchLayer) : null;
  state.floorHorizon = detectedHorizon(state.floorMask);
  if (state.wallMask && state.ceilingMask) {
    const camera = estimateCamera({
      roomPixels: state.roomPixels,
      floorMask: state.floorMask,
      objects: state.objectMask,
      carpets: state.carpetMask,
      wallMask: state.wallMask,
      ceilingMask: state.ceilingMask
    });
    state.rugFloorHorizon = camera.horizon;
    state.floorDirection = camera.direction;
  }
  rebuildOcclusionMask();
  document.querySelector('#detectionStatus').textContent = 'Preset room masks loaded.';
  return true;
}

async function loadPresetRoom(presetId = 'living') {
  const preset = ROOM_PRESETS[presetId] || ROOM_PRESETS.living;
  const request = ++roomRequest;
  const image = await loadCachedImage(preset.image);
  if (request !== roomRequest) return;
  state.currentPresetId = preset.id;
  state.room = image;
  state.sampleRoom = preset.isSample;
  state.floorMask = null;
  state.objectMask = null;
  state.windowMask = null;
  state.wallMask = null;
  state.ceilingMask = null;
  state.doorMask = null;
  state.windowZones = preset.windowZones ? preset.windowZones.map(z => z.map(pt => [...pt])) : [];
  state.floorHorizon = null;
  windowMaskLayer.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);

  fitRoom(state.room, { skipRender: true });

  // Update room selector pills UI
  document.querySelectorAll('[data-room-preset]').forEach(btn => {
    btn.classList.toggle('selected', btn.dataset.roomPreset === preset.id);
  });
  const pillsWrap = document.querySelector('#roomSelectorPills');
  if (pillsWrap) pillsWrap.style.display = 'flex';
  emptyState.hidden = true;
  document.querySelector('#downloadButton').disabled = false;

  if (preset.isSample) {
    applySampleOcclusionPreset();
    autoAlignToRoom(false);
  } else if (preset.masks) {
    try {
      const ok = await loadBundledPresetMasks(preset, request);
      if (!ok) return;
    } catch {
      rebuildOcclusionMask();
      detectScene(true);
    }
  } else {
    rebuildOcclusionMask();
    detectScene(true);
  }

  // Position initial items cleanly for this room
  {
    if (typeof preset.floorHorizonRatio === 'number') {
      state.rugFloorHorizon = canvas.height * preset.floorHorizonRatio;
    }
    state.x = canvas.width * preset.rugInitial.x;
    state.y = canvas.height * preset.rugInitial.y;
    state.scale = preset.rugInitial.scale;
    state.rotation = preset.rugInitial.rotation;
    state.perspective = preset.rugInitial.perspective;
    state.cornerOffsets = Array.from({length: 4}, () => ({x: 0, y: 0}));
    constrainRugPosition();
  }
  if (state.mode === 'picture') {
    const placedSoFar = [];
    state.pictures.forEach(pic => {
      pic.rotation = 0;
      pic.wallYaw = null;
      pic.placementTouched = false;
      placePictureOnClearWall(pic, placedSoFar);
      placedSoFar.push(pic);
    });
  } else {
    state.pictures = [];
    updatePictureSlotsUI();
  }

  const roomLabel = state.lang === 'tr' ? preset.nameTr : preset.name;
  status.textContent = `${roomLabel} ${t('loadedSuffix')}`;
  syncControlsFromActive();
  render();
}

async function loadSampleRoom() {
  return loadPresetRoom('living');
}

function pointer(event) {
  const box = canvas.getBoundingClientRect();
  const canvasAspect = canvas.width / canvas.height;
  const boxAspect = box.width / box.height;
  const objectFit = getComputedStyle(canvas).objectFit;

  let renderWidth = box.width;
  let renderHeight = box.height;
  let offsetX = 0;
  let offsetY = 0;

  if (objectFit === 'contain' || objectFit === 'scale-down') {
    if (boxAspect > canvasAspect + 0.001) {
      // Pillarboxed: empty horizontal margins on left and right
      renderWidth = box.height * canvasAspect;
      offsetX = (box.width - renderWidth) / 2;
    } else if (boxAspect < canvasAspect - 0.001) {
      // Letterboxed: empty vertical margins on top and bottom
      renderHeight = box.width / canvasAspect;
      offsetY = (box.height - renderHeight) / 2;
    }
  }

  const clientX = event.clientX - box.left - offsetX;
  const clientY = event.clientY - box.top - offsetY;

  return {
    x: Math.max(0, Math.min(canvas.width, clientX * canvas.width / renderWidth)),
    y: Math.max(0, Math.min(canvas.height, clientY * canvas.height / renderHeight))
  };
}

function constrainRugPosition(previous = null) {
  if (!state.rugProduct || !state.rugImage) return;
  const pos = constrainPosition({
    mode: 'rug',
    x: state.x,
    y: state.y,
    projectAt: computeRugQuad,
    preferCoverage: !previous && !state.placementTouched,
    previous,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    floorMask: state.placementMask ?? state.floorMask,
    floorHorizon: state.rugFloorHorizon
  });
  state.x = pos.x;
  state.y = pos.y;
}

function getOtherPictureBounds(pic) {
  const pad = 8 * canvas.width / 1200;
  const list = [];
  for (const other of state.pictures) {
    if (other === pic || !other.product || !other.productImage) continue;
    const oRect = other.rect ?? computePictureRect(other);
    if (!oRect) continue;
    const fg = calculatePictureFrameGeometry({
      product: other.product,
      rect: oRect,
      scale: other.scale,
      rotation: other.rotation ?? 0,
      x: other.x,
      y: other.y,
      cornerOffsets: other.cornerOffsets,
      canvasWidth: canvas.width,
      canvasHeight: canvas.height,
      isSampleRoom: state.sampleRoom,
      floorMask: state.floorMask,
      floorHorizon: state.floorHorizon,
      cameraHorizon: state.rugFloorHorizon,
      presetId: state.currentPresetId,
      wallYawOverride: other.wallYaw ?? null,
      depthCm: 3.2,
      objectMask: state.objectMask,
      wallMask: state.wallMask,
      ceilingMask: state.ceilingMask
    });
    if (!fg) continue;
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const pt of [...fg.frontQuad, ...fg.backQuad]) {
      if (pt.x < minX) minX = pt.x;
      if (pt.x > maxX) maxX = pt.x;
      if (pt.y < minY) minY = pt.y;
      if (pt.y > maxY) maxY = pt.y;
    }
    list.push({ minX: minX - pad, maxX: maxX + pad, minY: minY - pad, maxY: maxY + pad });
  }
  return list;
}

function boundsOverlapAny(bounds, others) {
  for (const ob of others) {
    if (bounds.maxX > ob.minX && bounds.minX < ob.maxX && bounds.maxY > ob.minY && bounds.minY < ob.maxY) {
      return true;
    }
  }
  return false;
}

function constrainPicturePosition(pic, previous = null, { fastDrag = false } = {}) {
  const rawRect = computePictureRect(pic, { ignoreFit: true });
  if (!rawRect) return;
  const otherPictureBounds = getOtherPictureBounds(pic);
  const shared = {
    rotation: pic.rotation ?? 0,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    isSampleRoom: state.sampleRoom,
    floorMask: state.floorMask,
    floorHorizon: state.floorHorizon,
    cameraHorizon: state.rugFloorHorizon,
    windowZones: state.windowZones,
    previous,
    presetId: state.currentPresetId,
    wallYaw: pic.wallYaw ?? null,
    product: pic.product,
    otherPictureBounds,
    objectMask: state.objectMask,
    wallMask: state.wallMask,
    ceilingMask: state.ceilingMask
  };
  if (fastDrag && pic.scale <= 100 && (pic.fit ?? 1) === 1) {
    const reqX = pic.x;
    const reqY = pic.y;
    const pos = constrainPosition({
      mode: 'picture',
      x: reqX,
      y: reqY,
      rect: rawRect,
      ...shared
    });
    const reqGeom = wallGeometryAt(reqX);
    const posGeom = wallGeometryAt(pos.x);
    const samePlaneEdgeStop =
      reqGeom.wallId && posGeom.wallId && reqGeom.wallId === posGeom.wallId &&
      Math.abs(pos.x - reqX) <= Math.max(canvas.width * 0.08, rawRect.width * 0.55 + 16);
    const jumped = Math.abs(pos.x - reqX) > canvas.width * 0.08 && !samePlaneEdgeStop;
    const reverted = Boolean(
      previous &&
      Math.hypot(pos.x - previous.x, pos.y - previous.y) < 1e-3 &&
      Math.hypot(reqX - previous.x, reqY - previous.y) > 1e-3
    );
    const crossedNarrowPlane =
      (reqGeom.wallId && posGeom.wallId && reqGeom.wallId !== posGeom.wallId) ||
      (posGeom.planeMaxX != null && posGeom.planeMinX != null && (posGeom.planeMaxX - posGeom.planeMinX) < rawRect.width * 1.15);
    let siblingCollision = false;
    if (otherPictureBounds.length) {
      const ratio = (rawRect.wallGeom?.scale > 0 && posGeom.scale > 0) ? posGeom.scale / rawRect.wallGeom.scale : 1;
      const probeRect = ratio === 1 ? rawRect : { ...rawRect, width: rawRect.width * ratio, height: rawRect.height * ratio, wallGeom: posGeom };
      const probeFg = calculatePictureFrameGeometry({
        product: pic.product,
        rect: probeRect,
        scale: pic.scale,
        rotation: pic.rotation ?? 0,
        x: pos.x,
        y: pos.y,
        cornerOffsets: pic.cornerOffsets,
        canvasWidth: canvas.width,
        canvasHeight: canvas.height,
        isSampleRoom: state.sampleRoom,
        floorMask: state.floorMask,
        floorHorizon: state.floorHorizon,
        cameraHorizon: state.rugFloorHorizon,
        presetId: state.currentPresetId,
        wallYawOverride: pic.wallYaw ?? null,
        depthCm: 3.2,
        objectMask: state.objectMask,
        wallMask: state.wallMask,
        ceilingMask: state.ceilingMask
      });
      if (probeFg) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const pt of [...probeFg.frontQuad, ...probeFg.backQuad]) {
          if (pt.x < minX) minX = pt.x;
          if (pt.x > maxX) maxX = pt.x;
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
        }
        siblingCollision = boundsOverlapAny({ minX, maxX, minY, maxY }, otherPictureBounds);
      }
    }
    if (jumped || reverted || crossedNarrowPlane || siblingCollision) {
      const fitted = fitPictureToWall({
        x: reqX,
        y: reqY,
        rawRect,
        ...shared
      });
      if (siblingCollision || Math.abs(fitted.x - reqX) <= canvas.width * 0.08 || fitted.fit === 1) {
        pic.x = fitted.x;
        pic.y = fitted.y;
        pic.fit = fitted.fit;
        pic.rect = computePictureRect(pic);
        return;
      }
    }
    pic.x = pos.x;
    pic.y = pos.y;
    pic.fit = 1;
    pic.rect = computePictureRect(pic);
    return;
  }
  const fitted = fitPictureToWall({
    x: pic.x,
    y: pic.y,
    rawRect,
    ...shared
  });
  pic.x = fitted.x;
  pic.y = fitted.y;
  pic.fit = fitted.fit;
  pic.rect = computePictureRect(pic);
}

function cornerAt(point, quad) {
  if (!quad) return -1;
  const radius = 22 * canvas.width / canvas.getBoundingClientRect().width;
  return quad.findIndex(corner => Math.hypot(corner.x - point.x, corner.y - point.y) <= radius);
}

function paintMask(point) {
  for (const layer of [manualProtect, manualErase]) {
    const maskContext = layer.getContext('2d');
    const brush = Number(document.querySelector('#brush').value) * canvas.width / canvas.getBoundingClientRect().width;
    maskContext.save();
    maskContext.globalCompositeOperation = (state.editMode === 'unprotect') === (layer === manualErase) ? 'source-over' : 'destination-out';
    maskContext.strokeStyle = '#d52d4f';
    maskContext.fillStyle = '#d52d4f';
    maskContext.lineWidth = brush;
    maskContext.lineCap = 'round';
    maskContext.lineJoin = 'round';
    if (state.lastPaint) {
      maskContext.beginPath();
      maskContext.moveTo(state.lastPaint.x, state.lastPaint.y);
      maskContext.lineTo(point.x, point.y);
      maskContext.stroke();
    } else {
      maskContext.beginPath();
      maskContext.arc(point.x, point.y, brush / 2, 0, Math.PI * 2);
      maskContext.fill();
    }
    maskContext.restore();
  }
  state.lastPaint = point;
  rebuildOcclusionMask();
  scheduleRender();
}

// Either measurement scales the inferred floor plane without changing the product slider.
const scaleHint = document.querySelector('#scaleHint');
const scaleFitHint = document.querySelector('#scaleFitHint');
const measureButton = document.querySelector('#measure');
const referenceLength = document.querySelector('#referenceLength');
const cameraHeight = document.querySelector('#cameraHeight');
const clearScale = document.querySelector('#clearScale');
const hasReference = () => state.reference !== null || state.cameraHeightCm !== null;
function stopMeasuring() {
  state.measuring = false;
  state.measureStart = null;
  measureButton.textContent = 'Mark two points';
  canvas.style.cursor = 'grab';
  updateReference();
}
function clearReference() {
  state.reference = null;
  state.cameraHeightCm = null;
  cameraHeight.value = '';
  referenceLength.value = '';
  stopMeasuring();
}
function updateReference() {
  clearScale.hidden = !hasReference();
  if (state.cameraHeightCm !== null) {
    const { cameraHeight: estimatedHeight } = floorCamera(canvas.width, canvas.height, state.rugFloorHorizon, state.perspective);
    state.roomScale = estimatedHeight / state.cameraHeightCm;
    if (!state.measuring) scaleHint.textContent = 'Using a camera height of ' + state.cameraHeightCm + ' cm. Room scale is still estimated.';
    return;
  }
  if (!state.reference) {
    state.roomScale = 1;
    if (!state.measuring) scaleHint.textContent = 'Room scale is estimated.';
    return;
  }
  const {points, cm} = state.reference;
  const [a,b] = points.map(point => floorPointAt({...point, canvasWidth: canvas.width,
    canvasHeight: canvas.height, floorHorizon: state.rugFloorHorizon, perspectiveValue: state.perspective}));
  const ratio = a && b ? Math.hypot(a.x - b.x, a.y - b.y) / cm : 0;
  if (!Number.isFinite(ratio) || ratio < .2 || ratio > 5) {
    state.roomScale = 1;
    state.reference = null;
    clearScale.hidden = true;
    scaleHint.textContent = 'Check the length and mark two points on the floor again.';
    return;
  }
  state.roomScale = ratio;
  if (!state.measuring) scaleHint.textContent = 'Using a ' + cm + ' cm floor reference.';
}
measureButton.addEventListener('click', () => {
  if (state.measuring) { stopMeasuring(); render(); return; }
  if (!referenceLength.reportValidity()) return;
  if (state.cancelDetection) { scaleHint.textContent = 'Finish floor detection first.'; return; }
  state.measureLength = referenceLength.valueAsNumber;
  state.measuring = true;
  measureButton.textContent = 'Cancel';
  canvas.style.cursor = 'crosshair';
  scaleHint.textContent = 'Select the first endpoint on the floor.';
  render();
});
document.querySelector('#cameraHeightForm').addEventListener('submit', event => {
  event.preventDefault();
  if (!state.room || !cameraHeight.reportValidity()) return;
  state.cameraHeightCm = cameraHeight.valueAsNumber;
  state.reference = null;
  referenceLength.value = '';
  stopMeasuring();
  constrainRugPosition();
  render();
});
clearScale.addEventListener('click', () => {
  clearReference();
  constrainRugPosition();
  render();
});
canvas.addEventListener('pointerdown', event => {
  event.preventDefault();
  document.body.classList.add('is-dragging');
  const point = pointer(event);
  if (state.measuring) {
    if (point.y <= (state.rugFloorHorizon ?? .4 * canvas.height)) {
      scaleHint.textContent = 'Choose a point below the estimated horizon.';
      return;
    }
    if (!state.measureStart) {
      state.measureStart = point;
      scaleHint.textContent = 'Select the other endpoint on the floor.';
    } else {
      state.reference = {points:[state.measureStart, point], cm:state.measureLength};
      state.cameraHeightCm = null;
      cameraHeight.value = '';
      stopMeasuring();
      constrainRugPosition();
    }
    render();
    return;
  }

  if (state.editMode === 'protect' || state.editMode === 'unprotect') {
    state.painting = true;
    state.lastPaint = null;
    canvas.setPointerCapture(event.pointerId);
    paintMask(point);
    return;
  }

  const box = canvas.getBoundingClientRect();

  if (state.mode === 'rug') {
    const rugQuad = computeRugQuad();
    if (state.editMode === 'move' && state.selected && rugQuad) {
      const handle = rotationHandle(rugQuad, state.x, state.y);
      const hitRadius = 24 * canvas.width / box.width;
      if (handle && Math.hypot(point.x - handle.x, point.y - handle.y) <= hitRadius) {
        state.rotating = true;
        state.rotationStartAngle = Math.atan2(point.y - state.y, point.x - state.x);
        state.rotationStartValue = state.rotation;
        canvas.setPointerCapture(event.pointerId);
        return;
      }
    }
    const corner = (state.editMode === 'corners' && state.selected && rugQuad) ? cornerAt(point, rugQuad) : -1;
    if (corner >= 0) {
      state.selected = true;
      state.dragCorner = corner;
      state.lastPointer = point;
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    const productHit = rugQuad && isPointInProduct(point, rugQuad, 'rug', canvas.width, box.width);
    if (!productHit) {
      state.selected = false;
      render();
      return;
    }
    if (state.editMode === 'corners') {
      state.editMode = 'move';
      document.querySelectorAll('[data-edit-mode]').forEach(item => item.classList.toggle('selected', item.dataset.editMode === 'move'));
    }
    state.selected = true;
    state.dragging = true;
    state.offsetX = point.x - state.x;
    state.offsetY = point.y - state.y;
    canvas.style.cursor = 'grabbing';
    canvas.setPointerCapture(event.pointerId);
    status.textContent = 'Moving rug';
    render();
    return;
  }

  // Picture mode: Check active picture corner handles (rotation handle suppressed for plumb wall pictures)
  const activePic = getActivePicture();
  if (activePic && state.selected) {
    const activeQuad = computePictureQuad(activePic);
    const corner = (state.editMode === 'corners' && activeQuad) ? cornerAt(point, activeQuad) : -1;
    if (corner >= 0) {
      state.selected = true;
      state.dragCorner = corner;
      state.lastPointer = point;
      canvas.setPointerCapture(event.pointerId);
      return;
    }
  }

  // Hit test all placed pictures (top to bottom)
  let hitIndex = -1;
  for (let i = state.pictures.length - 1; i >= 0; i--) {
    const picQuad = computePictureQuad(state.pictures[i]);
    if (picQuad && isPointInProduct(point, picQuad, 'picture', canvas.width, box.width)) {
      hitIndex = i;
      break;
    }
  }

  if (hitIndex < 0) {
    // Clicked empty room space: cleanly deselect
    state.selected = false;
    render();
    return;
  }

  // Selected picture hitIndex
  state.activePictureIndex = hitIndex;
  const pic = state.pictures[hitIndex];
  state.selected = true;
  state.dragging = true;
  state.offsetX = point.x - pic.x;
  state.offsetY = point.y - pic.y;

  if (state.editMode === 'corners') {
    state.editMode = 'move';
    document.querySelectorAll('[data-edit-mode]').forEach(item => item.classList.toggle('selected', item.dataset.editMode === 'move'));
  }

  updatePictureSlotsUI();
  syncControlsFromActive();
  canvas.style.cursor = 'grabbing';
  canvas.setPointerCapture(event.pointerId);
  status.textContent = `Moving ${pic.product.name} (Picture ${hitIndex + 1})`;
  render();
});

canvas.addEventListener('pointermove', event => {
  if (state.dragging || state.rotating || state.painting || state.dragCorner >= 0) event.preventDefault();

  if (state.painting) {
    paintMask(pointer(event));
    return;
  }

  if (state.mode === 'rug' && (state.rotating || state.dragCorner >= 0)) state.placementTouched = true;
  if (state.dragCorner >= 0) {
    const point = pointer(event);
    const targetOffsets = state.mode === 'rug' ? state.cornerOffsets : getActivePicture()?.cornerOffsets;
    if (targetOffsets) {
      const before = {...targetOffsets[state.dragCorner]};
      targetOffsets[state.dragCorner].x += point.x - state.lastPointer.x;
      targetOffsets[state.dragCorner].y += point.y - state.lastPointer.y;
      if (state.mode === 'rug') {
        const q = computeRugQuad();
        // Reject a folded or degenerate quad before it reaches the inverse warp.
        if (!q || q.some((a, i) => {
          const b = q[(i+1)%4], c = q[(i+2)%4];
          return (b.x-a.x)*(c.y-b.y) - (b.y-a.y)*(c.x-b.x) < 1;
        })) targetOffsets[state.dragCorner] = before;
      }
    }
    state.lastPointer = point;
    scheduleRender();
    return;
  }

  if (state.rotating) {
    const point = pointer(event);
    const targetCenterX = state.mode === 'rug' ? state.x : getActivePicture()?.x ?? state.x;
    const targetCenterY = state.mode === 'rug' ? state.y : getActivePicture()?.y ?? state.y;
    const angle = Math.atan2(point.y - targetCenterY, point.x - targetCenterX);
    let delta = angle - state.rotationStartAngle;
    while (delta > Math.PI) delta -= Math.PI * 2;
    while (delta < -Math.PI) delta += Math.PI * 2;
    let degrees = state.rotationStartValue + delta * 180 / Math.PI;
    while (degrees > 180) degrees -= 360;
    while (degrees < -180) degrees += 360;
    
    if (state.mode === 'rug') {
      state.rotation = Math.round(degrees);
    } else {
      const pic = getActivePicture();
      if (pic) pic.rotation = 0;
      state.rotating = false;
    }
    syncControlsFromActive();
    scheduleRender();
    return;
  }

  if (!state.dragging) return;
  const point = pointer(event);

  if (state.mode === 'rug') {
    const previous = {x:state.x, y:state.y};
    state.x = point.x - state.offsetX;
    state.y = point.y - state.offsetY;
    state.placementTouched = true;
    constrainRugPosition(previous);
  } else {
    const pic = getActivePicture();
    if (pic) {
      const previous = { x: pic.x, y: pic.y };
      pic.x = point.x - state.offsetX;
      pic.y = point.y - state.offsetY;
      pic.placementTouched = true;
      constrainPicturePosition(pic, previous, { fastDrag: true });
      if (pic.wallYaw === null || pic.wallYaw === undefined) {
        const autoYaw = Math.round(wallGeometryAt(pic.x).yaw);
        if (autoYaw !== pic._lastAutoYaw) {
          pic._lastAutoYaw = autoYaw;
          syncWallAngleUI(pic);
        }
      }
    }
  }
  scheduleRender();
});

function endPointerAction() {
  document.body.classList.remove('is-dragging');
  const wasInteracting = state.dragging || state.rotating;
  state.dragging = false;
  state.rotating = false;
  if (state.painting) updatePlacementMask();
  state.painting = false;
  state.dragCorner = -1;
  state.lastPointer = null;
  state.lastPaint = null;
  canvas.style.cursor = state.editMode === 'move' ? 'grab' : state.editMode === 'corners' ? 'default' : 'crosshair';
  if (wasInteracting) {
    status.textContent = state.mode === 'rug' ? t('readyRug') : t('readyPicture');
  }
}

canvas.addEventListener('pointerup', endPointerAction);
canvas.addEventListener('pointercancel', endPointerAction);
canvas.addEventListener('lostpointercapture', endPointerAction);

// Sliders input listener
for (const id of controls) {
  document.querySelector(`#${id}`).addEventListener('input', () => {
    const v = values();
    if (state.mode === 'rug') {
      state.placementTouched = true;
      state.scale = v.scale;
      state.rotation = v.rotation;
      state.perspective = v.perspective;
      updateReference();
      state.opacity = v.opacity;
      state.shadow = v.shadow;
    } else {
      const pic = getActivePicture();
      if (pic) {
        pic.scale = v.scale;
        pic.rotation = 0;
        pic.perspective = v.perspective;
        pic.opacity = v.opacity;
        pic.shadow = v.shadow;
        if (id === 'rotation') {
          document.querySelector('#rotation').value = 0;
        }
        if (id === 'scale') {
          constrainPicturePosition(pic);
          if (pic.wallYaw === null || pic.wallYaw === undefined) syncWallAngleUI(pic);
        }
      }
    }
    updateOutputs();
    scheduleRender();
  });
}

document.querySelector('#brush').addEventListener('input', event => {
  document.querySelector('#brushOutput').value = `${event.target.value}px`;
});

document.querySelector('#wallAngle')?.addEventListener('input', event => {
  const pic = getActivePicture();
  if (!pic) return;
  const parsed = Number(event.target.value);
  if (!Number.isFinite(parsed)) return;
  pic.wallYaw = Math.max(-85, Math.min(85, parsed));
  constrainPicturePosition(pic);
  syncWallAngleUI(pic);
  scheduleRender();
});

document.querySelector('#wallAngleAutoBtn')?.addEventListener('click', () => {
  const pic = getActivePicture();
  if (!pic) return;
  pic.wallYaw = null;
  constrainPicturePosition(pic);
  syncWallAngleUI(pic);
  render();
});

// Existing Carpet Layering Buttons (Over vs Under)
document.querySelectorAll('[data-carpet-layer]').forEach(button => {
  button.addEventListener('click', () => {
    state.rugCarpetLayering = button.dataset.carpetLayer;
    document.querySelectorAll('[data-carpet-layer]').forEach(b => b.classList.toggle('selected', b === button));
    rebuildOcclusionMask();
    if (!state.placementTouched) {
      if (state.rugCarpetLayering === 'over') {
        state.x = canvas.width * 0.5;
        state.y = canvas.height * 0.78;
      }
      constrainRugPosition();
    }
    render();
    status.textContent = state.rugCarpetLayering === 'over'
      ? 'Placed rug sits over existing room carpet'
      : 'Placed rug sits under existing room carpet';
  });
});

// Picture Slots selection
document.querySelector('#pictureSlots').addEventListener('click', event => {
  const slotBtn = event.target.closest('.picture-slot');
  if (!slotBtn) return;
  const slotIdx = Number(slotBtn.dataset.slot);
  if (slotIdx >= 0 && slotIdx < state.pictures.length) {
    state.activePictureIndex = slotIdx;
    state.selected = true;
    updatePictureSlotsUI();
    syncControlsFromActive();
    drawProducts();
    render();
  }
});

// Add / Remove Picture buttons
document.querySelector('#addPictureButton').addEventListener('click', () => addPicture());
document.querySelector('#removePictureButton').addEventListener('click', removeActivePicture);

document.querySelectorAll('[data-edit-mode]').forEach(button => button.addEventListener('click', () => {
  state.editMode = button.dataset.editMode;
  document.querySelectorAll('[data-edit-mode]').forEach(item => item.classList.toggle('selected', item === button));
  canvas.style.cursor = state.editMode === 'move' ? 'grab' : state.editMode === 'corners' ? 'default' : 'crosshair';
  status.textContent = state.editMode === 'move'
    ? 'Click and drag the product to move it'
    : state.editMode === 'corners'
      ? 'Drag a numbered corner to fine-tune perspective'
      : state.editMode === 'protect'
        ? 'Paint over objects that should stay in front'
        : 'Erase protected areas';
  render();
}));

document.querySelector('#clearMaskButton').addEventListener('click', () => {
  manualProtect.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  manualErase.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
  rebuildOcclusionMask();
  render();
});

document.querySelector('#changePhoto').addEventListener('click', () => {
  const input = document.querySelector('#photoInput');
  input.value = '';
  input.click();
});
document.querySelector('#detectButton').addEventListener('click', detectScene);
document.querySelector('#alignButton').addEventListener('click', () => { if (state.mode === 'rug') state.placementTouched = true; autoAlignToRoom(true); });
for (const input of ['photoInput', 'cameraInput']) document.querySelector(`#${input}`).addEventListener('change', event => setRoom(event.target.files[0]));
document.querySelectorAll('[data-room-preset]').forEach(btn => {
  btn.addEventListener('click', () => loadPresetRoom(btn.dataset.roomPreset));
});
document.querySelector('#resetButton').addEventListener('click', resetPlacement);

document.querySelector('#downloadButton').addEventListener('click', () => {
  if (state.roomPixels && (state.lightingPending || !getCachedRugLighting(state.roomPixels))) {
    const field = createRugLighting(state.roomPixels);
    setCachedRugLighting(state.roomPixels, field);
    state.lightingPending = false;
  }
  const previousMode = state.editMode;
  state.editMode = 'move';
  state.exporting = true;
  render();
  const link = document.createElement('a');
  link.download = 'room-visualization.png';
  link.href = canvas.toDataURL('image/png');
  link.click();
  state.exporting = false;
  state.editMode = previousMode;
  render();
});

document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', async () => {
  ++rugRequest;
  stopMeasuring();
  state.dragging = false;
  state.rotating = false;
  state.dragCorner = -1;
  state.lastPointer = null;
  document.body.classList.remove('is-dragging');
  state.mode = button.dataset.mode;
  document.querySelector('#referenceBox').hidden = state.mode !== 'rug';
  state.selected = true;
  state.editMode = 'move';
  document.querySelectorAll('[data-edit-mode]').forEach(item => item.classList.toggle('selected', item.dataset.editMode === 'move'));
  document.querySelectorAll('[data-mode]').forEach(item => item.classList.toggle('selected', item === button));

  // Toggle UI visibility for Rug vs Picture controls
  document.querySelector('#rugLayeringWrap').style.display = state.mode === 'rug' ? '' : 'none';
  document.querySelector('#pictureManagerWrap').style.display = state.mode === 'picture' ? '' : 'none';
  document.querySelector('#wallAngleWrap').style.display = state.mode === 'picture' ? '' : 'none';
  const rotationWrap = document.querySelector('#rotationWrap');
  if (rotationWrap) rotationWrap.style.display = state.mode === 'rug' ? '' : 'none';
  const titleEl = document.querySelector('#productSectionTitle');
  titleEl.dataset.i18n = state.mode === 'rug' ? 'step2TitleRug' : 'step2TitlePicture';
  titleEl.textContent = state.mode === 'rug' ? t('step2TitleRug') : t('step2TitlePicture');

  if (state.mode === 'picture' && state.pictures.length === 0) {
    await addPicture();
  }

  drawProducts().then(() => {
    syncControlsFromActive();
    if (state.mode === 'picture') {
      updatePictureSlotsUI();
    }
    render();
    status.textContent = state.mode === 'rug'
      ? t('readyRug')
      : t('readyPicture');
  }).catch(error => { status.textContent = `Could not load product: ${error.message}`; });
}));

const compareButton = document.querySelector('#compareButton');
if (compareButton) {
  const startCompare = event => {
    event.preventDefault();
    if (!state.room) return;
    state.comparing = true;
    compareButton.classList.add('active');
    render();
  };
  const stopCompare = () => {
    if (!state.comparing) return;
    state.comparing = false;
    compareButton.classList.remove('active');
    render();
  };
  compareButton.addEventListener('pointerdown', startCompare);
  compareButton.addEventListener('pointerup', stopCompare);
  compareButton.addEventListener('pointerleave', stopCompare);
  compareButton.addEventListener('pointercancel', stopCompare);
}

document.querySelectorAll('.lang-btn').forEach(btn => {
  btn.addEventListener('click', () => applyLanguage(btn.dataset.lang));
});

document.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    if (state.measuring) stopMeasuring();
    state.selected = false;
    render();
  }
});

async function initialize() {
  const response = await fetch('data/catalog.json', { cache: 'no-store' });
  if (!response.ok) throw new Error(`Catalogue request failed (${response.status})`);
  state.products = (await response.json()).products;

  // Initialize rug product
  const rugProducts = state.products.filter(p => p.mode === 'rug');
  if (rugProducts.length) {
    state.rugProduct = rugProducts[0];
    state.rugImage = await loadCachedImage(rugProducts[0].image);
  }

  // Start with no wall pictures until user opens Wall picture mode
  state.pictures = [];
  state.activePictureIndex = 0;

  await drawProducts();
  syncControlsFromActive();
  await loadSampleRoom();
}

initialize().catch(error => {
  console.error(error);
  status.textContent = `Startup error: ${error.message}`;
  emptyState.hidden = false;
});
