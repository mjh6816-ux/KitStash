/**
 * Shrink a photo in the browser before it is uploaded to Supabase Storage.
 *
 * - Resizes so the long edge is at most MAX_EDGE px (never upscales).
 * - Re-encodes as JPEG at the given quality (typically ~200-400 KB).
 * - Applies EXIF orientation so iPhone photos are not rotated.
 * - If anything fails (unsupported format such as HEIC in some browsers,
 *   canvas unavailable, etc.) the original file is returned unchanged so the
 *   upload still works.
 */

export const MAX_EDGE = 1600;
export const JPEG_QUALITY = 0.8;

type Decoded = {
  source: CanvasImageSource;
  width: number;
  height: number;
  close: () => void;
};

async function decode(file: File): Promise<Decoded> {
  // createImageBitmap with imageOrientation "from-image" bakes in the EXIF
  // rotation. Supported in current Safari, Chrome and Firefox.
  if (typeof createImageBitmap === "function") {
    try {
      const bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
      return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
    } catch {
      // Older browsers may reject the options bag or the format; fall through.
      try {
        const bmp = await createImageBitmap(file);
        return { source: bmp, width: bmp.width, height: bmp.height, close: () => bmp.close() };
      } catch {
        // fall through to <img>
      }
    }
  }

  // Fallback: <img> decoding. Modern browsers apply EXIF orientation by default.
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.decoding = "async";
    img.src = url;
    await img.decode();
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    if (!width || !height) throw new Error("Image has no dimensions");
    return { source: img, width, height, close: () => URL.revokeObjectURL(url) };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

function canvasToBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob), type, quality);
    } catch {
      resolve(null);
    }
  });
}

function jpegName(name: string): string {
  const base = name.replace(/\.[^./\\]+$/, "");
  return (base || "photo") + ".jpg";
}

/**
 * Returns a resized JPEG File, or the original file if compression is not
 * possible or would not make the file smaller.
 */
export async function compressImageForUpload(
  file: File,
  maxEdge: number = MAX_EDGE,
  quality: number = JPEG_QUALITY
): Promise<File> {
  if (typeof document === "undefined") return file;
  // Animated GIFs and SVGs would lose animation / scalability; leave them alone.
  if (file.type === "image/gif" || file.type === "image/svg+xml") return file;

  let decoded: Decoded | null = null;
  try {
    decoded = await decode(file);
    const { width, height } = decoded;
    const scale = Math.min(1, maxEdge / Math.max(width, height));
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement("canvas");
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext("2d");
    if (!ctx) return file;

    // JPEG has no transparency: paint white behind transparent PNGs.
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(decoded.source, 0, 0, targetW, targetH);

    const blob = await canvasToBlob(canvas, "image/jpeg", quality);
    // Release canvas memory (important on iOS).
    canvas.width = 0;
    canvas.height = 0;
    if (!blob || blob.size === 0 || blob.type !== "image/jpeg") return file;

    // Keep the original if it is already small and shrinking did not help.
    if (blob.size >= file.size && scale === 1 && /^image\/jpe?g$/.test(file.type)) return file;

    return new File([blob], jpegName(file.name), {
      type: "image/jpeg",
      lastModified: Date.now(),
    });
  } catch {
    return file;
  } finally {
    decoded?.close();
  }
}
