/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { describe, expect, test } from "vitest";
import { CorruptFileError, removeMetadata } from "../src/index.ts";
import {
  blob,
  bytesOf,
  concat,
  contains,
  makePng,
  pngChunk,
  strip,
} from "./helpers.ts";

describe("removeExif: PNG", () => {
  const idat = pngChunk("IDAT", new Uint8Array(30));
  const text = pngChunk("tEXt", "Author\0KEEP-AUTHOR");

  test("removes eXIf, keeps everything else", async () => {
    const out = await strip(
      makePng(pngChunk("eXIf", "MM\0*SECRET-GPS"), text, idat),
    );
    expect(out).toEqual(makePng(text, idat));
  });

  test("removes the old lowercase exIf chunk too", async () => {
    const out = await strip(makePng(pngChunk("exIf", "MM\0*SECRET-GPS"), idat));
    expect(contains(out, "SECRET-GPS")).toBe(false);
  });

  test("finds eXIf even when it comes after the image data", async () => {
    const out = await strip(makePng(idat, pngChunk("eXIf", "MM\0*SECRET-GPS")));
    expect(out).toEqual(makePng(idat));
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
    const out = await clean(
      makePng(
        pngChunk("eXIf", "MM\0*SECRET"),
        pngChunk("tEXt", "Author\0SECRET"),
        pngChunk("zTXt", "Comment\0\0SECRET"),
        pngChunk("iTXt", "XML:com.adobe.xmp\0\0\0\0\0<x>SECRET</x>"),
        pngChunk("iTXt", "Title\0\0\0\0\0SECRET"),
        pngChunk("tIME", new Uint8Array(7)),
        pngChunk("iDOT", "SECRET"),
        ...kept,
        pngChunk("tEXt", "Comment\0SECRET"), // after the image data
      ),
    );
    expect(out).toEqual(makePng(...kept));
  });

  test("a PNG without metadata comes back byte-for-byte the same", async () => {
    const input = makePng(...kept);
    expect(await clean(input)).toEqual(input);
  });

  test("removes data after the end of the image", async () => {
    const extra = new TextEncoder().encode("SECRET");
    const input = makePng(pngChunk("tEXt", "Author\0SECRET"), ...kept);
    expect(await clean(concat(input, extra))).toEqual(makePng(...kept));
  });

  test("removeExif keeps data after the end of the image", async () => {
    const extra = new TextEncoder().encode("KEEP");
    const input = concat(makePng(pngChunk("eXIf", "MM\0*"), ...kept), extra);
    expect(await strip(input)).toEqual(concat(makePng(...kept), extra));
  });

  test("throws CorruptFileError for a truncated file", async () => {
    const input = makePng(...kept).slice(0, -20);
    await expect(clean(input)).rejects.toThrow(CorruptFileError);
  });
});
