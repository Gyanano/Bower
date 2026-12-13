import { BowerError } from "@bower/shared";
import sharp from "sharp";
import { SHARP_SAFE_OPTIONS } from "../palette.js";

export const AI_MAX_IMAGE_EDGE = 1568;
export const AI_DEFAULT_JPEG_QUALITY = 82;
export const AI_MAX_IMAGE_BYTES = Math.floor(1.5 * 1024 * 1024); // 1.5 MiB
export const AI_MAX_DISTILLATION_IMAGES = 8;

export interface PreparedAiImage {
  mimeType: "image/jpeg";
  bytes: Uint8Array;
  base64: string;
  width: number;
  height: number;
}

/**
 * Normalizes an arbitrary image buffer to a JPEG with long edge `<= 1568px` (quality 82 by default)
 * and total encoded size `< 1.5 MiB`.
 */
export async function prepareImageForAi(rawBytes: Uint8Array): Promise<PreparedAiImage> {
  if (rawBytes.byteLength === 0) {
    throw new BowerError("UNSUPPORTED_IMAGE_FORMAT", "Cannot prepare empty image buffer for AI");
  }

  const attempts: Array<{ maxEdge: number; quality: number }> = [
    { maxEdge: AI_MAX_IMAGE_EDGE, quality: AI_DEFAULT_JPEG_QUALITY },
    { maxEdge: AI_MAX_IMAGE_EDGE, quality: 72 },
    { maxEdge: 1280, quality: 65 },
    { maxEdge: 1024, quality: 55 },
  ];

  for (const attempt of attempts) {
    const { data, info } = await sharp(Buffer.from(rawBytes), SHARP_SAFE_OPTIONS)
      .rotate()
      .resize({
        width: attempt.maxEdge,
        height: attempt.maxEdge,
        fit: "inside",
        withoutEnlargement: true,
      })
      .jpeg({ quality: attempt.quality, mozjpeg: false })
      .toBuffer({ resolveWithObject: true });

    if (data.byteLength < AI_MAX_IMAGE_BYTES) {
      const bytes = new Uint8Array(data);
      return {
        mimeType: "image/jpeg",
        bytes,
        base64: data.toString("base64"),
        width: info.width,
        height: info.height,
      };
    }
  }

  throw new BowerError(
    "FILE_TOO_LARGE",
    `Prepared AI JPEG image could not fit under ${AI_MAX_IMAGE_BYTES} bytes`,
    { maxBytes: AI_MAX_IMAGE_BYTES },
  );
}

/**
 * Prepares up to `AI_MAX_DISTILLATION_IMAGES` (8) images for multimodal taste distillation.
 */
export async function prepareImagesForAi(
  images: readonly Uint8Array[],
  options?: { maxImages?: number },
): Promise<PreparedAiImage[]> {
  const maxImages = options?.maxImages ?? AI_MAX_DISTILLATION_IMAGES;
  if (images.length === 0) {
    throw new BowerError("VALIDATION_ERROR", "At least one image is required for AI distillation");
  }
  if (images.length > maxImages) {
    throw new BowerError(
      "VALIDATION_ERROR",
      `Too many images for AI distillation (${images.length} > ${maxImages})`,
      { count: images.length, maxImages },
    );
  }

  return Promise.all(images.map((img) => prepareImageForAi(img)));
}
