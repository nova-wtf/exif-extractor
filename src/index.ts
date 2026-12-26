/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { findAllSegments, findHandler } from "./core.js";
import { applyPatches } from "./patch.js";
import { createStreamReader } from "./reader.js";
import type { FormatHandler, FoundSegment, Segment } from "./types.js";

/** Removes all metadata the handlers find: EXIF, XMP, IPTC, comments, vendor data, … */
export async function removeMetadata(input: Blob): Promise<Blob> {
  const { handler, segments } = await findAllSegments(input);
  if (segments.length === 0) {
    return input;
  }

  const patches = segments.map((s) => {
    const { head, tail = new Uint8Array(0) } = handler.filler(s);
    const bytes = new Uint8Array(s.length);
    bytes.set(head);
    bytes.set(tail, s.length - tail.length);
    return { kind: s.kind, offset: s.offset, length: s.length, bytes };
  });
  return applyPatches(input, patches);
}

/**
 * Removes all metadata from a file while it streams.
 * `size` is the exact input size in bytes. File size is never changed.
 */
export function removeMetadataStream(
  input: ReadableStream<Uint8Array>,
  size: number,
): ReadableStream<Uint8Array> {
  const source = input.getReader();
  let controller: ReadableStreamDefaultController<Uint8Array>;
  let wake: (() => void) | undefined;
  let cancelled = false;

  // Waits until the consumer wants more
  async function send(chunk: Uint8Array) {
    while (!cancelled && controller.desiredSize! <= 0) {
      await new Promise<void>((resolve) => (wake = resolve));
    }
    if (cancelled) {
      throw new Error("cancelled");
    }
    controller.enqueue(chunk);
  }

  async function run() {
    let handler: FormatHandler;
    const segments: FoundSegment[] = [];
    const reader = createStreamReader(
      source,
      size,
      segments,
      (s) => handler.filler(s),
      send,
    );

    handler = await findHandler(reader);
    await handler.findSegments(reader, segments);
    await reader.finish();
    controller.close();
  }

  return new ReadableStream({
    start(c) {
      controller = c;
      run().catch((error) => {
        controller.error(error);
        source.cancel(error).catch(() => {});
      });
    },
    pull() {
      wake?.();
    },
    cancel(reason) {
      cancelled = true;
      wake?.();
      return source.cancel(reason);
    },
  });
}

/** Lists the metadata in a file without changing anything. */
export async function inspect(
  input: Blob,
): Promise<{ format: string; segments: Segment[] }> {
  const { handler, segments } = await findAllSegments(input);
  return {
    format: handler.name,
    segments: segments.filter((s) => s.webpFlags === undefined),
  };
}

export {
  CorruptFileError,
  ExifExtractorError,
  UnsupportedFormatError,
} from "./errors.js";

export type { Patch, Segment, SegmentType } from "./types.js";
