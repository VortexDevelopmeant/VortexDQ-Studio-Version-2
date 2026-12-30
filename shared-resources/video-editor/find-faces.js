/**
 * Finds faces in pictures, in a process of its own so Studio does not have to wait for it.
 *
 * The network is YuNet, Copyright (c) 2020 Shiqi Yu, MIT License.
 * https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet
 * `faces.bin` has the weights of face_detection_yunet_2023mar.onnx, made by scripts/get-face-model.py.
 */
const fs = require('fs');

/** Input and output channels of each layer, in the order of the file */
const BODY = [
  [16, 16],
  'pool',
  [16, 16],
  [16, 32],
  [32, 32],
  [32, 64],
  'pool',
  [64, 64],
  [64, 64],
  'keep',
  'pool',
  [64, 64],
  [64, 64],
  'keep',
  'pool',
  [64, 64],
  [64, 64],
];
const HEADS = { cls: 1, box: 4, obj: 1 };
const MIN_SCORE = 0.6;

function relu(map) {
  const { data } = map;
  for (let i = 0; i < data.length; i++) if (data[i] < 0) data[i] = 0;
  return map;
}

/** The first layer: 3 by 3, every second pixel */
function firstLayer(map, { weights, bias }) {
  const width = map.width / 2;
  const height = map.height / 2;
  const data = new Float32Array(16 * width * height);
  for (let out = 0; out < 16; out++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        let sum = bias[out];
        for (let c = 0; c < 3; c++) {
          for (let ky = 0; ky < 3; ky++) {
            const row = y * 2 + ky - 1;
            if (row < 0 || row >= map.height) continue;
            for (let kx = 0; kx < 3; kx++) {
              const column = x * 2 + kx - 1;
              if (column < 0 || column >= map.width) continue;
              const weight = weights[((out * 3 + c) * 3 + ky) * 3 + kx];
              sum += weight * map.data[(c * map.height + row) * map.width + column];
            }
          }
        }
        data[(out * height + y) * width + x] = sum;
      }
    }
  }
  return { width, height, data, channels: 16 };
}

/** Mixes the channels, and then looks at the neighbours in each channel */
function pairLayer(map, { point, pointBias, depth, depthBias }, channels) {
  const { width, height } = map;
  const size = width * height;
  const mixed = new Float32Array(size);
  const data = new Float32Array(channels * size);
  for (let out = 0; out < channels; out++) {
    mixed.fill(pointBias[out]);
    for (let c = 0; c < map.channels; c++) {
      const weight = point[out * map.channels + c];
      const from = c * size;
      for (let i = 0; i < size; i++) mixed[i] += weight * map.data[from + i];
    }
    const to = out * size;
    const w = depth.subarray(out * 9, out * 9 + 9);
    for (let y = 0; y < height; y++) {
      const at = y * width;
      const up = y > 0 ? -width : 0;
      const down = y < height - 1 ? width : 0;
      for (let x = 0; x < width; x++) {
        const i = at + x;
        const hasLeft = x > 0;
        const hasRight = x < width - 1;
        let sum = depthBias[out] + w[4] * mixed[i];
        if (hasLeft) sum += w[3] * mixed[i - 1];
        if (hasRight) sum += w[5] * mixed[i + 1];
        if (up) {
          sum += w[1] * mixed[i + up];
          if (hasLeft) sum += w[0] * mixed[i + up - 1];
          if (hasRight) sum += w[2] * mixed[i + up + 1];
        }
        if (down) {
          sum += w[7] * mixed[i + down];
          if (hasLeft) sum += w[6] * mixed[i + down - 1];
          if (hasRight) sum += w[8] * mixed[i + down + 1];
        }
        data[to + i] = sum;
      }
    }
  }
  return { width, height, data, channels };
}

function pool(map) {
  const width = map.width / 2;
  const height = map.height / 2;
  const data = new Float32Array(map.channels * width * height);
  for (let c = 0; c < map.channels; c++) {
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const i = (c * map.height + y * 2) * map.width + x * 2;
        const d = map.data;
        data[(c * height + y) * width + x] = Math.max(
          d[i],
          d[i + 1],
          d[i + map.width],
          d[i + map.width + 1],
        );
      }
    }
  }
  return { width, height, data, channels: map.channels };
}

