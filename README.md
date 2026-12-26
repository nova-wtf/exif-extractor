# @nova-wtf/exif-extractor

Remove EXIF, XMP and other metadata from images and videos, in the browser and on the server.

- **No dependencies, no WebAssembly, no native code.** Plain TypeScript that runs anywhere `Blob` and `Uint8Array` exist: browsers, Web Workers, Node, Deno, Bun.
- **No re-encoding.** The image and video data are never decoded or touched, so there's no quality loss and it's fast.
- **Doesn't load files into memory.** It reads only small parts of the file. The result is built from slices of the original `Blob`, so a 2 GB video costs well under a megabyte of memory.
- **Never modifies your input.** You get a new `Blob` back, or the same one if there was nothing to remove.

## Supported formats

| Format          | Extensions                  | What's removed                                                                                     | Overwritten with                        |
| --------------- | --------------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------- |
| JPEG            | `.jpg` `.jpeg` `.jfif`      | EXIF, XMP, Extended XMP, IPTC, comments, vendor APP segments                                       | an empty comment                        |
| PNG / APNG      | `.png`                      | EXIF, XMP, text chunks (`tEXt` `zTXt` `iTXt`), `tIME`, known vendor chunks, data after the image   | `juNk`, data after the image with zeros |
| WebP            | `.webp`                     | EXIF, XMP, unknown chunks, data after the image                                                    | `JUNK`, and the VP8X flags are cleared  |
| AVI             | `.avi`                      | `INFO` list, XMP, stream names and stream data, recording date, unknown chunks, data after the end | `JUNK`                                  |
| MP4 / MOV / 3GP | `.mp4` `.m4v` `.mov` `.3gp` | `udta` (GPS, make, model), `meta` (Apple metadata), XMP, Content Credentials, creation dates       | `free`, dates with zeros                |
| WebM / MKV      | `.webm` `.mkv`              | `Tags`, `DateUTC`, `Title`, `SegmentUUID`, `SegmentFilename`, track names                          | `Void`                                  |

Formats are detected from the file's bytes, never from its name or MIME type.

**The file always keeps its size.** Metadata is overwritten with a filler block that readers skip. Video formats store byte positions of their frames, so removing bytes would break playback. It also means you know the size of the result before you start, for example for an upload.

The parts a file needs to display correctly are always kept: ICC color profiles, JFIF and Adobe headers, PNG transparency and color chunks, animation data, and all video and audio headers.

## Install

```sh
npm install @nova-wtf/exif-extractor
```

It works the same with any package manager (`pnpm add`, `yarn add`, `bun add`), in any runtime with `Blob` and `Uint8Array`: browsers, Web Workers, Node 20+, Deno and Bun.

## Usage

### Remove all metadata

```ts
import { removeMetadata } from "@nova-wtf/exif-extractor";

const clean = await removeMetadata(file); // File or Blob in, Blob out
```

This is what you want for privacy: it removes GPS, device info, dates, author names, comments and everything else the format handlers know about.

### Clean a file while it streams

```ts
import { removeMetadataStream } from "@nova-wtf/exif-extractor";

const clean = removeMetadataStream(stream, size); // ReadableStream in, ReadableStream out
```

For uploads you don't want to hold in memory. It works for every supported format and gives exactly the same bytes as `removeMetadata`. `size` is the exact length of the input in bytes, for example from `Content-Length`. The output has the same length.

An unknown format gives an `UnsupportedFormatError`. To let those files through instead, pass `{ allowUnsupported: true }` as the third argument. **They keep all their metadata**, including GPS in HEIC photos.

**If the stream fails, throw away what you already received.** A broken file, or a stream that is shorter or longer than `size`, is only noticed on the way, after the first bytes were sent.

### See what's in a file

```ts
import { inspect } from "@nova-wtf/exif-extractor";

const { format, segments } = await inspect(file);
// format: "jpeg"
// segments: [
//   { kind: "exif", offset: 20, length: 12034, dataOffset: 30, dataLength: 12024 },
//   { kind: "xmp",  offset: 12054, length: 2410, ... },
// ]
```

Nothing is changed. After `removeMetadata`, the filler is not listed, except in WebP and AVI files and where data after the end of a file was overwritten (both `"other"`). Each segment has a `kind` (`"exif"`, `"xmp"`, `"exmp"`, `"iptc"`, `"comment"`, `"vendor"` or `"other"`), and its position and size in the file. Some also have `dataOffset` and `dataLength`, which say where the actual data is; both are optional. A rotated JPEG also has `orientation`.

### Errors

```ts
import {
  removeMetadata,
  UnsupportedFormatError,
  CorruptFileError,
} from "@nova-wtf/exif-extractor";

try {
  file = await removeMetadata(file);
} catch (e) {
  if (e instanceof UnsupportedFormatError) {
    // not a format this package handles (zip, pdf, HEIC, …), so nothing was removed.
    // Careful: a HEIC photo from an iPhone can contain GPS
  } else if (e instanceof CorruptFileError) {
    // the file claims to be a supported format but its structure is broken
    console.warn(e.format, e.offset, e.message);
  } else {
    throw e;
  }
}
```

