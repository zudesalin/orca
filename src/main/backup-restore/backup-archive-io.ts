import { closeSync, fstatSync, openSync, readSync, writeSync } from 'node:fs'

export const ZIP_EOCD_SIGNATURE = [0x50, 0x4b, 0x05, 0x06] as const
export const ZIP_LOCAL_HEADER_SIGNATURE = [0x50, 0x4b, 0x03, 0x04] as const
const EOCD_SEARCH_BYTES = 65_557

export function writeAllSync(fd: number, chunk: Uint8Array): void {
  let offset = 0
  while (offset < chunk.byteLength) {
    const written = writeSync(fd, chunk, offset, chunk.byteLength - offset)
    if (written <= 0) {
      throw new Error('short write while writing backup archive')
    }
    offset += written
  }
}

export function hasSignatureAt(fd: number, offset: number, signature: readonly number[]): boolean {
  const buffer = Buffer.alloc(signature.length)
  const read = readSync(fd, buffer, 0, signature.length, offset)
  if (read !== signature.length) {
    return false
  }
  return signature.every((byte, index) => buffer[index] === byte)
}

export function readArchiveEdges(backupPath: string): {
  startsWithZip: boolean
  endsWithEocd: boolean
} {
  const fd = openSync(backupPath, 'r')
  try {
    const size = fstatSync(fd).size
    const startsWithZip =
      (size >= 4 && hasSignatureAt(fd, 0, ZIP_LOCAL_HEADER_SIGNATURE)) ||
      (size >= 4 && hasSignatureAt(fd, 0, ZIP_EOCD_SIGNATURE))
    const tailLength = Math.min(size, EOCD_SEARCH_BYTES)
    const tail = Buffer.alloc(tailLength)
    const read = readSync(fd, tail, 0, tailLength, size - tailLength)
    let endsWithEocd = false
    for (let index = read - 4; index >= 0; index -= 1) {
      if (
        tail[index] === ZIP_EOCD_SIGNATURE[0] &&
        tail[index + 1] === ZIP_EOCD_SIGNATURE[1] &&
        tail[index + 2] === ZIP_EOCD_SIGNATURE[2] &&
        tail[index + 3] === ZIP_EOCD_SIGNATURE[3]
      ) {
        endsWithEocd = true
        break
      }
    }
    return { startsWithZip, endsWithEocd }
  } finally {
    closeSync(fd)
  }
}
