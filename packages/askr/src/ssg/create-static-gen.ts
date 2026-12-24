/**
 * Static Site Generation API
 *
 * Main orchestrator for batch rendering, file I/O, and metadata generation
 */

import type {
  RouteRenderResult,
  SSGGenerateOptions,
  SSGMode,
  SSGOptions,
  SSGResult,
} from './types';
import * as fs from 'node:fs/promises';
import { resolveParallelism } from './parallelism';
import {
  withOutputDirectoryLock,
  createStagingDirectory,
  followOutputLink,
  keepDirectoryAccess,
  copyStaticAssets,
  replaceOutputDirectory,
  validateAssetOutputCollisions,
} from './output-publication';
import { assertReplaceableOutputDirectory } from './output-ownership';
export { replaceOutputDirectory } from './output-publication';
import {
  resolveSsgRouteData,
  resolveSsgData,
  validateRoutes,
} from './resolve-ssg-data';
import { batchRenderRoutes } from './batch-render';
import { writeStaticFiles } from './write-static-files';
import {
  generateSSGResult,
  resultToMetadata,
  writeMetadata,
} from './generate-metadata';
import {
  getExistingOutputFileSize,
  outputFileExists,
  outputFileMatches,
  readIncrementalManifest,
  getIncrementalManifestPath,
  type IncrementalManifestRouteEntry,
  writeIncrementalManifest,
  hashHtml,
  SSG_MANIFEST_SCHEMA_VERSION,
} from './incremental-manifest';
import {
  resolveRouteDescriptor,
  validateOutputPathCollisions,
} from './route-utils';
import {
  collectRemovedRouteResults,
  dedupeStrings,
  getRoutesToRender,
  selectRouteForGeneration,
  type SelectedRoute,
} from './generation-plan';
import { normalizeStaticRoutes, splitStaticRoutes } from './static-routes';

/**
 * Create a Static Site Generator
 *
 * Usage:
 * ```ts
 * const ssg = createStaticGen({
 *   registry,
 *   outputDir: './dist',
 *   dataOverrides: {
 *     '/api/posts': { posts: [...] }
 *   }
 * });
 *
 * const result = await ssg.generate();
 * console.log(`Generated ${result.successful}/${result.totalRoutes} routes`);
 * ```
 */

interface AssembleRouteResultsInput {
  selected: SelectedRoute[];
  renderedByRouteId: Map<string, RouteRenderResult>;
  /** Filled in place, so callers keep the ordering they established. */
  routeResultsById: Map<string, RouteRenderResult>;
  dataMap: ReturnType<typeof resolveSsgData>;
  effectiveMode: SSGMode;
  outputDir: string;
}

/**
 * Turn selected routes and their renders into results and manifest entries.
 *
 * A route arrives in one of three states: unchanged and therefore skipped,
 * rendered successfully, or rendered with an error. Each produces a different
 * result shape and a different manifest entry, and a successful render is only
 * written when its HTML actually differs from what the previous build left.
 */
function assembleRouteResults({
  selected,
  renderedByRouteId,
  routeResultsById,
  dataMap,
  effectiveMode,
  outputDir,
}: AssembleRouteResultsInput): {
  cacheHits: number;
  nextManifestRoutes: IncrementalManifestRouteEntry[];
} {
  let cacheHits = 0;
  const nextManifestRoutes: IncrementalManifestRouteEntry[] = [];

  for (const entry of selected) {
    const { descriptor, previous, reason } = entry;
    const resolvedData = resolveSsgRouteData(
      dataMap,
      descriptor.route.path,
      descriptor.path
    );
    const baseData = resolvedData.hasData ? resolvedData.data : undefined;
    const resourceCount =
      resolvedData.hasData && baseData ? Object.keys(baseData).length : 0;

    if (reason === 'unchanged') {
      routeResultsById.set(descriptor.routeId, {
        path: descriptor.path,
        filePath: descriptor.filePath,
        html: '',
        fileSize:
          previous?.htmlHash !== null && previous !== null
            ? getExistingOutputFileSize(outputDir, descriptor.filePath)
            : 0,
        renderDuration: 0,
        resourceCount,
        status: 'skipped',
        reason: 'unchanged',
        written: false,
      });

      if (previous) {
        nextManifestRoutes.push({
          ...previous,
          path: descriptor.path,
          filePath: descriptor.filePath,
          invalidationKeys: descriptor.invalidationKeys.slice(),
        });
      }
      continue;
    }

    const rendered = renderedByRouteId.get(descriptor.routeId);
    if (!rendered) {
      throw new Error(`Missing rendered result for route "${descriptor.path}"`);
    }

    const nextResult: RouteRenderResult = {
      ...rendered,
      path: descriptor.path,
      filePath: descriptor.filePath,
      resourceCount,
      reason,
      written: false,
    };

    if (nextResult.status === 'success') {
      const htmlDigest = hashHtml(nextResult.html);
      const shouldWrite =
        effectiveMode === 'full' ||
        !previous ||
        previous.htmlHash !== htmlDigest ||
        !outputFileMatches(outputDir, descriptor.filePath, nextResult.html);

      nextResult.written = shouldWrite;
      if (!shouldWrite) {
        cacheHits += 1;
      }

      nextManifestRoutes.push({
        routeId: descriptor.routeId,
        path: descriptor.path,
        filePath: descriptor.filePath,
        invalidationKeys: descriptor.invalidationKeys.slice(),
        htmlHash: htmlDigest,
        lastStatus: 'success',
      });
    } else {
      nextManifestRoutes.push({
        routeId: descriptor.routeId,
        path: descriptor.path,
        filePath: descriptor.filePath,
        invalidationKeys: descriptor.invalidationKeys.slice(),
        htmlHash: previous?.htmlHash ?? null,
        lastStatus: 'error',
      });
    }

    routeResultsById.set(descriptor.routeId, nextResult);
  }

  return { cacheHits, nextManifestRoutes };
}

