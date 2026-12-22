import type { Issue } from "@askrjs/schema";

const maxClientIssues = 100;

/** Schema issues as sent to a client, limited to keep the response small. */
export function limitClientIssues(issues: readonly Issue[]): readonly Issue[] {
  return issues.length > maxClientIssues ? issues.slice(0, maxClientIssues) : issues;
}
