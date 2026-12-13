/** Identify test sources without excluding them from project analysis. */
export function isTestSourcePath(fileName: string): boolean {
  const normalized = fileName.replaceAll("\\", "/");
  return (
    /(?:^|\/)(?:test|tests|__tests__)(?:\/|$)/.test(normalized) ||
    /(?:^|[./_-])(?:test|tests|spec)\.[cm]?[jt]sx?$/.test(normalized)
  );
}
