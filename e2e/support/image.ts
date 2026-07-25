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

/**
 * PNG's CRC-32 (the standard polynomial), needed to append a well-formed chunk
 * below. Every chunk carries a CRC over its type + data, so a padded file is
 * only a valid PNG if this is right.
 */
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer: Buffer): number {
  let c = ~0;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return ~c >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const typeBytes = Buffer.from(type, "latin1");
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBytes, data])));
  return Buffer.concat([length, typeBytes, data, crc]);
}

/**
 * A valid PNG padded out to `totalBytes` — still 1×1, but heavy, by carrying a
 * big `tEXt` comment chunk ahead of IEND. Real photos come off phones at 2-5 MB,
 * and a fixture that size is the only way to exercise the request path a real
 * athlete's upload takes: anything over Next's Server Action body limit is
 * rejected by the framework before the action runs, so the 70-byte `PNG` above
 * can never catch that class of failure (it shipped to production once already).
 * Stays under `MAX_PHOTO_BYTES` so the app's own validation still passes.
 */
export function largePng(totalBytes = 2 * 1024 * 1024): Buffer {
  // IEND is the trailing 12 bytes (4 length + 4 type + 0 data + 4 CRC).
  const head = PNG.subarray(0, PNG.length - 12);
  const iend = PNG.subarray(PNG.length - 12);
  const keyword = Buffer.from("Comment\0", "latin1");
  // 12 bytes of chunk overhead beyond the payload itself.
  const padding = Math.max(1, totalBytes - PNG.length - 12 - keyword.length);
  const text = Buffer.concat([keyword, Buffer.alloc(padding, 0x41)]);
  return Buffer.concat([head, pngChunk("tEXt", text), iend]);
}

/** That heavy PNG as a Playwright `setInputFiles` payload. */
export function largePngUpload(name = "photo.png") {
  return { name, mimeType: "image/png", buffer: largePng() };
}