interface PublishGenerationInput {
  routeResults: RouteRenderResult[];
  nextManifestRoutes: IncrementalManifestRouteEntry[];
  effectiveMode: SSGMode;
  seed: number;
  concurrency: number;
  outputDir: string;
  assets: SSGOptions['assets'];
  metadata: ReturnType<typeof resultToMetadata>;
}

/**
 * Write a completed generation to disk.
 *
 * A full build is all-or-nothing, so it writes into a sibling staging directory
 * and swaps it into place only once every file, the metadata and the manifest
 * have landed; a failure removes the staging directory and rethrows. Incremental
 * builds write in place, because they are already only touching routes that
 * changed.
 */
async function publishGeneration({
  routeResults,
  nextManifestRoutes,
  effectiveMode,
  seed,
  concurrency,
  outputDir,
  assets,
  metadata,
}: PublishGenerationInput): Promise<void> {
  await validateAssetOutputCollisions(assets, outputDir, [
    ...routeResults
      .filter(
        (route) => route.status !== 'removed' && route.reason !== 'runtime-only'
      )
      .map((route) => route.filePath),
    'metadata.json',
    '.askr/ssg-manifest.json',
  ]);

  const publishDir =
    effectiveMode === 'full' ? await followOutputLink(outputDir) : outputDir;
  const targetOutputDir =
    effectiveMode === 'full'
      ? await createStagingDirectory(publishDir)
      : outputDir;

  try {
    if (effectiveMode === 'incremental') {
      // Output files are published before the next manifest. If this process
      // stops in between, a stale hash could make a later build skip a file
      // whose contents no longer match that manifest.
      await fs.rm(getIncrementalManifestPath(outputDir), { force: true });
    }

    // Write HTML, metadata, and the manifest into the same target. Full
    // builds use a sibling staging directory; incremental builds retain
    // their existing per-route behavior.
    await writeStaticFiles(routeResults, targetOutputDir, {
      concurrency,
    });

    await writeMetadata(metadata, targetOutputDir);

    await copyStaticAssets(assets, targetOutputDir);

    await writeIncrementalManifest(
      {
        schemaVersion: SSG_MANIFEST_SCHEMA_VERSION,
        seed,
        mode: effectiveMode,
        routes: nextManifestRoutes,
      },
      targetOutputDir
    );

    if (effectiveMode === 'full') {
      // Rendering takes time: something else may have filled the directory.
      await assertReplaceableOutputDirectory(publishDir);
      await keepDirectoryAccess(publishDir, targetOutputDir);
      await replaceOutputDirectory(targetOutputDir, publishDir);
    }
  } catch (error) {
    if (effectiveMode === 'full') {
      try {
        await fs.rm(targetOutputDir, { recursive: true, force: true });
      } catch {
        // Preserve the failure that initiated staging cleanup.
      }
    }
    throw error;
  }
}

