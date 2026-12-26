/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { CorruptFileError, UnsupportedFormatError } from "../errors.js";
import type { FormatHandler, SegmentType } from "../types.js";
import { checkPrefix } from "../utils.js";

const signature = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3]);
const encoder = new TextEncoder();
const webmType = encoder.encode("webm");
const matroskaType = encoder.encode("matroska");
const docTypeHeader = new Uint8Array([0x42, 0x82]);

const kinds = new Map<number, SegmentType>([
  [0x4461, "other"], // DateUTC
  [0x73a4, "other"], // SegmentUUID
  [0x7ba9, "comment"], // Title
  [0x536e, "comment"], // track Name
  [0x1254c367, "comment"], // Tags
  [0x7384, "comment"], // SegmentFilename
]);

const cluster = 0x1f43b675; // the video data

// Elements that can contain metadata
const containers = new Set([
  0x18538067, // Segment
  0x1549a966, // Info
  0x1654ae6b, // Tracks
  0xae, // TrackEntry
]);

export const ebml: FormatHandler = {
  name: "ebml",
  detect: (h) => h.length >= 8 && checkPrefix(h, signature),
  async findSegments(r, segments = []) {
    const tempHeader = await r.read(4, 1);
    if (tempHeader.length < 1) {
      throw new CorruptFileError("truncated file", "ebml", 4);
    }

    // Only 1-byte header sizes are handled (0x80–0xFE); anything else is a longer VINT or "unknown"
    if ((tempHeader[0]! & 0x80) === 0 || tempHeader[0] === 0xff) {
      throw new UnsupportedFormatError("ebml: unsupported EBML header size");
    }

    const headerSize = tempHeader[0]! & 0x7f;

    // Getting file type
    let headerPos = 5;
    let docType;
    for (let i = 0; i < 100; i++) {
      if (headerPos >= headerSize + 5) {
        throw new UnsupportedFormatError("ebml: no DocType in the EBML header");
      }

      const header = await r.read(headerPos, 16);
      if (!checkPrefix(header, docTypeHeader)) {
        const idLength = vintLength(header[0], headerPos);
        const { value, length } = readVINT(header, idLength);
        headerPos += idLength + length + value;
        continue;
      }

      const type = header.subarray(3);
      if (checkPrefix(type, webmType)) {
        docType = "webm";
        break;
      } else if (checkPrefix(type, matroskaType)) {
        docType = "matroska";
        break;
      } else {
        throw new UnsupportedFormatError(
          "ebml: DocType is not webm or matroska",
        );
      }
    }

    if (docType == undefined) {
      throw new CorruptFileError("invalid DocType", "ebml");
    }

    let pos = headerSize + 5;
    for (let i = 0; i < 100_000; i++) {
      if (pos >= r.size) {
        return segments;
      }

      const segId = await r.read(pos, 16);
      const idLength = vintLength(segId[0], pos);

      // IDs are at most 4 bytes, anything longer is garbage
      if (idLength > 4) {
        throw new CorruptFileError("invalid element ID", "ebml", pos);
      }

      const { value: size, length: sizeLength } = readVINT(segId, idLength);

      const headerLength = idLength + sizeLength;

      let id = 0;
      for (let j = 0; j < idLength; j++) {
        id = id * 256 + segId[j]!;
      }

      if (containers.has(id)) {
        pos += headerLength;
        continue;
      }

      const length = headerLength + size;

      // Unknown size, or cut off. Only normal for the video of a live recording
      if (size === -1 || pos + length > r.size) {
        if (id === cluster) {
          return segments;
        }

        throw new CorruptFileError("invalid element size", "ebml", pos);
      }

      const kind = kinds.get(id);
      if (kind) {
        segments.push({
          kind,
          offset: pos,
          length,
          dataOffset: pos + headerLength,
          dataLength: size,
        });
      }

      pos += length;
    }

    throw new CorruptFileError("too many elements", "ebml");
  },
  filler(s) {
    const size = s.length - 2;
    if (size <= 126) {
      return { head: new Uint8Array([0xec, 0x80 | size]) }; // void
    }

    const head = new Uint8Array(9);
    head[0] = 0xec; // Void
    head[1] = 0x01; // 8-byte size
    new DataView(head.buffer).setUint32(5, s.length - 9);
    return { head };
  },
};

export function vintLength(
  firstByte: number | undefined,
  offset?: number,
): number {
  if (firstByte !== undefined) {
    for (let i = 0; i < 8; i++) {
      if (firstByte & (0x80 >> i)) {
        return i + 1;
      }
    }
  }

  throw new CorruptFileError("invalid VINT", "ebml", offset);
}

export function readVINT(
  bytes: Uint8Array,
  offset = 0,
): { value: number; length: number } {
  const first = bytes[offset];
  if (first === undefined) {
    throw new CorruptFileError("truncated VINT", "ebml", offset);
  }

  const length = vintLength(first, offset);
  if (offset + length > bytes.length) {
    throw new CorruptFileError("truncated VINT", "ebml", offset);
  }

  let value = first & (0xff >> length); // first byte without the marker
  let allOnes = value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const b = bytes[offset + i]!;
    value = value * 256 + b;
    if (b !== 0xff) {
      allOnes = false;
    }
  }

  return { value: allOnes ? -1 : value, length };
}
