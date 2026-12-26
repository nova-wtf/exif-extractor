/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */

import { describe, expect, test } from "vitest";
import { CorruptFileError, UnsupportedFormatError } from "../src/errors.ts";
import { removeMetadata, removeMetadataStream } from "../src/index.ts";
import {
  blob,
  bytesOf,
  comment,
  concat,
  contains,
  dqt,
  exif,
  icc,
  jfif,
  jpegSegment,
  makeJpeg,
  makePng,
  makeWebp,
  pngChunk,
  readAll,
  streamOf,
  webpChunk,
  xmp,
} from "./helpers.ts";

function box(type: string, length: number): Uint8Array {
  const out = new Uint8Array(length).fill(1);
  new DataView(out.buffer).setUint32(0, length);
  out.set(new TextEncoder().encode(type), 4);
  return out;
}

const ftyp = box("ftyp", 24);
ftyp.set(new TextEncoder().encode("isom"), 8);
const mp4 = concat(ftyp, box("udta", 500), box("mdat", 5000));

describe("removeMetadataStream", () => {
  test("rejects a stream shorter than size", async () => {
    const out = removeMetadataStream(
      streamOf(mp4.subarray(0, 3000), 100),
      mp4.length,
    );
    await expect(readAll(out)).rejects.toThrow("shorter than size");
  });

  test("rejects a stream longer than size", async () => {
    const input = concat(mp4, new Uint8Array(5));
    const out = removeMetadataStream(streamOf(input, 100), mp4.length);
    await expect(readAll(out)).rejects.toThrow("longer than size");
  });

  test("rejects a broken box", async () => {
    const input = concat(ftyp, box("mdat", 100).subarray(0, 50));
    const out = removeMetadataStream(streamOf(input, 10), input.length);
    await expect(readAll(out)).rejects.toThrow(CorruptFileError);
  });

  test("rejects unknown formats before sending anything", async () => {
    const out = removeMetadataStream(streamOf(new Uint8Array(500), 10), 500);
    await expect(out.getReader().read()).rejects.toThrow(
      UnsupportedFormatError,
    );
  });

  test("allowUnsupported sends unknown formats unchanged", async () => {
    const input = new Uint8Array(500).map((_, i) => i);
    const out = removeMetadataStream(streamOf(input, 10), 500, {
      allowUnsupported: true,
    });
    expect(await readAll(out)).toEqual(input);
  });

  test("allowUnsupported still rejects a broken file", async () => {
    const input = concat(ftyp, box("mdat", 100).subarray(0, 50));
    const out = removeMetadataStream(streamOf(input, 10), input.length, {
      allowUnsupported: true,
    });
    await expect(readAll(out)).rejects.toThrow(CorruptFileError);
  });

  const rotated = jpegSegment(
    0xe1,
    concat(
      new TextEncoder().encode("Exif\0\0MM\0*"),
      new Uint8Array([0, 0, 0, 8, 0, 1, 1, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]),
      new TextEncoder().encode("SECRET"),
    ),
  );
  const images = {
    jpeg: makeJpeg(jfif(), rotated, exif(), xmp(), icc(), comment(), dqt()),
    png: concat(
      makePng(
        pngChunk("iTXt", "XML:com.adobe.xmp\0SECRET"),
        pngChunk("IDAT", new Uint8Array(30)),
        pngChunk("tEXt", "SECRET"),
        pngChunk("tEXt", "abc"),
      ),
      new TextEncoder().encode("SECRET"),
    ),
    webp: concat(
      makeWebp(
        webpChunk("VP8X", new Uint8Array([0x2c, 0, 0, 0, 0, 0, 0, 0, 0, 0])),
        webpChunk("VP8 ", new Uint8Array(20)),
        webpChunk("EXIF", "Exif\0\0SECRET"),
        webpChunk("XMP ", "SECRET"),
        webpChunk("ABCD", "SECRET"),
      ),
      new TextEncoder().encode("SECRET-TRAILER"),
    ),
  };

  for (const [format, input] of Object.entries(images)) {
    test.each([1, 3, 17, 4096])(
      `${format}: same bytes as removeMetadata in chunks of %i`,
      async (chunkSize) => {
        const expected = await bytesOf(await removeMetadata(blob(input, "")));
        const out = await readAll(
          removeMetadataStream(streamOf(input, chunkSize), input.length),
        );

        expect(out).toEqual(expected);
        expect(out.length).toBe(input.length);
        expect(contains(out, "SECRET")).toBe(false);
      },
    );
  }

  test("passes cancel on to the input", async () => {
    let reason: unknown;
    const input = new ReadableStream<Uint8Array>({
      pull: (c) => c.enqueue(mp4),
      cancel: (r) => void (reason = r),
    });

    const reader = removeMetadataStream(input, 1e9).getReader();
    await reader.read();
    await reader.cancel("stop");
    expect(reason).toBe("stop");
  });

  test("stops reading the input when the output isn't read", async () => {
    let reads = 0;
    const input = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(
          reads++ === 0 ? concat(ftyp, box("mdat", 8)) : box("free", 1000),
        );
      },
    });

    const out = removeMetadataStream(input, 1e9);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(reads).toBeLessThan(10);
    await out.cancel();
  });
});
