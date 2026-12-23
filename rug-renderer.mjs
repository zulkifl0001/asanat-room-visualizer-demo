const textures = new WeakMap();
const lighting = new WeakMap();
const layers = new WeakMap();
const neutralLight = { width: 1, height: 1, data: Uint8Array.of(128, 0, 0, 255) };
let gpu;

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

export function createRugLighting(room) {
  if (!room) return neutralLight;
  if (lighting.has(room)) return lighting.get(room);

  const gridScale = Math.min(1, 512 / Math.max(room.width, room.height));
  const width = Math.max(1, Math.round(room.width * gridScale));
  const height = Math.max(1, Math.round(room.height * gridScale));
  const stride = width + 1;
  const luminance = new Float64Array((width + 1) * (height + 1));
  const nearClipping = new Float64Array(luminance.length);
  const chroma = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor(y * room.height / height);
    const y1 = Math.floor((y + 1) * room.height / height);
    let runningLuma = 0;
    let runningClipping = 0;
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor(x * room.width / width);
      const x1 = Math.floor((x + 1) * room.width / width);
      let sum = 0;
      let spread = 0;
      let clipped = 0;
      for (let row = y0; row < y1; row++) {
        for (let column = x0; column < x1; column++) {
          const i = (row * room.width + column) * 4;
          const red = room.data[i];
          const green = room.data[i + 1];
          const blue = room.data[i + 2];
          const luma = .2126 * red + .7152 * green + .0722 * blue;
          const peak = Math.max(red, green, blue);
          sum += luma;
          spread += peak - Math.min(red, green, blue);
          if (peak >= 244 && luma >= 185) clipped++;
        }
      }
      const samples = (x1 - x0) * (y1 - y0);
      runningLuma += sum / samples;
      runningClipping += clipped / samples;
      luminance[(y + 1) * stride + x + 1] = luminance[y * stride + x + 1] + runningLuma;
      nearClipping[(y + 1) * stride + x + 1] = nearClipping[y * stride + x + 1] + runningClipping;
      chroma[y * width + x] = spread / samples;
    }
  }

  const localMean = (integral, x, y, radius) => {
    const x0 = Math.max(0, x - radius);
    const y0 = Math.max(0, y - radius);
    const x1 = Math.min(width, x + radius + 1);
    const y1 = Math.min(height, y + radius + 1);
    const sum = integral[y1 * stride + x1] - integral[y0 * stride + x1]
      - integral[y1 * stride + x0] + integral[y0 * stride + x0];
    return sum / ((y1 - y0) * (x1 - x0));
  };
  const unit = value => Math.max(0, Math.min(1, value));
  const extent = Math.max(width, height);
  const shadowRadius = Math.max(2, Math.round(extent * .009));
  const middleRadius = Math.max(2, Math.round(extent * .022));
  const broadRadius = Math.max(5, Math.round(extent * .079));
  const sunRadius = Math.max(broadRadius + 1, Math.round(extent * .15));
  const clippingRadius = Math.max(1, Math.round(extent * .007));
  const nearRadius = Math.max(2, Math.round(extent * .012));
  const bridgeRadius = Math.max(nearRadius, Math.round(extent * .046));
  const directions = [[1, 0], [0, 1], [1, .6], [.6, 1], [1, -.6], [-.6, 1]];
  const sceneMean = luminance.at(-1) / (width * height);
  const reference = Math.max(122, Math.min(182, 70 + sceneMean * .62));
  const data = new Uint8Array(width * height * 4);
  const seeds = new Float32Array(width * height);
  const fineLuma = new Float32Array(width * height);
  const sunBaseline = new Float32Array(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      const fine = gridScale < 0.85
        ? localMean(luminance, x, y, 0)
        : .86 * localMean(luminance, x, y, 0) + .14 * localMean(luminance, x, y, 1);
      const narrow = localMean(luminance, x, y, shadowRadius);
      const middle = localMean(luminance, x, y, middleRadius);
      const broad = localMean(luminance, x, y, broadRadius);
      const surround = Math.min(broad, localMean(luminance, x, y, sunRadius));
      fineLuma[i] = fine;
      sunBaseline[i] = surround;
      const ambient = (.72 * broad + .28 * middle - reference) * .00155;

      // Require a cluster of near-clipping pixels against a darker surround.
      // Pale fabric and individual bright threads seldom meet both conditions.
      const lightEdge = unit((fine - surround - 22) / 52);
      const lightSupport = unit((middle - surround + 4) / 21);
      const lightColor = 1 - .50 * unit((chroma[i] - 45) / 75);
      const clipping = unit((localMean(nearClipping, x, y, clippingRadius) - .17) / .37);
      const darkness = unit((158 - surround) / 26);
      const confidence = unit((clipping * darkness - .06) / .28);
      seeds[i] = unit((fine - 165) / 57) * lightEdge * lightSupport * lightColor * confidence;

      // Dark detail needs spatial support so flooring grain and isolated dark yarn
      // do not print onto the rug, while narrow cast shadows from legs and bars stay crisp.
      const shadeEdge = unit((broad - fine - 15) / 32);
      const broadShadeSupport = unit((broad - middle - 4) / 26);
      const narrowShadeSupport = unit((broad - narrow - 8) / 20);
      const shadeSupport = Math.max(broadShadeSupport, narrowShadeSupport);
      const shadow = Math.max(0, Math.max(reference, broad) - fine) * .00245 * shadeEdge * shadeSupport;
      const gain = Math.max(.60, Math.min(1.36, 1 + ambient - shadow));
      data[i * 4] = Math.max(0, Math.min(255, Math.round(128 + (gain - 1) * 320)));
      data[i * 4 + 3] = 255;
    }
  }
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      let nearby = seeds[i];
      const fine = fineLuma[i];
      // Carry confidence across short changes in the underlying material, while
      // using local luminance to keep the window bars and light edges in place.
      if (fine < 74) continue;
      for (let row = Math.max(0, y - nearRadius); row <= Math.min(height - 1, y + nearRadius); row++) {
        for (let col = Math.max(0, x - nearRadius); col <= Math.min(width - 1, x + nearRadius); col++) {
          const weight = 1 - .20 * (Math.abs(col - x) + Math.abs(row - y)) / nearRadius;
          nearby = Math.max(nearby, seeds[row * width + col] * weight);
        }
      }
      let bridge = 0;
      // Reflection from one bright thread can seed only its immediate vicinity.
      // To carry light farther across the photo, require highlights on opposite
      // sides along an axis through the same pane.
      for (const [dx, dy] of directions) {
        let forward = 0;
        let backward = 0;
        for (let step = 1; step <= bridgeRadius; step++) {
          const sx = Math.round(dx * step);
          const sy = Math.round(dy * step);
          const weight = 1 - .29 * step / bridgeRadius;
          if (x + sx >= 0 && x + sx < width && y + sy >= 0 && y + sy < height) {
            forward = Math.max(forward, seeds[(y + sy) * width + x + sx] * weight);
          }
          if (x - sx >= 0 && x - sx < width && y - sy >= 0 && y - sy < height) {
            backward = Math.max(backward, seeds[(y - sy) * width + x - sx] * weight);
          }
        }
        bridge = Math.max(bridge, Math.min(forward, backward));
      }
      const threshold = Math.max(82, sunBaseline[i] * .76 + 32) - 14 * unit(bridge / .55);
      const intensity = unit((fine - threshold) / 26);
      const sun = Math.max(seeds[i], Math.max(nearby, bridge) * intensity);
      if (sun > 0) {
        data[i * 4] = Math.min(250, data[i * 4] + Math.round(sun * 94));
        data[i * 4 + 1] = Math.round(sun * 90);
      } else if (Math.max(nearby, bridge) > 0.12 && fine < sunBaseline[i] - 8) {
        const castDrop = Math.min(64, Math.round((sunBaseline[i] - fine) * 0.45 * Math.max(nearby, bridge)));
        data[i * 4] = Math.max(0, data[i * 4] - castDrop);
      }
    }
  }
  const result = { width, height, data };
  lighting.set(room, result);
  return result;
}

