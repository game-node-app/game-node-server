import { execFileSync, spawnSync } from "node:child_process";
import {
    chmodSync,
    existsSync,
    mkdtempSync,
    readFileSync,
    rmSync,
    statSync,
    writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    assertWithinBudget,
    convert,
    conversionArgs,
    ProfileVideoError,
    probe,
} from "./profile-video-media";

jest.setTimeout(60_000);

interface InspectedStream {
    codec_type?: string;
    codec_name?: string;
    pix_fmt?: string;
    width?: number;
    height?: number;
    avg_frame_rate?: string;
    color_range?: string;
    color_space?: string;
    color_transfer?: string;
    color_primaries?: string;
    tags?: Record<string, string>;
}

interface InspectedMedia {
    streams: InspectedStream[];
    format?: { duration?: string; tags?: Record<string, string> };
}

function inspect(file: string): InspectedMedia {
    return JSON.parse(
        execFileSync(
            "ffprobe",
            [
                "-hide_banner",
                "-loglevel",
                "error",
                "-show_format",
                "-show_streams",
                "-print_format",
                "json",
                file,
            ],
            { encoding: "utf8" },
        ),
    ) as InspectedMedia;
}

function videoStream(media: InspectedMedia): InspectedStream {
    const stream = media.streams.find((item) => item.codec_type === "video");
    if (!stream) {
        throw new Error("Expected a video stream in the conversion output.");
    }
    return stream;
}

function expectNoSourceMetadata(media: InspectedMedia) {
    const tags = { ...(media.format?.tags ?? {}) };
    for (const stream of media.streams) {
        Object.assign(tags, stream.tags ?? {});
    }
    expect(tags.title).toBeUndefined();
    expect(tags.location).toBeUndefined();
    expect(tags.comment).toBeUndefined();
}

function expectFaststart(file: string) {
    const bytes = readFileSync(file);
    const moov = bytes.indexOf("moov");
    const mdat = bytes.indexOf("mdat");
    expect(moov).toBeGreaterThanOrEqual(0);
    expect(mdat).toBeGreaterThanOrEqual(0);
    expect(moov).toBeLessThan(mdat);
}

function pixelAt(jpegPath: string, x: number, y: number): number[] {
    return [
        ...execFileSync(
            "ffmpeg",
            [
                "-hide_banner",
                "-loglevel",
                "error",
                "-i",
                jpegPath,
                "-vf",
                `format=rgb24,crop=1:1:${x}:${y}`,
                "-f",
                "rawvideo",
                "-",
            ],
            { maxBuffer: 1024 },
        ),
    ];
}

function centerPixel(jpegPath: string): number[] {
    return pixelAt(jpegPath, 128, 128);
}

/** Builds an animated red GIF with any size and frame delay, uncompressed. */
function redGif(
    width: number,
    height: number,
    frames: number,
    delayCentiseconds: number,
): Buffer {
    const uint16 = (value: number) => [value & 0xff, value >> 8];
    const bits: number[] = [];
    const push = (code: number) => {
        for (let bit = 0; bit < 3; bit++) bits.push((code >> bit) & 1);
    };
    for (let pixel = 0; pixel < width * height; pixel++) {
        // A clear code before each pixel keeps the code size at 3 bits.
        push(4);
        push(0);
    }
    push(5);
    const data: number[] = [];
    for (let i = 0; i < bits.length; i += 8) {
        data.push(
            bits.slice(i, i + 8).reduce((byte, bit, n) => byte | (bit << n), 0),
        );
    }
    const blocks: number[] = [];
    for (let i = 0; i < data.length; i += 255) {
        const block = data.slice(i, i + 255);
        blocks.push(block.length, ...block);
    }
    const frame = [
        ...[0x21, 0xf9, 4, 0, ...uint16(delayCentiseconds), 0, 0],
        ...[0x2c, 0, 0, 0, 0, ...uint16(width), ...uint16(height), 0],
        ...[2, ...blocks, 0],
    ];
    return Buffer.from([
        ...Buffer.from("GIF89a"),
        ...[...uint16(width), ...uint16(height), 0x80, 0, 0],
        ...[0xff, 0, 0, 0, 0, 0xff],
        ...Array.from({ length: frames }, () => frame).flat(),
        0x3b,
    ]);
}

