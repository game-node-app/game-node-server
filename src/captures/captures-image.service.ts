import { BadRequestException, Injectable } from "@nestjs/common";
import sharp from "sharp";
import { CAPTURE_ALLOWED_MIME_TYPES } from "./captures.constants";
import type { Metadata } from "sharp";
import type { CaptureDetectionMethod } from "./captures.constants";

/** Same cap as the generic image compressor: a tiny file must not decode to gigabytes. */
export const MAX_CAPTURE_PIXELS = 50_000_000;

/** Free accounts get 1440p-class renditions; supporters keep the original resolution. */
export const CAPTURE_NON_SUPPORTER_MAX_DIMENSION = 2560;

export const CAPTURE_OUTPUT_MIME_TYPE = "image/webp";
export const CAPTURE_OUTPUT_EXTENSION = "webp";
export const CAPTURE_NON_SUPPORTER_QUALITY = 86;
export const CAPTURE_SUPPORTER_QUALITY = 95;

/** Link-preview rendition: JPEG because every chat app renders it. */
export const CAPTURE_PREVIEW_MAX_DIMENSION = 1200;
export const CAPTURE_PREVIEW_MIME_TYPE = "image/jpeg";
export const CAPTURE_PREVIEW_EXTENSION = "jpg";
/** WhatsApp and others drop link previews over roughly 300 KB. */
export const CAPTURE_PREVIEW_MAX_BYTES = 300_000;
const CAPTURE_PREVIEW_QUALITIES = [80, 60, 40];

const PALETTE_SAMPLE_SIZE = 36;
const PALETTE_SIZE = 6;
const PALETTE_DISTINCT_THRESHOLD = 64;
const PALETTE_EXTREME_LUMINANCE = 24;
const PALETTE_EXTREME_LUMINANCE_TOP = 232;

export type CaptureOriginalFormat = "PNG" | "JPG" | "WebP" | "AVIF";

export interface ProcessedCaptureImage {
    outputBuffer: Buffer;
    outputMimeType: typeof CAPTURE_OUTPUT_MIME_TYPE;
    outputExtension: typeof CAPTURE_OUTPUT_EXTENSION;
    width: number;
    height: number;
    sizeBytes: number;
    originalFormat: CaptureOriginalFormat;
    /** Six dominant `#RRGGBB` colors. */
    palette: string[];
    /** EXIF `DateTimeOriginal`/`DateTime`, when the source carries one. */
    capturedAt: Date | null;
    /** Link-preview JPEG (see `createPreview`). */
    previewBuffer: Buffer;
}

export interface ParsedCaptureFilename {
    /** Cleaned game title extracted from the filename, when there is one. */
    titleQuery: string | null;
    capturedAt: Date | null;
    platformLabel: string | null;
    /** Steam app id, only for Steam screenshot filenames. */
    steamAppId?: number;
    detectionMethod: CaptureDetectionMethod;
}

const GENERIC_FILENAMES = new Set([
    "image",
    "img",
    "photo",
    "picture",
    "screenshot",
    "screenshots",
    "capture",
    "captures",
    "unnamed",
    "untitled",
]);

/** Builds a UTC date from captured components; invalid calendar dates return null. */
export function buildCaptureDate(
    year: number,
    month: number,
    day: number,
    hour = 0,
    minute = 0,
    second = 0,
): Date | null {
    if (
        year < 1900 ||
        year > 3000 ||
        month < 1 ||
        month > 12 ||
        day < 1 ||
        day > 31 ||
        hour < 0 ||
        hour > 23 ||
        minute < 0 ||
        minute > 59 ||
        second < 0 ||
        second > 59
    ) {
        return null;
    }
    const date = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    return date.getUTCFullYear() === year &&
        date.getUTCMonth() === month - 1 &&
        date.getUTCDate() === day &&
        date.getUTCHours() === hour &&
        date.getUTCMinutes() === minute &&
        date.getUTCSeconds() === second
        ? date
        : null;
}

