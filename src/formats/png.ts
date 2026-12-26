/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { CorruptFileError } from "../errors.js";
import type { FormatHandler, SegmentType } from "../types.js";
import { checkPrefix, fourcc, readUint32BE } from "../utils.js";

const signature = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
]);
const encoder = new TextEncoder();
const xmpKeyword = encoder.encode("XML:com.adobe.xmp\0");
const fillerType = encoder.encode("juNk");

// With these 4 bytes after the type, the CRC is valid for any number of zeros
const crcReset = new Uint8Array([0x64, 0x47, 0x80, 0x6c]);

// CRCs of a filler chunk with 0 to 3 zeros
const shortCrcs = [0x937fb89b, 0xb54cdaf9, 0x16d6e9ef, 0xe2a1c68d];

const kinds = new Map<string, SegmentType>([
  ["eXIf", "exif"],
  ["exIf", "exif"],
  ["zxIf", "exif"],

  ["tEXt", "comment"],
  ["zTXt", "comment"],
  ["iTXt", "comment"],
  ["tIME", "comment"],

  ["caBX", "vendor"],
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
  async findSegments(r, segments = []) {
    let pos = 8;
    for (let i = 0; i < 100_000; i++) {
      // Chunk header, plus the XMP keyword
      const header = await r.read(pos, 8 + xmpKeyword.length);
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
      } else if (
        type === "iTXt" &&
        checkPrefix(header.subarray(8, 8 + length), xmpKeyword)
      ) {
        segments.push({ offset: pos, length: 12 + length, kind: "xmp" });
      } else if (kind) {
        segments.push({ offset: pos, length: 12 + length, kind });
      }

      pos = pos + 12 + length;
    }

    throw new CorruptFileError("too many chunks", "png");
  },
  filler(s) {
    // data after the end
    if (s.kind === "other") {
      return {
        head: new Uint8Array(0),
      };
    }

    const length = s.length - 12;
    const head = new Uint8Array(8 + Math.min(length, 4));
    const tail = new Uint8Array(4);
    const crc = new DataView(tail.buffer);

    new DataView(head.buffer).setUint32(0, length);
    head.set(fillerType, 4);

    if (length < 4) {
      crc.setUint32(0, shortCrcs[length]!);
    } else {
      head.set(crcReset, 8);
      crc.setUint32(0, 0xffffffff);
    }

    return { head, tail };
  },
};
