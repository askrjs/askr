/**
 * Lookup of "/"-separated output paths that would collide on disk, in time
 * proportional to the depth of the path rather than the number of paths.
 */

interface Entry<T> {
  value: T;
  order: number;
}

function earlier<T>(
  left: Entry<T> | undefined,
  right: Entry<T> | undefined
): Entry<T> | undefined {
  if (!left || !right) return left ?? right;
  return left.order < right.order ? left : right;
}

export class PathIndex<T> {
  private readonly paths = new Map<string, Entry<T>>();
  /** The first path added somewhere beneath each directory. */
  private readonly directories = new Map<string, Entry<T>>();
  private order = 0;

  add(key: string, value: T): void {
    const entry = { value, order: this.order++ };
    if (!this.paths.has(key)) this.paths.set(key, entry);
    for (let at = key.indexOf('/'); at !== -1; at = key.indexOf('/', at + 1)) {
      const directory = key.slice(0, at);
      if (!this.directories.has(directory)) {
        this.directories.set(directory, entry);
      }
    }
  }

  private atOrAbove(key: string): Entry<T> | undefined {
    let found = this.paths.get(key);
    for (let at = key.indexOf('/'); at !== -1; at = key.indexOf('/', at + 1)) {
      found = earlier(found, this.paths.get(key.slice(0, at)));
    }
    return found;
  }

  /** The first added path that is `key` or one of its parent directories. */
  findAtOrAbove(key: string): T | undefined {
    return this.atOrAbove(key)?.value;
  }

  /** The first added path that also matches paths beneath `key`. */
  findOverlap(key: string): T | undefined {
    return earlier(this.atOrAbove(key), this.directories.get(key))?.value;
  }
}
