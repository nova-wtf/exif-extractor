/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { describe, expect, test } from "vitest";
import { CorruptFileError, removeMetadata } from "../src/index.ts";
import {
  blob,
  bytesOf,
  comment,
  concat,
  contains,
  dqt,
  exif,
  icc,
  iptc,
  jfif,
  jpegSegment,
  makeJpeg,
  strip,
  xmp,
} from "./helpers.ts";

describe("removeExif: JPEG", () => {
  test("result is exactly the file without the EXIF segment", async () => {
    const out = await strip(makeJpeg(jfif(), exif(), icc(), dqt()));
    expect(out).toEqual(makeJpeg(jfif(), icc(), dqt()));
  });

  test("leaves XMP, comments and ICC alone", async () => {
    const out = await strip(
      makeJpeg(exif(), xmp("KEEP-XMP"), comment("KEEP-COMMENT"), icc()),
    );

    expect(contains(out, "SECRET-GPS")).toBe(false);
    expect(contains(out, "KEEP-XMP")).toBe(true);
    expect(contains(out, "KEEP-COMMENT")).toBe(true);
    expect(contains(out, "ICC_PROFILE")).toBe(true);
  });

  test("removes several EXIF segments", async () => {
    const out = await strip(makeJpeg(exif("ONE"), dqt(), exif("TWO")));

    expect(contains(out, "ONE")).toBe(false);
    expect(contains(out, "TWO")).toBe(false);
  });

  test("a JPEG without EXIF comes back byte-for-byte the same", async () => {
    const input = makeJpeg(jfif(), xmp(), dqt());
    expect(await strip(input)).toEqual(input);
  });
});

describe("removeMetadata: JPEG", () => {
  const clean = async (bytes: Uint8Array<ArrayBuffer>) =>
    bytesOf(await removeMetadata(blob(bytes, "image/jpeg")));

  const adobe = jpegSegment(0xee, "Adobe\0\0\0\0\0\0\0");
  const kept = [jfif(), icc(), adobe, dqt()];

  test("removes all metadata and keeps exactly the image segments", async () => {
    const out = await clean(
      makeJpeg(
        jfif(),
        exif(),
        xmp(),
        jpegSegment(0xe1, "http://ns.adobe.com/xmp/extension/\0SECRET"),
        jpegSegment(0xe1, "unknown APP1 SECRET"),
        icc(),
        jpegSegment(0xe2, "vendor APP2 SECRET"),
        jpegSegment(0xe4, "vendor APP4 SECRET"),
        iptc(),
        adobe,
        comment(),
        dqt(),
      ),
    );
    expect(out).toEqual(makeJpeg(...kept));
  });

  test("a JPEG without metadata comes back byte-for-byte the same", async () => {
    const input = makeJpeg(...kept);
    expect(await clean(input)).toEqual(input);
  });

  test("a photo with damaged image data is still cleaned", async () => {
    const damage = new Uint8Array([0xff, 0x05, 0xff, 0xf0, 1, 2]);
    const damaged = (jpeg: Uint8Array) =>
      concat(jpeg.subarray(0, -2), damage, jpeg.subarray(-2)); // before EOI

    const out = await clean(damaged(makeJpeg(exif(), dqt())));
    expect(out).toEqual(damaged(makeJpeg(dqt())));
  });

  test("throws CorruptFileError for a truncated file", async () => {
    const input = makeJpeg(exif()).slice(0, 12); // ends inside the EXIF segment
    await expect(clean(input)).rejects.toThrow(CorruptFileError);
  });
});