const vertexSource = `#version 300 es
void main() {
  vec2 position = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  gl_Position = vec4(position * 2.0 - 1.0, 0.0, 1.0);
}`;

const fragmentSource = `#version 300 es
precision highp float;
uniform vec3 rowU, rowV, rowW, edgeA, edgeB, edgeC, edgeD;
uniform vec2 origin, roomSize;
uniform float tileHeight;
uniform sampler2D rug, illumination;
out vec4 color;
void main() {
  vec2 pixel = origin + vec2(gl_FragCoord.x, tileHeight - gl_FragCoord.y);
  vec3 point = vec3(pixel, 1.0);
  float distanceToEdge = min(min(dot(edgeA, point), dot(edgeB, point)), min(dot(edgeC, point), dot(edgeD, point)));
  vec2 uv = vec2(dot(rowU, point), dot(rowV, point)) / dot(rowW, point);
  vec4 texel = texture(rug, uv);
  vec2 lighting = texture(illumination, pixel / roomSize).rg;
  float gain = 1.0 + (lighting.r * 255.0 - 128.0) / 320.0;
  vec3 lit = min(texel.rgb * gain, vec3(texel.a));
  lit = mix(lit, vec3(texel.a), lighting.g);
  color = vec4(lit, texel.a) * clamp(distanceToEdge + 0.5, 0.0, 1.0);
}`;

