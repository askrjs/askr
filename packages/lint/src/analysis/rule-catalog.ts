import { ANALYZE_RULES } from "./rules";

export const ruleCatalog = ANALYZE_RULES.map(({ id, category, severity, description }) => ({
  id,
  category,
  severity,
  description,
}));
