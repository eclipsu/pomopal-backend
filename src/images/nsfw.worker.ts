/**
 * NSFW classifier thread. Runs nsfwjs (MobileNetV2) on the TensorFlow.js WASM
 * backend so it works on Alpine without native bindings, and lives in its own
 * thread so a 150 ms inference never blocks the API's event loop.
 *
 * Protocol: parent posts { id, samples: ArrayBuffer[] } where each sample is
 * 224×224×3 RGB bytes. We reply { id, scores } or { id, error }.
 */
import { dirname, join } from 'node:path';
import { parentPort } from 'node:worker_threads';

const SIZE = 224;

type Req = { id: number; samples: ArrayBuffer[] };

// Loaded lazily so a broken model only fails classification, not import.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
let ready: Promise<{ tf: any; model: any }> | null = null;

function quietly<T>(fn: () => T): T {
  // tfjs greets you with a "use tfjs-node" banner on import. Not useful here.
  const log = console.log;
  const warn = console.warn;
  console.log = () => {};
  console.warn = () => {};
  try {
    return fn();
  } finally {
    console.log = log;
    console.warn = warn;
  }
}

function load() {
  ready ??= (async () => {
    /* eslint-disable @typescript-eslint/no-require-imports */
    const tf = quietly(() => require('@tensorflow/tfjs'));
    quietly(() => require('@tensorflow/tfjs-backend-wasm'));
    const { NSFWJS } = require('nsfwjs/core');

    // nsfwjs ships the model as UMD files: model.min.js exports the topology,
    // group1-shard1of1.min.js exports the weights as one ~3.5 MB base64
    // string. Its own loader wraps that string in TypeScript's __importStar,
    // which defines a getter for every character index: ~9 s and 400+ MB
    // just to read it. Requiring the files directly takes well under a second.
    const dir = join(
      dirname(require.resolve('nsfwjs/core')),
      '..',
      'models',
      'mobilenet_v2',
    );
    const unwrap = (m: any) => m?.default ?? m; // eslint-disable-line @typescript-eslint/no-explicit-any
    const modelJson = unwrap(require(join(dir, 'model.min.js')));
    const b64: string = unwrap(require(join(dir, 'group1-shard1of1.min.js')));
    /* eslint-enable @typescript-eslint/no-require-imports */

    await tf.setBackend('wasm');
    await tf.ready();

    const bin = Buffer.from(b64, 'base64');
    const weightData = bin.buffer.slice(
      bin.byteOffset,
      bin.byteOffset + bin.byteLength,
    );
    const handler = tf.io.fromMemory({
      modelTopology: modelJson.modelTopology,
      weightSpecs: modelJson.weightsManifest[0].weights,
      weightData,
    });
    const model = new NSFWJS(handler, { size: SIZE });
    await model.load();
    return { tf, model };
  })();
  return ready;
}

async function classify(samples: ArrayBuffer[]) {
  const { tf, model } = await load();
  const out: Record<string, number>[] = [];
  for (const sample of samples) {
    const pixels = new Uint8Array(sample);
    if (pixels.length !== SIZE * SIZE * 3) {
      throw new Error(`bad sample size ${pixels.length}`);
    }
    const input = tf.tensor3d(pixels, [SIZE, SIZE, 3], 'int32');
    try {
      const preds: { className: string; probability: number }[] =
        await model.classify(input, 5);
      out.push(
        Object.fromEntries(preds.map((p) => [p.className, p.probability])),
      );
    } finally {
      input.dispose();
    }
  }
  return out;
}

parentPort?.on('message', (msg: Req) => {
  classify(msg.samples).then(
    (scores) => parentPort?.postMessage({ id: msg.id, scores }),
    (err: Error) =>
      parentPort?.postMessage({ id: msg.id, error: err?.message ?? 'failed' }),
  );
});
