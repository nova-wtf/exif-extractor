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

describe("JPEG orientation", () => {
  // EXIF with a Make tag, an Orientation tag and a GPS-like secret, in either byte order
  const photoExif = (orientation: number, littleEndian = false) => {
    const tiff = new Uint8Array(38);
    const view = new DataView(tiff.buffer);
    const u16 = (at: number, n: number) => view.setUint16(at, n, littleEndian);
    const u32 = (at: number, n: number) => view.setUint32(at, n, littleEndian);

    tiff.fill(littleEndian ? 0x49 : 0x4d, 0, 2); // "II" or "MM"
    u16(2, 42);
    u32(4, 8); // the directory starts at byte 8
    u16(8, 2); // two entries
    u16(10, 0x010f); // Make: 12 characters, stored at byte 38
    u16(12, 2);
    u32(14, 12);
    u32(18, 38);
    u16(22, 0x0112); // Orientation
    u16(24, 3);
    u32(26, 1);
    u16(30, orientation);

    return jpegSegment(
      0xe1,
      concat(
        new TextEncoder().encode("Exif\0\0"),
        tiff,
        new TextEncoder().encode("SECRET-MAKE\0"),
      ),
    );
  };

  // What must be left: big-endian EXIF with one Orientation entry
  const onlyOrientation = (orientation: number) =>
    jpegSegment(
      0xe1,
      new Uint8Array([
        ...[0x45, 0x78, 0x69, 0x66, 0, 0], // "Exif"
        ...[0x4d, 0x4d, 0, 42, 0, 0, 0, 8], // "MM", 42, directory at byte 8
        ...[0, 1], // one entry
        ...[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0],
        ...[0, 0, 0, 0], // no next directory
      ]),
    );

  const clean = async (bytes: Uint8Array<ArrayBuffer>) =>
    bytesOf(await removeMetadata(blob(bytes, "image/jpeg")));

  test.each([
    [6, false],
    [8, true],
  ])("keeps orientation %i and nothing else", async (value, littleEndian) => {
    const input = makeJpeg(jfif(), photoExif(value, littleEndian), xmp(), dqt());
    expect(await clean(input)).toEqual(
      makeJpeg(jfif(), onlyOrientation(value), dqt()),
    );
  });

  test("removeExif keeps it too", async () => {
    const out = await strip(makeJpeg(photoExif(6), xmp(), dqt()));
    expect(out).toEqual(makeJpeg(onlyOrientation(6), xmp(), dqt()));
  });

  test.each([0, 1, 9])("upright or invalid (%i) leaves no EXIF", async (value) => {
    expect(await clean(makeJpeg(photoExif(value), dqt()))).toEqual(
      makeJpeg(dqt()),
    );
  });

  test("cleaning twice gives the same result", async () => {
    const once = await clean(makeJpeg(photoExif(6), dqt()));
    expect(await clean(new Uint8Array(once))).toEqual(once);
  });

  test("broken EXIF is removed without an error", async () => {
    const whole = photoExif(6).subarray(4); // without marker and length
    for (let length = 6; length < 36; length++) {
      const input = makeJpeg(jpegSegment(0xe1, whole.slice(0, length)), dqt());
      expect(await clean(input)).toEqual(makeJpeg(dqt()));
    }
  });
});
