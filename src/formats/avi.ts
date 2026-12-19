/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { CorruptFileError } from "../errors.js";
import type { FormatHandler, Segment, SegmentType } from "../types.js";
import { fourcc, readUint32LE } from "../utils.js";

const kinds = new Map<string, SegmentType>([
  ["_PMX", "xmp"],
  ["strd", "vendor"],
  ["strn", "comment"],
  ["IDIT", "comment"],
]);
const walkedLists = new Set(["hdrl", "strl"]);

const junkHeader = new TextEncoder().encode("JUNK");

export const avi: FormatHandler = {
  name: "avi",
  detect: (h) => fourcc(h) === "RIFF" && fourcc(h, 8) === "AVI ",
  async findSegments(r) {
    const segments: Segment[] = [];

    const riffHeader = await r.read(0, 12);
    if (riffHeader.length < 12) {
      throw new CorruptFileError("truncated file", "avi", 0);
    }

    let end = 8 + readUint32LE(riffHeader, 4);
    if (end > r.size) {
      throw new CorruptFileError("truncated file", "avi", 0);
    }

    let hasVideo = false;
    let pos = 12;
    for (let i = 0; i < 10_000; i++) {
      // End of metadata
      if (pos >= end) {
        const extendedHeader = await r.read(end, 12);
        if (
          extendedHeader.length === 12 &&
          fourcc(extendedHeader) === "RIFF" &&
          fourcc(extendedHeader, 8) === "AVIX"
        ) {
          const blockStart = end;
          end = blockStart + 8 + readUint32LE(extendedHeader, 4);
          if (end > r.size) {
            throw new CorruptFileError("truncated file", "avi", blockStart);
          }
          pos = blockStart + 12;
          continue;
        }

        if (end < r.size) {
          if (["RIFF", "LIST", "idx1"].includes(fourcc(extendedHeader))) {
            throw new CorruptFileError("invalid RIFF size", "avi", end);
          }

          if (!hasVideo) {
            throw new CorruptFileError("no video data", "avi", 0);
          }

          segments.push({ kind: "other", offset: end, length: r.size - end });
        }

        return segments;
      }

      const header = await r.read(pos, 12);
      if (header.length < 8) {
        throw new CorruptFileError("truncated file", "avi", pos);
      }

      const length = readUint32LE(header, 4);

      const padding = length % 2;
      const chunkSize = 8 + length + padding;

      if (pos + chunkSize > end) {
        throw new CorruptFileError("invalid chunk size", "avi", pos);
      }

      const type = fourcc(header);
      if (type == "LIST") {
        const listType = fourcc(header, 8);
        if (listType === "movi") hasVideo = true;

        if (walkedLists.has(listType)) {
          pos += 12;
          continue;
        }

        if (listType === "INFO") {
          segments.push({
            kind: "comment",
            offset: pos,
            length: chunkSize,
            dataOffset: pos + 12,
            dataLength: length - 4,
          });
        }
      } else {
        const kind = kinds.get(type);
        if (kind) {
          segments.push({ kind, offset: pos, length: chunkSize });
        }
      }

      pos += chunkSize;
    }

    throw new CorruptFileError("too many chunks", "avi");
  },
  toPatches: (_r, selected) =>
    selected.map((s) => {
      // "other" is data after the end, so it can be cut
      if (s.kind === "other") {
        return { ...s, bytes: new Uint8Array(0) };
      }

      const bytes = new Uint8Array(s.length);
      bytes.set(junkHeader);
      new DataView(bytes.buffer).setUint32(4, s.length - 8, true);

      return { kind: s.kind, offset: s.offset, length: s.length, bytes };
    }),
};