/** Adds a map of half the size */
function addSmaller(map, small) {
  const data = Float32Array.from(map.data);
  for (let c = 0; c < map.channels; c++) {
    for (let y = 0; y < map.height; y++) {
      for (let x = 0; x < map.width; x++) {
        data[(c * map.height + y) * map.width + x] +=
          small.data[(c * small.height + (y >> 1)) * small.width + (x >> 1)];
      }
    }
  }
  return { ...map, data };
}

class FaceFinder {
  constructor(file) {
    const bytes = fs.readFileSync(file);
    const all = new Float32Array(new Uint8Array(bytes).buffer);
    let at = 0;
    const take = count => {
      at += count;
      if (at > all.length) throw new Error('The face model is damaged');
      return all.subarray(at - count, at);
    };
    const pair = (from, to) => ({
      point: take(from * to),
      pointBias: take(to),
      depth: take(to * 9),
      depthBias: take(to),
    });
    this.first = { weights: take(16 * 27), bias: take(16) };
    this.body = BODY.map(layer => (typeof layer === 'string' ? layer : pair(layer[0], layer[1])));
    this.neck = [pair(64, 64), pair(64, 64), pair(64, 64)];
    this.heads = Object.fromEntries(
      Object.entries(HEADS).map(([name, count]) => [name, [0, 1, 2].map(() => pair(64, count))]),
    );
    if (at !== all.length) throw new Error('The face model is damaged');
  }

  /**
   * @param pixels blue, green and red of each pixel. Both sizes have to be a multiple of 32.
   * @returns the faces, the most certain first, in pixels
   */
  find(pixels, width, height) {
    const size = width * height;
    const data = new Float32Array(size * 3);
    for (let i = 0; i < size; i++) {
      for (let c = 0; c < 3; c++) data[c * size + i] = pixels[i * 3 + c];
    }
    let map = relu(firstLayer({ width, height, data, channels: 3 }, this.first));
    const kept = [];
    this.body.forEach((layer, i) => {
      if (layer === 'keep') kept.push(map);
      else if (layer === 'pool') map = pool(map);
      else map = relu(pairLayer(map, layer, BODY[i][1]));
    });
    const large = relu(pairLayer(map, this.neck[2], 64));
    const middle = relu(pairLayer(addSmaller(kept[1], large), this.neck[1], 64));
    const small = relu(pairLayer(addSmaller(kept[0], middle), this.neck[0], 64));

    const found = [];
    [small, middle, large].forEach((features, level) => {
      const step = 8 * 2 ** level;
      const { cls, obj, box } = Object.fromEntries(
        Object.entries(HEADS).map(([name, count]) => [
          name,
          pairLayer(features, this.heads[name][level], count).data,
        ]),
      );
      const count = features.width * features.height;
      const chance = value => 1 / (1 + Math.exp(-value));
      for (let i = 0; i < count; i++) {
        const score = Math.sqrt(chance(cls[i]) * chance(obj[i]));
        if (score < MIN_SCORE) continue;
        const w = Math.exp(box[count * 2 + i]) * step;
        const h = Math.exp(box[count * 3 + i]) * step;
        const x = ((i % features.width) + box[i]) * step - w / 2;
        const y = (Math.floor(i / features.width) + box[count + i]) * step - h / 2;
        found.push({ score, x, y, width: w, height: h });
      }
    });
    return withoutDoubles(found);
  }
}

function withoutDoubles(faces) {
  const kept = [];
  faces
    .sort((a, b) => b.score - a.score)
    .forEach(face => {
      const isDouble = kept.some(other => {
        const w =
          Math.min(face.x + face.width, other.x + other.width) - Math.max(face.x, other.x);
        const h =
          Math.min(face.y + face.height, other.y + other.height) - Math.max(face.y, other.y);
        if (w <= 0 || h <= 0) return false;
        const both = w * h;
        return both / (face.width * face.height + other.width * other.height - both) > 0.3;
      });
      if (!isDouble) kept.push(face);
    });
  return kept;
}

module.exports = { FaceFinder };

// Started by app/services/video-editor/cameras.ts
if (process.parentPort) {
  let finder = null;
  process.parentPort.on('message', ({ data }) => {
    try {
      if (data.model) finder = new FaceFinder(data.model);
      const { id, pixels, width, height } = data;
      const faces = pixels ? finder.find(pixels, width, height) : [];
      process.parentPort.postMessage({ id, faces });
    } catch (e) {
      process.parentPort.postMessage({ id: data.id, error: e.message });
    }
  });
}
