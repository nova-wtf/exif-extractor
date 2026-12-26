/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { describe, expect, test, vi } from "vitest";
import { createReader } from "../src/reader.ts";

const SIZE = 200_000;
const bytes = new Uint8Array(SIZE).map((_, i) => (i * 31 + (i >> 8)) & 0xff);

describe("reader: Blob cache", () => {
  const ranges: [number, number][] = [
    [0, 64],
    [10, 4],
    [131_066, 12], // crosses the end of the first window
    [150_000, 16], // jump forward
    [5, 8], // jump back
    [1_000, 150_000], // larger than a window
    [SIZE - 4, 16], // runs past the end
    [SIZE, 8], // starts at the end
    [0, 0],
  ];

  test("returns the same bytes as the file, in any order", async () => {
    const r = createReader(new Blob([bytes]));
    for (const [offset, length] of ranges) {
      expect(await r.read(offset, length)).toEqual(
        bytes.slice(offset, offset + length),
      );
    }
  });

  test("overlapping reads don't mix up their data", async () => {
    const r = createReader(new Blob([bytes]));
    const results = await Promise.all(ranges.map(([o, l]) => r.read(o, l)));
    results.forEach((result, i) => {
      const [offset, length] = ranges[i]!;
      expect(result).toEqual(bytes.slice(offset, offset + length));
    });
  });

  test("nearby reads hit the Blob only once", async () => {
    const blob = new Blob([bytes]);
    const slice = vi.spyOn(blob, "slice");
    const r = createReader(blob);
    for (let pos = 0; pos < 60_000; pos += 100) {
      await r.read(pos, 8);
    }
    expect(slice).toHaveBeenCalledTimes(1);
  });
});
