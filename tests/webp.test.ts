/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { describe, expect, test } from "vitest";
import {
  blob,
  bytesOf,
  concat,
  contains,
  makeWebp,
  strip,
  webpChunk,
  webpFiller,
} from "./helpers.ts";
import { CorruptFileError, inspect, removeMetadata } from "../src/index.ts";

describe("removeMetadata: WebP", () => {
  const EXIF_FLAG = 0x08;
  const XMP_FLAG = 0x04;
  const ICC_FLAG = 0x20;

  // VP8X chunk: 1 flags byte + 3 reserved + 6 bytes canvas size.
  const vp8x = (flags: number) =>
    webpChunk("VP8X", new Uint8Array([flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  const image = webpChunk("VP8 ", new Uint8Array(20));
  const exifChunk = webpChunk("EXIF", "MM\0*SECRET-GPS");
  const xmpChunk = webpChunk("XMP ", "<x>SECRET-XMP</x>");

  const riffSize = (b: Uint8Array) =>
    new DataView(b.buffer, b.byteOffset).getUint32(4, true);
  const vp8xFlags = (b: Uint8Array) => b[12 + 8]!; // first data byte of the first chunk

  test("the RIFF size still matches the file", async () => {
    const out = await strip(makeWebp(vp8x(EXIF_FLAG), image, exifChunk));

    // RIFF size must always be (file size − 8)
    expect(riffSize(out)).toBe(out.length - 8);
  });

  test("clears the EXIF and XMP flags in VP8X, keeps the other flags", async () => {
    const out = await strip(
      makeWebp(
        vp8x(EXIF_FLAG | XMP_FLAG | ICC_FLAG),
        image,
        exifChunk,
        xmpChunk,
      ),
    );

    expect(vp8xFlags(out)).toBe(ICC_FLAG);
  });

  test("only replaces the EXIF chunk and its flag", async () => {
    const out = await strip(makeWebp(vp8x(EXIF_FLAG), image, exifChunk));
    expect(out).toEqual(makeWebp(vp8x(0), image, webpFiller(exifChunk)));
  });

  test("a WebP without metadata comes back byte-for-byte the same", async () => {
    const input = makeWebp(vp8x(ICC_FLAG), image);
    expect(await strip(input)).toEqual(input);
  });

  test("removes EXIF, XMP and unknown chunks but keeps the image", async () => {
    const unknown = webpChunk("ABCD", "SECRET");
    const input = makeWebp(
      vp8x(EXIF_FLAG | XMP_FLAG),
      image,
      exifChunk,
      xmpChunk,
      unknown,
    );
    const cleaned = await removeMetadata(blob(input, "image/webp"));
    expect(await bytesOf(cleaned)).toEqual(
      makeWebp(
        vp8x(0),
        image,
        ...[exifChunk, xmpChunk, unknown].map(webpFiller),
      ),
    );

    // Our own filler is listed, because a JUNK chunk can also hold data
    const { segments } = await inspect(cleaned);
    expect(segments.map((s) => s.kind)).toEqual(["other", "other", "other"]);
  });

  test("overwrites a JUNK chunk that was already in the file", async () => {
    const junk = webpChunk("JUNK", "SECRET");
    const cleaned = await removeMetadata(blob(makeWebp(image, junk), ""));
    expect(await bytesOf(cleaned)).toEqual(makeWebp(image, webpFiller(junk)));
  });

  test("cleaning twice gives the same result", async () => {
    const once = await removeMetadata(
      blob(makeWebp(vp8x(EXIF_FLAG), image, exifChunk), "image/webp"),
    );
    const twice = await removeMetadata(once);
    expect(await bytesOf(twice)).toEqual(await bytesOf(once));
  });

  test("clears the flags when the metadata itself is missing", async () => {
    const input = makeWebp(vp8x(EXIF_FLAG | XMP_FLAG | ICC_FLAG), image);
    const out = await bytesOf(await removeMetadata(blob(input, "image/webp")));
    expect(out).toEqual(makeWebp(vp8x(ICC_FLAG), image));
  });

  // Bytes after the RIFF block are not counted in its size
  test.each(["abc", "SECRET-TRAILER"])(
    "overwrites data after the end (%s)",
    async (text) => {
      const file = makeWebp(vp8x(0), image);
      const input = concat(file, new TextEncoder().encode(text));
      const out = await bytesOf(
        await removeMetadata(blob(input, "image/webp")),
      );

      expect(out.length).toBe(input.length);
      expect(out.subarray(0, file.length)).toEqual(file);
      expect(contains(out, text)).toBe(false);
    },
  );

  // 0: never filled in, 22: covers only the VP8X chunk
  test.each([0, 22])(
    "throws instead of overwriting the image when the RIFF size is %i",
    async (size) => {
      const input = makeWebp(vp8x(0), image);
      new DataView(input.buffer).setUint32(4, size, true);
      await expect(removeMetadata(blob(input, "image/webp"))).rejects.toThrow(
        CorruptFileError,
      );
    },
  );
});
