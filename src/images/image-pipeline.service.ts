import {
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import sharp from 'sharp';
import {
  AVATAR_ANIMATED,
  AVATAR_STILL,
  BANNER_ANIMATED,
  BANNER_STILL,
  encodeImage,
  type Crop,
  type EncodedImage,
} from './image-encode';
import { inspectImage } from './image-guard';
import { NsfwService } from './nsfw.service';

// libvips caches decoded tiles (50 MB by default). On a 1 GB box shared with
// Postgres and Redis that's memory we'd rather keep.
sharp.cache({ memory: 16, items: 20, files: 0 });

/** Uploads processed at once. Each can hold ~200 MB of pixels at worst. */
const MAX_ACTIVE = Number(process.env.IMAGE_JOBS_MAX) || 2;
/** Uploads allowed to wait. Each waiter holds its ≤ 8 MB upload in memory. */
const MAX_WAITING = 8;

/** Tiny FIFO semaphore; one process, so no Redis needed. */
class Gate {
  private active = 0;
  private queue: (() => void)[] = [];
  constructor(
    private readonly max: number,
    private readonly maxWaiting: number,
  ) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.active >= this.max) {
      if (this.queue.length >= this.maxWaiting) {
        throw new ServiceUnavailableException(
          'Lots of uploads right now. Try again in a few seconds.',
        );
      }
      // The slot is handed over directly on release (active stays the same).
      await new Promise<void>((resolve) => this.queue.push(resolve));
    } else {
      this.active++;
    }
    try {
      return await fn();
    } finally {
      const next = this.queue.shift();
      if (next) next();
      else this.active--;
    }
  }
}

@Injectable()
export class ImagePipelineService {
  private readonly logger = new Logger(ImagePipelineService.name);
  private readonly gate = new Gate(MAX_ACTIVE, MAX_WAITING);

  constructor(private readonly nsfw: NsfwService) {}

  /** Pre-load the NSFW model ahead of an upload. Never throws. */
  warm() {
    this.nsfw.warm();
  }

  /** guard → re-encode under budget → moderate the exact bytes we'll publish. */
  prepareAvatar(file: Express.Multer.File, userId: string, crop?: Crop) {
    return this.gate.run(async () => {
      const label = 'Profile photo';
      const info = await inspectImage(file?.buffer, {
        minWidth: 64,
        minHeight: 64,
        label,
      });
      const profile = info.animated ? AVATAR_ANIMATED : AVATAR_STILL;
      // Stills arrive already cropped by the browser; animations can't be
      // cropped client-side without flattening them, so we do it here.
      const img = await encodeImage(
        file.buffer,
        info,
        profile,
        label,
        info.animated ? crop : undefined,
      );
      await this.nsfw.assertAllowed(img, { userId, kind: 'avatar' });
      this.log('avatar', file, img);
      return img;
    });
  }

  prepareBanner(file: Express.Multer.File, userId: string) {
    return this.gate.run(async () => {
      const label = 'Banner';
      const info = await inspectImage(file?.buffer, {
        minWidth: 480,
        minHeight: 120,
        label,
      });
      const profile = info.animated ? BANNER_ANIMATED : BANNER_STILL;
      const img = await encodeImage(file.buffer, info, profile, label);
      await this.nsfw.assertAllowed(img, { userId, kind: 'banner' });
      this.log('banner', file, img);
      return img;
    });
  }

  private log(kind: string, file: Express.Multer.File, img: EncodedImage) {
    const kb = (n: number) => `${Math.round(n / 1024)} KB`;
    this.logger.log(
      `${kind}: ${kb(file.size)} → ${kb(img.body.length)} ` +
        `(${img.width}×${img.height}${img.frames > 1 ? `, ${img.frames} frames` : ''}, q${img.quality})`,
    );
  }
}
