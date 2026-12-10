import sharp from 'sharp';
import {
  corruptImageError,
  safeSharpOptions,
  type InspectedImage,
} from './image-guard';

/**
 * Everything we publish is re-encoded from decoded pixels. That strips EXIF
 * (GPS included), ICC junk and anything appended after the image data, so a
 * polyglot upload never reaches S3 byte-for-byte.
 */

export interface EncodedImage {
  body: Buffer;
  contentType: 'image/webp';
  ext: 'webp';
  width: number;
  height: number;
  frames: number;
  /** Quality that landed under budget (floor if none did; 100 = lossless). */
  quality: number;
}

export interface EncodeProfile {
  /** Box the output must fit in. */
  width: number;
  height: number;
  /** cover = crop to exactly width×height; inside = keep aspect ratio. */
  fit: 'cover' | 'inside';
  /** Qualities to try, best first. Stop at the first that fits the budget. */
  qualities: number[];
  /** Target size in bytes. */
  budget: number;
  /** libwebp effort 0–6. Higher = smaller and slower. */
  effort: number;
}

/** Square avatar shown at ≤ 128 CSS px; 384 covers 3× screens. */
export const AVATAR_STILL: EncodeProfile = {
  width: 384,
  height: 384,
  fit: 'cover',
  qualities: [80, 72, 64, 56],
  budget: 48 * 1024,
  effort: 5,
};

/** Animated avatars decode every frame on every profile view; keep them small. */
export const AVATAR_ANIMATED: EncodeProfile = {
  width: 256,
  height: 256,
  fit: 'cover',
  qualities: [75, 65, 55],
  budget: 1024 * 1024,
  effort: 4,
};

/** Banner is full-bleed but only 192–256 px tall; 1920 wide is plenty. */
export const BANNER_STILL: EncodeProfile = {
  width: 1920,
  height: 1080,
  fit: 'inside',
  qualities: [80, 74, 68, 60],
  budget: 300 * 1024,
  effort: 5,
};

export const BANNER_ANIMATED: EncodeProfile = {
  width: 960,
  height: 540,
  fit: 'inside',
  qualities: [72, 62, 52],
  budget: 2.5 * 1024 * 1024,
  effort: 4,
};

export interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Clamp a client-sent crop to the frame so extract() can't throw. */
export function clampCrop(crop: Crop, width: number, height: number) {
  const left = Math.min(Math.max(0, Math.floor(crop.x)), width - 1);
  const top = Math.min(Math.max(0, Math.floor(crop.y)), height - 1);
  return {
    left,
    top,
    width: Math.max(1, Math.min(Math.floor(crop.w), width - left)),
    height: Math.max(1, Math.min(Math.floor(crop.h), height - top)),
  };
}

function pipeline(
  input: Buffer,
  info: InspectedImage,
  profile: EncodeProfile,
  crop?: Crop,
): sharp.Sharp {
  let img = sharp(input, safeSharpOptions(info.animated));
  // Phones store portrait shots sideways plus an EXIF flag; bake it in.
  if (!info.animated) img = img.rotate();
  if (crop) img = img.extract(clampCrop(crop, info.width, info.height));
  return img.resize({
    width: profile.width,
    height: profile.height,
    fit: profile.fit,
    position: 'centre',
    withoutEnlargement: profile.fit === 'inside',
  });
}

/**
 * Encode to WebP, stepping quality down until the file fits `profile.budget`.
 * Decoding happens once per attempt; for stills that's a few ms, and most
 * uploads land on the first rung.
 *
 * Animations can also get a lossless pass. Lossy animated WebP is usually
 * 50–75% smaller than the GIF, but flat-colour loops (pixel art, UI, text)
 * come out *bigger* lossy, and lossless WebP is the smallest by far for them.
 * We only pay for that second encode when lossy didn't at least halve it.
 */
export async function encodeImage(
  input: Buffer,
  info: InspectedImage,
  profile: EncodeProfile,
  label: string,
  crop?: Crop,
): Promise<EncodedImage> {
  let best: { body: Buffer; quality: number } | null = null;

  try {
    for (const quality of profile.qualities) {
      const body = await pipeline(input, info, profile, crop)
        .webp({
          quality,
          effort: profile.effort,
          // Sharper colour edges (text, UI screenshots) for a few % more bytes.
          smartSubsample: !info.animated,
        })
        .toBuffer();
      best = { body, quality };
      if (body.length <= profile.budget) break;
    }

    if (info.animated && best!.body.length > input.length / 2) {
      const lossless = await pipeline(input, info, profile, crop)
        .webp({ lossless: true, effort: profile.effort })
        .toBuffer();
      if (lossless.length < best!.body.length) {
        best = { body: lossless, quality: 100 };
      }
    }
  } catch {
    throw corruptImageError(label);
  }

  // qualities is never empty, so best is set.
  const done = best!;
  // Read dimensions back from the output: encoders merge identical frames,
  // so the frame count can be lower than the input's.
  const meta = await sharp(done.body, { animated: true }).metadata();
  const frames = Math.max(1, meta.pages ?? 1);
  return {
    body: done.body,
    contentType: 'image/webp',
    ext: 'webp',
    width: meta.width ?? 0,
    height: meta.pageHeight ?? meta.height ?? 0,
    frames,
    quality: done.quality,
  };
}
