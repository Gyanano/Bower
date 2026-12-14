import {
  clampOklchToSrgbGamut,
  formatOklch,
  type OklabColor,
  oklabDistance,
  oklabDistanceSquared,
  oklabToOklch,
  srgb255ToOklab,
} from "@bower/shared";
import sharp from "sharp";

/** Guard against pixel bombs and multi-frame GIF/WebP/AVIF expansion. */
export const SHARP_SAFE_OPTIONS = {
  limitInputPixels: 40_000_000,
  pages: 1,
} as const;

export const PALETTE_MAX_COLORS = 6;
export const PALETTE_MERGE_THRESHOLD = 0.055;
export const PALETTE_MAX_ITERATIONS = 12;

interface LabSample {
  L: number;
  a: number;
  b: number;
  chroma: number;
}

interface PaletteCluster {
  L: number;
  a: number;
  b: number;
  count: number;
}

function collectLabSamples(
  rgba: Uint8Array,
  width: number,
  height: number,
  maxSamples = 4096,
): LabSample[] {
  const totalPixels = Math.max(0, Math.floor(width) * Math.floor(height));
  if (totalPixels === 0 || rgba.byteLength < totalPixels * 4) {
    return [];
  }
  const stride = Math.max(1, Math.floor(totalPixels / maxSamples));
  const samples: LabSample[] = [];
  for (let px = 0; px < totalPixels; px += stride) {
    const offset = px * 4;
    const alpha = rgba[offset + 3] ?? 255;
    if (alpha < 128) {
      continue;
    }
    const r = rgba[offset] ?? 0;
    const g = rgba[offset + 1] ?? 0;
    const b = rgba[offset + 2] ?? 0;
    const lab = srgb255ToOklab(r, g, b);
    samples.push({
      L: lab.L,
      a: lab.a,
      b: lab.b,
      chroma: Math.hypot(lab.a, lab.b),
    });
  }
  return samples;
}

function pickInitialCentroid(samples: readonly LabSample[]): OklabColor {
  let best = samples[0];
  let bestScore = Number.NEGATIVE_INFINITY;
  for (const sample of samples) {
    const score = sample.chroma * 2 - Math.abs(sample.L - 0.55) * 0.15;
    if (score > bestScore + 1e-12) {
      bestScore = score;
      best = sample;
    }
  }
  return best ? { L: best.L, a: best.a, b: best.b } : { L: 0.5, a: 0, b: 0 };
}

function initDeterministicCentroids(samples: readonly LabSample[], k: number): OklabColor[] {
  const centroids: OklabColor[] = [pickInitialCentroid(samples)];
  const minDistSq = new Float64Array(samples.length);
  for (let i = 0; i < samples.length; i += 1) {
    const s = samples[i];
    if (s && centroids[0]) {
      minDistSq[i] = oklabDistanceSquared(s, centroids[0]);
    }
  }

  while (centroids.length < k) {
    let farthestIdx = -1;
    let maxDistSq = 0;
    for (let i = 0; i < samples.length; i += 1) {
      const d2 = minDistSq[i] ?? 0;
      if (d2 > maxDistSq + 1e-12) {
        maxDistSq = d2;
        farthestIdx = i;
      }
    }
    if (farthestIdx === -1 || maxDistSq < 1e-6) {
      break;
    }
    const chosen = samples[farthestIdx];
    if (!chosen) {
      break;
    }
    const nextCentroid: OklabColor = { L: chosen.L, a: chosen.a, b: chosen.b };
    centroids.push(nextCentroid);
    for (let i = 0; i < samples.length; i += 1) {
      const s = samples[i];
      if (!s) continue;
      const d2 = oklabDistanceSquared(s, nextCentroid);
      if (d2 < (minDistSq[i] ?? Number.POSITIVE_INFINITY)) {
        minDistSq[i] = d2;
      }
    }
  }

  return centroids;
}

function mergeCloseClusters(initial: PaletteCluster[], mergeThreshold: number): PaletteCluster[] {
  const clusters = initial.filter((c) => c.count > 0).map((c) => ({ ...c }));
  while (clusters.length > 1) {
    let bestI = -1;
    let bestJ = -1;
    let minDist = Number.POSITIVE_INFINITY;

    for (let i = 0; i < clusters.length; i += 1) {
      const ci = clusters[i];
      if (!ci) continue;
      for (let j = i + 1; j < clusters.length; j += 1) {
        const cj = clusters[j];
        if (!cj) continue;
        const d = oklabDistance(ci, cj);
        if (d < minDist - 1e-12) {
          minDist = d;
          bestI = i;
          bestJ = j;
        }
      }
    }

    if (bestI === -1 || bestJ === -1 || minDist >= mergeThreshold) {
      break;
    }
    const a = clusters[bestI];
    const b = clusters[bestJ];
    if (!a || !b) {
      break;
    }
    const total = a.count + b.count;
    clusters[bestI] = {
      L: (a.L * a.count + b.L * b.count) / total,
      a: (a.a * a.count + b.a * b.count) / total,
      b: (a.b * a.count + b.b * b.count) / total,
      count: total,
    };
    clusters.splice(bestJ, 1);
  }
  return clusters;
}