function countVideoFrames(file: string): number {
    return Number(
        execFileSync(
            "ffprobe",
            [
                "-hide_banner",
                "-loglevel",
                "error",
                "-select_streams",
                "v:0",
                "-count_frames",
                "-show_entries",
                "stream=nb_read_frames",
                "-of",
                "default=nw=1:nk=1",
                file,
            ],
            { encoding: "utf8" },
        ).trim(),
    );
}

const ffmpegAvailable =
    spawnSync("ffmpeg", ["-version"], { stdio: "ignore" }).status === 0;
const ffprobeAvailable =
    spawnSync("ffprobe", ["-version"], { stdio: "ignore" }).status === 0;
if (!ffmpegAvailable || !ffprobeAvailable) {
    console.warn(
        "Skipping profile video conversion tests: ffmpeg and ffprobe are required on PATH.",
    );
}
const describeWithFfmpeg =
    ffmpegAvailable && ffprobeAvailable ? describe : describe.skip;

describeWithFfmpeg("profile video conversion", () => {
    let directory: string;
    let sourcePath: string;
    let splitPath: string;
    let rotatedPath: string;
    let fastPath: string;
    let hdrPath: string | undefined;
    let singleGifPath: string;
    let animatedGifPath: string;
    let transparentGifPath: string;
    let splitGifPath: string;
    let noisyGifPath: string;
    let truncatedGifPath: string;

    function ffmpeg(...args: string[]) {
        execFileSync(
            "ffmpeg",
            ["-hide_banner", "-loglevel", "error", "-y", ...args],
            { stdio: "pipe" },
        );
    }

    beforeAll(() => {
        directory = mkdtempSync(join(tmpdir(), "profile-video-convert-"));
        // Media processes may drop to uid 65534 when the test runs as root.
        chmodSync(directory, 0o755);
        sourcePath = join(directory, "source.mp4");
        splitPath = join(directory, "split.mp4");
        rotatedPath = join(directory, "rotated.mp4");
        fastPath = join(directory, "fast.mp4");
        singleGifPath = join(directory, "single.gif");
        animatedGifPath = join(directory, "animated.gif");
        transparentGifPath = join(directory, "transparent.gif");
        splitGifPath = join(directory, "split.gif");
        noisyGifPath = join(directory, "noisy.gif");
        truncatedGifPath = join(directory, "truncated.gif");

        ffmpeg(
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=320x180:r=30:d=10",
            "-f",
            "lavfi",
            "-i",
            "sine=frequency=440:duration=10",
            "-map",
            "0:v",
            "-map",
            "1:a",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-c:a",
            "aac",
            "-metadata",
            "title=SOURCE TITLE",
            "-metadata",
            "comment=SOURCE COMMENT",
            "-metadata",
            "location=SOURCE LOCATION",
            sourcePath,
        );
        ffmpeg(
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=320x180:r=10:d=1",
            "-vf",
            "drawbox=x=160:y=0:w=160:h=180:color=blue:t=fill",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            splitPath,
        );
        ffmpeg(
            "-display_rotation",
            "90",
            "-i",
            splitPath,
            "-c",
            "copy",
            rotatedPath,
        );
        ffmpeg(
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=320x180:r=60:d=2",
            "-c:v",
            "libx264",
            "-preset",
            "ultrafast",
            "-pix_fmt",
            "yuv420p",
            fastPath,
        );
        try {
            hdrPath = join(directory, "hdr.mp4");
            ffmpeg(
                "-f",
                "lavfi",
                "-i",
                "testsrc2=s=320x180:r=10:d=1",
                "-c:v",
                "libx265",
                "-preset",
                "ultrafast",
                "-x265-params",
                "log-level=error:colorprim=bt2020:transfer=smpte2084:colormatrix=bt2020nc",
                "-pix_fmt",
                "yuv420p10le",
                hdrPath,
            );
        } catch {
            console.warn(
                "Skipping the HDR tone mapping test: this ffmpeg build cannot encode a libx265 HDR sample.",
            );
            hdrPath = undefined;
        }
        ffmpeg(
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=64x64:d=1:r=5",
            "-frames:v",
            "1",
            singleGifPath,
        );
        ffmpeg(
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=128x128:r=50:d=1",
            "-vf",
            "split[a][b];[a]palettegen[p];[b][p]paletteuse",
            animatedGifPath,
        );
        ffmpeg(
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=64x64:r=5:d=1,format=rgba,geq=r='r(X,Y)':g='g(X,Y)':b='b(X,Y)':a='if(lt(X,32),255,0)'",
            "-vf",
            "split[a][b];[a]palettegen=reserve_transparent=1[p];[b][p]paletteuse=alpha_threshold=128",
            "-frames:v",
            "2",
            transparentGifPath,
        );
        ffmpeg(
            "-f",
            "lavfi",
            "-i",
            "color=c=red:s=320x180:r=10:d=1",
            "-vf",
            "drawbox=x=160:y=0:w=160:h=180:color=blue:t=fill",
            splitGifPath,
        );
        ffmpeg(
            "-f",
            "lavfi",
            "-i",
            "testsrc2=s=160x90:r=20:d=10,noise=alls=100:allf=t",
            "-vf",
            "split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1",
            noisyGifPath,
        );
        writeFileSync(
            truncatedGifPath,
            Buffer.from("GIF89a\x01\x00\x01\x00\x80\x00\x00", "binary"),
        );
    });

    afterAll(() => {
        rmSync(directory, { recursive: true, force: true });
    });

    it("converts an avatar to a 256x256 H.264 yuv420p MP4 with a JPEG poster", async () => {
        const output = await convert(
            "avatar",
            sourcePath,
            join(directory, "avatar"),
        );

        expect(output.size).toBeLessThanOrEqual(1024 * 1024);
        expect(statSync(output.path).size).toBe(output.size);
        expect(output.durationMs).toBeLessThanOrEqual(8000);
        expect(output.width).toBe(256);
        expect(output.height).toBe(256);

        const media = inspect(output.path);
        const video = videoStream(media);
        expect(video.codec_name).toBe("h264");
        expect(video.pix_fmt).toBe("yuv420p");
        expect(video.width).toBe(256);
        expect(video.height).toBe(256);
        expect(Number(media.format?.duration)).toBeLessThanOrEqual(8);
        const [num, den] = (video.avg_frame_rate ?? "0/0")
            .split("/")
            .map(Number);
        expect(num / den).toBeLessThanOrEqual(30);
        expect(
            media.streams.filter((stream) => stream.codec_type === "audio"),
        ).toHaveLength(0);
        expectNoSourceMetadata(media);
        expectFaststart(output.path);

        expect(existsSync(output.posterPath)).toBe(true);
        const poster = readFileSync(output.posterPath);
        expect([...poster.subarray(0, 2)]).toEqual([0xff, 0xd8]);
        const posterStream = videoStream(inspect(output.posterPath));
        expect(posterStream.width).toBe(256);
        expect(posterStream.height).toBe(256);
    });

    it("converts a banner to 1280x548 within its budget", async () => {
        const output = await convert(
            "banner",
            sourcePath,
            join(directory, "banner"),
        );

        expect(output.size).toBeLessThanOrEqual(5 * 1024 * 1024);
        expect(output.width).toBe(1280);
        expect(output.height).toBe(548);

        const media = inspect(output.path);
        const video = videoStream(media);
        expect(video.codec_name).toBe("h264");
        expect(video.pix_fmt).toBe("yuv420p");
        expect(video.width).toBe(1280);
        expect(video.height).toBe(548);
        expect(Number(media.format?.duration)).toBeLessThanOrEqual(8);
        expect(
            media.streams.filter((stream) => stream.codec_type === "audio"),
        ).toHaveLength(0);
        expectNoSourceMetadata(media);
        expectFaststart(output.path);
        expect(videoStream(inspect(output.posterPath)).width).toBe(1280);
        expect(videoStream(inspect(output.posterPath)).height).toBe(548);
    });

    it("applies a normalized crop", async () => {
        const output = await convert(
            "avatar",
            splitPath,
            join(directory, "cropped"),
            { x: 0.5, y: 0, width: 0.5, height: 1 },
        );

        const [red, , blue] = centerPixel(output.posterPath);
        expect(red).toBeLessThan(60);
        expect(blue).toBeGreaterThan(200);
    });

    it("autorotates before applying the crop", async () => {
        const rotated = await probe(rotatedPath);
        expect(rotated.width).toBe(180);
        expect(rotated.height).toBe(320);

        const output = await convert(
            "avatar",
            rotatedPath,
            join(directory, "rotated"),
            { x: 0, y: 0, width: 0.25, height: 0.125 },
        );

        // The displayed top-left is the source's right (blue) half only when
        // ffmpeg applies the display matrix before the crop filter.
        const [red, , blue] = centerPixel(output.posterPath);
        expect(red).toBeLessThan(60);
        expect(blue).toBeGreaterThan(200);
    });

    it("tone maps an HDR source to SDR BT.709", async () => {
        if (!hdrPath) {
            return;
        }

        const hdr = await probe(hdrPath);
        expect(hdr.hdr).toBe(true);

        const output = await convert("avatar", hdrPath, join(directory, "hdr"));

        const video = videoStream(inspect(output.path));
        expect(video.codec_name).toBe("h264");
        expect(video.pix_fmt).toBe("yuv420p");
        expect(video.color_transfer).toBe("bt709");
    });

    it("does not raise the frame rate above 30", async () => {
        const source = await probe(fastPath);
        expect(source.fps).toBe(60);

        const output = await convert(
            "banner",
            fastPath,
            join(directory, "fast"),
        );

        const [num, den] = (
            videoStream(inspect(output.path)).avg_frame_rate ?? "0/0"
        )
            .split("/")
            .map(Number);
        expect(num / den).toBeLessThanOrEqual(30);
    });

    it("keeps the video conversion profile unchanged", () => {
        const args = conversionArgs(
            "source.mp4",
            {
                durationMs: 1000,
                width: 320,
                height: 180,
                fps: 30,
                hdr: false,
                gif: false,
                videoStreamOrdinal: 0,
            },
            "avatar",
            "output.mp4",
            { x: 0.25, y: 0, width: 0.5, height: 1 },
        );

        expect(args.join(" ")).toBe(
            "-nostdin -hide_banner -loglevel error -protocol_whitelist file -format_whitelist mov,matroska,gif -i source.mp4 -map 0:v:0 -an -sn -dn -map_metadata -1 -map_chapters -1 -t 8 -vf crop=iw*0.5:ih*1:iw*0.25:ih*0,fps=30,scale=256:256:force_original_aspect_ratio=increase:force_divisible_by=2,crop=256:256,format=yuv420p -c:v libx264 -preset veryfast -crf 28 -maxrate 900k -bufsize 1800k -threads 2 -movflags +faststart -f mp4 -y output.mp4",
        );
    });

    it("builds the GIF conversion profile", () => {
        const args = conversionArgs(
            "source.gif",
            {
                durationMs: 1000,
                width: 64,
                height: 64,
                fps: 5,
                hdr: false,
                gif: true,
                videoStreamOrdinal: 0,
            },
            "banner",
            "output.mp4",
        );

        expect(args[args.indexOf("-preset") + 1]).toBe("medium");
        expect(args[args.indexOf("-crf") + 1]).toBe("18");
        expect(args[args.indexOf("-maxrate") + 1]).toBe("4M");
        expect(args[args.indexOf("-bufsize") + 1]).toBe("4M");
    });

    it("converts an animated GIF to a constant 50 fps avatar", async () => {
        const source = await probe(animatedGifPath);
        expect(source.gif).toBe(true);
        expect(source.durationMs).toBe(1000);
        const sourceFrames = countVideoFrames(animatedGifPath);
        expect(sourceFrames).toBe(50);

        const output = await convert(
            "avatar",
            animatedGifPath,
            join(directory, "gif-avatar"),
        );

        expect(output.size).toBeLessThanOrEqual(1024 * 1024);
        expect(output.width).toBe(256);
        expect(output.height).toBe(256);
        expect(
            Math.abs(output.durationMs - source.durationMs),
        ).toBeLessThanOrEqual(40);

        const media = inspect(output.path);
        const video = videoStream(media);
        expect(video.codec_name).toBe("h264");
        expect(video.pix_fmt).toBe("yuv420p");
        expect(video.width).toBe(256);
        expect(video.height).toBe(256);
        expect(video.avg_frame_rate).toBe("50/1");
        expect(video.color_space).toBe("bt709");
        expect(video.color_range).toBe("tv");
        expect(video.color_primaries).toBe("bt709");
        expect(video.color_transfer).toBe("bt709");
        expect(countVideoFrames(output.path)).toBe(sourceFrames);
        expectNoSourceMetadata(media);
        expectFaststart(output.path);

        expect(existsSync(output.posterPath)).toBe(true);
        const poster = videoStream(inspect(output.posterPath));
        expect(poster.width).toBe(256);
        expect(poster.height).toBe(256);
    });

    it("renders transparent GIF pixels black and keeps opaque colours", async () => {
        const output = await convert(
            "avatar",
            transparentGifPath,
            join(directory, "gif-transparent"),
        );

        const opaque = pixelAt(output.posterPath, 64, 128);
        expect(opaque[0]).toBeGreaterThan(150);
        expect(opaque[1]).toBeLessThan(60);
        expect(opaque[2]).toBeLessThan(60);

        const transparent = pixelAt(output.posterPath, 192, 128);
        expect(transparent.every((channel) => channel < 16)).toBe(true);
    });

    it("applies a normalized crop to a GIF", async () => {
        const output = await convert(
            "avatar",
            splitGifPath,
            join(directory, "gif-cropped"),
            { x: 0.5, y: 0, width: 0.5, height: 1 },
        );

        const [red, , blue] = centerPixel(output.posterPath);
        expect(red).toBeLessThan(60);
        expect(blue).toBeGreaterThan(200);
    });

    it.each([
        ["avatar", 2, 1000],
        ["banner", 2, 1000],
        ["avatar", 1000, 2],
        ["banner", 1000, 2],
        ["banner", 1, 1],
    ] as const)(
        "fills the %s slot with a %dx%d GIF",
        async (slot, width, height) => {
            const name = `${slot}-${width}x${height}`;
            const sourcePath = join(directory, `${name}.gif`);
            writeFileSync(sourcePath, redGif(width, height, 2, 10));

            const output = await convert(
                slot,
                sourcePath,
                join(directory, `gif-${name}`),
            );

            expect([output.width, output.height]).toEqual(
                slot === "avatar" ? [256, 256] : [1280, 548],
            );
            const [red, green, blue] = pixelAt(output.posterPath, 4, 4);
            expect(red).toBeGreaterThan(200);
            expect(green).toBeLessThan(60);
            expect(blue).toBeLessThan(60);
        },
    );

    it("keeps at least one pixel when a tiny GIF is cropped", async () => {
        const sourcePath = join(directory, "one-pixel.gif");
        writeFileSync(sourcePath, redGif(1, 1, 2, 10));

        const output = await convert(
            "banner",
            sourcePath,
            join(directory, "gif-one-pixel"),
            { x: 0, y: 0.285938, width: 1, height: 0.428125 },
        );

        expect([output.width, output.height]).toEqual([1280, 548]);
    });

    it.each([
        [1, 1000],
        [2, 200],
        [10, 1000],
    ])(
        "plays a GIF with %d cs delays like a browser",
        async (delay, durationMs) => {
            const sourcePath = join(directory, `delay-${delay}.gif`);
            writeFileSync(sourcePath, redGif(8, 8, 10, delay));

            const output = await convert(
                "avatar",
                sourcePath,
                join(directory, `gif-delay-${delay}`),
            );

            expect(Math.abs(output.durationMs - durationMs)).toBeLessThan(40);
        },
    );

    it("upscales a small GIF to the banner size", async () => {
        const source = await probe(singleGifPath);
        expect(source.width).toBe(64);
        expect(source.height).toBe(64);

        const output = await convert(
            "banner",
            singleGifPath,
            join(directory, "gif-banner"),
        );

        expect(output.width).toBe(1280);
        expect(output.height).toBe(548);
        expect(videoStream(inspect(output.path)).width).toBe(1280);
        expect(videoStream(inspect(output.path)).height).toBe(548);
        expect(videoStream(inspect(output.posterPath)).width).toBe(1280);
        expect(videoStream(inspect(output.posterPath)).height).toBe(548);
    });

    it("keeps noisy 8+ second GIFs within budget and cuts them to 8 seconds", async () => {
        for (const [slot, maxBytes] of [
            ["avatar", 1024 * 1024],
            ["banner", 5 * 1024 * 1024],
        ] as const) {
            const output = await convert(
                slot,
                noisyGifPath,
                join(directory, `gif-noisy-${slot}`),
            );

            expect(output.size).toBeLessThanOrEqual(maxBytes);
            expect(statSync(output.path).size).toBe(output.size);
            expect(output.durationMs).toBeLessThanOrEqual(8000);
            expect(output.durationMs).toBeGreaterThanOrEqual(7900);
            expect(
                Number(inspect(output.path).format?.duration),
            ).toBeLessThanOrEqual(8.05);
        }
    });

    it("converts a single-frame GIF to a valid MP4 and poster", async () => {
        const output = await convert(
            "avatar",
            singleGifPath,
            join(directory, "gif-single"),
        );

        expect(output.durationMs).toBeGreaterThan(0);
        expect(output.width).toBe(256);
        expect(output.height).toBe(256);
        const video = videoStream(inspect(output.path));
        expect(video.codec_name).toBe("h264");
        expect(video.pix_fmt).toBe("yuv420p");
        expect(existsSync(output.posterPath)).toBe(true);
        expect([...readFileSync(output.posterPath).subarray(0, 2)]).toEqual([
            0xff, 0xd8,
        ]);
    });

    it("fails a truncated GIF with conversion_failed", async () => {
        await expect(
            convert(
                "avatar",
                truncatedGifPath,
                join(directory, "gif-truncated"),
            ),
        ).rejects.toMatchObject({ code: "conversion_failed" });
    });

    it("rejects an output above its slot budget", () => {
        expect(() => assertWithinBudget("avatar", 1024 * 1024)).not.toThrow();
        expect(() =>
            assertWithinBudget("banner", 5 * 1024 * 1024),
        ).not.toThrow();

        const avatarError = (() => {
            try {
                assertWithinBudget("avatar", 1024 * 1024 + 1);
            } catch (error) {
                return error;
            }
        })();
        expect(avatarError).toBeInstanceOf(ProfileVideoError);
        expect(avatarError).toMatchObject({ code: "output_too_large" });

        const bannerError = (() => {
            try {
                assertWithinBudget("banner", 5 * 1024 * 1024 + 1);
            } catch (error) {
                return error;
            }
        })();
        expect(bannerError).toBeInstanceOf(ProfileVideoError);
        expect(bannerError).toMatchObject({ code: "output_too_large" });
    });
});