export function createStaticGen(options: SSGOptions) {
  let result: SSGResult | null = null;
  if (!options || !('registry' in options) || !options.registry) {
    throw new Error('route registry is required');
  }
  const configuredRoutes = normalizeStaticRoutes(options);
  const seed = options.seed ?? 12345;
  const resolvedParallelism = resolveParallelism(options.parallelism);
  const resolvedConcurrency = Math.max(
    1,
    options.concurrency ?? resolvedParallelism
  );

  if (configuredRoutes.length === 0) {
    throw new Error('route registry is required');
  }

  if (!options.outputDir || options.outputDir.trim().length === 0) {
    throw new Error('outputDir is required');
  }

  return {
    /**
     * Generate static HTML for all routes
     * Writes to outputDir with metadata.json
     * Returns detailed results
     */
    async generate(
      generateOptions: SSGGenerateOptions = {}
    ): Promise<SSGResult> {
      return withOutputDirectoryLock(options.outputDir, async () => {
        await assertReplaceableOutputDirectory(
          options.outputDir,
          generateOptions.mode === 'incremental'
        );
        const splitRoutes = await splitStaticRoutes(configuredRoutes);
        const routes = splitRoutes.routes;
        validateRoutes(routes);

        const changedKeys = dedupeStrings(generateOptions.changedKeys);
        const changedRoutes = dedupeStrings(generateOptions.changedRoutes);
        const requestedMode = generateOptions.mode ?? 'full';
        const previousManifest =
          !generateOptions.forceFull && requestedMode === 'incremental'
            ? readIncrementalManifest(options.outputDir, seed)
            : null;
        const effectiveMode: SSGMode =
          generateOptions.forceFull ||
          requestedMode !== 'incremental' ||
          previousManifest === null
            ? 'full'
            : 'incremental';
        if (requestedMode === 'incremental' && effectiveMode === 'full') {
          await assertReplaceableOutputDirectory(options.outputDir);
        }

        // Resolve data
        const dataMap = resolveSsgData(routes, {
          dataOverrides: options.dataOverrides,
        });

        const descriptors = routes.map(resolveRouteDescriptor);
        validateOutputPathCollisions(descriptors);
        const routeResultsById = new Map<string, RouteRenderResult>();
        for (const runtimeRoute of splitRoutes.runtimeOnly) {
          routeResultsById.set(runtimeRoute.routeId, runtimeRoute.result);
        }
        const eligibleDescriptors = descriptors;

        const previousEntries = new Map(
          (previousManifest?.routes ?? []).map((entry) => [
            entry.routeId,
            entry,
          ])
        );
        const currentRouteIds = new Set(
          eligibleDescriptors.map((descriptor) => descriptor.routeId)
        );

        const selected: SelectedRoute[] = [];
        const routesToRender: SelectedRoute[] = [];
        for (let index = 0; index < eligibleDescriptors.length; index += 1) {
          const descriptor = eligibleDescriptors[index];
          const entry = selectRouteForGeneration(
            descriptor,
            previousEntries.get(descriptor.routeId) ?? null,
            effectiveMode,
            changedKeys,
            changedRoutes
          );
          if (
            entry.reason === 'unchanged' &&
            !outputFileExists(options.outputDir, descriptor.filePath)
          ) {
            entry.reason = 'new-route';
          }
          selected.push(entry);
          if (entry.reason !== 'unchanged') {
            routesToRender.push(entry);
          }
        }
        const renderedResults =
          routesToRender.length > 0
            ? await batchRenderRoutes(getRoutesToRender(routesToRender), {
                seed,
                dataMap,
                concurrency: resolvedConcurrency,
                document: options.document,
                styleRegistrationValidation:
                  options.styleRegistrationValidation,
                queryRegistry: options.queryRegistry,
              })
            : [];
        const renderedByRouteId = new Map<string, RouteRenderResult>();
        for (let index = 0; index < renderedResults.length; index += 1) {
          renderedByRouteId.set(
            routesToRender[index].descriptor.routeId,
            renderedResults[index]
          );
        }

        const { cacheHits, nextManifestRoutes } = assembleRouteResults({
          selected,
          renderedByRouteId,
          routeResultsById,
          dataMap,
          effectiveMode,
          outputDir: options.outputDir,
        });

        const removedResults = collectRemovedRouteResults(
          previousManifest,
          currentRouteIds
        );
        const routeResults: RouteRenderResult[] = [];
        for (const routeId of splitRoutes.outputRouteIds) {
          const routeResult = routeResultsById.get(routeId);
          if (routeResult) {
            routeResults.push(routeResult);
          }
        }
        routeResults.push(...removedResults);

        // Generate result object
        result = generateSSGResult(routeResults, {
          mode: effectiveMode,
          cacheHits,
          invalidatedKeys: changedKeys,
          invalidatedRoutes: changedRoutes,
        });

        // A full build is all-or-nothing. Do not touch the current output until
        // every route has rendered successfully.
        if (effectiveMode === 'full' && result.failed > 0) {
          for (const routeResult of result.routes) {
            if (routeResult.status === 'success') {
              routeResult.written = false;
            }
          }
          return result;
        }

        await publishGeneration({
          routeResults,
          nextManifestRoutes,
          effectiveMode,
          seed,
          concurrency: resolvedConcurrency,
          outputDir: options.outputDir,
          assets: options.assets,
          metadata: resultToMetadata(result),
        });

        return result;
      });
    },

    /**
     * Get effective config in a serializable form for diagnostics.
     */
    getConfig() {
      return {
        routeCount: configuredRoutes.length,
        outputDir: options.outputDir,
        seed,
        concurrency: resolvedConcurrency,
        parallelism: resolvedParallelism,
        hasDataOverrides: !!options.dataOverrides,
        assetCount: options.assets?.length ?? 0,
      };
    },

    /**
     * Get the last generation result
     * Returns null if generate() hasn't been called
     */
    getResult(): SSGResult | null {
      return result;
    },
  };
}
