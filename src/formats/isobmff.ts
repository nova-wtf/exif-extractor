/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { CorruptFileError, UnsupportedFormatError } from "../errors.js";
import type { FormatHandler } from "../types.js";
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

const oldMovBoxes = new Set(["wide", "mdat", "moov"]);
const freeHeader = new TextEncoder().encode("free");

const xmpUuid = new Uint8Array([
  0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91,
  0xe3, 0xaf, 0xac,
]);

// Content Credentials
const c2paUuid = new Uint8Array([
  0xd8, 0xfe, 0xc3, 0xd6, 0x1b, 0x0e, 0x48, 0x3c, 0x92, 0x97, 0x58, 0x28, 0x87,
  0x7e, 0xc4, 0x81,
]);

export const isobmff: FormatHandler = {
  name: "isobmff",
  detect: (h) =>
    h.length >= 12 &&
    (oldMovBoxes.has(fourcc(h, 4)) ||
      (fourcc(h, 4) === "ftyp" && !excludedBrands.has(fourcc(h, 8)))),
  async findSegments(r, segments = []) {
    let pos = 0;
    for (let i = 0; i < 100_000; i++) {
      // End of metadata
      if (pos >= r.size) {
        return segments;
      }

      // Box header, plus the meta handler or uuid id
      const header = await r.read(pos, 40);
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
        if (fourcc(header, headerSize + 20) === "pict") {
          throw new UnsupportedFormatError("isobmff: HEIF image");
        }

        segments.push({ kind: "comment", offset: pos, length: size });
      }

      if (type === "uuid") {
        const uuid = header.subarray(headerSize);
        if (checkPrefix(uuid, xmpUuid)) {
          segments.push({ kind: "xmp", offset: pos, length: size });
        } else if (checkPrefix(uuid, c2paUuid)) {
          segments.push({ kind: "vendor", offset: pos, length: size });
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
  filler(s) {
    if (s.kind === "other") {
      return { head: new Uint8Array(0) }; // dates become zeros
    }

    const head = new Uint8Array(8);
    new DataView(head.buffer).setUint32(0, s.length);
    head.set(freeHeader, 4);
    return { head };
  },
};
