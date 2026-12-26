/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { describe, expect, test } from "vitest";
import {
  CorruptFileError,
  removeMetadata,
  removeMetadataStream,
} from "../src/index.ts";
import { bytesOf, concat, contains, readAll, streamOf } from "./helpers.ts";

const enc = new TextEncoder();

// Small AVI builders

// One RIFF chunk: fourcc + 4-byte little-endian size + data (+ padding byte if size is odd).
function chunk(
  fourcc: string,
  data: Uint8Array | string = new Uint8Array(0),
): Uint8Array {
  const body = typeof data === "string" ? enc.encode(data) : data;
  const out = new Uint8Array(8 + body.length + (body.length % 2));
  out.set(enc.encode(fourcc), 0);
  new DataView(out.buffer).setUint32(4, body.length, true);
  out.set(body, 8);
  return out;
}

// LIST chunk: "LIST" + size + list type + children.
const list = (type: string, ...children: Uint8Array[]) =>
  chunk("LIST", concat(enc.encode(type), ...children));

// RIFF block: "RIFF" + size + form type ("AVI " or "AVIX") + chunks.
function riff(form: string, ...chunks: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const body = concat(enc.encode(form), ...chunks);
  const head = new Uint8Array(8);
  head.set(enc.encode("RIFF"), 0);
  new DataView(head.buffer).setUint32(4, body.length, true);
  return concat(head, body);
}

const aviBlob = (bytes: Uint8Array<ArrayBuffer>) =>
  new Blob([bytes], { type: "video/x-msvideo" });

// A typical small AVI with metadata in every place the handler looks.
function sampleAvi() {
  return riff(
    "AVI ",
    list(
      "hdrl",
      chunk("avih", new Uint8Array(56)),
      list(
        "strl",
        chunk("strh", new Uint8Array(56)),
        chunk("strf", new Uint8Array(40)),
        chunk("strd", "SECRET-SERIAL"),
        chunk("strn", "SECRET-NAME"), // odd size → has a padding byte
      ),
      chunk("IDIT", "SECRET-DATE"),
    ),
    list(
      "INFO",
      chunk("IART", "SECRET-AUTHOR"),
      chunk("ISFT", "SECRET-SOFTWARE"),
    ),
    chunk("_PMX", "<x>SECRET-XMP</x>"),
    list("movi", chunk("00dc", new Uint8Array(100))),
    chunk("idx1", new Uint8Array(16)),
  );
}

/**
 * Walks every chunk in the file (into every LIST) and checks the structure is valid:
 * chunks tile each LIST exactly, and the RIFF size matches the file.
 * Returns the fourccs it saw, in order.
 */
function walkAll(bytes: Uint8Array): string[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const seen: string[] = [];
  const fourcc = (o: number) =>
    String.fromCharCode(...bytes.subarray(o, o + 4));

  function walk(start: number, end: number) {
    let pos = start;
    while (pos < end) {
      const type = fourcc(pos);
      const size = view.getUint32(pos + 4, true);
      const next = pos + 8 + size + (size % 2);
      if (next > end) {
        throw new Error(`chunk ${type} at ${pos} runs past its parent`);
      }

      seen.push(type === "LIST" ? `LIST ${fourcc(pos + 8)}` : type);
      if (type === "LIST") {
        walk(pos + 12, pos + 8 + size);
      }

      pos = next;
    }
    if (pos !== end) {
      throw new Error(`chunks don't end exactly at ${end}`);
    }
  }

  if (view.getUint32(4, true) !== bytes.length - 8) {
    throw new Error("RIFF size doesn't match the file");
  }

  walk(12, bytes.length);
  return seen;
}

// Tests

