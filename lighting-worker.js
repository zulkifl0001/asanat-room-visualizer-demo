import { createRugLighting } from './rug-renderer.mjs';

self.addEventListener('message', ({ data }) => {
  const id = data?.id;
  if (
    !data ||
    !Number.isInteger(data.width) || data.width <= 0 ||
    !Number.isInteger(data.height) || data.height <= 0 ||
    !(data.buffer instanceof ArrayBuffer) ||
    data.buffer.byteLength < data.width * data.height * 4
  ) {
    self.postMessage({ id, error: 'Invalid pixel buffer payload' });
    return;
  }
  try {
    const pixels = new Uint8ClampedArray(data.buffer, 0, data.width * data.height * 4);
    const field = createRugLighting({ width: data.width, height: data.height, data: pixels });
    const outBuffer = field.data.buffer.byteLength === field.data.byteLength
      ? field.data.buffer
      : field.data.slice().buffer;
    self.postMessage(
      {
        id,
        width: field.width,
        height: field.height,
        buffer: outBuffer,
        ambientTint: field.ambientTint,
        exposureScale: field.exposureScale ?? 1,
        lightDir: field.lightDir,
        grainAmount: field.grainAmount,
        blackLift: field.blackLift ?? 0,
        contrastScale: field.contrastScale ?? 1
      },
      [outBuffer]
    );
  } catch (error) {
    self.postMessage({ id, error: error?.message || String(error) });
  }
});
