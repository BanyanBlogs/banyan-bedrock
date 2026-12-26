export const MAX_POST_IMAGE_INPUT_BYTES = 20_000_000;
export const MAX_POST_IMAGE_BASE64_CHARS = 750_000; // ~560 KB binary — safely under Firestore's 1 MiB doc limit
export const MAX_PASSTHROUGH_GIF_BYTES = 520_000;

export type CompressedPostImage = {
  dataBase64: string;
  mimeType: string;
  previewUrl: string;
  compressedBytes: number;
  originalBytes: number;
  width?: number;
  height?: number;
};

export function computeFitDimensions(
  width: number,
  height: number,
  maxDimension: number,
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 1, height: 1 };
  }
  const longest = Math.max(width, height);
  if (longest <= maxDimension) {
    return { width: Math.max(1, Math.round(width)), height: Math.max(1, Math.round(height)) };
  }
  const scale = maxDimension / longest;
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  };
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Couldn't read that image."));
    };
    reader.onerror = () => reject(new Error("Couldn't read that image."));
    reader.readAsDataURL(file);
  });
}

function loadImageElement(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("Couldn't decode that photo. Try a JPEG, PNG, WebP, or GIF."));
    img.src = src;
  });
}

const COMPRESSION_PASSES: { maxDim: number; qualities: number[] }[] = [
  { maxDim: 1440, qualities: [0.84, 0.72, 0.6, 0.48] },
  { maxDim: 1080, qualities: [0.65, 0.5] },
  { maxDim: 800, qualities: [0.55, 0.42] },
];

export async function compressPostImage(
  file: File,
  opts?: { maxBase64Chars?: number },
): Promise<CompressedPostImage> {
  const maxBase64Chars = opts?.maxBase64Chars ?? MAX_POST_IMAGE_BASE64_CHARS;
  if (file.type && !file.type.startsWith("image/")) {
    throw new Error("Pick an image file (JPEG, PNG, WebP, or GIF).");
  }
  if (file.size > MAX_POST_IMAGE_INPUT_BYTES) {
    throw new Error("That photo is over 20 MB. Pick a smaller one.");
  }

  // Keep small animated GIFs intact instead of flattening to a single JPEG frame.
  if (file.type === "image/gif" && file.size <= MAX_PASSTHROUGH_GIF_BYTES) {
    const dataUrl = await readFileAsDataUrl(file);
    const dataBase64 = dataUrl.slice(dataUrl.indexOf(",") + 1);
    if (dataBase64.length <= maxBase64Chars) {
      return {
        dataBase64,
        mimeType: "image/gif",
        previewUrl: dataUrl,
        compressedBytes: Math.round((dataBase64.length * 3) / 4),
        originalBytes: file.size,
      };
    }
  }

  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await loadImageElement(objectUrl);
    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) {
      throw new Error("Your browser couldn't process that image.");
    }

    for (const pass of COMPRESSION_PASSES) {
      const { width, height } = computeFitDimensions(naturalW, naturalH, pass.maxDim);
      canvas.width = width;
      canvas.height = height;
      // Fill white behind transparent PNGs/WebPs before JPEG encoding
      ctx.fillStyle = "#ffffff";
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(img, 0, 0, width, height);

      for (const quality of pass.qualities) {
        const dataUrl = canvas.toDataURL("image/jpeg", quality);
        const prefix = "data:image/jpeg;base64,";
        if (!dataUrl.startsWith(prefix)) continue;
        const dataBase64 = dataUrl.slice(prefix.length);
        if (dataBase64.length <= maxBase64Chars) {
          return {
            dataBase64,
            mimeType: "image/jpeg",
            previewUrl: dataUrl,
            compressedBytes: Math.round((dataBase64.length * 3) / 4),
            originalBytes: file.size,
            width,
            height,
          };
        }
      }
    }

    throw new Error("That photo is still too large after compression. Try cropping or picking another one.");
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
