/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
export type SegmentType =
  | "exif"
  | "xmp"
  | "exmp"
  | "iptc"
  | "comment"
  | "vendor"
  | "other";

export type Format = "webp" | "png" | "jpeg" | "avi" | "isobmff" | "ebml";

export type Segment = {
  kind: SegmentType;
  offset: number;
  length: number;
  dataOffset?: number;
  dataLength?: number;
  /** JPEG: the rotation, which is kept */
  orientation?: number;
};

/** `webpFlags` marks the byte that says which metadata a WebP has. `inspect` hides it. */
export type FoundSegment = Segment & { webpFlags?: number };

/** What a segment is overwritten with: `head`, then zeros, then `tail`. */
export type Filler = {
  head: Uint8Array<ArrayBuffer>;
  tail?: Uint8Array<ArrayBuffer>;
};

export type Patch = {
  kind: SegmentType;
  offset: number;
  length: number;
  parts: BlobPart[];
};

export interface Reader {
  size: number;
  read(offset: number, length: number): Promise<Uint8Array>;
}

export interface FormatHandler {
  name: Format;
  detect(head: Uint8Array): boolean;
  /** Must push a segment before reading anything after its start, or it can't stream. */
  findSegments(r: Reader, segments?: FoundSegment[]): Promise<FoundSegment[]>;
  filler(s: FoundSegment): Filler;
}
