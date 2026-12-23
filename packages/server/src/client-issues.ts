import type { Issue } from "@askrjs/schema";

const maxClientIssues = 100;
const maxClientPathSegment = 256;

/** Stops a parse of client input once it has all the issues that will be sent. */
export const clientParseOptions = Object.freeze({ maxIssues: maxClientIssues });

// A long key would otherwise be repeated in the path of every issue below it.
function shortened(issue: Issue): Issue {
  if (
    !issue.path.some(
      (segment) => typeof segment === "string" && segment.length > maxClientPathSegment,
    )
  )
    return issue;
  return Object.freeze({
    ...issue,
    path: Object.freeze(
      issue.path.map((segment) =>
        typeof segment === "string" && segment.length > maxClientPathSegment
          ? `${segment.slice(0, maxClientPathSegment)}...`
          : segment,
      ),
    ),
  });
}

/** Schema issues as sent to a client, limited to keep the response small. */
export function limitClientIssues(issues: readonly Issue[]): readonly Issue[] {
  return issues.slice(0, maxClientIssues).map(shortened);
}
