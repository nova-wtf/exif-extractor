/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { CorruptFileError } from "../errors.js";
import type { Filler, FormatHandler, SegmentType } from "../types.js";
import { checkPrefix, readUint16BE } from "../utils.js";

const encoder = new TextEncoder();
const exifHeader = encoder.encode("Exif\0\0");
const xmpHeader = encoder.encode("http://ns.adobe.com/xap/1.0/\0");
const eXmpHeader = encoder.encode("http://ns.adobe.com/xmp/extension/\0");
const jfifHeader = encoder.encode("JFIF\0");
const iccHeader = encoder.encode("ICC_PROFILE\0");
const mpfHeader = encoder.encode("MPF\0");
const adobeHeader = encoder.encode("Adobe");

export const jpeg: FormatHandler = {
  name: "jpeg",
  detect: (h) =>
    h.length >= 3 && h[0] === 0xff && h[1] === 0xd8 && h[2] === 0xff,

  async findSegments(r, segments = []) {
    let pos = 2;

    for (let i = 0; i < 10_000; i++) {
      // Marker, length and the start of the content
      const header = await r.read(pos, 39);
      if (header.length < 2 || header[0] !== 0xff) {
        throw new CorruptFileError("invalid marker", "jpeg", pos);
      }

      const markerType = header[1];

      // End of metadata
      if (markerType === 0xda || markerType === 0xd9) {
        return segments;
      }

      // Padding byte
      if (markerType === 0xff) {
        pos++;
        continue;
      }

      if (header.length < 4) {
        throw new CorruptFileError("truncated file", "jpeg", pos);
      }

      const segmentLength = readUint16BE(header, 2);
      if (segmentLength < 2 || pos + 2 + segmentLength > r.size) {
        throw new CorruptFileError("invalid segment length", "jpeg", pos);
      }

      const contentOffset = pos + 4;
      const contentLength = segmentLength - 2;
      const totalLength = 2 + segmentLength; // marker + length field + content
      const content = header.subarray(4, totalLength);

      const wipe = (kind: SegmentType) => {
        segments.push({ kind, offset: pos, length: totalLength });
      };

      switch (markerType) {
        // APP0
        case 0xe0: {
          if (!checkPrefix(content, jfifHeader)) {
            wipe("other");
          }

          break;
        }

        // APP1
        case 0xe1: {
          if (checkPrefix(content, exifHeader)) {
            // Only the first EXIF segment counts
            const orientation = segments.some((s) => s.kind === "exif")
              ? undefined
              : readOrientation((await r.read(pos, totalLength)).subarray(10));

            segments.push({
              kind: "exif",
              offset: pos,
              length: totalLength,
              dataOffset: contentOffset + exifHeader.length,
              dataLength: contentLength - exifHeader.length,
              ...(orientation && { orientation }),
            });
          } else if (checkPrefix(content, xmpHeader)) {
            segments.push({
              kind: "xmp",
              offset: pos,
              length: totalLength,
              dataOffset: contentOffset + xmpHeader.length,
              dataLength: contentLength - xmpHeader.length,
            });
          } else if (checkPrefix(content, eXmpHeader)) {
            wipe("exmp");
          } else {
            wipe("other");
          }

          break;
        }

        // APP2 keep ICC profile and MPF
        case 0xe2: {
          if (
            !checkPrefix(content, iccHeader) &&
            !checkPrefix(content, mpfHeader)
          ) {
            wipe("vendor");
          }

          break;
        }

        // APP3 – APP12, APP15
        case 0xe3:
        case 0xe4:
        case 0xe5:
        case 0xe6:
        case 0xe7:
        case 0xe8:
        case 0xe9:
        case 0xea:
        case 0xeb:
        case 0xec:
        case 0xef:
          wipe("vendor");
          break;

        // APP13
        case 0xed:
          wipe("iptc");
          break;

        // APP14
        case 0xee: {
          if (!checkPrefix(content, adobeHeader)) {
            wipe("other");
          }

          break;
        }

        // COM
        case 0xfe: {
          const segment = await r.read(pos, totalLength);
          // Only zeros is our filler
          if (segment.subarray(4).some((b) => b !== 0)) {
            wipe("comment");
          }

          break;
        }
      }

      pos += totalLength;
    }

    throw new CorruptFileError("too many segments", "jpeg");
  },
  filler(s) {
    if (s.orientation) {
      return orientationFiller(s.length, s.orientation);
    }

    const length = s.length - 2;
    return { head: new Uint8Array([0xff, 0xfe, length >> 8, length & 0xff]) }; // comment
  },
};

function readOrientation(tiff: Uint8Array): number | undefined {
  if (tiff.length < 22) {
    return undefined; // header, entry count and one entry
  }

  const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength);
  const littleEndian = tiff[0] === 0x49; // "II", otherwise "MM"

  const start = view.getUint32(4, littleEndian) + 2; // after the entry count
  if (start > tiff.length) {
    return undefined;
  }

  const count = view.getUint16(start - 2, littleEndian);
  const end = Math.min(start + count * 12, tiff.length);
  for (let pos = start; pos + 12 <= end; pos += 12) {
    if (view.getUint16(pos, littleEndian) !== 0x0112) {
      continue;
    }

    const value = view.getUint16(pos + 8, littleEndian);
    return value >= 2 && value <= 8 ? value : undefined;
  }
  return undefined;
}

// An EXIF segment that holds only the orientation
function orientationFiller(length: number, orientation: number): Filler {
  return {
    head: new Uint8Array([
      ...[0xff, 0xe1, (length - 2) >> 8, (length - 2) & 0xff],
      ...exifHeader,
      ...[0x4d, 0x4d, 0, 42, 0, 0, 0, 8], // "MM", 42, directory at byte 8
      ...[0, 1], // one entry
      ...[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0],
    ]),
  };
}
