/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { CorruptFileError } from "../errors.js";
import type { FormatHandler, Reader, Segment, SegmentType } from "../types.js";
import { checkPrefix, cutAll, fourcc, readUint32BE } from "../utils.js";

const signature = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const xmpKeyword = new TextEncoder().encode("XML:com.adobe.xmp\0");

const kinds = new Map<string, SegmentType>([
  ["eXIf", "exif"],
  ["exIf", "exif"],
  ["zxIf", "exif"],

  ["tEXt", "comment"],
  ["zTXt", "comment"],
  ["iTXt", "comment"],
  ["tIME", "comment"],

  ["dSIG", "vendor"],
  ["pCAL", "vendor"],
  ["gIFg", "vendor"],
  ["gIFt", "vendor"],
  ["gIFx", "vendor"],
  ["iDOT", "vendor"],
  ["vpAg", "vendor"],
  ["caNv", "vendor"],
  ["orNT", "vendor"],
  ["prVW", "vendor"],
  ["mkBF", "vendor"],
  ["mkTS", "vendor"],
  ["mkBS", "vendor"],
  ["mkBT", "vendor"],
  ["npTc", "vendor"],
  ["npOl", "vendor"],
  ["npLb", "vendor"],
]);

export const png: FormatHandler = {
  name: "png",
  detect: (h) => checkPrefix(h, signature),
  async findSegments(r) {
    const segments: Segment[] = [];

    let pos = 8;
    for (let i = 0; i < 1_000_000; i++) {
      const header = await r.read(pos, 8);
      if (header.length < 8) {
        throw new CorruptFileError("truncated file", "png", pos);
      }

      const length = readUint32BE(header, 0);

      if (pos + 12 + length > r.size) {
        throw new CorruptFileError("invalid chunk length", "png", pos);
      }

      const type = fourcc(header, 4);

      // End of metadata
      if (type === "IEND") {
        const end = pos + 12 + length;
        if (end < r.size) {
          segments.push({ kind: "other", offset: end, length: r.size - end });
        }

        return segments;
      }

      const kind = kinds.get(type);
      if (kind === "exif") {
        segments.push({
          offset: pos,
          length: 12 + length,
          kind: "exif",
          dataOffset: pos + 8,
          dataLength: length,
        });
      } else if (type === "iTXt" && (await isXmp(r, pos + 8, length))) {
        segments.push({ offset: pos, length: 12 + length, kind: "xmp" });
      } else if (kind) {
        segments.push({ offset: pos, length: 12 + length, kind });
      }

      pos = pos + 12 + length;
    }

    throw new CorruptFileError("too many chunks", "png");
  },
  toPatches: (_r, selected) => cutAll(selected),
};

async function isXmp(
  r: Reader,
  dataOffset: number,
  dataLength: number,
): Promise<boolean> {
  const start = await r.read(
    dataOffset,
    Math.min(xmpKeyword.length, dataLength),
  );
  return checkPrefix(start, xmpKeyword);
}
