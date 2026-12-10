import { BadRequestException } from '@nestjs/common';
import sharp from 'sharp';
import {
  AVATAR_ANIMATED,
  AVATAR_STILL,
  BANNER_STILL,
  clampCrop,
  encodeImage,
} from './image-encode';
import { inspectImage, sniffImageFormat } from './image-guard';
import { emptyScores, judge, type NsfwScores } from './nsfw-policy';

const RULES = { minWidth: 64, minHeight: 64, label: 'Photo' };

/** Noisy RGB so encoders can't cheat with flat colour. */
function noise(width: number, height: number) {
  const px = Buffer.alloc(width * height * 3);
  for (let i = 0; i < px.length; i++) px[i] = (i * 2654435761) >>> 24;
  return sharp(px, { raw: { width, height, channels: 3 } });
}

async function gif(width: number, height: number, frames: number) {
  // Opaque noise, different per frame, so the GIF encoder keeps every frame.
  const raw = Buffer.alloc(width * height * frames * 4);
  for (let i = 0; i < raw.length; i++) {
    raw[i] = i % 4 === 3 ? 255 : (i * 2654435761) >>> 24;
  }
  return sharp(raw, {
    raw: { width, height: height * frames, channels: 4, pageHeight: height },
  } as sharp.SharpOptions)
    .gif()
    .toBuffer();
}

async function rejects(p: Promise<unknown>, match: RegExp) {
  await expect(p).rejects.toBeInstanceOf(BadRequestException);
  await expect(p).rejects.toThrow(match);
}

describe('image guard', () => {
  it('sniffs real formats from bytes', async () => {
    expect(sniffImageFormat(await noise(8, 8).jpeg().toBuffer())).toBe('jpeg');
    expect(sniffImageFormat(await noise(8, 8).png().toBuffer())).toBe('png');
    expect(sniffImageFormat(await noise(8, 8).webp().toBuffer())).toBe('webp');
    expect(sniffImageFormat(await gif(8, 8, 2))).toBe('gif');
  });

  it('rejects files that only pretend to be images', async () => {
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
    );
    await rejects(inspectImage(svg, RULES), /JPEG, PNG, WebP or GIF/);
    const html = Buffer.from('<!doctype html><html>hello</html>');
    await rejects(inspectImage(html, RULES), /JPEG, PNG, WebP or GIF/);
  });

  it('rejects a PNG signature on garbage', async () => {
    const fake = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      Buffer.alloc(200, 7),
    ]);
    await rejects(inspectImage(fake, RULES), /damaged or incomplete/);
  });

  it('rejects truncated images when encoding', async () => {
    const full = await noise(400, 400).jpeg({ quality: 90 }).toBuffer();
    const cut = full.subarray(0, Math.floor(full.length * 0.6));
    const info = await inspectImage(cut, RULES); // header is still fine
    await rejects(
      encodeImage(cut, info, AVATAR_STILL, 'Photo'),
      /damaged or incomplete/,
    );
  });

  it('rejects tiny and oversized images', async () => {
    await rejects(
      inspectImage(await noise(32, 32).png().toBuffer(), RULES),
      /too small/,
    );
    // 10 001 px wide header without decoding 10k pixels of data.
    const wide = await sharp({
      create: { width: 10_001, height: 70, channels: 3, background: '#000' },
    })
      .png()
      .toBuffer();
    await rejects(inspectImage(wide, RULES), /too large/);
  });

  it('rejects pixel bombs before decoding them', async () => {
    // 8000×8000 of one colour compresses to a few KB but is 64 MP.
    const bomb = await sharp({
      create: { width: 8000, height: 8000, channels: 3, background: '#fff' },
    })
      .png({ compressionLevel: 9 })
      .toBuffer();
    expect(bomb.length).toBeLessThan(1024 * 1024);
    await rejects(inspectImage(bomb, RULES), /megapixels/);
  });

  it('rejects GIFs with too many frames', async () => {
    const long = await gif(8, 8, 301);
    await rejects(
      inspectImage(long, { ...RULES, minWidth: 1, minHeight: 1 }),
      /too many frames/,
    );
  });

  it('accepts a normal animated GIF', async () => {
    const info = await inspectImage(await gif(120, 80, 5), RULES);
    expect(info).toMatchObject({
      format: 'gif',
      width: 120,
      height: 80,
      frames: 5,
      animated: true,
    });
  });
});

