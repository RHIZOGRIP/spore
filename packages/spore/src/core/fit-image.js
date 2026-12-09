/**
 * What of a picture is sent to a model: the file itself, or a smaller copy of it.
 *
 * Contract: ARCHITECTURE.md, "A picture too large is shown smaller". One bound for every
 * provider, inside each one's own.
 */

import sharp from 'sharp'

export const LONG_EDGE = 2000
export const SENT_BYTES = 3.5 * 1024 * 1024
const QUALITY = 82

export async function sizeOf (path) {
  const { autoOrient, pages } = await sharp(path).metadata()
  return { width: autoOrient.width, height: autoOrient.height, frames: pages || 1 }
}

export const fits = ({ width, height }, bytes) => Math.max(width, height) <= LONG_EDGE && bytes <= SENT_BYTES

export async function shrink (path, out) {
  const { width, height, size } = await sharp(path)
    .autoOrient()
    .resize({ width: LONG_EDGE, height: LONG_EDGE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: QUALITY })
    .toFile(out)
  return { width, height, bytes: size, mime: 'image/jpeg' }
}
