import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { inspectSource, type AssetFormat } from "./image-inspection";
import { normalizeDeclarationOptions, normalizeImageOptions } from "./image-options";
import type { ImageOptions, ImageOutputFormat, ImagePipelineOptions } from "./image-types";

type SharpFactory = (typeof import("sharp"))["default"];
export type SharpLoader = () => Promise<SharpFactory>;
type TransformFormat = "avif" | "webp" | "jpeg" | "png";

export interface EmittedVariant {
  referenceId: string;
  width: number;
  height: number;
  format: AssetFormat;
  mime: string;
}

export interface AssetPluginContext {
  addWatchFile?(id: string): void;
  emitFile(file: { type: "asset"; name: string; source: string | Uint8Array }): string;
  getFileName(referenceId: string): string;
}

export interface ProcessedImage {
  declarationKey: string;
  sourcePath: string;
  sourceHash: string;
  declarationOptions: ImageOptions;
  transformKey: string;
  encoder: string;
  fallback: EmittedVariant;
  variants: EmittedVariant[];
  passThrough: boolean;
}

function hash(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}

export async function readImageSource(sourcePath: string): Promise<Buffer> {
  try {
    return await fs.readFile(sourcePath);
  } catch (cause) {
    throw new Error(
      `@askrjs/vite could not read responsive image source ${sourcePath}. Restore the image and rebuild.`,
      { cause },
    );
  }
}

export function declarationKey(sourcePath: string, options: ImageOptions): string {
  return hash(`${sourcePath}\0${JSON.stringify(normalizeDeclarationOptions(options))}`);
}

export const defaultSharpLoader: SharpLoader = async () => (await import("sharp")).default;

async function loadSharp(loader: SharpLoader): Promise<SharpFactory> {
  try {
    return await loader();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ERR_MODULE_NOT_FOUND") {
      throw new Error(
        '@askrjs/vite responsive images require the optional peer "sharp". Install sharp@^0.35.6 and rebuild.',
        { cause: error },
      );
    }
    throw error;
  }
}

function sourceFormat(format: string | undefined): "jpeg" | "png" | undefined {
  if (format === "jpeg" || format === "jpg") return "jpeg";
  return format === "png" ? "png" : undefined;
}

function extension(format: AssetFormat): string {
  return format === "jpeg" ? "jpg" : format;
}

function mime(format: AssetFormat): string {
  return format === "jpeg" ? "image/jpeg" : `image/${format}`;
}

function outputName(sourcePath: string, width: number, format: EmittedVariant["format"]): string {
  const basename = path.basename(sourcePath, path.extname(sourcePath));
  return `${basename}-${width}.${extension(format)}`;
}

function outputHeight(
  width: number,
  sourceWidth: number,
  sourceHeight: number,
  aspectRatio: number | undefined,
): number {
  return Math.max(1, Math.round(width / (aspectRatio ?? sourceWidth / sourceHeight)));
}

const DIGEST_LENGTH = 32;

function digest(value: Buffer): Buffer {
  return createHash("sha256").update(value).digest();
}

/**
 * A cache entry is the encoded image followed by its digest, so that a file
 * which was cut short or damaged is encoded again instead of being shipped.
 */
async function readCacheEntry(cachePath: string): Promise<Buffer | undefined> {
  const entry = await fs.readFile(cachePath).catch(() => undefined);
  if (!entry || entry.length <= DIGEST_LENGTH) return undefined;
  const encoded = entry.subarray(0, -DIGEST_LENGTH);
  return digest(encoded).equals(entry.subarray(-DIGEST_LENGTH)) ? encoded : undefined;
}

/**
 * Other builds share the cache, so an entry appears under its name only when
 * whole. The cache is optional: when it cannot be written, as in a read-only
 * folder or on a full disk, the image is not cached and the build goes on.
 */
async function writeCacheEntry(cachePath: string, encoded: Buffer): Promise<void> {
  const temporaryPath = `${cachePath}.${randomUUID()}.tmp`;
  try {
    await fs.mkdir(path.dirname(cachePath), { recursive: true });
    await fs.writeFile(temporaryPath, Buffer.concat([encoded, digest(encoded)]));
    await fs.rename(temporaryPath, cachePath);
  } catch {
    // This build has the image already, so only a later build encodes it again.
  } finally {
    await fs.rm(temporaryPath, { force: true }).catch(() => undefined);
  }
}

async function encodedVariant(
  sharp: SharpFactory,
  source: Buffer,
  cacheDir: string,
  transformKey: string,
  width: number,
  height: number,
  format: TransformFormat,
  options: ReturnType<typeof normalizeImageOptions>,
): Promise<Buffer> {
  const cachePath = path.join(cacheDir, `${transformKey}-${width}.${extension(format)}.cache`);
  const cached = await readCacheEntry(cachePath);
  if (cached) return cached;

  let pipeline = sharp(source, { animated: false }).autoOrient();
  pipeline =
    options.fit === "cover"
      ? pipeline.resize({ width, height, fit: "cover", position: options.position })
      : pipeline.resize({ width, fit: "inside", withoutEnlargement: true });
  if (format === "avif") pipeline = pipeline.avif({ quality: options.quality.avif });
  else if (format === "webp") pipeline = pipeline.webp({ quality: options.quality.webp });
  else if (format === "jpeg") pipeline = pipeline.jpeg({ quality: options.quality.jpeg });
  else {
    pipeline = pipeline.png(
      options.quality.png === 100
        ? { compressionLevel: 9 }
        : { compressionLevel: 9, quality: options.quality.png },
    );
  }
  const encoded = await pipeline.toBuffer();
  await writeCacheEntry(cachePath, encoded);
  return encoded;
}

