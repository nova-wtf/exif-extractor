/**
 * SPDX-License-Identifier: PolyForm-Shield-1.0.0
 * Copyright (c) 2026 Arda Emek and Lorns Hanna (https://nova.wtf)
 */
import type { Patch } from "./types.js";

export async function applyPatches(
  input: Blob,
  patches: Patch[],
): Promise<Blob> {
  const parts: BlobPart[] = [];

  let currentOffset = 0;
  let expectedSize = input.size;
  for (const patch of patches.toSorted((a, b) => a.offset - b.offset)) {
    if (patch.offset < currentOffset) {
      throw new Error("overlapping patches");
    }

    if (input.size < patch.offset + patch.length) {
      throw new Error("patch out of bounds");
    }

    const prefix = input.slice(currentOffset, patch.offset);
    parts.push(prefix);
    parts.push(patch.bytes);
    currentOffset = patch.offset + patch.length;
    expectedSize += patch.bytes.length - patch.length;
  }

  const remainingData = input.slice(currentOffset);
  parts.push(remainingData);

  const output = new Blob(parts, { type: input.type });

  // Check for Bun.file error, mentioned in README
  if (output.size !== expectedSize) {
    throw new Error(
      "could not build the output; in Bun, read a Bun.file into memory first",
    );
  }

  return output;
}
