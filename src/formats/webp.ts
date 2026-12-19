/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { CorruptFileError } from "../errors.js";
import type { FormatHandler, Segment, SegmentType } from "../types.js";
import { checkPrefix, cutAll, fourcc, readUint32LE } from "../utils.js";

const encoder = new TextEncoder();
const exifPrefix = encoder.encode("Exif\0\0");

const kinds = new Map<string, SegmentType>([
  ["EXIF", "exif"],
  ["XMP ", "xmp"],
]);
const keep = new Set(["VP8X", "VP8 ", "VP8L", "ALPH", "ANIM", "ANMF", "ICCP"]);

export const webp: FormatHandler = {
  name: "webp",
  detect: (h) => fourcc(h) === "RIFF" && fourcc(h, 8) === "WEBP",
  async findSegments(r) {
    const segments: Segment[] = [];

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

      const header = await r.read(pos, 8);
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

      const kind = kinds.get(type);

      if (kind === "exif") {
        const start = await r.read(
          pos + 8,
          Math.min(exifPrefix.length, length),
        );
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
  toPatches: async (r, selected) => {
    const patches = cutAll(selected);

    // RIFF header, first chunk header, VP8X flags
    const head = await r.read(0, 21);

    const riffSize = readUint32LE(head, 4);
    const removed = selected
      .filter((s) => s.offset < 8 + riffSize)
      .reduce((sum, s) => sum + s.length, 0);
    const size = new Uint8Array(4);
    new DataView(size.buffer).setUint32(0, riffSize - removed, true);

    patches.push({ kind: "other", offset: 4, length: 4, bytes: size });

    if (head.length === 21 && fourcc(head, 12) === "VP8X") {
      let flags = head[20]!;
      if (selected.some((s) => s.kind === "exif")) flags &= ~0x08; // EXIF flag
      if (selected.some((s) => s.kind === "xmp")) flags &= ~0x04; // XMP flag

      patches.push({
        kind: "other",
        offset: 20,
        length: 1,
        bytes: new Uint8Array([flags]),
      });
    }

    return patches;
  },
};
