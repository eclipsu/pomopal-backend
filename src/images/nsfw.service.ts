import {
  BadRequestException,
  Injectable,
  Logger,
  OnModuleDestroy,
} from '@nestjs/common';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import sharp from 'sharp';
import type { EncodedImage } from './image-encode';
import { judge, type NsfwScores, type NsfwVerdict } from './nsfw-policy';

const SIZE = 224;
/** Frames we look at in an animation, spread evenly from first to last. */
const MAX_FRAME_SAMPLES = 6;
/** Wider than this (or taller than 1/this) also gets square tiles checked. */
const TILE_ASPECT = 1.6;

/** Kill the model thread after this long without uploads to hand RAM back. */
const IDLE_MS = Number(process.env.NSFW_IDLE_MS) || 10 * 60 * 1000;
/** One job (load + every sample) must finish within this. */
const JOB_TIMEOUT_MS = Number(process.env.NSFW_TIMEOUT_MS) || 20_000;
/** NSFW_ENABLED=false turns the check off (tests, local dev without RAM). */
const ENABLED = process.env.NSFW_ENABLED !== 'false';
/**
 * open (default): if the model can't run, let the upload through and log it.
 * closed: refuse uploads until the model works again.
 */
const FAIL_CLOSED = process.env.NSFW_FAIL_MODE === 'closed';

type Pending = {
  resolve: (scores: NsfwScores[]) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
};

/** 224×224 RGB crops of what we're about to publish. */
export async function moderationSamples(
  img: EncodedImage,
): Promise<ArrayBuffer[]> {
  const toSample = async (s: sharp.Sharp) => {
    const { data } = await s
      .resize(SIZE, SIZE, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    // Own copy: it gets transferred (detached) to the worker.
    return new Uint8Array(data).buffer;
  };

  if (img.frames > 1) {
    const n = Math.min(MAX_FRAME_SAMPLES, img.frames);
    const pages = new Set<number>();
    for (let i = 0; i < n; i++) {
      pages.add(Math.round((i * (img.frames - 1)) / Math.max(1, n - 1)));
    }
    return Promise.all(
      [...pages].map((page) => toSample(sharp(img.body, { page, pages: 1 }))),
    );
  }

  const samples = [await toSample(sharp(img.body))];
  const { width: w, height: h } = img;
  const aspect = w / h;
  if (aspect >= TILE_ASPECT || aspect <= 1 / TILE_ASPECT) {
    // Squashing a 16:9 banner into a square hides small details. Also look
    // at the left, middle and right squares (or top/middle/bottom).
    const side = Math.min(w, h);
    const span = Math.max(w, h) - side;
    for (const at of [0, Math.round(span / 2), span]) {
      const region =
        aspect >= 1
          ? { left: at, top: 0, width: side, height: side }
          : { left: 0, top: at, width: side, height: side };
      samples.push(await toSample(sharp(img.body).extract(region)));
    }
  }
  return samples;
}

@Injectable()
export class NsfwService implements OnModuleDestroy {
  private readonly logger = new Logger(NsfwService.name);
  private worker: Worker | null = null;
  private pending = new Map<number, Pending>();
  private nextId = 1;
  private idleTimer: NodeJS.Timeout | null = null;

  /**
   * Throws BadRequestException when the image is not allowed. Returns the
   * verdict (or null when the check was skipped) for logging.
   */
  async assertAllowed(
    img: EncodedImage,
    context: { userId: string; kind: string },
  ): Promise<NsfwVerdict | null> {
    if (!ENABLED) return null;

    let verdict: NsfwVerdict;
    const started = Date.now();
    try {
      const samples = await moderationSamples(img);
      verdict = judge(await this.classify(samples));
    } catch (err) {
      this.logger.error(
        `NSFW check failed for ${context.kind} (user ${context.userId}): ${(err as Error).message}`,
      );
      if (FAIL_CLOSED) {
        throw new BadRequestException(
          "We couldn't check this image right now. Try again in a minute.",
        );
      }
      return null;
    }

    const ms = Date.now() - started;
    if (verdict.blocked) {
      this.logger.warn(
        `Blocked ${context.kind} for user ${context.userId} (${verdict.reason}) ` +
          `in ${ms}ms: ${JSON.stringify(round(verdict.peak))}`,
      );
      throw new BadRequestException(
        "This image can't be used on Pomopal. Profiles are public, so keep it safe for work.",
      );
    }
    this.logger.log(`NSFW ok for ${context.kind} in ${ms}ms`);
    return verdict;
  }

  /**
   * Start loading the model without waiting for it. The client calls this
   * when someone opens a photo or banner picker, so the 1–2 s cold load
   * overlaps with choosing and cropping instead of the upload.
   */
  warm(): void {
    if (!ENABLED) return;
    if (this.worker) {
      this.touch();
      return;
    }
    try {
      // An empty job makes the thread load the model and reply.
      this.classify([]).catch((err: Error) =>
        this.logger.warn(`NSFW warm-up failed: ${err.message}`),
      );
    } catch (err) {
      this.logger.warn(`NSFW warm-up failed: ${(err as Error).message}`);
    }
  }

  onModuleDestroy() {
    this.stop('shutdown');
  }

  private classify(samples: ArrayBuffer[]): Promise<NsfwScores[]> {
    const worker = this.ensureWorker();
    this.touch();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        // A stuck model is worse than a cold start. Throw the thread away.
        this.stop(`timed out after ${JOB_TIMEOUT_MS}ms`);
      }, JOB_TIMEOUT_MS);
      this.pending.set(id, { resolve, reject, timer });
      worker.postMessage({ id, samples }, samples);
    });
  }

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    const file = join(__dirname, 'nsfw.worker.js');
    if (!existsSync(file)) {
      throw new Error(`worker not built: ${file}`);
    }
    const worker = new Worker(file, {
      // Caps the thread's JS heap (it peaks ~50 MB while loading). Hitting it
      // ends the worker with ERR_WORKER_OUT_OF_MEMORY, not the API process.
      resourceLimits: { maxOldGenerationSizeMb: 128 },
    });
    worker.on('message', (msg: { id: number; scores?: NsfwScores[]; error?: string }) => {
      const job = this.pending.get(msg.id);
      if (!job) return;
      this.pending.delete(msg.id);
      clearTimeout(job.timer);
      this.touch(); // idle clock starts when the last job finishes
      if (msg.error || !msg.scores) job.reject(new Error(msg.error ?? 'no scores'));
      else job.resolve(msg.scores);
    });
    worker.on('error', (err) => this.stop(`worker error: ${err.message}`));
    worker.on('exit', (code) => {
      if (this.worker === worker) this.stop(`worker exited (${code})`);
    });
    worker.unref();
    this.worker = worker;
    this.logger.log('NSFW model thread started');
    return worker;
  }

  private touch() {
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      if (this.pending.size === 0) this.stop('idle');
      else this.touch();
    }, IDLE_MS);
    this.idleTimer.unref();
  }

  private stop(reason: string) {
    const worker = this.worker;
    this.worker = null;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = null;
    for (const [id, job] of this.pending) {
      clearTimeout(job.timer);
      job.reject(new Error(reason));
      this.pending.delete(id);
    }
    if (worker) {
      void worker.terminate();
      this.logger.log(`NSFW model thread stopped: ${reason}`);
    }
  }
}

function round(s: NsfwScores) {
  return Object.fromEntries(
    Object.entries(s).map(([k, v]) => [k, Math.round(v * 1000) / 1000]),
  );
}