describe('image encode', () => {
  it('fits avatars into a square under budget and strips EXIF', async () => {
    const input = await noise(1200, 900)
      .withExif({ IFD0: { Copyright: 'secret-gps-here' } })
      .jpeg({ quality: 95 })
      .toBuffer();
    const info = await inspectImage(input, RULES);
    const out = await encodeImage(input, info, AVATAR_STILL, 'Photo');
    const meta = await sharp(out.body).metadata();
    expect(meta.format).toBe('webp');
    expect([meta.width, meta.height]).toEqual([384, 384]);
    expect(meta.exif).toBeUndefined();
    expect(out.body.includes(Buffer.from('secret-gps-here'))).toBe(false);
    // Pure noise is the worst case; real photos land on the first rung.
    expect(AVATAR_STILL.qualities).toContain(out.quality);
  });

  it('steps quality down until the budget fits', async () => {
    const input = await noise(1920, 1080).png().toBuffer();
    const info = await inspectImage(input, RULES);
    const tight = { ...BANNER_STILL, budget: 1, qualities: [80, 60] };
    const out = await encodeImage(input, info, tight, 'Banner');
    expect(out.quality).toBe(60); // floor when nothing fits
  });

  it('never upscales a small banner', async () => {
    const input = await noise(600, 200).png().toBuffer();
    const info = await inspectImage(input, RULES);
    const out = await encodeImage(input, info, BANNER_STILL, 'Banner');
    expect([out.width, out.height]).toEqual([600, 200]);
  });

  it('keeps GIFs animated as animated WebP and crops every frame', async () => {
    const input = await gif(300, 200, 4);
    const info = await inspectImage(input, RULES);
    const out = await encodeImage(input, info, AVATAR_ANIMATED, 'Photo', {
      x: 50,
      y: 0,
      w: 200,
      h: 200,
    });
    const meta = await sharp(out.body, { animated: true }).metadata();
    expect(meta.format).toBe('webp');
    expect(meta.pages).toBe(4);
    expect(meta.width).toBe(256);
    expect(meta.pageHeight).toBe(256);
    expect(out.frames).toBe(4);
  });

  it('clamps hostile crop rectangles', () => {
    expect(clampCrop({ x: -50, y: 9e9, w: 9e9, h: 0 }, 100, 80)).toEqual({
      left: 0,
      top: 79,
      width: 100,
      height: 1,
    });
  });
});

describe('nsfw policy', () => {
  const s = (p: Partial<NsfwScores>): NsfwScores => ({ ...emptyScores(), ...p });

  it('lets ordinary images through', () => {
    expect(judge([s({ Neutral: 0.9, Drawing: 0.1 })]).blocked).toBe(false);
    // Anime art with some hentai signal, a beach photo with some "sexy".
    expect(judge([s({ Drawing: 0.6, Hentai: 0.35 })]).blocked).toBe(false);
    expect(judge([s({ Neutral: 0.3, Sexy: 0.7 })]).blocked).toBe(false);
  });

  it('blocks explicit content', () => {
    expect(judge([s({ Porn: 0.65 })]).reason).toBe('porn');
    expect(judge([s({ Hentai: 0.8 })]).reason).toBe('hentai');
    expect(judge([s({ Porn: 0.4, Hentai: 0.4 })]).reason).toBe('explicit');
    expect(judge([s({ Sexy: 0.95 })]).reason).toBe('sexy');
  });

  it('blocks if any one frame or tile is bad', () => {
    const v = judge([s({ Neutral: 1 }), s({ Neutral: 1 }), s({ Porn: 0.9 })]);
    expect(v.blocked).toBe(true);
    expect(v.peak.Porn).toBe(0.9);
    expect(v.peak.Neutral).toBe(1);
  });
});
