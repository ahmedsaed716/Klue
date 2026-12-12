import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as ort from 'onnxruntime-node';
import sharp from 'sharp';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const WIDTH = 180;
const HEIGHT = 50;
export const WE_CAPTCHA_MIN_CONFIDENCE = 0.95;

export interface CaptchaReading {
  text: string;
  confidence: number;
}

/**
 * Greedy CTC decode of `[T, classes]` logits matching `klue_core::captcha::we_model::decode`.
 */
export function decodeCtcLogits(flat: Float32Array | number[], classes: number): CaptchaReading {
  let text = '';
  let confidence = 1.0;
  let prev = 0;
  let runBest = 0.0;

  const steps = Math.floor(flat.length / classes);
  for (let t = 0; t < steps; t++) {
    const offset = t * classes;
    let best = 0;
    let top = flat[offset];
    for (let c = 1; c < classes; c++) {
      const val = flat[offset + c];
      if (val > top) {
        top = val;
        best = c;
      }
    }
    let sum = 0;
    for (let c = 0; c < classes; c++) {
      sum += Math.exp(flat[offset + c] - top);
    }
    const p = 1.0 / sum;

    if (best !== prev) {
      if (prev !== 0) {
        confidence = Math.min(confidence, runBest);
      }
      if (best !== 0 && best - 1 < CHARSET.length) {
        text += CHARSET[best - 1];
      }
      runBest = p;
    } else {
      runBest = Math.max(runBest, p);
    }
    prev = best;
  }

  if (prev !== 0) {
    confidence = Math.min(confidence, runBest);
  }
  if (text.length === 0) {
    confidence = 0.0;
  }
  return { text, confidence };
}

function locateModelFile(): string | null {
  const candidates = [
    process.env.WE_CAPTCHA_MODEL_PATH,
    // Running from web/ or web/server/engine/
    path.resolve(__dirname, '../../../../crates/klue-core/assets/we_captcha.onnx'),
    // Running from web/dist/server/engine/
    path.resolve(__dirname, '../../../../../crates/klue-core/assets/we_captcha.onnx'),
    path.resolve(process.cwd(), '../crates/klue-core/assets/we_captcha.onnx'),
    path.resolve(process.cwd(), 'crates/klue-core/assets/we_captcha.onnx'),
  ].filter((p): p is string => Boolean(p));

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export class WeCaptchaOnnxSolver {
  private sessionPromise: Promise<ort.InferenceSession | null> | null = null;
  private loaded = false;
  public readonly modelPath: string | null;

  constructor(customPath?: string) {
    this.modelPath = customPath ?? locateModelFile();
  }

  public isAvailable(): boolean {
    return this.modelPath !== null;
  }

  public isLoaded(): boolean {
    return this.loaded;
  }

  private getSession(): Promise<ort.InferenceSession | null> {
    if (!this.modelPath) return Promise.resolve(null);
    if (!this.sessionPromise) {
      this.sessionPromise = ort.InferenceSession.create(this.modelPath, {
        executionProviders: ['cpu'],
      })
        .then((session) => {
          this.loaded = true;
          return session;
        })
        .catch(() => null);
    }
    return this.sessionPromise;
  }

  public async read(imageBuf: Buffer): Promise<CaptchaReading | null> {
    const session = await this.getSession();
    if (!session) return null;

    const { data, info } = await sharp(imageBuf)
      .removeAlpha()
      .resize(WIDTH, HEIGHT, { fit: 'fill', kernel: sharp.kernel.linear })
      .raw()
      .toBuffer({ resolveWithObject: true });

    if (info.width !== WIDTH || info.height !== HEIGHT || info.channels !== 3) {
      return null;
    }

    const planeSize = WIDTH * HEIGHT;
    const tensorData = new Float32Array(3 * planeSize);
    for (let y = 0; y < HEIGHT; y++) {
      for (let x = 0; x < WIDTH; x++) {
        const srcIdx = (y * WIDTH + x) * 3;
        const dstIdx = y * WIDTH + x;
        tensorData[dstIdx] = (data[srcIdx] / 255.0 - 0.5) / 0.5;
        tensorData[planeSize + dstIdx] = (data[srcIdx + 1] / 255.0 - 0.5) / 0.5;
        tensorData[2 * planeSize + dstIdx] = (data[srcIdx + 2] / 255.0 - 0.5) / 0.5;
      }
    }

    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];
    const tensor = new ort.Tensor('float32', tensorData, [1, 3, HEIGHT, WIDTH]);
    const results = await session.run({ [inputName]: tensor });
    const output = results[outputName];
    if (!output) return null;

    const dims = output.dims;
    const classes = dims[dims.length - 1];
    const flat = output.data as Float32Array;
    return decodeCtcLogits(flat, classes);
  }

  /**
   * Solves a WE captcha image automatically if confidence >= 0.95 and length is 4..6.
   * Declines (returns null) when unsure so WE can be asked for a fresh captcha.
   */
  public async solve(imageBuf: Buffer): Promise<string | null> {
    try {
      const reading = await this.read(imageBuf);
      if (
        reading &&
        reading.text.length >= 4 &&
        reading.text.length <= 6 &&
        reading.confidence >= WE_CAPTCHA_MIN_CONFIDENCE
      ) {
        return reading.text;
      }
      return null;
    } catch {
      return null;
    }
  }
}
