import {estimateCamera} from './scene-camera.mjs?v=36';
import {drawRug, drawWallPicture} from './rug-renderer.mjs?v=36';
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
  calculateRugProjection
} from './wall-geometry.mjs?v=36';
import {
  getPolygonBounds,
  findClearWallPosition,
  constrainPosition
} from './placement-controller.mjs?v=36';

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
const carpetMaskLayer = makeCanvas();
const floorMaskLayer = makeCanvas();
const windowMaskLayer = makeCanvas();
const manualProtect = makeCanvas();
const manualErase = makeCanvas();
const effectiveFloor = makeCanvas();
// Keep only built-in scenes in memory. Uploaded photos never enter this cache.
const presetMasks = new Map();
const progressBadge = document.querySelector('#roomProgress');
let roomRequest = 0;
let rugRequest = 0;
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
  windowZones: [],
  floorHorizon: null,
  floorDirection: 0,
  detector: null,
  detectionId: 0,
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
    roomDining: 'Dining room',
    roomEntryway: 'Modern entryway',
    roomLivingShort: 'Living room',
    roomDiningShort: 'Dining room',
    roomEntrywayShort: 'Entryway',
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
    roomDining: 'Yemek odası',
    roomEntryway: 'Modern antre',
    roomLivingShort: 'Oturma odası',
    roomDiningShort: 'Yemek odası',
    roomEntrywayShort: 'Antre',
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

function getActivePicture() {
  if (!state.pictures.length) return null;
  const idx = Math.max(0, Math.min(state.pictures.length - 1, state.activePictureIndex));
  return state.pictures[idx];
}

function values() {
  return Object.fromEntries(controls.map(id => [id, Number(document.querySelector(`#${id}`).value)]));
}

function syncWallAngleUI(pic = getActivePicture()) {
  const slider = document.querySelector('#wallAngle');
  const output = document.querySelector('#wallAngleOutput');
  if (!slider || !output) return;
  if (!pic) {
    slider.value = 0;
    output.value = t('wallAngleAutoPrefix');
    return;
  }
  const autoYaw = Math.round(wallGeometryAt(pic.x).yaw);
  const activeYaw = pic.wallYaw !== null && pic.wallYaw !== undefined ? Math.round(pic.wallYaw) : autoYaw;
  slider.value = activeYaw;
  output.value = pic.wallYaw !== null && pic.wallYaw !== undefined
    ? `${activeYaw}°`
    : `${t('wallAngleAutoPrefix')} (${autoYaw}°)`;
}

function syncControlsFromActive() {
  if (state.mode === 'rug') {
    document.querySelector('#scale').value = state.scale;
    document.querySelector('#rotation').value = state.rotation;
    document.querySelector('#perspective').value = state.perspective;
    document.querySelector('#opacity').value = state.opacity;
    document.querySelector('#shadow').value = state.shadow;
  } else {
    const pic = getActivePicture();
    if (pic) {
      document.querySelector('#scale').value = pic.scale;
      document.querySelector('#rotation').value = pic.rotation;
      document.querySelector('#perspective').value = pic.perspective;
      document.querySelector('#opacity').value = pic.opacity;
      document.querySelector('#shadow').value = pic.shadow;
    }
    syncWallAngleUI(pic);
  }
  updateOutputs();
}

