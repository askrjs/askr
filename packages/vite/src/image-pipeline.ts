import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { ResolvedConfig } from "vite";
import { imageDeclarations, type ImageDeclaration } from "./image-declarations";
import {
  IMAGE_METADATA_PATH,
  IMAGE_METADATA_VERSION,
  type ImageMetadataEntry,
  type ImageMetadataRecord,
} from "./image-metadata";
import type { ImagePipelineOptions, ResponsiveImage } from "./image-types";
import { tracePosition, type RawSourceMap, type TextEdit } from "./source-map-rewrites";
import {
  declarationKey,
  defaultSharpLoader,
  processImage,
  readImageSource,
  type AssetPluginContext,
  type EmittedVariant,
  type ProcessedImage,
  type SharpLoader,
} from "./image-transform";

/** The plugin context of a `transform` hook. */
export interface ImageTransformContext extends AssetPluginContext {
  environment?: { config?: { consumer?: string } };
  getCombinedSourcemap?(): unknown;
  warn?(message: string): void;
}

/** `file:line:column` of an offset, mapped back through earlier plugins' transforms. */
function location(
  context: ImageTransformContext,
  code: string,
  id: string,
  offset: number,
): string {
  const before = code.slice(0, offset).split("\n");
  let line = before.length - 1;
  let column = before.at(-1)!.length;
  try {
    const map = context.getCombinedSourcemap?.() as RawSourceMap | undefined;
    const original = map && tracePosition(map, line, column);
    if (original) ({ line, column } = original);
  } catch {
    // Without a usable map, the position in the current code is the best there is.
  }
  // A byte order mark is not a column that editors show.
  if (line === 0 && code.startsWith("\uFEFF")) column -= 1;
  return `${id.split("?", 1)[0]}:${line + 1}:${column + 1}`;
}

export interface ImagePipelineTransform {
  code: string;
  edits: TextEdit[];
}

function urlExpression(referenceId: string): string {
  return `import.meta.ROLLUP_FILE_URL_${referenceId}`;
}

function mime(format: EmittedVariant["format"]): string {
  return format === "jpeg" ? "image/jpeg" : `image/${format}`;
}

function encodeAssetFileName(fileName: string): string {
  return fileName.split("/").map(encodeURIComponent).join("/");
}

function srcsetExpression(variants: readonly EmittedVariant[]): string {
  return `[${variants.map((variant) => `${urlExpression(variant.referenceId)} + ${JSON.stringify(` ${variant.width}w`)}`).join(",")}].join(", ")`;
}

function imageExpression(processed: ProcessedImage): string {
  const fallbackVariants = processed.variants.filter(
    (variant) => variant.format === processed.fallback.format,
  );
  const modernFormats = ["avif", "webp"] as const;
  const sources = processed.passThrough
    ? []
    : modernFormats.flatMap((format) => {
        const variants = processed.variants.filter((variant) => variant.format === format);
        return variants.length === 0
          ? []
          : [`{type:${JSON.stringify(mime(format))},srcset:${srcsetExpression(variants)}}`];
      });
  return `{__askrImage:true,src:${urlExpression(processed.fallback.referenceId)},${
    processed.passThrough ? "" : `srcset:${srcsetExpression(fallbackVariants)},`
  }width:${processed.fallback.width},height:${processed.fallback.height},sources:[${sources.join(",")}]}`;
}