function initGpu() {
  const canvas = canvasElement();
  const gl = canvas.getContext('webgl2', { antialias: false, depth: false, premultipliedAlpha: true });
  if (!gl) return null;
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
    ['rowU', 'rowV', 'rowW', 'edgeA', 'edgeB', 'edgeC', 'edgeD', 'origin', 'roomSize', 'tileHeight', 'rug', 'illumination']
      .map(name => [name, gl.getUniformLocation(program, name)])
  );
  gl.uniform1i(locations.rug, 0);
  gl.uniform1i(locations.illumination, 1);
  const rugTexture = gl.createTexture();
  const lightTexture = gl.createTexture();
  const aniso = gl.getExtension('EXT_texture_filter_anisotropic')
    || gl.getExtension('MOZ_EXT_texture_filter_anisotropic')
    || gl.getExtension('WEBKIT_EXT_texture_filter_anisotropic');
  const maxAniso = aniso ? Math.min(16, gl.getParameter(aniso.MAX_TEXTURE_MAX_ANISOTROPY_EXT) || 8) : 0;
  for (const [unit, texture, minFilter] of [
    [gl.TEXTURE0, rugTexture, gl.LINEAR_MIPMAP_LINEAR],
    [gl.TEXTURE1, lightTexture, gl.LINEAR]
  ]) {
    gl.activeTexture(unit);
    gl.bindTexture(gl.TEXTURE_2D, texture);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, minFilter);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    if (unit === gl.TEXTURE0 && aniso && maxAniso > 1) {
      gl.texParameterf(gl.TEXTURE_2D, aniso.TEXTURE_MAX_ANISOTROPY_EXT, maxAniso);
    }
  }
  return { canvas, gl, locations };
}

function drawGpu(ctx, source, transform, edges, light, bounds, width, height) {
  if (gpu === undefined) gpu = initGpu();
  if (!gpu || gpu.gl.isContextLost()) return false;
  const { canvas, gl, locations } = gpu;
  const tileWidth = Math.ceil(bounds.width / 64) * 64;
  const tileHeight = Math.ceil(bounds.height / 64) * 64;
  resize(canvas, tileWidth, tileHeight);
  if (gpu.source !== source) {
    gl.activeTexture(gl.TEXTURE0);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
    gl.generateMipmap(gl.TEXTURE_2D);
    if (gl.getError() !== gl.NO_ERROR) return false;
    gpu.source = source;
  }
  if (gpu.light !== light) {
    gl.activeTexture(gl.TEXTURE1);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, light.width, light.height, 0, gl.RGBA, gl.UNSIGNED_BYTE, light.data);
    gpu.light = light;
  }
  gl.viewport(0, 0, bounds.width, bounds.height);
  gl.uniform3f(locations.rowU, transform[0], transform[1], transform[2]);
  gl.uniform3f(locations.rowV, transform[3], transform[4], transform[5]);
  gl.uniform3f(locations.rowW, transform[6], transform[7], transform[8]);
  gl.uniform3fv(locations.edgeA, edges[0]);
  gl.uniform3fv(locations.edgeB, edges[1]);
  gl.uniform3fv(locations.edgeC, edges[2]);
  gl.uniform3fv(locations.edgeD, edges[3]);
  gl.uniform2f(locations.origin, bounds.x, bounds.y);
  gl.uniform2f(locations.roomSize, width, height);
  gl.uniform1f(locations.tileHeight, bounds.height);
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  ctx.drawImage(canvas, 0, tileHeight - bounds.height, bounds.width, bounds.height, 0, 0, bounds.width, bounds.height);
  return true;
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

