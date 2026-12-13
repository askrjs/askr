---
name: askr-observability-debugging
description: "Trace slow, duplicated or missing Askr operations across request, route, loader, action and render boundaries. Use for @askrjs/otel integration or a specific production discrepancy."
license: Apache-2.0
---

# Askr diagnostics

Start with one reproducible symptom. Mark the first boundary where the
outcome differs from a successful interaction. Keep a failed request,
a cancelled navigation and an old projection distinguishable.

## Bad

A customer sees the old title after a save. Log the submitted form, the
entire response and the raw URL at every component render. There may be
many renders for a single request, and the logs still cannot connect the
write to the next read.

## Good

Correlate the request, the matched pattern and the operation that actually
does the work. Reuse the application's telemetry instance. This example
shows where to place the request and loader spans with `@askrjs/otel`.

```ts
import { createTelemetry } from "@askrjs/otel";

const telemetry = createTelemetry();

export function loadProject<T>(requestId: string, load: () => Promise<T>) {
  const route = "/projects/{id}";
  return telemetry.request({ requestId, route }, () =>
    telemetry.loader({ route }, load)
  );
}
```

If the server already creates a request span, instrument just the missing
operation. Configure the OpenTelemetry provider in the application entry.
The API alone supplies a no-op provider. Use the package's supported
fields and sanitized exceptions. Keep raw bodies, cookies, tokens and
customer values out of telemetry.

## Interpret the evidence

- **Two writes** — compare native form submission and an enhanced handler.
- **One write, no read** — compare invalidation prefixes and active readers.
- **One read, older value** — compare accepted and observed versions in
  the application model if the service provides them.
- **Correct value, wrong display** — check current route identity, row
  key and any draft copied from earlier data.

Check a success, rejection and cancellation. The wrapper must preserve
return values and errors even when the logging sink fails. Remove temporary
diagnostics once the underlying behavior is covered.