function builtUrl(base: string, fileName: string): string {
  // Encode URL delimiters such as # as well as whitespace, while preserving
  // directory separators in Rollup's emitted asset path.
  const encodedFileName = encodeAssetFileName(fileName);
  if (/^https?:\/\//.test(base))
    return new URL(encodedFileName, base.endsWith("/") ? base : `${base}/`).href;
  if (base === "" || base === "./" || base === ".")
    return `${base === "." ? "./" : base}${encodedFileName}`;
  return `${base.endsWith("/") ? base : `${base}/`}${encodedFileName}`;
}

function responsiveMetadata(
  processed: ProcessedImage,
  fileName: (referenceId: string) => string,
  base: string,
): ResponsiveImage {
  const url = (variant: EmittedVariant) => builtUrl(base, fileName(variant.referenceId));
  const srcset = (variants: readonly EmittedVariant[]) =>
    variants.map((variant) => `${url(variant)} ${variant.width}w`).join(", ");
  const fallbackVariants = processed.variants.filter(
    (variant) => variant.format === processed.fallback.format,
  );
  return {
    __askrImage: true,
    src: url(processed.fallback),
    ...(processed.passThrough ? {} : { srcset: srcset(fallbackVariants) }),
    width: processed.fallback.width,
    height: processed.fallback.height,
    sources: processed.passThrough
      ? []
      : (["avif", "webp"] as const).flatMap((format) => {
          const variants = processed.variants.filter((variant) => variant.format === format);
          return variants.length === 0 ? [] : [{ type: mime(format), srcset: srcset(variants) }];
        }),
  };
}

export class ImagePipeline {
  readonly #options: ImagePipelineOptions;
  readonly #processed = new Map<string, ProcessedImage>();
  readonly #sharpLoader: SharpLoader;
  #config: ResolvedConfig | undefined;

  constructor(options: ImagePipelineOptions, sharpLoader: SharpLoader = defaultSharpLoader) {
    this.#options = options;
    this.#sharpLoader = sharpLoader;
  }

  configure(config: ResolvedConfig): void {
    this.#config = config;
  }

  beginBuild(watchMode?: boolean): Promise<void> | void {
    // Emission references belong to one build; encoded bytes remain in the disk cache.
    this.#processed.clear();
    const activeWatchMode = watchMode ?? Boolean(this.#config?.build?.watch);
    if (!this.#config || activeWatchMode || this.#config.build?.ssr) return;
    // A fresh client build owns the metadata file, even when it has no images.
    // Remove the previous declaration set before duplicate plugin instances run.
    return fs.rm(path.join(this.#config.root, IMAGE_METADATA_PATH), { force: true });
  }

  async transform(
    context: AssetPluginContext,
    code: string,
    id: string,
  ): Promise<string | undefined> {
    return (await this.transformWithEdits(context, code, id))?.code;
  }

  async transformWithEdits(
    context: ImageTransformContext,
    code: string,
    id: string,
  ): Promise<ImagePipelineTransform | undefined> {
    const locate = (offset: number) => location(context, code, id, offset);
    const found = imageDeclarations(code, id, {
      browserBuild:
        this.#config?.command === "build" &&
        !this.#config.build?.ssr &&
        context.environment?.config?.consumer !== "server",
      locate,
      warn: (message) => context.warn?.(message),
    });
    if (found.length === 0) return undefined;
    if (!this.#config) throw new Error("@askrjs/vite image pipeline was not configured.");
    if (this.#config.command !== "build") {
      throw new Error(
        `@askrjs/vite responsive image declarations currently require a Vite+ build. (${locate(found[0]!.offset)})`,
      );
    }
    const cacheDir = path.join(this.#config.root, "node_modules/.cache/@askrjs/vite/images");
    let transformed = code;
    const edits: TextEdit[] = [];
    for (const declaration of [...found].reverse()) {
      let processed: ProcessedImage;
      try {
        processed = await this.#process(context, declaration, id, cacheDir);
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : String(cause);
        const location = locate(declaration.offset);
        if (declaration.required) throw new Error(`${detail} (${location})`, { cause });
        // What may be an unrelated function of the same name only warns.
        context.warn?.(`@askrjs/vite did not process this call: ${detail} (${location})`);
        continue;
      }
      const metadata = imageExpression(processed);
      const replacement = declaration.whole ? `image(${metadata})` : metadata;
      edits.push({ start: declaration.start, end: declaration.end, replacement });
      transformed = `${transformed.slice(0, declaration.start)}${replacement}${transformed.slice(declaration.end)}`;
    }
    if (edits.length === 0) return undefined;
    return { code: transformed, edits: edits.sort((left, right) => left.start - right.start) };
  }

  async #process(
    context: AssetPluginContext,
    declaration: ImageDeclaration,
    id: string,
    cacheDir: string,
  ): Promise<ProcessedImage> {
    const sourcePath = fileURLToPath(
      new URL(declaration.source, pathToFileURL(id.split("?", 1)[0]!)),
    );
    context.addWatchFile?.(sourcePath);
    const key = declarationKey(sourcePath, declaration.options);
    let processed = this.#processed.get(key);
    if (processed) {
      const sourceHash = createHash("sha256")
        .update(await readImageSource(sourcePath))
        .digest("hex");
      if (sourceHash !== processed.sourceHash) processed = undefined;
    }
    if (!processed) {
      processed = await processImage(
        context,
        sourcePath,
        declaration.options,
        this.#options,
        cacheDir,
        this.#sharpLoader,
      );
      this.#processed.set(key, processed);
    }
    return processed;
  }

  async writeMetadata(context: AssetPluginContext): Promise<void> {
    if (!this.#config) return;
    // SSR outputs must not replace the checked metadata from the client build.
    if (this.#config.build?.ssr) return;
    if (this.#processed.size === 0 && !this.#config.build?.watch) return;
    const entries: Record<string, ImageMetadataEntry> = {};
    for (const processed of [...this.#processed.values()].sort((left, right) =>
      left.declarationKey.localeCompare(right.declarationKey),
    )) {
      entries[processed.declarationKey] = {
        sourcePath: processed.sourcePath,
        sourceHash: processed.sourceHash,
        declarationOptions: processed.declarationOptions,
        transformKey: processed.transformKey,
        encoder: processed.encoder,
        image: responsiveMetadata(
          processed,
          (referenceId) => context.getFileName(referenceId),
          this.#config.base,
        ),
      };
    }
    const record: ImageMetadataRecord = {
      version: IMAGE_METADATA_VERSION,
      entries,
    };
    const metadataPath = path.join(this.#config.root, IMAGE_METADATA_PATH);
    await fs.mkdir(path.dirname(metadataPath), { recursive: true });
    await fs.writeFile(metadataPath, `${JSON.stringify(record, null, 2)}\n`, "utf8");
  }
}
