import type { Dirent } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as pathModule from 'node:path';

/** Files that only keep an otherwise empty folder around. */
const PLACEHOLDER_FILES = new Set(['.DS_Store', '.gitkeep', '.keep']);

/** What repositories and static hosts such as GitHub Pages keep in a site. */
const HOSTING_ENTRIES = new Set(['.git', '.gitignore', '.nojekyll', 'CNAME']);

/** Everything that generation and `askr ssg` write besides pages and assets. */
const WRITTEN_FILES =
  /^(metadata\.json|robots\.txt|sitemap(-\d+)?\.xml|\.askr\/(ssg-manifest|ssg-output|sitemap-manifest)\.json)$/;

const STATUSES = new Set<unknown>(['success', 'error', 'skipped', 'removed']);

type Fields = Record<string, unknown>;

function isFields(value: unknown): value is Fields {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isRouteList(
  value: unknown,
  isRoute: (route: Fields) => boolean
): value is Fields[] {
  return (
    Array.isArray(value) &&
    value.every(
      (route) =>
        isFields(route) &&
        typeof route.path === 'string' &&
        typeof route.filePath === 'string' &&
        isRoute(route)
    )
  );
}

/**
 * The records every generation leaves behind. An interrupted incremental run
 * keeps `metadata.json` but has removed the manifest. Each returns the files
 * of the pages it lists, or `null` for a file Askr did not write.
 */
const OUTPUT_RECORDS: [string, (record: Fields) => string[] | null][] = [
  [
    'metadata.json',
    ({ generatedAt, totalRoutes, successful, failed, routes }) =>
      typeof generatedAt === 'string' &&
      typeof successful === 'number' &&
      typeof failed === 'number' &&
      isRouteList(routes, (route) => STATUSES.has(route.status)) &&
      totalRoutes === routes.length
        ? routes
            .filter(
              ({ status, reason }) =>
                status === 'success' ||
                (status === 'skipped' && reason !== 'runtime-only')
            )
            .map((route) => route.filePath as string)
        : null,
  ],
  [
    '.askr/ssg-manifest.json',
    ({ schemaVersion, seed, routes }) =>
      schemaVersion === 1 &&
      typeof seed === 'number' &&
      isRouteList(
        routes,
        ({ routeId, htmlHash }) =>
          typeof routeId === 'string' &&
          (htmlHash === null || typeof htmlHash === 'string')
      )
        ? routes
            .filter(({ htmlHash }) => htmlHash !== null)
            .map((route) => route.filePath as string)
        : null,
  ],
];

/** Whether a listed page is a regular file inside the output directory. */
async function isPageFile(
  directory: string,
  filePath: string
): Promise<boolean> {
  if (
    pathModule.isAbsolute(filePath) ||
    filePath.split(/[\\/]/).includes('..')
  ) {
    return false;
  }
  try {
    const file = pathModule.join(directory, filePath);
    if (!(await fs.lstat(file)).isFile()) return false;
    // A linked directory on the way must not lead elsewhere.
    const inside = pathModule.relative(
      await fs.realpath(directory),
      await fs.realpath(file)
    );
    return !inside.startsWith('..') && !pathModule.isAbsolute(inside);
  } catch {
    return false;
  }
}

/** Whether deleting the directory would lose only what generation wrote. */
async function holdsOnly(
  directory: string,
  pages: Set<string>
): Promise<boolean> {
  const entries = await fs.readdir(directory, {
    recursive: true,
    withFileTypes: true,
  });
  return entries.every((entry) => {
    if (entry.isDirectory()) return true;
    const file = pathModule
      .relative(directory, pathModule.join(entry.parentPath, entry.name))
      .replaceAll(pathModule.sep, '/');
    return (
      entry.isFile() &&
      (PLACEHOLDER_FILES.has(file) ||
        WRITTEN_FILES.test(file) ||
        pages.has(file))
    );
  });
}

async function listedPagesOf(directory: string): Promise<string[][]> {
  const lists: string[][] = [];
  for (const [file, listedPages] of OUTPUT_RECORDS) {
    try {
      const record: unknown = JSON.parse(
        await fs.readFile(pathModule.join(directory, file), 'utf8')
      );
      const pages = isFields(record) ? listedPages(record) : null;
      if (pages) lists.push(pages);
    } catch {
      // A missing or unreadable record identifies nothing.
    }
  }
  return lists;
}

async function holdsGeneratedOutput(directory: string): Promise<boolean> {
  const lists = await listedPagesOf(directory);
  for (const list of lists) {
    const pages = new Set(list);
    if (pages.size === 0) {
      if (await holdsOnly(directory, pages)) return true;
      continue;
    }

    // A record copied next to other files does not bring its pages along.
    const found = (
      await Promise.all([...pages].map((page) => isPageFile(directory, page)))
    ).filter(Boolean).length;
    if (found * 2 > pages.size) return true;
    // Pages may have been deleted since. With both records and nothing else
    // in the directory, there is nothing to lose.
    if (found > 0 && lists.length === OUTPUT_RECORDS.length) {
      if (await holdsOnly(directory, pages)) return true;
    }
  }
  return false;
}

/**
 * Publication replaces the whole output directory, so refuse one holding
 * anything that static generation did not put there, or a repository that an
 * earlier generation has been committed to. `updates` is for incremental
 * generation, which leaves other files alone.
 */
export async function assertReplaceableOutputDirectory(
  outputDir: string,
  updates = false
): Promise<void> {
  const directory = pathModule.resolve(outputDir);
  let entries: Dirent[];
  try {
    entries = await fs.readdir(directory, { withFileTypes: true });
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === 'ENOENT') return;
    if (code === 'ENOTDIR') {
      throw new Error(`SSG outputDir is not a directory: ${directory}`);
    }
    throw error;
  }

  if (
    entries.every(
      (entry) => entry.isFile() && PLACEHOLDER_FILES.has(entry.name)
    ) ||
    (await holdsGeneratedOutput(directory))
  ) {
    if (!updates && entries.some((entry) => entry.name === '.git')) {
      throw new Error(
        `SSG outputDir is a repository, so nothing was changed: ${directory}. A full build replaces the whole directory and would delete the .git in it. Build into a separate directory and copy the site here. Incremental generation keeps it, but only with the manifest and the seed of the last build.`
      );
    }
    return;
  }

  if (entries.every((entry) => HOSTING_ENTRIES.has(entry.name))) {
    throw new Error(
      `SSG outputDir is not empty and was not generated by Askr, so nothing was changed: ${directory}. It holds ${entries.map((entry) => entry.name).join(', ')}, which a build would delete because it replaces the whole directory. Build into a new or empty directory and copy the site here, adding files such as CNAME and .nojekyll with the assets option.`
    );
  }

  throw new Error(
    `SSG outputDir is not empty and was not generated by Askr, so nothing was changed: ${directory}. Choose a new or empty directory, or remove this one if nothing in it is needed.`
  );
}
