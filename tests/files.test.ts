/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */

// @ts-expect-error: the project has no Node types
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  ExifExtractorError,
  inspect,
  removeMetadata,
  removeMetadataStream,
} from "../src/index.ts";
import { blob, bytesOf, contains, readAll, streamOf } from "./helpers.ts";

const path = (name: string) => new URL(`./files/${name}`, import.meta.url);
const read = (name: string) => new Uint8Array(readFileSync(path(name)));

// toEqual is slow on files of several MB
const same = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((byte, i) => byte === b[i]);

// Real files and text from their metadata that must be gone.
// tests/files/local is not in git, because those files are not CC0.
const files: [name: string, secrets: string[]][] = [
  ["gps.jpg", ["Nexus", "picnik", "adobe:ns:meta"]],
  ["rotated.jpg", ["Canon", "IJ Scan"]],
  ["samsung.jpg", ["SM-A310F"]],
  ["sony-gps.jpg", ["NEX-7", "Len Saltiel", "Badlands", "adobe:ns:meta"]],
  ["local/rotated-6.jpg", []],
  ["local/rotated-8.jpg", []],
  ["local/gps-xmp.jpg", ["COOLPIX", "WGS-84", "adobe:ns:meta"]],
  ["local/iphone-hdr.jpg", ["iPhone 6"]],
  ["local/extended-xmp.jpg", ["Pixel 8 Pro", "HdrPlusMakernote"]],
  ["local/iptc.jpg", ["Phil Harvey", "Kingston"]],
  ["local/exif.png", ["Acme-software", "2020-05-20"]],
  ["local/xmp.png", ["ImageReady", "adobe:ns:meta"]],
  ["local/exif.webp", ["HTC Desire", "WGS-84"]],
  ["local/camera.avi", ["2020-08-28"]],
  ["local/gps.mp4", ["+51.4169-000.0806"]],
  ["local/android.mp4", ["+53.4050-002.9915", "com.android.version"]],
  ["local/xmp.mp4", ["My Movie", "adobe:ns:meta"]],
  ["local/phone.3gp", []],
  ["local/gps.mov", ["+32.0929+034.8620", "iPhone 6"]],
  ["local/live-photo.mov", ["+32.4720-084.9952", "iPhone 14 Pro"]],
  ["local/tags.mkv", ["Big Buck Bunny", "Matroska Validation"]],
];

describe("real files", () => {
  for (const [name, secrets] of files) {
    test.skipIf(!existsSync(path(name)))(name, async () => {
      const input = read(name);
      for (const secret of secrets) {
        expect(contains(input, secret)).toBe(true);
      }

      const { segments } = await inspect(blob(input, ""));
      expect(segments).not.toEqual([]);
      const out = await bytesOf(await removeMetadata(blob(input, "")));
      for (const secret of secrets) {
        expect(contains(out, secret)).toBe(false);
      }

      // Everything outside the metadata is untouched
      const expected = input.slice();
      for (const { offset, length } of segments) {
        expected.set(out.subarray(offset, offset + length), offset);
      }
      if (name.endsWith(".webp")) {
        expected[20]! &= ~0x0c; // the EXIF and XMP flags are cleared too
      }

      expect(same(out, expected)).toBe(true);

      const streamed = await readAll(
        removeMetadataStream(streamOf(input, 65536), input.length),
      );
      expect(same(streamed, out)).toBe(true);
    });
  }

  for (const [name, orientation] of [
    ["rotated.jpg", 3],
    ["local/rotated-6.jpg", 6],
    ["local/rotated-8.jpg", 8],
  ] as const) {
    test.skipIf(!existsSync(path(name)))(
      `${name} keeps its rotation`,
      async () => {
        const cleaned = await removeMetadata(blob(read(name), ""));
        const { segments } = await inspect(cleaned);
        expect(segments).toMatchObject([{ kind: "exif", orientation }]);
      },
    );
  }

  for (const name of ["photo.webp", "local/animated.webp"]) {
    test.skipIf(!existsSync(path(name)))(
      `${name} has no metadata, so it comes back unchanged`,
      async () => {
        const input = blob(read(name), "image/webp");
        expect(await removeMetadata(input)).toBe(input);
      },
    );
  }

  // live.mkv has garbage before its metadata, so it must not count as clean
  for (const name of ["local/iphone.heic", "local/live.mkv"]) {
    test.skipIf(!existsSync(path(name)))(`${name} is rejected`, async () => {
      await expect(removeMetadata(blob(read(name), ""))).rejects.toThrow(
        ExifExtractorError,
      );
    });
  }
});
