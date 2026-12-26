/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import { describe, expect, test } from "vitest";
import { removeMetadata } from "../src/index.ts";
import { blob, exif, makeJpeg } from "./helpers.ts";

describe("removeMetadata: general", () => {
  test("keeps the MIME type", async () => {
    const out = await removeMetadata(blob(makeJpeg(exif()), "image/jpeg"));
    expect(out.type).toBe("image/jpeg");
  });

  test("does not change the input", async () => {
    const input = makeJpeg(exif());
    const before = input.slice();
    await removeMetadata(blob(input, "image/jpeg"));
    expect(input).toEqual(before);
  });

  test("throws when the runtime returns an empty Blob", async () => {
    const input = blob(makeJpeg(exif()), "image/jpeg");

    // Bun does this when slices of a Bun.file are joined
    class EmptyBlob extends Blob {
      constructor() {
        super([]);
      }
    }
    const original = globalThis.Blob;
    globalThis.Blob = EmptyBlob;
    try {
      await expect(removeMetadata(input)).rejects.toThrow("Bun.file");
    } finally {
      globalThis.Blob = original;
    }
  });
});