function variantFormats(
  formats: readonly ImageOutputFormat[],
  fallback: "jpeg" | "png",
): Array<"avif" | "webp" | "jpeg" | "png"> {
  const output: Array<"avif" | "webp" | "jpeg" | "png"> = [];
  for (const format of formats) {
    const resolved = format === "source" ? fallback : format;
    if (!output.includes(resolved)) output.push(resolved);
  }
  if (!output.includes(fallback)) output.push(fallback);
  return output;
}

function passThroughImage(
  context: AssetPluginContext,
  sourcePath: string,
  source: Buffer,
  width: number,
  height: number,
  format: AssetFormat,
): { fallback: EmittedVariant; variants: EmittedVariant[] } {
  const referenceId = context.emitFile({ type: "asset", name: path.basename(sourcePath), source });
  const fallback = { referenceId, width, height, format, mime: mime(format) };
  return { fallback, variants: [fallback] };
}

export async function processImage(
  context: AssetPluginContext,
  sourcePath: string,
  declarationOptions: ImageOptions,
  globalOptions: ImagePipelineOptions,
  cacheDir: string,
  sharpLoader: SharpLoader,
): Promise<ProcessedImage> {
  const source = await readImageSource(sourcePath);
  const sourceHash = hash(source);
  const normalized = normalizeImageOptions(globalOptions, declarationOptions);
  const inspection = inspectSource(sourcePath, source);
  const key = declarationKey(sourcePath, declarationOptions);
  const shouldPassThroughWithoutSharp =
    !inspection.transformable ||
    inspection.animated ||
    (normalized.fit === "inside" && inspection.width <= normalized.widths[0]!);
  if (shouldPassThroughWithoutSharp) {
    const encoder = "passthrough";
    return {
      declarationKey: key,
      sourcePath,
      sourceHash,
      declarationOptions: normalizeDeclarationOptions(declarationOptions),
      transformKey: hash(`${sourceHash}\0${JSON.stringify(normalized)}\0${encoder}`),
      encoder,
      ...passThroughImage(
        context,
        sourcePath,
        source,
        inspection.width,
        inspection.height,
        inspection.format,
      ),
      passThrough: true,
    };
  }
  const sharp = await loadSharp(sharpLoader);
  const metadata = await sharp(source, { animated: true }).metadata();
  const sourceWidth = metadata.autoOrient.width ?? metadata.width;
  const sourceHeight =
    (metadata.pages ?? 1) > 1
      ? (metadata.pageHeight ?? metadata.height)
      : (metadata.autoOrient.height ?? metadata.height);
  if (!sourceWidth || !sourceHeight) {
    throw new Error(`@askrjs/vite could not determine intrinsic dimensions for ${sourcePath}.`);
  }
  const encoder = `sharp@${sharp.versions.sharp}`;
  const transformKey = hash(`${sourceHash}\0${JSON.stringify(normalized)}\0${encoder}`);
  const fallbackFormat = sourceFormat(metadata.format);

  const shouldPassThrough = (metadata.pages ?? 1) > 1 || !fallbackFormat;
  if (shouldPassThrough) {
    return {
      declarationKey: key,
      sourcePath,
      sourceHash,
      declarationOptions: normalizeDeclarationOptions(declarationOptions),
      transformKey,
      encoder,
      ...passThroughImage(
        context,
        sourcePath,
        source,
        sourceWidth,
        sourceHeight,
        fallbackFormat ?? inspection.format,
      ),
      passThrough: true,
    };
  }

  const maximumWidth =
    normalized.fit === "cover"
      ? Math.min(sourceWidth, Math.floor(sourceHeight * normalized.aspectRatio!))
      : sourceWidth;
  if (maximumWidth < 1) {
    throw new Error(
      `@askrjs/vite cannot crop ${sourcePath} to aspect ratio ${normalized.aspectRatio} without upscaling.`,
    );
  }
  const widths = normalized.widths.filter((width) => width <= maximumWidth);
  if (!widths.includes(maximumWidth)) widths.push(maximumWidth);
  widths.sort((left, right) => left - right);
  const variants: EmittedVariant[] = [];
  for (const format of variantFormats(normalized.formats, fallbackFormat)) {
    for (const width of widths) {
      const height = outputHeight(
        width,
        sourceWidth,
        sourceHeight,
        normalized.fit === "cover" ? normalized.aspectRatio : undefined,
      );
      const buffer = await encodedVariant(
        sharp,
        source,
        cacheDir,
        transformKey,
        width,
        height,
        format,
        normalized,
      );
      variants.push({
        referenceId: context.emitFile({
          type: "asset",
          name: outputName(sourcePath, width, format),
          source: buffer,
        }),
        width,
        height,
        format,
        mime: mime(format),
      });
    }
  }
  return {
    declarationKey: key,
    sourcePath,
    sourceHash,
    declarationOptions: normalizeDeclarationOptions(declarationOptions),
    transformKey,
    encoder,
    fallback: variants.filter((variant) => variant.format === fallbackFormat).at(-1)!,
    variants,
    passThrough: false,
  };
}
