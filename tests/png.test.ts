/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { describe, expect, test } from "vitest";
import { CorruptFileError, inspect, removeMetadata } from "../src/index.ts";
import {
  blob,
  bytesOf,
  concat,
  contains,
  makePng,
  pngChunk,
  pngFiller,
  strip,
} from "./helpers.ts";

describe("removeMetadata: PNG EXIF", () => {
  const idat = pngChunk("IDAT", new Uint8Array(30));
  const exif = pngChunk("eXIf", "MM\0*SECRET-GPS");

  test("removes the old lowercase exIf chunk too", async () => {
    const out = await strip(makePng(pngChunk("exIf", "MM\0*SECRET-GPS"), idat));
    expect(contains(out, "SECRET-GPS")).toBe(false);
  });

  test("finds eXIf even when it comes after the image data", async () => {
    const out = await strip(makePng(idat, exif));
    expect(out).toEqual(makePng(idat, pngFiller(exif)));
  });
});

describe("removeMetadata: PNG", () => {
  const clean = async (bytes: Uint8Array<ArrayBuffer>) =>
    bytesOf(await removeMetadata(blob(bytes, "image/png")));

  // Chunks that affect how the image looks, plus an animation frame
  const kept = [
    pngChunk("gAMA", new Uint8Array(4)),
    pngChunk("iCCP", "profile"),
    pngChunk("PLTE", new Uint8Array(6)),
    pngChunk("tRNS", new Uint8Array(2)),
    pngChunk("pHYs", new Uint8Array(9)),
    pngChunk("acTL", new Uint8Array(8)),
    pngChunk("fcTL", new Uint8Array(26)),
    pngChunk("IDAT", new Uint8Array(30).fill(0xab)),
    pngChunk("fdAT", new Uint8Array(30).fill(0xcd)),
  ];

  test("removes all metadata and keeps exactly the image chunks", async () => {
    const removed = [
      pngChunk("eXIf", "MM\0*SECRET"),
      pngChunk("tEXt", "Author\0SECRET"),
      pngChunk("zTXt", "Comment\0\0SECRET"),
      pngChunk("iTXt", "XML:com.adobe.xmp\0\0\0\0\0<x>SECRET</x>"),
      pngChunk("iTXt", "Title\0\0\0\0\0SECRET"),
      pngChunk("tIME", new Uint8Array(7)),
      pngChunk("iDOT", "SECRET"),
      pngChunk("caBX", "SECRET"), // Content Credentials
    ];
    const last = pngChunk("tEXt", "Comment\0SECRET"); // after the image data
    const out = await clean(makePng(...removed, ...kept, last));
    expect(out).toEqual(
      makePng(...removed.map(pngFiller), ...kept, pngFiller(last)),
    );

    const { segments } = await inspect(blob(new Uint8Array(out), "image/png"));
    expect(segments).toEqual([]);
  });

  // Data shorter than 4 bytes uses fixed CRCs
  test.each([0, 1, 2, 3, 4, 5])(
    "filler for %i bytes of data",
    async (length) => {
      const chunk = pngChunk("tEXt", new Uint8Array(length).fill(0x41));
      expect(await clean(makePng(chunk))).toEqual(makePng(pngFiller(chunk)));
    },
  );

  test("a PNG without metadata comes back byte-for-byte the same", async () => {
    const input = makePng(...kept);
    expect(await clean(input)).toEqual(input);
  });

  test("zeroes data after the end of the image", async () => {
    const extra = new TextEncoder().encode("SECRET");
    const text = pngChunk("tEXt", "Author\0SECRET");
    expect(await clean(concat(makePng(text, ...kept), extra))).toEqual(
      concat(makePng(pngFiller(text), ...kept), new Uint8Array(6)),
    );
  });

  test("throws for too many chunks, which would use a lot of memory", async () => {
    const chunks = new Uint8Array(12 * 100_000);
    for (let pos = 0; pos < chunks.length; pos += 12) {
      chunks.set([0x74, 0x45, 0x58, 0x74], pos + 4); // tEXt
    }
    await expect(strip(makePng(chunks))).rejects.toThrow("too many chunks");
  });

  test("throws CorruptFileError for a truncated file", async () => {
    const input = makePng(...kept).slice(0, -20);
    await expect(clean(input)).rejects.toThrow(CorruptFileError);
  });
});