function fitRoom(image) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const maxDim = 2000;
  const ratio = Math.min(maxDim / Math.max(image.width, image.height), Math.max(1.25, dpr));
  canvas.width = Math.round(image.width * ratio);
  canvas.height = Math.round(image.height * ratio);
  canvas.style.aspectRatio = `${canvas.width} / ${canvas.height}`;
  for (const layer of [productLayer, foregroundLayer, roomLayer, occlusionMask, furnitureMaskLayer, carpetMaskLayer, floorMaskLayer, windowMaskLayer, manualProtect, manualErase, effectiveFloor]) {
    layer.width = canvas.width;
    layer.height = canvas.height;
  }
  const roomContext = roomLayer.getContext('2d');
  roomContext.drawImage(image, 0, 0, canvas.width, canvas.height);
  state.roomPixels = roomContext.getImageData(0, 0, canvas.width, canvas.height);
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
  resetPlacement();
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
  return computeWallGeometryAt(x, canvas.width, canvas.height, state.sampleRoom, state.floorMask, state.floorHorizon, state.currentPresetId);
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
  // Erase can also restore floor incorrectly excluded by segmentation.
  const support = effectiveFloor.getContext('2d');
  support.clearRect(0, 0, canvas.width, canvas.height);
  support.drawImage(floorMaskLayer, 0, 0);
  support.drawImage(manualErase, 0, 0);

  // If user selected 'under existing carpet', composite the existing carpet over the rug
  if (state.rugCarpetLayering === 'under') {
    occCtx.drawImage(carpetMaskLayer, 0, 0);
  }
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
  state.floorMask = mask;
  state.carpetMask = carpets;
  state.objectMask = objects;
  state.windowMask = windows;
  state.floorHorizon = detectedHorizon(mask);
  maskToCanvas(mask, floorMaskLayer);
  maskToCanvas(objects, furnitureMaskLayer, [213, 45, 79]);
  maskToCanvas(carpets, carpetMaskLayer, [213, 45, 79]);
  if (windows) {
    maskToCanvas(windows, windowMaskLayer, [0, 150, 255]);
  }
  rebuildOcclusionMask();
  const mayPlace = !state.placementTouched && !state.dragging && !state.rotating && state.dragCorner < 0;
  if (!state.currentPresetId && (mayPlace || state.cameraHeightCm !== null)) {
    const camera = estimateCamera({ roomPixels: state.roomPixels, floorMask: mask,
      objects, carpets });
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
      state.pictures.forEach(pic => {
        if (!pic.placementTouched) placePictureOnClearWall(pic);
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

  // Glass openings are invalid placement surfaces and stay in windowMaskLayer & state.windowZones
  const win1 = [[386, 244], [770, 276], [765, 513], [386, 432]];
  const win2 = [[858, 226], [1162, 188], [1162, 570], [858, 514]];
  state.windowZones = [win1, win2];
  fillMaskPolygon(win1, windowMaskLayer, '#0096ff');
  fillMaskPolygon(win2, windowMaskLayer, '#0096ff');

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

function placePictureOnClearWall(pic = getActivePicture()) {
  if (!pic) return;
  const rect = computePictureRect(pic);
  const winData = windowMaskLayer.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const occData = occlusionMask.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const otherPics = state.pictures.filter(p => p !== pic);
  const pos = findClearWallPosition({
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    rect,
    isSampleRoom: state.sampleRoom,
    floorMask: state.floorMask,
    floorHorizon: state.floorHorizon,
    windowZones: state.windowZones,
    windowMaskData: winData,
    occlusionMaskData: occData,
    existingPictures: otherPics
  });
  pic.x = pos.x;
  pic.y = pos.y;
  constrainPicturePosition(pic);
}

function resetPlacement() {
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
    constrainRugPosition();
  } else {
    state.pictures.forEach(pic => {
      pic.scale = 100;
      pic.rotation = 0;
      pic.perspective = 100;
      pic.opacity = 96;
      pic.shadow = 35;
      pic.cornerOffsets = Array.from({length: 4}, () => ({x: 0, y: 0}));
      pic.placementTouched = false;
      placePictureOnClearWall(pic);
    });
  }

  syncControlsFromActive();
  render();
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

function computePictureRect(pic) {
  if (!pic || !pic.product || !pic.productImage) return null;
  const dims = computeProductDimensions({
    mode: 'picture',
    product: pic.product,
    scaleValue: pic.scale,
    perspectiveValue: pic.perspective,
    x: pic.x,
    y: pic.y,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    isSampleRoom: state.sampleRoom,
    floorMask: state.floorMask,
    floorHorizon: state.floorHorizon,
    presetId: state.currentPresetId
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

function drawWallPictureShadow(quad, strength, yaw = 0) {
  if (!quad || strength <= 0) return;
  const shadowAlpha = 0.35 * Math.max(0.1, strength);
  
  // Directional shadow: offset slightly opposite to wall angle, plus downward for ceiling light
  const yawRad = (yaw || 0) * Math.PI / 180;
  const offsetX = -Math.sin(yawRad) * 4 + 2;
  const offsetY = Math.cos(yawRad) * 4 + 4;

  ctx.save();

  // Layer 1: Soft ambient wall occlusion shadow
  ctx.filter = `blur(${Math.max(3, canvas.width * 0.007)}px)`;
  ctx.fillStyle = `rgba(18, 16, 14, ${shadowAlpha * 0.65})`;
  ctx.beginPath();
  ctx.moveTo(quad[0].x + offsetX * 1.5, quad[0].y + offsetY * 1.5);
  for (let i = 1; i < quad.length; i++) {
    ctx.lineTo(quad[i].x + offsetX * 1.5, quad[i].y + offsetY * 1.5);
  }
  ctx.closePath();
  ctx.fill();

  // Layer 2: Crisp contact shadow right behind the frame bevel
  ctx.filter = `blur(${Math.max(1.5, canvas.width * 0.0025)}px)`;
  ctx.fillStyle = `rgba(12, 10, 8, ${shadowAlpha * 0.9})`;
  ctx.beginPath();
  ctx.moveTo(quad[0].x + offsetX * 0.6, quad[0].y + offsetY * 0.6);
  for (let i = 1; i < quad.length; i++) {
    ctx.lineTo(quad[i].x + offsetX * 0.6, quad[i].y + offsetY * 0.6);
  }
  ctx.closePath();
  ctx.fill();

  ctx.restore();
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
  const foregroundContext = foregroundLayer.getContext('2d');
  foregroundContext.clearRect(0, 0, canvas.width, canvas.height);
  foregroundContext.drawImage(roomLayer, 0, 0);
  foregroundContext.globalCompositeOperation = 'destination-in';
  foregroundContext.drawImage(occlusionMask, 0, 0);
  foregroundContext.globalCompositeOperation = 'source-over';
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
  if (!state.selected || state.editMode !== 'move' || state.exporting) return;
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

  // 1. Render Rug (on floor plane)
  const waitingForFloor = !state.floorMask && !progressBadge.hidden;
  document.querySelector('#downloadButton').disabled = waitingForFloor;
  let projectionFit = 1;
  if (state.rugProduct && state.rugImage && !waitingForFloor) {
    const projection = computeRugProjection();
    if (projection) {
      projectionFit = projection.fit;
      drawRug(ctx, {
        image: state.rugImage, quad: projection.quad, roomPixels: state.roomPixels,
        floorMaskLayer: state.floorMask ? effectiveFloor : null,
        opacity: state.opacity / 100, shadow: state.shadow / 100
      });
    }
  }
  scaleFitHint.hidden = !(hasReference() && projectionFit < 1);

  // 2. Render Wall Pictures (up to 3)
  for (let i = 0; i < state.pictures.length; i++) {
    const pic = state.pictures[i];
    if (!pic.product || !pic.productImage) continue;
    const picQuad = computePictureQuad(pic);
    if (!picQuad) continue;

    const wallGeom = wallGeometryAt(pic.x);
    drawWallPictureShadow(picQuad, pic.shadow / 100, wallGeom.yaw);

    drawWallPicture(ctx, {
      image: pic.productImage,
      quad: picQuad,
      roomPixels: state.roomPixels,
      opacity: pic.opacity / 100
    });

    ctx.save();
    ctx.globalAlpha = pic.opacity / 100;

    // Subtle 1px crisp frame border for realistic gallery mount
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(0,0,0,0.22)';
    ctx.beginPath();
    ctx.moveTo(picQuad[0].x, picQuad[0].y);
    for (let p = 1; p < picQuad.length; p++) ctx.lineTo(picQuad[p].x, picQuad[p].y);
    ctx.closePath();
    ctx.stroke();

    ctx.restore();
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
          drawRotationHandle(picQuad, activePic.x, activePic.y);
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
  if (state.pictures.length >= 3) return;
  const pictureProducts = state.products.filter(p => p.mode === 'picture');
  // Choose preferred, or next distinct SKU
  const nextProduct = preferredProduct || pictureProducts[state.pictures.length % pictureProducts.length];
  const nextImage = await loadImage(nextProduct.image);

  const newPic = {
    id: `pic-${Date.now()}`,
    product: nextProduct,
    productImage: nextImage,
    x: 600,
    y: 300,
    scale: 100,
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
    const image = await loadImage(product.image);
    if (id !== rugRequest) return;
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
    pic.product = product;
    pic.productImage = await loadImage(product.image);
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
    button.innerHTML = `<img src="${product.image}" alt=""><strong>${productName(product)}</strong>`;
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
    state.windowZones = [];
    state.floorHorizon = null;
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
    rugInitial: { x: 0.73, y: 0.71, scale: 100, rotation: 0, perspective: 65 }
  },
  dining: {
    id: 'dining',
    name: 'Dining room',
    nameTr: 'Yemek odası',
    image: 'assets/room-dining.png',
    isSample: false,
    masks: {
      floor: 'assets/masks/dining-floor.png',
      objects: 'assets/masks/dining-objects.png',
      carpets: 'assets/masks/dining-carpets.png'
    },
    rugInitial: { x: 0.50, y: 0.81, scale: 100, rotation: 0, perspective: 68 }
  },
  entryway: {
    id: 'entryway',
    name: 'Modern entryway',
    nameTr: 'Modern antre',
    image: 'assets/room-entryway.png',
    isSample: false,
    floorHorizonRatio: 0.49,
    masks: {
      floor: 'assets/masks/entryway-floor.png',
      objects: 'assets/masks/entryway-objects.png',
      carpets: 'assets/masks/entryway-carpets.png'
    },
    rugInitial: { x: 0.49, y: 0.90, scale: 62, rotation: 0, perspective: 65 }
  }
};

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
  const [floorImg, objImg, carpImg] = await Promise.all([
    loadImage(preset.masks.floor),
    loadImage(preset.masks.objects),
    loadImage(preset.masks.carpets)
  ]);
  if (request !== roomRequest) return false;
  state.floorMask = readAlphaMask(floorImg, floorMaskLayer);
  state.objectMask = readAlphaMask(objImg, furnitureMaskLayer, [213, 45, 79]);
  state.carpetMask = readAlphaMask(carpImg, carpetMaskLayer, [213, 45, 79]);
  state.windowMask = null;
  state.floorHorizon = detectedHorizon(state.floorMask);
  rebuildOcclusionMask();
  document.querySelector('#detectionStatus').textContent = 'Preset room masks loaded.';
  return true;
}

async function loadPresetRoom(presetId = 'living') {
  const preset = ROOM_PRESETS[presetId] || ROOM_PRESETS.living;
  const request = ++roomRequest;
  const image = await loadImage(preset.image);
  if (request !== roomRequest) return;
  state.currentPresetId = preset.id;
  state.room = image;
  state.sampleRoom = preset.isSample;
  state.floorMask = null;
  state.objectMask = null;
  state.windowMask = null;
  state.windowZones = [];
  state.floorHorizon = null;

  fitRoom(state.room);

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
    state.pictures.forEach(pic => {
      placePictureOnClearWall(pic);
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

  let renderWidth = box.width;
  let renderHeight = box.height;
  let offsetX = 0;
  let offsetY = 0;

  if (boxAspect > canvasAspect + 0.001) {
    // Pillarboxed: empty horizontal margins on left and right
    renderWidth = box.height * canvasAspect;
    offsetX = (box.width - renderWidth) / 2;
  } else if (boxAspect < canvasAspect - 0.001) {
    // Letterboxed: empty vertical margins on top and bottom
    renderHeight = box.width / canvasAspect;
    offsetY = (box.height - renderHeight) / 2;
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

function constrainPicturePosition(pic) {
  const rect = computePictureRect(pic);
  if (!rect) return;
  const quad = computePictureQuad(pic);
  const pos = constrainPosition({
    mode: 'picture',
    x: pic.x,
    y: pic.y,
    rect,
    quad,
    canvasWidth: canvas.width,
    canvasHeight: canvas.height,
    floorMask: state.floorMask,
    floorHorizon: state.floorHorizon,
    windowZones: state.windowZones
  });
  pic.x = pos.x;
  pic.y = pos.y;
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

  // Picture mode: Check active picture handles first
  const activePic = getActivePicture();
  if (activePic && state.selected) {
    const activeQuad = computePictureQuad(activePic);
    if (state.editMode === 'move' && activeQuad) {
      const handle = rotationHandle(activeQuad, activePic.x, activePic.y);
      const hitRadius = 24 * canvas.width / box.width;
      if (handle && Math.hypot(point.x - handle.x, point.y - handle.y) <= hitRadius) {
        state.rotating = true;
        state.rotationStartAngle = Math.atan2(point.y - activePic.y, point.x - activePic.x);
        state.rotationStartValue = activePic.rotation;
        canvas.setPointerCapture(event.pointerId);
        return;
      }
    }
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
      if (pic) pic.rotation = Math.round(degrees);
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
      pic.x = point.x - state.offsetX;
      pic.y = point.y - state.offsetY;
      pic.placementTouched = true;
      constrainPicturePosition(pic);
      if (pic.wallYaw === null || pic.wallYaw === undefined) syncWallAngleUI(pic);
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
        pic.rotation = v.rotation;
        pic.perspective = v.perspective;
        pic.opacity = v.opacity;
        pic.shadow = v.shadow;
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
  pic.wallYaw = Number(event.target.value);
  syncWallAngleUI(pic);
  scheduleRender();
});

document.querySelector('#wallAngleAutoBtn')?.addEventListener('click', () => {
  const pic = getActivePicture();
  if (!pic) return;
  pic.wallYaw = null;
  syncWallAngleUI(pic);
  render();
});

// Existing Carpet Layering Buttons (Over vs Under)
document.querySelectorAll('[data-carpet-layer]').forEach(button => {
  button.addEventListener('click', () => {
    state.rugCarpetLayering = button.dataset.carpetLayer;
    document.querySelectorAll('[data-carpet-layer]').forEach(b => b.classList.toggle('selected', b === button));
    rebuildOcclusionMask();
    if (!state.placementTouched) constrainRugPosition();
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
    state.rugImage = await loadImage(rugProducts[0].image);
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
