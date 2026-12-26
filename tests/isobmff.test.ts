/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */

import { describe, expect, test } from "vitest";
import { CorruptFileError, UnsupportedFormatError } from "../src/errors.ts";
import { isobmff } from "../src/formats/isobmff.ts";
import { inspect, removeMetadata, removeMetadataStream } from "../src/index.ts";
import { createReader } from "../src/reader.ts";
import { bytesOf, concat, contains, readAll, streamOf } from "./helpers.ts";

const enc = new TextEncoder();

// Small MP4 builders

// One box: 4-byte big-endian size (incl. header) + type + content.
function box(type: string, ...content: (Uint8Array | string)[]): Uint8Array {
  const body = concat(
    ...content.map((c) => (typeof c === "string" ? enc.encode(c) : c)),
  );
  const head = new Uint8Array(8);
  new DataView(head.buffer).setUint32(0, 8 + body.length);
  head.set(enc.encode(type), 4);
  return concat(head, body);
}

// A box with a 64-bit size (size field = 1, real size in bytes 8–15).
function bigBox(type: string, content: Uint8Array): Uint8Array {
  const head = new Uint8Array(16);
  const view = new DataView(head.buffer);
  view.setUint32(0, 1);
  head.set(enc.encode(type), 4);
  view.setUint32(12, 16 + content.length); // high 4 bytes stay 0
  return concat(head, content);
}

// ftyp with the given major brand.
const ftyp = (brand = "isom") =>
  box("ftyp", brand, new Uint8Array(4), "isomiso2");

const XMP_UUID = new Uint8Array([
  0xbe, 0x7a, 0xcf, 0xcb, 0x97, 0xa9, 0x42, 0xe8, 0x9c, 0x71, 0x99, 0x94, 0x91,
  0xe3, 0xaf, 0xac,
]);

const mp4Blob = (bytes: Uint8Array) =>
  new Blob([bytes as Uint8Array<ArrayBuffer>], { type: "video/mp4" });
const find = (bytes: Uint8Array) => isobmff.findSegments(createReader(bytes));
const typeAt = (bytes: Uint8Array, offset: number) =>
  String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));

// A typical phone video: moov at the end, metadata in moov, a track and at the top level.
function sampleMp4(): Uint8Array {
  return concat(
    ftyp("isom"),
    box("free"),
    box("mdat", new Uint8Array(200).fill(0xab)), // fake frames
    box(
      "moov",
      box("mvhd", new Uint8Array(100)),
      box("meta", "com.apple.quicktime.location.ISO6709 SECRET-APPLE-GPS"),
      box(
        "trak",
        box("tkhd", new Uint8Array(80)),
        box("mdia", box("hdlr", new Uint8Array(52))),
        box("udta", "SECRET-TRACK"),
      ),
      box("udta", "©xyz SECRET-GPS +52.3676+004.9041/"),
    ),
    box("uuid", XMP_UUID, "<x>SECRET-XMP</x>"),
  );
}

function walkAll(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seen: string[] = [];

  function walk(start: number, end: number) {
    let pos = start;
    while (pos < end) {
      const size = view.getUint32(pos);
      const type = typeAt(bytes, pos);
      if (size < 8 || pos + size > end) {
        throw new Error(`box ${type} at ${pos} has a bad size`);
      }

      seen.push(type);
      if (type === "moov" || type === "trak") {
        walk(pos + 8, pos + size);
      }

      pos += size;
    }
    if (pos !== end) {
      throw new Error(`boxes don't end exactly at ${end}`);
    }
  }

  walk(0, bytes.length);
  return seen;
}

// detect

describe("ISOBMFF: detect", () => {
  test("accepts MP4, MOV and 3GP", () => {
    for (const brand of ["isom", "mp42", "qt  ", "3gp4"]) {
      expect(isobmff.detect(ftyp(brand))).toBe(true);
    }
  });

  // iPhone Live Photos start with "wide", old QuickTime files with "moov" or "mdat"
  test.each(["wide", "moov", "mdat"])(
    "cleans a MOV that starts with %s instead of ftyp",
    async (type) => {
      const movie = box("moov", box("udta", "SECRET"));
      const input = concat(box(type, new Uint8Array(0)), movie);
      const out = await bytesOf(await removeMetadata(mp4Blob(input)));
      expect(out.length).toBe(input.length);
      expect(contains(out, "SECRET")).toBe(false);
    },
  );

  test("rejects HEIC / AVIF / CR3 (their meta box is the image itself)", () => {
    for (const brand of [
      "heic",
      "heix",
      "heim",
      "heis",
      "hevc",
      "hevx",
      "mif2",
      "avci",
      "mif1",
      "msf1",
      "avif",
      "avis",
      "crx ",
    ]) {
      expect(isobmff.detect(ftyp(brand))).toBe(false);
    }
  });

  test("rejects files that start with something else", () => {
    expect(isobmff.detect(new Uint8Array(16))).toBe(false);
  });
});