/** Rejects unsupported sources and images whose decoded size would cost too much memory. */
export function assertCapturableSource(metadata: Metadata): void {
    if (!metadata.format || !metadata.width || !metadata.height) {
        throw new BadRequestException("Could not read the image.");
    }
    if (metadata.width * metadata.height > MAX_CAPTURE_PIXELS) {
        throw new BadRequestException("Image dimensions are too large.");
    }
    if (
        metadata.format !== "png" &&
        metadata.format !== "jpeg" &&
        metadata.format !== "webp" &&
        metadata.format !== "avif" &&
        // libvips reports AVIF as `heif`; its `av1` compression tells it apart from HEIC.
        !(metadata.format === "heif" && metadata.compression === "av1")
    ) {
        throw new BadRequestException("Unsupported image format.");
    }
}

export function captureOriginalFormat(
    metadata: Metadata,
): CaptureOriginalFormat {
    switch (metadata.format) {
        case "png":
            return "PNG";
        case "jpeg":
            return "JPG";
        case "webp":
            return "WebP";
        case "avif":
        case "heif":
            return "AVIF";
        default:
            throw new BadRequestException("Unsupported image format.");
    }
}

/** EXIF timestamps are stored as `YYYY:MM:DD HH:MM:SS` (no timezone). */
export function extractExifDate(exif: Buffer | undefined): Date | null {
    if (!exif?.length) return null;
    const match = exif
        .toString("latin1")
        .match(/(\d{4}):(\d{2}):(\d{2}) (\d{2}):(\d{2}):(\d{2})/);
    if (!match) return null;
    return buildCaptureDate(
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6]),
    );
}

const WHITE = 255;

function hexColor(r: number, g: number, b: number): string {
    return `#${[r, g, b]
        .map((channel) =>
            Math.max(0, Math.min(WHITE, Math.round(channel)))
                .toString(16)
                .padStart(2, "0"),
        )
        .join("")
        .toUpperCase()}`;
}

function colorDistance(
    a: { r: number; g: number; b: number },
    b: { r: number; g: number; b: number },
): number {
    const dr = a.r - b.r;
    const dg = a.g - b.g;
    const db = a.b - b.b;
    return Math.sqrt(dr * dr + dg * dg + db * db);
}

function luminance(color: { r: number; g: number; b: number }): number {
    return 0.299 * color.r + 0.587 * color.g + 0.114 * color.b;
}

@Injectable()
export class CapturesImageService {
    /**
     * Strips EXIF/GPS, normalizes orientation, transcodes to WebP and extracts a palette in one
     * pass. Free accounts are downscaled to 2560px; supporters keep 4K+ resolution.
     */
    async processUpload(
        buffer: Buffer,
        mimeType: string,
        isSupporter: boolean,
    ): Promise<ProcessedCaptureImage> {
        const normalizedMime = mimeType.split(";")[0].trim().toLowerCase();
        if (
            !(CAPTURE_ALLOWED_MIME_TYPES as readonly string[]).includes(
                normalizedMime,
            )
        ) {
            throw new BadRequestException("Unsupported image type.");
        }

        let metadata: Metadata;
        try {
            metadata = await sharp(buffer).metadata();
        } catch {
            throw new BadRequestException("Could not read the image.");
        }
        assertCapturableSource(metadata);

        const originalFormat = captureOriginalFormat(metadata);
        // Share one decoded input pipeline between the WebP encode and the 36x36 palette sample.
        const decoded = sharp(buffer).rotate();
        const palettePromise = this.extractPaletteFromPipeline(decoded.clone());

        let pipeline = decoded.clone();
        if (!isSupporter) {
            pipeline = pipeline.resize({
                width: CAPTURE_NON_SUPPORTER_MAX_DIMENSION,
                height: CAPTURE_NON_SUPPORTER_MAX_DIMENSION,
                fit: "inside",
                withoutEnlargement: true,
            });
        }

        // No `withMetadata()`: re-encoding drops EXIF, GPS and the ICC profile.
        // A valid header with broken pixels is the client's file, not a transient failure.
        const [{ data, info }, palette, previewBuffer] = await Promise.all([
            pipeline
                .webp(
                    isSupporter
                        ? {
                              quality: CAPTURE_SUPPORTER_QUALITY,
                              nearLossless: false,
                          }
                        : { quality: CAPTURE_NON_SUPPORTER_QUALITY },
                )
                .toBuffer({ resolveWithObject: true }),
            palettePromise,
            this.createPreview(decoded),
        ]).catch((error) => {
            if (error instanceof BadRequestException) throw error;
            throw new BadRequestException("Could not read the image.");
        });

        return {
            outputBuffer: data,
            outputMimeType: CAPTURE_OUTPUT_MIME_TYPE,
            outputExtension: CAPTURE_OUTPUT_EXTENSION,
            width: info.width,
            height: info.height,
            sizeBytes: data.length,
            originalFormat,
            palette,
            capturedAt: extractExifDate(metadata.exif),
            previewBuffer,
        };
    }

