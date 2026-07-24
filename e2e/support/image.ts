/**
 * The image fixture every photo spec uploads. One copy, because the bytes are
 * incidental to what those specs assert — what matters is that the bucket
 * accepts them (`ALLOWED_PHOTO_TYPES` / `MAX_PHOTO_BYTES` in
 * lib/auth/profile-photo.ts).
 */

/** A 1×1 transparent PNG — the smallest valid image the bucket accepts. */
export const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

/** That PNG as a Playwright `setInputFiles` payload. */
export function pngUpload(name = "photo.png") {
  return { name, mimeType: "image/png", buffer: PNG };
}
