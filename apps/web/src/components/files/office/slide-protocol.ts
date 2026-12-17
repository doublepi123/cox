// Adapted from opencode (MIT). Copyright (c) 2025 opencode. See LICENSE.opencode.
import type { Method } from "./worker-rpc";

/** The longest side a decoded picture keeps: enough for a full-width slide on a high-density screen. */
export const maxImageSide = 2560;

/** What the window shows of one slide besides its bitmap. */
export type SlideSummary = {
  /** In CSS pixels. */
  readonly width: number;
  readonly height: number;
  readonly hidden: boolean;
  readonly notes: string | undefined;
};

export type VectorSize = { readonly width: number; readonly height: number };

/**
 * An SVG picture the worker cannot decode, which the window rasterizes at `size`, or at its own capped size when
 * absent. When `tile` is set alongside `size`, the raster covers both `size` and the picture's capped natural size.
 */
export type VectorRequest = {
  readonly asset: string;
  readonly blob: Blob;
  readonly size: VectorSize | undefined;
  readonly tile?: boolean | undefined;
};

/** A rasterized SVG picture and its natural size, or none when the window could not decode it either. */
export type VectorBitmap = {
  readonly asset: string;
  readonly bitmap: ImageBitmap | undefined;
  readonly size?: VectorSize | undefined;
};

export function cappedVectorSize(natural: VectorSize): VectorSize {
  const shrink = Math.min(1, maxImageSide / Math.max(natural.width, natural.height));
  return {
    width: Math.max(1, Math.round(natural.width * shrink)),
    height: Math.max(1, Math.round(natural.height * shrink)),
  };
}

export function vectorRasterSize(
  request: Pick<VectorRequest, "size" | "tile">,
  natural: VectorSize | undefined,
): VectorSize | undefined {
  if (!natural) return request.size;
  const intrinsic = cappedVectorSize(natural);
  if (!request.size) return intrinsic;
  if (!request.tile) return request.size;
  return {
    width: Math.max(request.size.width, intrinsic.width),
    height: Math.max(request.size.height, intrinsic.height),
  };
}

export function intrinsicTileScale(
  intrinsic: VectorSize | undefined,
  bitmap: VectorSize | undefined,
): { readonly x: number; readonly y: number } | undefined {
  if (
    !intrinsic ||
    !bitmap ||
    intrinsic.width <= 0 ||
    intrinsic.height <= 0 ||
    bitmap.width <= 0 ||
    bitmap.height <= 0 ||
    (intrinsic.width === bitmap.width && intrinsic.height === bitmap.height)
  )
    return undefined;
  return { x: intrinsic.width / bitmap.width, y: intrinsic.height / bitmap.height };
}

export type SlidePainted =
  | {
      readonly kind: "painted";
      /** The slide at the requested density, or less when that would exceed the bitmap caps. */
      readonly bitmap: ImageBitmap;
      /** SVG pictures the slide drew without, or too coarse: paint again once the worker has them. */
      readonly vectors: readonly VectorRequest[];
    }
  /** The slide does not lay out, or does not paint even without shadows. */
  | { readonly kind: "failed" }
  /** The caller aborted the paint while it ran. */
  | { readonly kind: "cancelled" };

/** The PowerPoint worker's methods. */
export type SlideMethods = {
  /** Opens the deck once per worker, its fonts included. Rejects when the engine cannot read it. */
  readonly open: Method<{ readonly bytes: ArrayBuffer }, readonly SlideSummary[]>;
  /** Paints one slide at `density` device pixels per CSS pixel. */
  readonly paint: Method<{ readonly index: number; readonly density: number }, SlidePainted>;
  /** Hands over SVG pictures rasterized for `VectorRequest`s. */
  readonly vectors: Method<readonly VectorBitmap[], void>;
};
