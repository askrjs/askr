import { clientParseOptions, limitClientIssues } from "../client-issues";
import type { ServerContext } from "../contracts";
import { contentType } from "../http/media-types";
import type { ResponseDefinition } from "./types";
import { isDevelopment } from "../development";

export async function validateOperationResponse(
  enabled: boolean | undefined,
  definitions: readonly ResponseDefinition[],
  response: Response,
  context: ServerContext,
): Promise<Response> {
  if (!enabled || !isDevelopment()) return response;
  const status = String(response.status);
  const range = `${status[0]}XX`;
  const definition =
    definitions.find((item) => item.status === status) ??
    definitions.find((item) => item.status === range) ??
    definitions.find((item) => item.status === "default");
  if (!definition?.schema) return response;
  const type = contentType(response.headers.get("content-type"));
  const expectedType = definition.mediaType?.trim().toLowerCase();
  if (type !== expectedType) {
    return context.problem(500, "Operation response did not use its declared media type.", {
      extensions: { expected: expectedType, received: type ?? null },
    });
  }
  let body: unknown;
  try {
    body = await response.clone().json();
  } catch {
    return context.problem(500, "Operation response body could not be validated as JSON.");
  }
  const result = definition.schema.safeParse(body, clientParseOptions);
  if (result.success) return response;
  return context.problem(500, "Operation response did not match its declared schema.", {
    extensions: {
      issues: limitClientIssues(result.issues).map((issue) => ({
        ...issue,
        path: ["response", ...issue.path],
      })),
    },
  });
}