| Error                    | `code`               | When                                                                                           |
| ------------------------ | -------------------- | ---------------------------------------------------------------------------------------------- |
| `UnsupportedFormatError` | `UNSUPPORTED_FORMAT` | no handler recognizes the file                                                                 |
| `CorruptFileError`       | `CORRUPT_FILE`       | the file is truncated, has impossible sizes, or hits a safety limit; has `format` and `offset` |
| `ExifExtractorError`     |                      | base class of both                                                                             |

A file is never returned half-processed: either you get a fully cleaned file, or an error. The exception is `removeMetadataStream`, which can fail after it has sent part of the file.

## Examples

### In the browser, before uploading

Run it in a Web Worker so large files don't block the page:

```ts
// strip.worker.ts
import { removeMetadata } from "@nova-wtf/exif-extractor";

self.onmessage = async (e: MessageEvent<File>) => {
  try {
    self.postMessage({ ok: true, file: await removeMetadata(e.data) });
  } catch (err) {
    self.postMessage({ ok: false, error: String(err) });
  }
};
```

Strip first, then upload the result. If you upload in parts (multipart), split the **cleaned** Blob.

### On the server

```ts
import {
  removeMetadata,
  UnsupportedFormatError,
} from "@nova-wtf/exif-extractor";

export async function POST({ request }) {
  const form = await request.formData();
  let file = form.get("file") as File;

  try {
    file = new File([await removeMetadata(file)], file.name, {
      type: file.type,
    });
  } catch (e) {
    if (!(e instanceof UnsupportedFormatError)) throw e;
    // The original is stored. Careful: a HEIC photo from an iPhone can contain GPS
  }

  // … store `file`
}
```

This works in any server that uses the standard `Request` API (SvelteKit, Next.js route handlers, Hono, Deno, Bun, …).

`request.formData()` reads the upload into memory, so set a size limit. For very large uploads, write the request to a temporary file first and pass a `Blob` backed by that file, so only small parts of it are read:

```ts
// Node 19.8+
import { openAsBlob } from "node:fs";
const clean = await removeMetadata(await openAsBlob(path));
```

**In Bun, don't pass `Bun.file(path)` directly.** Bun currently returns an empty `Blob` when slices of a `Bun.file` are joined, so the result would be empty. Read the file into memory first:

```ts
const bytes = await Bun.file(path).arrayBuffer();
const clean = await removeMetadata(new Blob([bytes]));
```

## Limitations

These are known and documented, not bugs:

- **Orientation:** for JPEG, the rotation tag is kept and everything else in the EXIF is removed, so `inspect` still lists a small `exif` segment for rotated photos. PNG and WebP don't keep it.
- **HEIC / AVIF are not supported yet.** Their metadata is stored differently from MP4 (as items inside `meta`), so they're rejected with `UnsupportedFormatError` instead of being damaged.
- **JPEG trailers are not checked.** Extra data after the end of the image, such as Google/Samsung Motion Photos (a short MP4 with audio) or MPF secondary images, keeps its own metadata.
- **JPEG metadata between scans is not found.** The search stops where the image data starts. Progressive JPEGs have several blocks of image data, and a comment between them is kept. This is rare.
- **GPS stored as a video track** (GoPro, DJI drones) or **between the video frames** (many dashcams) is not removed. Only box-level metadata is.
- **Other MP4 boxes** that aren't in the table are kept, such as `free` and unknown `uuid` boxes. Some cameras write their own data there.
- **MP4 track names** are kept. Some cameras write their brand there.
- **Bun copies the whole file into memory** when it builds the result, so limit the size of untrusted uploads. `removeMetadataStream` doesn't have this problem.
- **Files over 4 GB in Node:** Node's `Blob` can't handle them. It can crash the process or cut the file short without an error, so use `removeMetadataStream` instead.
- **Live WebM recordings:** metadata written after the first unknown-size Cluster is not found.
- **WebM/MKV headers:** the EBML header is expected in the common layout (1-byte sizes), which is what ffmpeg, browsers and mkvmerge write. Other layouts are rejected rather than guessed.
- **MKV attachments and chapters** are kept, including their names and titles.
- **MKV checksums:** files from mkvmerge contain CRC-32 elements that no longer match after stripping. Players ignore them; strict validators may warn.
- **PNG:** chunk types that aren't on the known list are kept.
- **Other formats** (GIF, TIFF, RAW, PDF, archives, …) are rejected with `UnsupportedFormatError`.

## Checking the result

[ExifTool](https://exiftool.org) is the easiest way to see what's left in a file:

```sh
exiftool -a -G1 -ee cleaned.jpg
```

After `removeMetadata` there should be no `[GPS]`, `[IFD0]` make/model or `[XMP]` groups.

## Development

```sh
npm install
npm test         # run the tests (Vitest)
npm run build    # compile to dist/
```

The tests build small files byte by byte for every format and check that metadata is gone, the file structure is still valid, the media data is untouched, and broken files throw instead of hanging.

## License

PolyForm Shield License 1.0.0 © nova.wtf