    /**
     * Header-only validation for the upload fast path: rejects files sharp cannot decode and
     * reports the original dimensions/format without transcoding the pixels.
     */
    async probeUpload(buffer: Buffer): Promise<{
        width: number;
        height: number;
        originalFormat: CaptureOriginalFormat;
    }> {
        let metadata: Metadata;
        try {
            metadata = await sharp(buffer).metadata();
        } catch {
            throw new BadRequestException("Could not read the image.");
        }
        assertCapturableSource(metadata);
        return {
            width: metadata.width!,
            height: metadata.height!,
            originalFormat: captureOriginalFormat(metadata),
        };
    }

    /**
     * Encodes the link-preview JPEG (at most 1200px, no metadata), lowering the quality until
     * it fits `CAPTURE_PREVIEW_MAX_BYTES`. `source` must already be oriented.
     */
    async createPreview(source: sharp.Sharp): Promise<Buffer> {
        let preview: Buffer = Buffer.alloc(0);
        for (const quality of CAPTURE_PREVIEW_QUALITIES) {
            preview = await source
                .clone()
                .resize({
                    width: CAPTURE_PREVIEW_MAX_DIMENSION,
                    height: CAPTURE_PREVIEW_MAX_DIMENSION,
                    fit: "inside",
                    withoutEnlargement: true,
                })
                .jpeg({ quality, mozjpeg: true })
                .toBuffer();
            if (preview.length <= CAPTURE_PREVIEW_MAX_BYTES) break;
        }
        return preview;
    }

    /**
     * Quantizes a 36x36 sample into RGB buckets and picks up to six visually distinct colors.
     * Near-black and near-white buckets are ignored for normal images; a monochrome image keeps
     * them, and shades of the base color pad the palette to exactly six entries.
     */
    async extractPalette(buffer: Buffer): Promise<string[]> {
        return this.extractPaletteFromPipeline(sharp(buffer));
    }