describe("AVI: removeMetadata", () => {
  test("removes INFO, XMP, stream data and stream names", async () => {
    const out = await bytesOf(await removeMetadata(aviBlob(sampleAvi())));

    for (const secret of [
      "SECRET-DATE",
      "SECRET-SERIAL",
      "SECRET-NAME",
      "SECRET-AUTHOR",
      "SECRET-SOFTWARE",
      "SECRET-XMP",
    ]) {
      expect(contains(out, secret)).toBe(false);
    }
  });

  test("keeps the file exactly the same size", async () => {
    const input = sampleAvi();
    const out = await bytesOf(await removeMetadata(aviBlob(input)));

    expect(out.length).toBe(input.length);
  });

  test("replaces each removed chunk with JUNK, everything else stays in place", async () => {
    const out = await bytesOf(await removeMetadata(aviBlob(sampleAvi())));

    expect(walkAll(out)).toEqual([
      "LIST hdrl",
      "avih",
      "LIST strl",
      "strh",
      "strf",
      "JUNK", // was strd
      "JUNK", // was strn
      "JUNK", // was IDIT
      "JUNK", // was LIST INFO (its children are gone too)
      "JUNK", // was _PMX
      "LIST movi",
      "00dc",
      "idx1",
    ]);
  });

  test("leaves the video headers and frames byte-for-byte untouched", async () => {
    const input = sampleAvi();
    const out = await bytesOf(await removeMetadata(aviBlob(input)));

    // Everything before the first removed chunk (strd) is identical…
    const strdAt = findBytes(input, enc.encode("strd"));
    expect(out.subarray(0, strdAt)).toEqual(input.subarray(0, strdAt));

    // …and so is everything from the frames (LIST movi) to the end.
    const moviAt = findBytes(input, enc.encode("movi")) - 8; // the LIST header starts 8 bytes earlier
    expect(out.subarray(moviAt)).toEqual(input.subarray(moviAt));
  });

  test("a file with nothing to remove comes back unchanged", async () => {
    const input = riff(
      "AVI ",
      list("hdrl", chunk("avih", new Uint8Array(56))),
      list("movi", chunk("00dc", new Uint8Array(20))),
    );
    const out = await bytesOf(await removeMetadata(aviBlob(input)));

    expect(out).toEqual(input);
  });

  // Where cameras such as Nikon and Pentax put their details
  test.each([
    ["LIST ncdt", list("ncdt", chunk("nctg", "SECRET"))],
    ["LIST exif", list("exif", chunk("emdl", "SECRET"))],
    ["JUNK", chunk("JUNK", "SECRET")],
  ])("overwrites unknown chunks (%s)", async (_, extra) => {
    const headers = list("hdrl", chunk("avih", new Uint8Array(56)), extra);
    const movie = list("movi", chunk("00dc", new Uint8Array(20)));
    const input = riff("AVI ", headers, extra, movie);
    const out = await bytesOf(await removeMetadata(aviBlob(input)));

    expect(contains(out, "SECRET")).toBe(false);
    expect(walkAll(out)).toEqual([
      ...["LIST hdrl", "avih", "JUNK", "JUNK"],
      ...["LIST movi", "00dc"],
    ]);
  });

  test("keeps every chunk the video needs", async () => {
    const data = new Uint8Array(16).fill(1);
    const input = riff(
      "AVI ",
      list(
        "hdrl",
        chunk("avih", data),
        list(
          "strl",
          ...["strh", "strf", "indx", "vprp"].map((type) => chunk(type, data)),
        ),
        list("odml", chunk("dmlh", data)),
      ),
      list("movi", chunk("00dc", data)),
      chunk("idx1", data),
    );
    expect(await bytesOf(await removeMetadata(aviBlob(input)))).toEqual(input);
  });

  test("also cleans RIFF AVIX blocks (files > 1 GB)", async () => {
    const input = concat(
      sampleAvi(),
      riff(
        "AVIX",
        chunk("_PMX", "<x>SECOND-XMP</x>"),
        list("movi", chunk("00dc", new Uint8Array(20))),
      ),
    );
    const out = await bytesOf(await removeMetadata(aviBlob(input)));

    expect(contains(out, "SECOND-XMP")).toBe(false);
    expect(out.length).toBe(input.length);
  });

  test("running it twice gives the same result", async () => {
    const once = await removeMetadata(aviBlob(sampleAvi()));
    const twice = await bytesOf(await removeMetadata(once));

    expect(twice).toEqual(await bytesOf(once));
  });
});

describe("AVI: data after the end", () => {
  const clean = async (bytes: Uint8Array<ArrayBuffer>) =>
    bytesOf(await removeMetadata(aviBlob(bytes)));
  const movie = () => list("movi", chunk("00dc", new Uint8Array(20)));

  // Shorter and longer than a chunk header
  test.each(["abc", "SECRET-TRAILER"])("overwrites it (%s)", async (text) => {
    for (const file of [
      riff("AVI ", movie()),
      concat(riff("AVI ", movie()), riff("AVIX", movie())),
    ]) {
      const out = await clean(concat(file, enc.encode(text)));

      expect(out.length).toBe(file.length + text.length);
      expect(out.subarray(0, file.length)).toEqual(file);
      expect(contains(out, text)).toBe(false);
    }
  });

  // The main RIFF size is too small, so the index would count as extra data
  test("throws when an index follows the end", async () => {
    const input = concat(riff("AVI ", movie()), chunk("idx1", "12345678"));
    await expect(clean(input)).rejects.toThrow(CorruptFileError);
  });

  test("metadata in the last chunk still becomes JUNK", async () => {
    const out = await clean(riff("AVI ", movie(), chunk("IDIT", "SECRET")));
    expect(walkAll(out)).toEqual(["LIST movi", "00dc", "JUNK"]);
  });

  // 0: the recording was never finished, so the size was not filled in
  test.each([0, 4])(
    "throws instead of overwriting the video when the RIFF size is %i",
    async (size) => {
      const input = riff("AVI ", movie());
      new DataView(input.buffer).setUint32(4, size, true);
      await expect(clean(input)).rejects.toThrow(CorruptFileError);
    },
  );
});

function findBytes(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i <= haystack.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) {
        continue outer;
      }
    }
    return i;
  }
  return -1;
}

describe("AVI: removeMetadataStream", () => {
  test.each([1, 3, 17, 4096])(
    "gives the same bytes as removeMetadata in chunks of %i",
    async (chunkSize) => {
      const input = concat(sampleAvi(), enc.encode("SECRET-TRAILER"));
      const expected = await bytesOf(await removeMetadata(aviBlob(input)));

      const out = await readAll(
        removeMetadataStream(streamOf(input, chunkSize), input.length),
      );
      expect(out).toEqual(expected);
      expect(contains(out, "SECRET")).toBe(false);
    },
  );
});
