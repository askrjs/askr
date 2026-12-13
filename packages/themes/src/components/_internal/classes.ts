export type ClassAccessor = () => string | undefined;

function readClassValue(value: unknown): string | undefined {
  const resolved = typeof value === "function" ? (value as () => unknown)() : value;
  if (Array.isArray(resolved)) return resolved.map(readClassValue).filter(Boolean).join(" ");
  if (resolved && typeof resolved === "object") {
    return Object.entries(resolved)
      .filter(([, enabled]) => enabled)
      .map(([name]) => name)
      .join(" ");
  }
  if (typeof resolved === "number" && resolved) return String(resolved);
  return typeof resolved === "string" && resolved.trim() ? resolved.trim() : undefined;
}

export function classes(...values: Array<unknown>): string | ClassAccessor | undefined {
  if (values.some((value) => typeof value === "function")) {
    return () => {
      const value = values.map(readClassValue).filter(Boolean).join(" ");
      return value || undefined;
    };
  }

  const value = values.map(readClassValue).filter(Boolean).join(" ");
  return value || undefined;
}
