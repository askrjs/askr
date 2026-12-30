import { installRootUpdateHost } from './root-update';

let composed = false;

// Route startup connects navigation to application roots before mounting.
export function ensureBrowserRuntime(): void {
  if (composed) return;
  composed = true;
  installRootUpdateHost();
}