function drawSoftware(ctx, texture, matrix, edges, light, bounds, width, height) {
  prepareSoftwareTexture(texture);
  const output = ctx.createImageData(bounds.width, bounds.height);
  const { width: sw, height: sh } = texture.canvas;
  const data = texture.data;
  const [uX, uY, u0, vX, vY, v0, wX, wY, w0] = matrix;
  const [a, b, c, d] = edges;
  for (let row = 0; row < bounds.height; row++) {
    const y = row + bounds.y + .5;
    const ly = Math.max(0, Math.min(light.height - 1, y * light.height / height - .5));
    const lrow0 = Math.floor(ly);
    const lrow1 = Math.min(light.height - 1, lrow0 + 1);
    const edgeA = a[1] * y + a[2];
    const edgeB = b[1] * y + b[2];
    const edgeC = c[1] * y + c[2];
    const edgeD = d[1] * y + d[2];
    for (let col = 0; col < bounds.width; col++) {
      const x = col + bounds.x + .5;
      const coverage = Math.min(1, .5 + Math.min(
        a[0] * x + edgeA, b[0] * x + edgeB, c[0] * x + edgeC, d[0] * x + edgeD
      ));
      if (coverage <= 0) continue;
      const divisor = wX * x + wY * y + w0;
      const u = (uX * x + uY * y + u0) / divisor;
      const v = (vX * x + vY * y + v0) / divisor;

      const sx = Math.max(0, Math.min(sw - 1, u * sw - .5));
      const sy = Math.max(0, Math.min(sh - 1, v * sh - .5));
      const ix = Math.floor(sx);
      const iy = Math.floor(sy);
      const fx = sx - ix;
      const fy = sy - iy;
      const i00 = (iy * sw + ix) * 4;
      const i10 = i00 + (ix + 1 < sw ? 4 : 0);
      const i01 = i00 + (iy + 1 < sh ? sw * 4 : 0);
      const i11 = i10 + i01 - i00;
      const a00 = (1 - fx) * (1 - fy);
      const a10 = fx * (1 - fy);
      const a01 = (1 - fx) * fy;
      const a11 = fx * fy;
      const alpha = data[i00 + 3] * a00 + data[i10 + 3] * a10 + data[i01 + 3] * a01 + data[i11 + 3] * a11;
      if (!alpha) continue;

      const lx = Math.max(0, Math.min(light.width - 1, x * light.width / width - .5));
      const lcol = Math.floor(lx);
      const ld = lcol + 1 < light.width ? 4 : 0;
      const lightTop = (lrow0 * light.width + lcol) * 4;
      const lightBottom = (lrow1 * light.width + lcol) * 4;
      const lfx = lx - lcol;
      const lfy = ly - lrow0;
      const { data: lightingData } = light;
      const la = (1 - lfx) * (1 - lfy);
      const lb = lfx * (1 - lfy);
      const lc = (1 - lfx) * lfy;
      const le = lfx * lfy;
      const red = lightingData[lightTop] * la + lightingData[lightTop + ld] * lb
        + lightingData[lightBottom] * lc + lightingData[lightBottom + ld] * le;
      const green = lightingData[lightTop + 1] * la + lightingData[lightTop + ld + 1] * lb
        + lightingData[lightBottom + 1] * lc + lightingData[lightBottom + ld + 1] * le;
      const gain = 1 + (red - 128) / 320;
      const sunlight = green / 255;
      const pixel = (row * bounds.width + col) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const color = data[i00 + channel] * a00 + data[i10 + channel] * a10
          + data[i01 + channel] * a01 + data[i11 + channel] * a11;
        const lit = Math.min(255, color * gain * 255 / alpha);
        output.data[pixel + channel] = lit + (255 - lit) * sunlight;
      }
      output.data[pixel + 3] = alpha * coverage;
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

function drawContactShadow(ctx, rug, silhouette, blur, strength) {
  silhouette.clearRect(0, 0, rug.width, rug.height);
  silhouette.drawImage(rug, 0, 0);
  silhouette.globalCompositeOperation = 'source-in';
  silhouette.fillRect(0, 0, rug.width, rug.height);
  silhouette.globalCompositeOperation = 'source-over';

  ctx.save();
  if ('filter' in ctx) {
    ctx.globalAlpha = strength * .25;
    ctx.filter = `blur(${blur}px)`;
    ctx.drawImage(silhouette.canvas, 0, blur * .55);
    ctx.globalAlpha = strength * .38;
    ctx.filter = `blur(${blur * .35}px)`;
    ctx.drawImage(silhouette.canvas, 0, blur * .2);
  } else {
    ctx.shadowColor = `rgba(0, 0, 0, ${strength * .55})`;
    ctx.shadowBlur = blur * 1.5;
    ctx.shadowOffsetY = rug.height + blur;
    ctx.drawImage(silhouette.canvas, 0, -rug.height - blur * .5);
  }
  ctx.restore();
}

export function drawRug(ctx, { image, quad, roomPixels, floorMaskLayer, opacity = 1, shadow = 0 }) {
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
  for (const layer of [rug, composite, silhouette]) resize(layer.canvas, bounds.width, bounds.height);
  rug.clearRect(0, 0, bounds.width, bounds.height);
  composite.clearRect(0, 0, bounds.width, bounds.height);
  const light = createRugLighting(roomPixels);
  const edges = inwardEdges(quad);
  if (!drawGpu(rug, texture.canvas, inverse, edges, light, bounds, width, height)) {
    drawSoftware(rug, texture, inverse, edges, light, bounds, width, height);
  }
  if (shadow > 0) drawContactShadow(composite, rug.canvas, silhouette, blur, shadow * opacity);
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

export function drawWallPicture(ctx, { image, quad, roomPixels, opacity = 1 }) {
  drawRug(ctx, { image, quad, roomPixels, floorMaskLayer: null, opacity, shadow: 0 });
}