// findSegments

describe("ISOBMFF: findSegments", () => {
  test("finds meta/udta in moov and trak, and the XMP uuid", async () => {
    const file = sampleMp4();
    const found = await find(file);

    expect(found.map((s) => typeAt(file, s.offset))).toEqual([
      "meta",
      "udta",
      "udta",
      "uuid",
    ]);
    expect(found.map((s) => s.kind)).toEqual([
      "comment",
      "comment",
      "comment",
      "xmp",
    ]);
  });

  test("a segment covers the whole box", async () => {
    const file = concat(ftyp(), box("moov", box("udta", "abc")));
    const [seg] = await find(file);

    // ftyp + moov header (8) → udta starts there and runs to the end of the file
    expect(seg!.offset).toBe(ftyp().length + 8);
    expect(seg!.offset + seg!.length).toBe(file.length);
  });

  test("works with moov before mdat (fast start)", async () => {
    const file = concat(
      ftyp(),
      box("moov", box("udta", "x")),
      box("mdat", new Uint8Array(50)),
    );
    expect((await find(file)).length).toBe(1);
  });

  test("handles a 64-bit box size (size = 1)", async () => {
    const file = concat(
      ftyp(),
      bigBox("mdat", new Uint8Array(50)),
      box("moov", box("udta", "x")),
    );
    expect((await find(file)).length).toBe(1);
  });

  test("handles size 0 (box runs to the end of the file)", async () => {
    const lastMdat = concat(
      new Uint8Array([0, 0, 0, 0]),
      enc.encode("mdat"),
      new Uint8Array(30),
    );
    const file = concat(ftyp(), box("moov", box("udta", "x")), lastMdat);
    expect((await find(file)).length).toBe(1);
  });

  test("overwrites Content Credentials", async () => {
    const uuid = new Uint8Array([
      0xd8, 0xfe, 0xc3, 0xd6, 0x1b, 0x0e, 0x48, 0x3c, 0x92, 0x97, 0x58, 0x28,
      0x87, 0x7e, 0xc4, 0x81,
    ]);
    const secret = box("uuid", uuid, "SECRET-AUTHOR");
    const mdat = box("mdat", "frames");
    const input = concat(ftyp(), secret, mdat);
    const out = await bytesOf(await removeMetadata(mp4Blob(input)));

    const free = box("free", new Uint8Array(secret.length - 8));
    expect(out).toEqual(concat(ftyp(), free, mdat));
  });

  test("keeps other uuid boxes", async () => {
    const otherUuid = new Uint8Array(16).fill(0x11);
    const file = concat(ftyp(), box("uuid", otherUuid, "vendor stuff"));
    expect(await find(file)).toEqual([]);
  });

  test("doesn't look inside mdat", async () => {
    const file = concat(ftyp(), box("mdat", box("udta", "inside frames")));
    expect(await find(file)).toEqual([]);
  });

  test("throws for a truncated file", async () => {
    const file = sampleMp4().subarray(0, 100);
    await expect(find(file)).rejects.toThrow();
  });

  test("throws for a box smaller than its own header", async () => {
    const file = concat(
      ftyp(),
      new Uint8Array([0, 0, 0, 4]),
      enc.encode("moov"),
    );
    await expect(find(file)).rejects.toThrow();
  });
});

// removeMetadata

describe("ISOBMFF: removeMetadata", () => {
  test("removes GPS, Apple metadata, track metadata and XMP", async () => {
    const out = await bytesOf(await removeMetadata(mp4Blob(sampleMp4())));

    for (const secret of [
      "SECRET-GPS",
      "SECRET-APPLE-GPS",
      "SECRET-TRACK",
      "SECRET-XMP",
    ]) {
      expect(contains(out, secret)).toBe(false);
    }
  });

  test("keeps the file exactly the same size", async () => {
    const input = sampleMp4();
    const out = await bytesOf(await removeMetadata(mp4Blob(input)));

    expect(out.length).toBe(input.length);
  });

  test("replaces each removed box with free, everything else stays in place", async () => {
    const out = await bytesOf(await removeMetadata(mp4Blob(sampleMp4())));

    expect(walkAll(out)).toEqual([
      "ftyp",
      "free",
      "mdat",
      "moov",
      "mvhd",
      "free", // was meta
      "trak",
      "tkhd",
      "mdia",
      "free", // was trak/udta
      "free", // was moov/udta
      "free", // was the XMP uuid
    ]);
  });

  test("leaves the video frames byte-for-byte untouched", async () => {
    const input = sampleMp4();
    const out = await bytesOf(await removeMetadata(mp4Blob(input)));

    const mdatStart = ftyp().length + 8; // after ftyp and the empty free box
    const mdatEnd = mdatStart + 8 + 200;
    expect(out.subarray(mdatStart, mdatEnd)).toEqual(
      input.subarray(mdatStart, mdatEnd),
    );
  });

  test("a file with nothing to remove comes back unchanged", async () => {
    const input = concat(
      ftyp(),
      box("mdat", new Uint8Array(40)),
      box("moov", box("mvhd", new Uint8Array(100))),
    );
    const out = await bytesOf(await removeMetadata(mp4Blob(input)));

    expect(out).toEqual(input);
  });

  test("running it twice gives the same result", async () => {
    const once = await removeMetadata(mp4Blob(sampleMp4()));
    const twice = await bytesOf(await removeMetadata(once));

    expect(twice).toEqual(await bytesOf(once));
  });
});

