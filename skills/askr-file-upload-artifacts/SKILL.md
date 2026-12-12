---
name: askr-file-upload-artifacts
description: "Build Askr file selection, uploads, previews and asynchronous download workflows. Use for cancellation, stale previews, processing status or an artifact that is unavailable after upload."
license: Apache-2.0
---

# Askr uploads and artifacts

Trace the local file, upload attempt and server artifact separately. They
can have different identities and lifetimes even when the filename is
unchanged.

## Bad

Set progress to 100% when a POST returns 202 and show a download link
derived from the filename. The bytes arrived, but conversion can still
fail. Selecting a different file with the same name can make the old
completion appear under the new selection.

## Good

Keep the chosen `File` and a per-attempt identity in the feature. Forward
the mutation signal to the upload adapter. Treat the response as a receipt
when the service returns an artifact ID. Read status by ID and expose
the download only when the service says it is ready.

```ts
export async function sendFile(file: File, signal: AbortSignal) {
  const body = new FormData();
  body.append("file", file);
  const response = await fetch("/api/uploads", { method: "POST", body, signal });
  if (!response.ok) throw new Error("Upload failed: " + response.status);
  return response;
}
```

Match the endpoint's field names and decode its actual response. Let the
browser supply the multipart boundary. For a direct binary upload, follow
the storage contract instead. Show a measured percentage only when the
transport reports transferred bytes and the total is known.

- Check file count, size and type before sending for fast feedback. The
  service still decides acceptance. Give the input a label and show the
  reason for rejection beside it.
- Revoke preview object URLs on replacement and disposal. Abort a replaced
  attempt and ignore its late completion. After a lost acknowledgement,
  look up the original attempt before submitting another upload if possible.
- For one status panel use `resource` with bounded polling or `stream`.
  If a list and detail share readiness, refresh the same keyed query.
  Stop polling on terminal status. Obtain a fresh link if a download expires.

Try two same-name files, cancel during transfer, then simulate processing
failure after acceptance. Each recovery should act on the intended file.
