/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { CorruptFileError, UnsupportedFormatError } from "../errors.js";
import type { FormatHandler, Segment } from "../types.js";
import { checkPrefix, fourcc, readUint32BE } from "../utils.js";

const containers = new Set(["moov", "trak", "mdia"]);

// Headers that start with a creation and a modification time
const datedBoxes = new Set(["mvhd", "tkhd", "mdhd"]);

// HEIC can't be handled with this even though it has the same signature
const excludedBrands = new Set([
  "heic",
  "heim",
  "heis",
  "hevc",
  "hevx",
  "mif2",
  "avci",
  "heix",
  "mif1",
  "msf1",
  "avif",
  "avis",
  "crx ",
]);

const freeHeader = new TextEncoder().encode("free");

const xmpUuid = new Uint8Array([
  0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91,
  0xe3, 0xaf, 0xac,
]);

export const isobmff: FormatHandler = {
  name: "isobmff",
  detect: (h) =>
    h.length >= 12 &&
    fourcc(h, 4) === "ftyp" &&
    !excludedBrands.has(fourcc(h, 8)),
  async findSegments(r) {
    const segments: Segment[] = [];

    let pos = 0;
    for (let i = 0; i < 100_000; i++) {
      // End of metadata
      if (pos >= r.size) {
        return segments;
      }

      const header = await r.read(pos, 16);
      if (header.length < 8) {
        throw new CorruptFileError("truncated file", "isobmff", pos);
      }

      let size = readUint32BE(header, 0);
      let headerSize = 8;

      if (size === 1) {
        if (header.length < 16) {
          throw new CorruptFileError("truncated file", "isobmff", pos);
        }

        size = readUint32BE(header, 8) * 2 ** 32 + readUint32BE(header, 12);
        headerSize = 16;
      } else if (size === 0) {
        size = r.size - pos;
      }

      if (size < headerSize || pos + size > r.size) {
        throw new CorruptFileError("invalid box size", "isobmff", pos);
      }

      const type = fourcc(header, 4);

      if (containers.has(type)) {
        pos += headerSize;
        continue;
      }

      if (type === "udta") {
        segments.push({ kind: "comment", offset: pos, length: size });
      }

      if (type === "meta") {
        const handler = await r.read(pos + headerSize + 20, 4);
        if (fourcc(handler) === "pict") {
          throw new UnsupportedFormatError("isobmff: HEIF image");
        }
        segments.push({ kind: "comment", offset: pos, length: size });
      }

      if (type === "uuid") {
        const id = await r.read(pos + headerSize, 16);
        if (checkPrefix(id, xmpUuid)) {
          segments.push({ kind: "xmp", offset: pos, length: size });
        }
      }

      if (datedBoxes.has(type)) {
        const start = pos + headerSize;
        const version = (await r.read(start, 1))[0];
        const length = version === 1 ? 16 : 8; // two 8byte or 4byte times

        if (size < headerSize + 4 + length) {
          throw new CorruptFileError("invalid box size", "isobmff", pos);
        }

        const dates = await r.read(start + 4, length);
        if (dates.some((b) => b !== 0)) {
          segments.push({ kind: "other", offset: start + 4, length });
        }
      }

      pos += size;
    }

    throw new CorruptFileError("too many boxes", "isobmff");
  },
  toPatches: (_r, selected) =>
    selected.map((s) => {
      const bytes = new Uint8Array(s.length);

      if (s.kind !== "other") {
        new DataView(bytes.buffer).setUint32(0, s.length);
        bytes.set(freeHeader, 4);
      }

      return { kind: s.kind, offset: s.offset, length: s.length, bytes };
    }),
};
