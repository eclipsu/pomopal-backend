import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';

/**
 * First line of defence for user images. Runs before any real decode:
 * trust the bytes, not the filename or the browser's Content-Type.
 */

export type ImageFormat = 'jpeg' | 'png' | 'gif' | 'webp';

/** Hard cap on the upload itself (multer enforces this too). */
export const MAX_UPLOAD_BYTES = 8 * 1024 * 1024;
/** Stills: 50 MP covers every phone camera; bigger is a decompression bomb. */
export const MAX_STILL_PIXELS = 50_000_000;
/** Animated: width × height × frames. Bounds the decoded buffer (~4 bytes/px). */
export const MAX_ANIMATED_PIXELS = 50_000_000;
export const MAX_FRAMES = 300;
export const MAX_SIDE = 10_000;

export interface ImageRules {
  minWidth: number;
  minHeight: number;
  /** Human name for error messages ("Profile photo", "Banner"). */
  label: string;
}

export interface InspectedImage {
  format: ImageFormat;
  width: number;
  /** Height of one frame. */
  height: number;
  frames: number;
  animated: boolean;
}

/**
 * Identify the container from its magic bytes. Returns null for anything we
 * don't accept: SVG, HTML, HEIC, PDFs renamed to .png, etc.
 */
export function sniffImageFormat(buf: Buffer): ImageFormat | null {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpeg';
  if (
    buf[0] === 0x89 &&
    buf.toString('latin1', 1, 4) === 'PNG' &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'png';
  }
  const gif = buf.toString('latin1', 0, 6);
  if (gif === 'GIF87a' || gif === 'GIF89a') return 'gif';
  if (
    buf.toString('latin1', 0, 4) === 'RIFF' &&
    buf.toString('latin1', 8, 12) === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/** Options every sharp() call on user bytes must use. */
export function safeSharpOptions(animated: boolean): sharp.SharpOptions {
  return {
    animated,
    // Reject cut-off uploads instead of publishing half a picture.
    failOn: 'truncated',
    limitInputPixels: animated ? MAX_ANIMATED_PIXELS : MAX_STILL_PIXELS,
    sequentialRead: true,
  };
}

/** Map a libvips failure during decode to a 400 the user can act on. */
export function corruptImageError(label: string): BadRequestException {
  return new BadRequestException(
    `${label} looks damaged or incomplete. Try exporting it again.`,
  );
}

/**
 * Validate an upload before we spend CPU on it. Throws BadRequestException
 * with a message that's safe to show in the UI.
 */
export async function inspectImage(
  buf: Buffer | undefined,
  rules: ImageRules,
): Promise<InspectedImage> {
  const { label } = rules;
  if (!buf?.length) {
    throw new BadRequestException(`${label} upload failed. Try again.`);
  }
  if (buf.length > MAX_UPLOAD_BYTES) {
    throw new BadRequestException(
      `${label} must be ${MAX_UPLOAD_BYTES / (1024 * 1024)} MB or smaller.`,
    );
  }

  const format = sniffImageFormat(buf);
  if (!format) {
    throw new BadRequestException(
      `${label} must be a JPEG, PNG, WebP or GIF image.`,
    );
  }

  let meta: sharp.Metadata;
  try {
    // Header only: cheap, and it doesn't trip the pixel limit yet.
    meta = await sharp(buf, { animated: true, limitInputPixels: false }).metadata();
  } catch {
    throw corruptImageError(label);
  }

  if (meta.format !== format) {
    // e.g. a PNG signature glued onto something libvips reads as another type.
    throw corruptImageError(label);
  }

  const width = meta.width ?? 0;
  const frames = Math.max(1, meta.pages ?? 1);
  const height = meta.pageHeight ?? meta.height ?? 0;
  if (!width || !height) throw corruptImageError(label);

  if (width > MAX_SIDE || height > MAX_SIDE) {
    throw new BadRequestException(
      `${label} is too large. Keep each side under ${MAX_SIDE.toLocaleString('en-US')} px.`,
    );
  }
  if (width < rules.minWidth || height < rules.minHeight) {
    throw new BadRequestException(
      `${label} is too small. Use at least ${rules.minWidth}×${rules.minHeight} px.`,
    );
  }

  const animated = frames > 1;
  if (animated) {
    if (frames > MAX_FRAMES) {
      throw new BadRequestException(
        `${label} has too many frames (max ${MAX_FRAMES}).`,
      );
    }
    if (width * height * frames > MAX_ANIMATED_PIXELS) {
      throw new BadRequestException(
        `${label} animation is too big. Try a smaller or shorter GIF.`,
      );
    }
  } else if (width * height > MAX_STILL_PIXELS) {
    throw new BadRequestException(
      `${label} is too large. Keep it under ${MAX_STILL_PIXELS / 1_000_000} megapixels.`,
    );
  }

  return { format, width, height, frames, animated };
}
