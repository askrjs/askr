// Tests that install spies during setup need their initial calls preserved.
export const unitTests = {
  clearMocks: false,
  include: ["tests/**/*.test.ts"],
};

export const coverage = {
  provider: "v8" as const,
  include: ["src/**/*.ts"],
};

export const library = {
  format: "esm" as const,
  outDir: "dist",
  platform: "neutral" as const,
  dts: true,
};

export const nodeLibrary = {
  ...library,
  platform: "node" as const,
  outExtensions: () => ({ js: ".js", dts: ".d.ts" }),
  sourcemap: "hidden" as const,
};
