// src/lib/jpeg.ts — carry EXIF over to a re-encoded JPEG.
//
// Canvas drops all metadata. Without the date a photo was taken, phones file a
// downloaded photo under today, so the EXIF block is copied as is, except the
// rotation: the pixels were already turned upright.

const EXIF_HEADER = [0x45, 0x78, 0x69, 0x66, 0, 0]; // "Exif\0\0"
/** Metadata sits at the start of the file. */
const HEAD_BYTES = 256 * 1024;
const ORIENTATION = 0x0112;

/** Set the rotation tag to "upright". False if the block can't be understood. */
function resetOrientation(segment: Uint8Array): boolean {
  const base = 4 + EXIF_HEADER.length; // marker + length + header; offsets count from here
  const view = new DataView(segment.buffer, segment.byteOffset + base, segment.byteLength - base);
  try {
    const order = view.getUint16(0);
    if (order !== 0x4949 && order !== 0x4d4d) return false;
    const little = order === 0x4949;
    const ifd = view.getUint32(4, little);
    const count = view.getUint16(ifd, little);
    for (let i = 0; i < count; i++) {
      const entry = ifd + 2 + i * 12;
      if (view.getUint16(entry, little) === ORIENTATION) view.setUint16(entry + 8, 1, little);
    }
    return true;
  } catch {
    return false; // an offset points outside the block
  }
}

/** The EXIF segment of a JPEG, already marked upright; null if there is none (or it is damaged). */
export async function readExif(file: Blob): Promise<Uint8Array<ArrayBuffer> | null> {
  const bytes = new Uint8Array(await file.slice(0, HEAD_BYTES).arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  let at = 2;
  while (at + 4 <= bytes.length && bytes[at] === 0xff) {
    const marker = bytes[at + 1];
    if (marker === 0xda) return null; // image data starts
    const end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3]);
    if (marker === 0xe1 && end <= bytes.length && EXIF_HEADER.every((b, i) => bytes[at + 4 + i] === b)) {
      const segment = bytes.slice(at, end);
      return resetOrientation(segment) ? segment : null;
    }
    at = end;
  }
  return null;
}

/** Insert an EXIF segment into a JPEG (after the JFIF header, when there is one). */
export async function withExif(jpeg: Blob, exif: Uint8Array<ArrayBuffer>): Promise<Blob> {
  const head = new Uint8Array(await jpeg.slice(0, 6).arrayBuffer());
  const at = head[2] === 0xff && head[3] === 0xe0 ? 4 + ((head[4] << 8) | head[5]) : 2;
  return new Blob([jpeg.slice(0, at), exif, jpeg.slice(at)], { type: 'image/jpeg' });
}
