// npm forwards the script name even when the caller adds a file or benchmark filter.
export const tier = process.env.npm_lifecycle_event?.match(/^bench:(tier[1-4])$/)?.[1];
if (!tier) throw new Error("Select a benchmark tier with npm run bench:tier1 through bench:tier4");

const include = [`benches/${tier}/**/*.bench.{ts,tsx}`];
export const benchFiles = { include, benchmark: { include } };
