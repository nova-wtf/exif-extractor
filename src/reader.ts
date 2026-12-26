/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import type { Filler, FoundSegment, Reader } from "./types.js";

const CACHE_SIZE = 128 * 1024; // 128KB

function checkRange(offset: number, length: number): void {
  if (!Number.isInteger(offset) || offset < 0) {
    throw new RangeError(`invalid offset: ${offset}`);
  }

  if (!Number.isInteger(length) || length < 0) {
    throw new RangeError(`invalid length: ${length}`);
  }
}

export function createReader(input: Blob | Uint8Array): Reader {
  if (input instanceof Uint8Array) {
    return {
      size: input.byteLength,
      async read(offset, length) {
        checkRange(offset, length);
        return input.subarray(offset, offset + length);
      },
    };
  }

  const size = input.size;
  let cache = new Uint8Array(0);
  let cacheStart = 0;

  return {
    size,
    async read(offset, length) {
      checkRange(offset, length);

      const end = Math.min(offset + length, size);
      if (offset >= end) {
        return new Uint8Array(0);
      }

      if (offset < cacheStart || end > cacheStart + cache.length) {
        const windowEnd = Math.min(Math.max(end, offset + CACHE_SIZE), size);
        const bytes = new Uint8Array(
          await input.slice(offset, windowEnd).arrayBuffer(),
        );

        cache = bytes;
        cacheStart = offset;
        return bytes.subarray(0, end - offset);
      }

      return cache.subarray(offset - cacheStart, end - cacheStart);
    },
  };
}

/**
 * Reader over a stream, which can only move forward. Reading at `offset` first
 * sends every byte before it, with the segments found so far replaced.
 */
export function createStreamReader(
  input: ReadableStreamDefaultReader<Uint8Array>,
  size: number,
  segments: FoundSegment[],
  filler: (s: FoundSegment) => Filler,
  send: (chunk: Uint8Array) => Promise<void>,
): Reader & { finish(): Promise<void> } {
  let buf: Uint8Array = new Uint8Array(0); // bytes from `start`, not sent yet
  let start = 0;
  let first = 0; // first segment that can still overlap unsent bytes

  async function receive(): Promise<boolean> {
    const { value, done } = await input.read();
    if (done) {
      return false;
    }

    buf = value;
    return true;
  }

  function patch(chunk: Uint8Array, at: number): Uint8Array {
    const end = at + chunk.length;
    let out = chunk;

    // Segments are found in file order and don't overlap
    while (
      segments[first] &&
      segments[first]!.offset + segments[first]!.length <= at
    ) {
      first++;
    }

    for (let i = first; segments[i] && segments[i]!.offset < end; i++) {
      const s = segments[i]!;
      if (out === chunk) {
        out = new Uint8Array(chunk); // don't change the caller's bytes
      }

      const { head, tail = new Uint8Array(0) } = filler(s);
      const segmentEnd = s.offset + s.length;
      out.fill(0, Math.max(s.offset, at) - at, Math.min(segmentEnd, end) - at);

      // The chunk can start or end in the middle of head or tail
      for (const [bytes, start] of [
        [head, s.offset],
        [tail, segmentEnd - tail.length],
      ] as const) {
        const from = Math.max(start, at);
        if (from < end) {
          out.set(bytes.subarray(from - start, end - start), from - at);
        }
      }
    }

    return out;
  }

  async function sendUntil(offset: number): Promise<void> {
    while (start < offset) {
      if (buf.length === 0 && !(await receive())) {
        return;
      }

      const n = Math.min(buf.length, offset - start);
      if (n === 0) {
        continue; // empty chunk
      }

      await send(patch(buf.subarray(0, n), start));
      buf = buf.subarray(n);
      start += n;
    }
  }

  return {
    size,
    async read(offset, length) {
      checkRange(offset, length);
      if (offset < start) {
        throw new Error("a stream can't be read backwards");
      }

      await sendUntil(offset);

      const end = Math.min(offset + length, size);
      const chunks = [buf];
      let total = buf.length;
      while (start + total < end) {
        const { value, done } = await input.read();
        if (done) {
          break;
        }

        chunks.push(value);
        total += value.length;
      }

      // Joining once at the end keeps many tiny chunks fast
      if (chunks.length > 1) {
        buf = new Uint8Array(total);
        let pos = 0;
        for (const chunk of chunks) {
          buf.set(chunk, pos);
          pos += chunk.length;
        }
      }

      return buf.subarray(0, Math.max(0, end - offset));
    },
    async finish() {
      await sendUntil(size);
      if (start < size) {
        throw new Error("the stream is shorter than size");
      }

      do {
        if (buf.length > 0) {
          throw new Error("the stream is longer than size");
        }
      } while (await receive());
    },
  };
}