/**
 * Extracts a deterministic OKLCH palette (up to 6 swatches) from raw RGBA pixels using
 * deterministic OKLab farthest-point K-Means++ initialization (zero Math.random).
 */
export function extractPaletteFromRgba(
  rgba: Uint8Array,
  width: number,
  height: number,
  options?: {
    maxColors?: number;
    mergeThreshold?: number;
    maxIterations?: number;
  },
): string[] {
  const maxColors = Math.max(1, options?.maxColors ?? PALETTE_MAX_COLORS);
  const mergeThreshold = options?.mergeThreshold ?? PALETTE_MERGE_THRESHOLD;
  const maxIterations = Math.max(1, options?.maxIterations ?? PALETTE_MAX_ITERATIONS);

  const samples = collectLabSamples(rgba, width, height);
  if (samples.length === 0) {
    return [];
  }

  let centroids = initDeterministicCentroids(samples, maxColors);
  const assignments = new Int32Array(samples.length).fill(-1);

  for (let iter = 0; iter < maxIterations; iter += 1) {
    let changed = false;
    const sumL = new Float64Array(centroids.length);
    const sumA = new Float64Array(centroids.length);
    const sumB = new Float64Array(centroids.length);
    const counts = new Int32Array(centroids.length);

    for (let i = 0; i < samples.length; i += 1) {
      const sample = samples[i];
      if (!sample) continue;
      let bestCluster = 0;
      let bestDistSq = Number.POSITIVE_INFINITY;
      for (let c = 0; c < centroids.length; c += 1) {
        const centroid = centroids[c];
        if (!centroid) continue;
        const d2 = oklabDistanceSquared(sample, centroid);
        if (d2 < bestDistSq - 1e-12) {
          bestDistSq = d2;
          bestCluster = c;
        }
      }
      if (assignments[i] !== bestCluster) {
        assignments[i] = bestCluster;
        changed = true;
      }
      sumL[bestCluster] = (sumL[bestCluster] ?? 0) + sample.L;
      sumA[bestCluster] = (sumA[bestCluster] ?? 0) + sample.a;
      sumB[bestCluster] = (sumB[bestCluster] ?? 0) + sample.b;
      counts[bestCluster] = (counts[bestCluster] ?? 0) + 1;
    }

    const nextCentroids: OklabColor[] = [];
    for (let c = 0; c < centroids.length; c += 1) {
      const count = counts[c] ?? 0;
      const prev = centroids[c];
      if (count > 0) {
        nextCentroids.push({
          L: (sumL[c] ?? 0) / count,
          a: (sumA[c] ?? 0) / count,
          b: (sumB[c] ?? 0) / count,
        });
      } else if (prev) {
        nextCentroids.push(prev);
      }
    }
    centroids = nextCentroids;
    if (!changed) {
      break;
    }
  }

  const finalClusters: PaletteCluster[] = centroids.map((c) => ({
    L: c.L,
    a: c.a,
    b: c.b,
    count: 0,
  }));
  for (let i = 0; i < samples.length; i += 1) {
    const idx = assignments[i] ?? 0;
    const target = finalClusters[idx];
    if (target) {
      target.count += 1;
    }
  }

  const merged = mergeCloseClusters(finalClusters, mergeThreshold);
  const scored = merged
    .map((cluster) => {
      const oklch = clampOklchToSrgbGamut(
        oklabToOklch({ L: cluster.L, a: cluster.a, b: cluster.b }),
      );
      const salienceScore = cluster.count * (1 + oklch.C * 1.6);
      return {
        oklch,
        formatted: formatOklch(oklch),
        salienceScore,
      };
    })
    .sort((a, b) => {
      if (Math.abs(b.salienceScore - a.salienceScore) > 1e-9) {
        return b.salienceScore - a.salienceScore;
      }
      if (Math.abs(b.oklch.L - a.oklch.L) > 1e-9) {
        return b.oklch.L - a.oklch.L;
      }
      return a.oklch.H - b.oklch.H;
    });

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const item of scored) {
    if (!seen.has(item.formatted)) {
      seen.add(item.formatted);
      unique.push(item.formatted);
    }
    if (unique.length >= maxColors) {
      break;
    }
  }
  return unique;
}

/**
 * Decodes an image buffer at `<= 64x64` RGBA using pixel-bomb/multi-frame guards
 * and extracts a deterministic OKLCH palette.
 */
export async function extractPaletteFromImageBuffer(bytes: Uint8Array): Promise<string[]> {
  const { data, info } = await sharp(Buffer.from(bytes), SHARP_SAFE_OPTIONS)
    .rotate()
    .resize({ width: 64, height: 64, fit: "inside", withoutEnlargement: true })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });

  return extractPaletteFromRgba(new Uint8Array(data), info.width, info.height);
}
