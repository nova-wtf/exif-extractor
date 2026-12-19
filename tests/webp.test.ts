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
} from "./helpers.ts";
import { CorruptFileError, removeMetadata } from "../src/index.ts";

describe("removeExif: WebP", () => {
  const EXIF_FLAG = 0x08;
  const XMP_FLAG = 0x04;
  const ICC_FLAG = 0x20;

  // VP8X chunk: 1 flags byte + 3 reserved + 6 bytes canvas size.
  const vp8x = (flags: number) =>
    webpChunk("VP8X", new Uint8Array([flags, 0, 0, 0, 0, 0, 0, 0, 0, 0]));
  const image = webpChunk("VP8 ", new Uint8Array(20));
  const exifChunk = webpChunk("EXIF", "MM\0*SECRET-GPS");
  const xmpChunk = webpChunk("XMP ", "<x>KEEP-XMP</x>");

  const riffSize = (b: Uint8Array) =>
    new DataView(b.buffer, b.byteOffset).getUint32(4, true);
  const vp8xFlags = (b: Uint8Array) => b[12 + 8]!; // first data byte of the first chunk

  test("removes the EXIF chunk and keeps XMP", async () => {
    const out = await strip(
      makeWebp(vp8x(EXIF_FLAG | XMP_FLAG), image, exifChunk, xmpChunk),
    );

    expect(contains(out, "SECRET-GPS")).toBe(false);
    expect(contains(out, "KEEP-XMP")).toBe(true);
  });

  test("updates the RIFF size to match the new file", async () => {
    const out = await strip(makeWebp(vp8x(EXIF_FLAG), image, exifChunk));

    // RIFF size must always be (file size − 8)
    expect(riffSize(out)).toBe(out.length - 8);
  });

  test("clears the EXIF flag in VP8X, keeps the other flags", async () => {
    const out = await strip(
      makeWebp(
        vp8x(EXIF_FLAG | XMP_FLAG | ICC_FLAG),
        image,
        exifChunk,
        xmpChunk,
      ),
    );

    expect(vp8xFlags(out) & EXIF_FLAG).toBe(0);
    expect(vp8xFlags(out) & XMP_FLAG).toBe(XMP_FLAG);
    expect(vp8xFlags(out) & ICC_FLAG).toBe(ICC_FLAG);
  });

  test("result is exactly the file you'd get if it never had EXIF", async () => {
    const out = await strip(makeWebp(vp8x(EXIF_FLAG), image, exifChunk));
    expect(out).toEqual(makeWebp(vp8x(0), image));
  });

  test("a WebP without EXIF comes back byte-for-byte the same", async () => {
    const input = makeWebp(vp8x(XMP_FLAG), image, xmpChunk);
    expect(await strip(input)).toEqual(input);
  });

  test("removeMetadata removes EXIF, XMP and unknown chunks but keeps the image", async () => {
    const input = makeWebp(
      vp8x(EXIF_FLAG | XMP_FLAG),
      image,
      exifChunk,
      xmpChunk,
      webpChunk("ABCD", "SECRET"),
    );
    const out = await bytesOf(await removeMetadata(blob(input, "image/webp")));
    expect(out).toEqual(makeWebp(vp8x(0), image));
  });

  // Bytes after the RIFF block are not counted in its size
  const extra = new TextEncoder().encode("SECRET");

  test("removeMetadata removes data after the end of the image", async () => {
    const input = concat(makeWebp(vp8x(0), image), extra);
    const out = await bytesOf(await removeMetadata(blob(input, "image/webp")));
    expect(out).toEqual(makeWebp(vp8x(0), image));
  });

  test("the RIFF size is right when EXIF and data after the image are removed", async () => {
    const input = concat(makeWebp(vp8x(EXIF_FLAG), image, exifChunk), extra);
    const out = await bytesOf(await removeMetadata(blob(input, "image/webp")));
    expect(out).toEqual(makeWebp(vp8x(0), image));
  });

  test("removeExif keeps data after the end of the image", async () => {
    const input = concat(makeWebp(vp8x(EXIF_FLAG), image, exifChunk), extra);
    expect(await strip(input)).toEqual(concat(makeWebp(vp8x(0), image), extra));
  });

  // 0: never filled in, 22: covers only the VP8X chunk
  test.each([0, 22])(
    "throws instead of cutting the image when the RIFF size is %i",
    async (size) => {
      const input = makeWebp(vp8x(0), image);
      new DataView(input.buffer).setUint32(4, size, true);
      await expect(removeMetadata(blob(input, "image/webp"))).rejects.toThrow(
        CorruptFileError,
      );
    },
  );
});
