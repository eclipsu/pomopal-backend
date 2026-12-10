/**
 * What counts as "not allowed" for avatars and banners. nsfwjs gives five
 * probabilities that sum to ~1; these thresholds turn them into a decision.
 *
 * Tuned to miss a borderline beach photo rather than block it: Pomopal
 * profiles are public, but most uploads are selfies, anime and lo-fi art.
 */

export const NSFW_CLASSES = [
  'Drawing',
  'Hentai',
  'Neutral',
  'Porn',
  'Sexy',
] as const;
export type NsfwClass = (typeof NSFW_CLASSES)[number];
export type NsfwScores = Record<NsfwClass, number>;

export const NSFW_THRESHOLDS = {
  /** Photographic explicit content. */
  porn: 0.6,
  /** Drawn explicit content. Anime art often scores 0.2–0.4 here, so higher. */
  hentai: 0.7,
  /** Both explicit classes together, for images the model can't place. */
  explicit: 0.75,
  /** Suggestive. Only very confident calls; swimwear lives around 0.5–0.8. */
  sexy: 0.9,
} as const;

export interface NsfwVerdict {
  blocked: boolean;
  /** Which rule fired, for logs. */
  reason: 'porn' | 'hentai' | 'explicit' | 'sexy' | null;
  /** Highest score per class across every sample we looked at. */
  peak: NsfwScores;
}

export function emptyScores(): NsfwScores {
  return { Drawing: 0, Hentai: 0, Neutral: 0, Porn: 0, Sexy: 0 };
}

export function judgeSample(s: NsfwScores): NsfwVerdict['reason'] {
  if (s.Porn >= NSFW_THRESHOLDS.porn) return 'porn';
  if (s.Hentai >= NSFW_THRESHOLDS.hentai) return 'hentai';
  if (s.Porn + s.Hentai >= NSFW_THRESHOLDS.explicit) return 'explicit';
  if (s.Sexy >= NSFW_THRESHOLDS.sexy) return 'sexy';
  return null;
}

/**
 * One bad sample blocks the whole image: a GIF with one explicit frame, or a
 * wide banner with something in the corner, is still not okay.
 */
export function judge(samples: NsfwScores[]): NsfwVerdict {
  const peak = emptyScores();
  let reason: NsfwVerdict['reason'] = null;
  for (const s of samples) {
    for (const c of NSFW_CLASSES) peak[c] = Math.max(peak[c], s[c] ?? 0);
    reason ??= judgeSample(s);
  }
  return { blocked: reason !== null, reason, peak };
}