describe("ISOBMFF: dates", () => {
  // Content of mvhd/tkhd/mdhd: version, flags, creation + modification time, rest.
  // Version 0 stores each time in 4 bytes, version 1 in 8.
  const header = (version: 0 | 1, dateByte: number) =>
    concat(
      new Uint8Array([version, 0, 0, 7]),
      new Uint8Array(version === 1 ? 16 : 8).fill(dateByte),
      new Uint8Array(80).fill(0xee), // duration, size, … must stay
    );

  const movie = (version: 0 | 1, dateByte: number) =>
    concat(
      ftyp(),
      box(
        "moov",
        box("mvhd", header(version, dateByte)),
        box(
          "trak",
          box("tkhd", header(version, dateByte)),
          box(
            "mdia",
            box("mdhd", header(version, dateByte)),
            box("hdlr", new Uint8Array(25)),
            box("minf", new Uint8Array(40).fill(0xcc)),
          ),
        ),
      ),
      box("mdat", new Uint8Array(50).fill(0xab)),
    );

  test.each([0, 1] as const)(
    "zeroes the dates and nothing else (version %i)",
    async (version) => {
      const input = movie(version, 0xd5);
      const out = await bytesOf(await removeMetadata(mp4Blob(input)));
      expect(out).toEqual(movie(version, 0));
    },
  );

  test("lists one segment for each of mvhd, tkhd and mdhd", async () => {
    const { segments } = await inspect(mp4Blob(movie(0, 0xd5)));
    expect(segments.map((s) => [s.kind, s.length])).toEqual([
      ["other", 8],
      ["other", 8],
      ["other", 8],
    ]);
  });

  test("dates that are already zero are not listed", async () => {
    const { segments } = await inspect(mp4Blob(movie(1, 0)));
    expect(segments).toEqual([]);
  });

  test("works together with boxes that are removed whole", async () => {
    const file = (dateByte: number, last: Uint8Array) =>
      concat(ftyp(), box("moov", box("mvhd", header(0, dateByte)), last));

    const input = file(0xd5, box("udta", "SECRET"));
    const out = await bytesOf(await removeMetadata(mp4Blob(input)));
    expect(out).toEqual(file(0, box("free", new Uint8Array(6))));
  });

  test("throws CorruptFileError when the box is too small for its dates", async () => {
    const file = concat(ftyp(), box("moov", box("mvhd", new Uint8Array(6))));
    await expect(find(file)).rejects.toThrow(CorruptFileError);
  });
});

describe("ISOBMFF: HEIF images with an unlisted brand", () => {
  // A meta box starts with its version, then a hdlr box that names what it describes
  const meta = (handler: string) =>
    box(
      "meta",
      new Uint8Array(4),
      box("hdlr", new Uint8Array(8), handler, new Uint8Array(13)),
      "content",
    );

  test("rejects them, because their meta box is the image itself", async () => {
    const file = concat(
      ftyp("miaf"),
      meta("pict"),
      box("mdat", new Uint8Array(20)),
    );
    await expect(removeMetadata(mp4Blob(file))).rejects.toThrow(
      UnsupportedFormatError,
    );
  });

  test("still removes the meta box of a video", async () => {
    const file = concat(ftyp(), box("moov", meta("mdir")));
    const out = await bytesOf(await removeMetadata(mp4Blob(file)));
    expect(walkAll(out)).toEqual(["ftyp", "moov", "free"]);
  });
});

// removeMetadataStream

describe("ISOBMFF: removeMetadataStream", () => {
  test.each([1, 3, 17, 4096])(
    "gives the same bytes as removeMetadata in chunks of %i",
    async (chunkSize) => {
      const input = concat(
        sampleMp4(),
        bigBox("udta", enc.encode("SECRET-BIG".repeat(50))),
        box("moov", box("mvhd", new Uint8Array(100).fill(1, 4))), // dates
      );
      const before = input.slice();
      const expected = await bytesOf(await removeMetadata(mp4Blob(input)));

      const out = await readAll(
        removeMetadataStream(streamOf(input, chunkSize), input.length),
      );

      expect(out).toEqual(expected);
      expect(contains(out, "SECRET")).toBe(false);
      expect(input).toEqual(before);
    },
  );
});
