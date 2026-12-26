/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { CorruptFileError } from "../errors.js";
import type { FormatHandler, SegmentType } from "../types.js";
import { checkPrefix, fourcc, riffFiller, readUint32LE } from "../utils.js";

const encoder = new TextEncoder();
const exifPrefix = encoder.encode("Exif\0\0");

const kinds = new Map<string, SegmentType>([
  ["EXIF", "exif"],
  ["XMP ", "xmp"],
]);
const keep = new Set([
  "VP8X",
  "VP8 ",
  "VP8L",
  "ALPH",
  "ANIM",
  "ANMF",
  "ICCP",
  "JUNK", // filler
]);

export const webp: FormatHandler = {
  name: "webp",
  detect: (h) => fourcc(h) === "RIFF" && fourcc(h, 8) === "WEBP",
  async findSegments(r, segments = []) {
    const riffHeader = await r.read(0, 12);
    if (riffHeader.length < 12) {
      throw new CorruptFileError("truncated file", "webp", 0);
    }

    const end = 8 + readUint32LE(riffHeader, 4);
    if (end > r.size) {
      throw new CorruptFileError("truncated file", "webp", 0);
    }

    let hasImage = false;
    let pos = 12;
    for (let i = 0; i < 100_000; i++) {
      // End of metadata
      if (pos >= end) {
        if (!hasImage) {
          throw new CorruptFileError("no image data", "webp", 0);
        }

        if (end < r.size) {
          segments.push({ kind: "other", offset: end, length: r.size - end });
        }
        return segments;
      }

      // Chunk header + EXIF prefix or the VP8X flags
      const header = await r.read(pos, 14);
      if (header.length < 8) {
        throw new CorruptFileError("truncated file", "webp", pos);
      }

      const length = readUint32LE(header, 4);

      const padding = length % 2;
      const chunkSize = 8 + length + padding;

      if (pos + chunkSize > end) {
        throw new CorruptFileError("invalid chunk size", "webp", pos);
      }

      const type = fourcc(header);
      if (type === "VP8 " || type === "VP8L" || type === "ANMF") {
        hasImage = true;
      }

      // The flags for EXIF (0x08) and XMP (0x04)
      if (type === "VP8X" && length > 0 && header[8]! & 0x0c) {
        segments.push({
          kind: "other",
          offset: pos + 8,
          length: 1,
          webpFlags: header[8]!,
        });
      }

      const kind = kinds.get(type);
      if (kind === "exif") {
        const start = header.subarray(8, 8 + length);
        const skip = checkPrefix(start, exifPrefix) ? exifPrefix.length : 0;

        segments.push({
          offset: pos,
          length: chunkSize,
          kind: "exif",
          dataOffset: pos + 8 + skip,
          dataLength: length - skip,
        });
      } else if (kind === "xmp") {
        segments.push({
          offset: pos,
          length: chunkSize,
          kind: "xmp",
          dataOffset: pos + 8,
          dataLength: length,
        });
      } else if (!keep.has(type)) {
        segments.push({ offset: pos, length: chunkSize, kind: "other" });
      }

      pos += chunkSize;
    }

    throw new CorruptFileError("too many chunks", "webp");
  },
  filler: (s) =>
    s.webpFlags === undefined
      ? riffFiller(s)
      : { head: new Uint8Array([s.webpFlags & ~0x0c]) },
};
