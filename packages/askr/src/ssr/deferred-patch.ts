/** The token that marks one response's streamed `Resolve` boundaries. */

/** 96 random bits. Never the CSP nonce: comments can be read where it is hidden. */
export function createBoundaryToken(): string {
  return btoa(
    String.fromCharCode(...crypto.getRandomValues(new Uint8Array(12)))
  );
}