    private async extractPaletteFromPipeline(
        source: sharp.Sharp,
    ): Promise<string[]> {
        const { data } = await source
            .resize(PALETTE_SAMPLE_SIZE, PALETTE_SAMPLE_SIZE, { fit: "fill" })
            .removeAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });

        interface Bucket {
            rSum: number;
            gSum: number;
            bSum: number;
            count: number;
        }
        const buckets = new Map<number, Bucket>();
        let extremePixels = 0;
        let totalPixels = 0;

        for (let index = 0; index + 2 < data.length; index += 3) {
            const r = data[index];
            const g = data[index + 1];
            const b = data[index + 2];
            totalPixels++;
            const colorLuminance = luminance({ r, g, b });
            if (
                colorLuminance < PALETTE_EXTREME_LUMINANCE ||
                colorLuminance > PALETTE_EXTREME_LUMINANCE_TOP
            ) {
                extremePixels++;
            }
            // 4 bits per channel: 4096 buckets keep similar tones together without merging hues.
            const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
            const bucket = buckets.get(key);
            if (bucket) {
                bucket.rSum += r;
                bucket.gSum += g;
                bucket.bSum += b;
                bucket.count++;
            } else {
                buckets.set(key, {
                    rSum: r,
                    gSum: g,
                    bSum: b,
                    count: 1,
                });
            }
        }

        const monochrome =
            totalPixels > 0 && extremePixels / totalPixels >= 0.98;
        const candidates = [...buckets.values()]
            .map((bucket) => ({
                r: bucket.rSum / bucket.count,
                g: bucket.gSum / bucket.count,
                b: bucket.bSum / bucket.count,
                count: bucket.count,
            }))
            .filter((color) => {
                if (monochrome) return true;
                const l = luminance(color);
                return (
                    l >= PALETTE_EXTREME_LUMINANCE &&
                    l <= PALETTE_EXTREME_LUMINANCE_TOP
                );
            })
            .sort((a, b) => b.count - a.count);

        const picked: typeof candidates = [];
        for (const threshold of [
            PALETTE_DISTINCT_THRESHOLD,
            PALETTE_DISTINCT_THRESHOLD / 2,
            PALETTE_DISTINCT_THRESHOLD / 4,
            0,
        ]) {
            for (const candidate of candidates) {
                if (picked.length >= PALETTE_SIZE) break;
                if (picked.includes(candidate)) continue;
                if (
                    picked.every(
                        (color) => colorDistance(color, candidate) >= threshold,
                    )
                ) {
                    picked.push(candidate);
                }
            }
            if (picked.length >= PALETTE_SIZE) break;
        }

        const palette = picked.map((color) =>
            hexColor(color.r, color.g, color.b),
        );
        const used = new Set(palette);
        const base = picked[0] ?? { r: 128, g: 128, b: 128 };
        const factors = [0.82, 1.18, 0.66, 1.36, 0.52, 1.52, 0.34, 1.7];
        let attempt = 0;
        while (palette.length < PALETTE_SIZE && attempt < 256) {
            const factor = factors[attempt % factors.length];
            const cycle = Math.floor(attempt / factors.length);
            const hex = hexColor(
                base.r * factor + cycle * 11,
                base.g * factor + cycle * 7,
                base.b * factor + cycle * 13,
            );
            if (!used.has(hex)) {
                palette.push(hex);
                used.add(hex);
            }
            attempt++;
        }
        // Absolute fallback: neutral shades, so a pathological source still gets six colors.
        for (
            let gray = 32;
            palette.length < PALETTE_SIZE && gray < 256;
            gray += 24
        ) {
            const hex = hexColor(gray, gray, gray);
            if (!used.has(hex)) {
                palette.push(hex);
                used.add(hex);
            }
        }

        return palette.slice(0, PALETTE_SIZE);
    }

    /**
     * Reads the game and moment from a screenshot filename. Steam is the only store with a
     * documented pattern; consoles get their platform label, and everything else falls back to
     * the title tokens before a date.
     */
    parseFilenameMetadata(filename: string): ParsedCaptureFilename {
        const base = filename.split(/[\\/]/).pop()?.trim() ?? "";
        const steam = base.match(
            /^(\d{2,10})_(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})_\d+\./,
        );
        if (steam) {
            return {
                titleQuery: null,
                capturedAt: buildCaptureDate(
                    Number(steam[2]),
                    Number(steam[3]),
                    Number(steam[4]),
                    Number(steam[5]),
                    Number(steam[6]),
                    Number(steam[7]),
                ),
                platformLabel: "PC · Steam",
                steamAppId: Number(steam[1]),
                detectionMethod: "steam_filename",
            };
        }

        const switchPattern = base.match(
            /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})-[0-9a-f]{4,}\./i,
        );
        if (switchPattern) {
            return {
                titleQuery: null,
                capturedAt: buildCaptureDate(
                    Number(switchPattern[1]),
                    Number(switchPattern[2]),
                    Number(switchPattern[3]),
                    Number(switchPattern[4]),
                    Number(switchPattern[5]),
                    Number(switchPattern[6]),
                ),
                platformLabel: "Nintendo Switch",
                detectionMethod: "title_match",
            };
        }

        const platformMatch = base.match(
            /^(PS5|PS4|PS3|PSN|PlayStation|Xbox|NintendoSwitch|Nintendo|Switch)[_\-\s]*(.*)$/i,
        );
        if (platformMatch) {
            const platformToken = platformMatch[1].toLowerCase();
            const platformLabel =
                platformToken === "ps5"
                    ? "PlayStation 5"
                    : platformToken === "ps4"
                      ? "PlayStation 4"
                      : platformToken === "ps3"
                        ? "PlayStation 3"
                        : platformToken === "xbox"
                          ? "Xbox"
                          : platformToken === "psn" ||
                              platformToken === "playstation"
                            ? "PlayStation"
                            : "Nintendo Switch";
            const rest = platformMatch[2].replace(/\.[^.]+$/, "");
            const found = this.findDateToken(rest);
            return {
                titleQuery: found
                    ? cleanTitle(rest.slice(0, found.index))
                    : cleanTitle(rest),
                capturedAt: found?.date ?? null,
                platformLabel,
                detectionMethod: "title_match",
            };
        }

        const withoutExtension = base.replace(/\.[^.]+$/, "");
        const found = this.findDateToken(withoutExtension);
        const title = found
            ? cleanTitle(withoutExtension.slice(0, found.index))
            : cleanTitle(withoutExtension);
        if (!title || GENERIC_FILENAMES.has(title.toLowerCase())) {
            return {
                titleQuery: null,
                capturedAt: found?.date ?? null,
                platformLabel: null,
                detectionMethod: "unrecognized",
            };
        }

        return {
            titleQuery: title,
            capturedAt: found?.date ?? null,
            platformLabel: null,
            detectionMethod: "title_match",
        };
    }

    private findDateToken(input: string): { date: Date; index: number } | null {
        const compact = input.match(
            /(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})/,
        );
        if (compact?.index !== undefined) {
            const date = buildCaptureDate(
                Number(compact[1]),
                Number(compact[2]),
                Number(compact[3]),
                Number(compact[4]),
                Number(compact[5]),
                Number(compact[6]),
            );
            if (date) return { date, index: compact.index };
        }

        const separated = input.match(
            /(\d{4})[-_.](\d{2})[-_.](\d{2})(?:[T _-]?(\d{2})[-_.:]?(\d{2})[-_.:]?(\d{2}))?/,
        );
        if (separated?.index !== undefined) {
            const date = buildCaptureDate(
                Number(separated[1]),
                Number(separated[2]),
                Number(separated[3]),
                Number(separated[4] ?? 0),
                Number(separated[5] ?? 0),
                Number(separated[6] ?? 0),
            );
            if (date) return { date, index: separated.index };
        }

        const compactDayWithTime = input.match(
            /(\d{4})(\d{2})(\d{2})[_-](\d{2})(\d{2})(\d{2})/,
        );
        if (compactDayWithTime?.index !== undefined) {
            const date = buildCaptureDate(
                Number(compactDayWithTime[1]),
                Number(compactDayWithTime[2]),
                Number(compactDayWithTime[3]),
                Number(compactDayWithTime[4]),
                Number(compactDayWithTime[5]),
                Number(compactDayWithTime[6]),
            );
            if (date) return { date, index: compactDayWithTime.index };
        }

        const compactDay = input.match(/(\d{4})(\d{2})(\d{2})/);
        if (compactDay?.index !== undefined) {
            const date = buildCaptureDate(
                Number(compactDay[1]),
                Number(compactDay[2]),
                Number(compactDay[3]),
            );
            if (date) return { date, index: compactDay.index };
        }

        return null;
    }
}

function cleanTitle(raw: string): string | null {
    const cleaned = raw
        .replace(/[_\-]+/g, " ")
        // `HollowKnight` -> `Hollow Knight`; keeps tokens such as `3` attached.
        .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
        .replace(/\s+/g, " ")
        .trim();
    return cleaned.length > 0 ? cleaned : null;
}
