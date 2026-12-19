/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { findAllSegments } from "./core.js";
import { applyPatches } from "./patch.js";
import type { Segment } from "./types.js";

async function removeSegments(
  input: Blob,
  filter: (s: Segment) => boolean,
): Promise<Blob> {
  const { handler, reader, segments } = await findAllSegments(input);

  const selected = segments.filter(filter);
  if (selected.length === 0) {
    return input;
  }

  const patches = await handler.toPatches(reader, selected);
  return applyPatches(input, patches);
}

/** Removes only EXIF data. XMP, comments and other metadata are kept. */
export function removeExif(input: Blob): Promise<Blob> {
  return removeSegments(input, (s) => s.kind === "exif");
}

/** Removes all metadata the handlers find: EXIF, XMP, IPTC, comments, vendor data, … */
export function removeMetadata(input: Blob): Promise<Blob> {
  return removeSegments(input, () => true);
}

/** Lists the metadata in a file without changing anything. */
export async function inspect(
  input: Blob,
): Promise<{ format: string; segments: Segment[] }> {
  const { handler, segments } = await findAllSegments(input);
  return { format: handler.name, segments };
}

export {
  CorruptFileError,
  ExifExtractorError,
  UnsupportedFormatError,
} from "./errors.js";

export type { Patch, Segment, SegmentType } from "./types.js";
