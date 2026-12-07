import { BadRequestException } from "@nestjs/common";
import sharp, { Metadata } from "sharp";
import {
    CAPTURE_NON_SUPPORTER_MAX_DIMENSION,
    CAPTURE_PREVIEW_MAX_BYTES,
    CAPTURE_PREVIEW_MAX_DIMENSION,
    CapturesImageService,
    assertCapturableSource,
    buildCaptureDate,
    extractExifDate,
} from "./captures-image.service";

const PNG_MIME = "image/png";

const solidPng = (width: number, height: number, background: string) =>
    sharp({ create: { width, height, channels: 3, background } })
        .png()
        .toBuffer();

describe("CapturesImageService", () => {
    const service = new CapturesImageService();

    describe("processUpload", () => {
        it("downscales free accounts to the WebP rendition cap", async () => {
            const source = await solidPng(3200, 1800, "#3A7BD5");

            const result = await service.processUpload(source, PNG_MIME, false);
            const output = await sharp(result.outputBuffer).metadata();

            expect(result.outputMimeType).toBe("image/webp");
            expect(result.outputExtension).toBe("webp");
            expect(output.format).toBe("webp");
            expect(result.width).toBe(CAPTURE_NON_SUPPORTER_MAX_DIMENSION);
            expect(result.height).toBe(1440);
            expect(result.sizeBytes).toBe(result.outputBuffer.length);
            expect(result.originalFormat).toBe("PNG");
        });

        it("keeps full resolution for supporters", async () => {
            const source = await solidPng(3200, 1800, "#3A7BD5");

            const result = await service.processUpload(source, PNG_MIME, true);

            expect(result.width).toBe(3200);
            expect(result.height).toBe(1800);
            expect((await sharp(result.outputBuffer).metadata()).format).toBe(
                "webp",
            );
        });

        it("renders a small link-preview JPEG", async () => {
            const source = await sharp({
                create: {
                    width: 3840,
                    height: 2160,
                    channels: 3,
                    background: "#336699",
                    noise: { type: "gaussian", mean: 128, sigma: 60 },
                },
            })
                .png()
                .toBuffer();

            const result = await service.processUpload(source, PNG_MIME, true);
            const preview = await sharp(result.previewBuffer).metadata();

            expect(preview.format).toBe("jpeg");
            expect(preview.width).toBe(CAPTURE_PREVIEW_MAX_DIMENSION);
            expect(preview.height).toBe(675);
            expect(preview.exif).toBeUndefined();
            expect(result.previewBuffer.length).toBeLessThanOrEqual(
                CAPTURE_PREVIEW_MAX_BYTES,
            );
        });

        it("returns a six-color palette for every upload", async () => {
            const source = await solidPng(320, 180, "#7A4B2A");

            const result = await service.processUpload(source, PNG_MIME, false);

            expect(result.palette).toHaveLength(6);
            expect(new Set(result.palette).size).toBe(6);
            for (const color of result.palette) {
                expect(color).toMatch(/^#[0-9A-F]{6}$/);
            }
        });

        it("strips EXIF metadata and reads its date", async () => {
            const source = await sharp({
                create: {
                    width: 320,
                    height: 180,
                    channels: 3,
                    background: "#B8C7D9",
                },
            })
                .withMetadata({
                    exif: {
                        IFD0: { Make: "GameNodeCam" },
                        IFD2: { DateTimeOriginal: "2023:08:19 14:22:01" },
                    },
                })
                .jpeg()
                .toBuffer();

            const before = await sharp(source).metadata();
            expect(before.exif?.length ?? 0).toBeGreaterThan(0);

            const result = await service.processUpload(
                source,
                "image/jpeg",
                false,
            );
            const output = await sharp(result.outputBuffer).metadata();

            expect(output.exif).toBeUndefined();
            expect(result.originalFormat).toBe("JPG");
            expect(result.capturedAt).toEqual(
                new Date(Date.UTC(2023, 7, 19, 14, 22, 1)),
            );
        });

        it("recognizes AVIF sources (reported as heif by libvips)", async () => {
            const png = await solidPng(64, 64, "#222222");
            const avif = await sharp(png).avif().toBuffer();

            const result = await service.processUpload(
                avif,
                "image/avif",
                false,
            );

            expect(result.originalFormat).toBe("AVIF");
            expect((await sharp(result.outputBuffer).metadata()).format).toBe(
                "webp",
            );
        });

        it("rejects unsupported mime types and unreadable buffers", async () => {
            const source = await solidPng(16, 16, "#000000");

            await expect(
                service.processUpload(source, "image/gif", false),
            ).rejects.toBeInstanceOf(BadRequestException);
            await expect(
                service.processUpload(
                    Buffer.from("not an image"),
                    PNG_MIME,
                    false,
                ),
            ).rejects.toBeInstanceOf(BadRequestException);
        });

        it("treats a header-valid image with broken pixels as a client error", async () => {
            const source = await solidPng(32, 32, "#000000");
            const idatType = source.indexOf(Buffer.from("IDAT"));
            const truncated = source.subarray(0, idatType + 4);

            expect((await sharp(truncated).metadata()).width).toBe(32);
            await expect(
                service.processUpload(truncated, PNG_MIME, false),
            ).rejects.toBeInstanceOf(BadRequestException);
        });
    });

    describe("assertCapturableSource", () => {
        it("rejects images over the pixel cap before decoding", () => {
            expect(() =>
                assertCapturableSource({
                    format: "png",
                    width: 8000,
                    height: 8000,
                } as Metadata),
            ).toThrow(BadRequestException);
        });

        it("rejects unsupported formats", () => {
            expect(() =>
                assertCapturableSource({
                    format: "gif",
                    width: 32,
                    height: 32,
                } as Metadata),
            ).toThrow(BadRequestException);
        });

        it("accepts supported formats within the cap", () => {
            expect(() =>
                assertCapturableSource({
                    format: "jpeg",
                    width: 3840,
                    height: 2160,
                } as Metadata),
            ).not.toThrow();
        });
    });

    describe("palette extraction", () => {
        it("keeps distinct colors from a multi-color image", async () => {
            const red = await solidPng(64, 64, "#FF0000");
            const source = await sharp({
                create: {
                    width: 128,
                    height: 128,
                    channels: 3,
                    background: "#0000FF",
                },
            })
                .composite([{ input: red, left: 0, top: 0 }])
                .png()
                .toBuffer();

            const palette = await service.extractPalette(source);

            expect(palette).toHaveLength(6);
            expect(new Set(palette).size).toBe(6);
            expect(palette.join(",")).toMatch(/#(FF|F[0-9A-F])/);
            for (const color of palette) {
                expect(color).toMatch(/^#[0-9A-F]{6}$/);
            }
        });

        it("pads a uniform image with distinct shades", async () => {
            const source = await solidPng(64, 64, "#FFFFFF");

            const palette = await service.extractPalette(source);

            expect(palette).toHaveLength(6);
            expect(new Set(palette).size).toBe(6);
            expect(palette[0]).toBe("#FFFFFF");
        });
    });

    describe("EXIF helpers", () => {
        it("returns null without an EXIF payload", () => {
            expect(extractExifDate(undefined)).toBeNull();
            expect(extractExifDate(Buffer.from("no date here"))).toBeNull();
        });

        it("rejects impossible calendar dates", () => {
            expect(buildCaptureDate(2023, 2, 30)).toBeNull();
            expect(buildCaptureDate(2023, 8, 19, 14, 22, 1)).toEqual(
                new Date(Date.UTC(2023, 7, 19, 14, 22, 1)),
            );
        });
    });

    describe("parseFilenameMetadata", () => {
        it("parses Steam screenshot filenames", () => {
            const parsed = service.parseFilenameMetadata(
                "1245620_20230819142201_1.jpg",
            );

            expect(parsed).toMatchObject({
                steamAppId: 1245620,
                platformLabel: "PC · Steam",
                detectionMethod: "steam_filename",
            });
            expect(parsed.capturedAt).toEqual(
                new Date(Date.UTC(2023, 7, 19, 14, 22, 1)),
            );
        });

        it("parses PlayStation filenames", () => {
            const parsed = service.parseFilenameMetadata(
                "PS5_2023-08-19_142201.png",
            );

            expect(parsed.platformLabel).toBe("PlayStation 5");
            expect(parsed.capturedAt).toEqual(
                new Date(Date.UTC(2023, 7, 19, 14, 22, 1)),
            );
        });

        it("parses Xbox filenames", () => {
            const parsed = service.parseFilenameMetadata(
                "Xbox_20230819_142201.png",
            );

            expect(parsed.platformLabel).toBe("Xbox");
            expect(parsed.capturedAt).toEqual(
                new Date(Date.UTC(2023, 7, 19, 14, 22, 1)),
            );
        });

        it("parses Nintendo Switch filenames", () => {
            const parsed = service.parseFilenameMetadata(
                "20230819142201-0a1b2c3d.jpg",
            );

            expect(parsed.platformLabel).toBe("Nintendo Switch");
            expect(parsed.capturedAt).toEqual(
                new Date(Date.UTC(2023, 7, 19, 14, 22, 1)),
            );
        });

        it("derives a title query and date from a plain filename", () => {
            const parsed = service.parseFilenameMetadata(
                "HollowKnight_2023-08-19.jpg",
            );

            expect(parsed).toMatchObject({
                titleQuery: "Hollow Knight",
                platformLabel: null,
                detectionMethod: "title_match",
            });
            expect(parsed.capturedAt).toEqual(new Date(Date.UTC(2023, 7, 19)));
        });

        it("keeps a title without a date", () => {
            const parsed = service.parseFilenameMetadata("Celeste.jpg");

            expect(parsed).toMatchObject({
                titleQuery: "Celeste",
                capturedAt: null,
                detectionMethod: "title_match",
            });
        });

        it("marks generic filenames as unrecognized", () => {
            const parsed = service.parseFilenameMetadata("Screenshot.png");

            expect(parsed).toMatchObject({
                titleQuery: null,
                capturedAt: null,
                detectionMethod: "unrecognized",
            });
        });
    });
});
