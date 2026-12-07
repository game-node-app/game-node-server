import { BadRequestException } from "@nestjs/common";
import sharp from "sharp";
import {
    ImageCompressorService,
    MAX_IMAGE_PIXELS,
} from "./image-compressor.service";

const solidJpeg = (width: number, height: number) =>
    sharp({
        create: { width, height, channels: 3, background: "#000" },
    })
        .jpeg({ quality: 10 })
        .toBuffer();

describe("ImageCompressorService", () => {
    const service = new ImageCompressorService();

    it("rejects images over the pixel cap before decoding them", async () => {
        const side = Math.ceil(Math.sqrt(MAX_IMAGE_PIXELS)) + 1;
        const buffer = await solidJpeg(side, side);

        await expect(service.compress(buffer)).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });

    it("re-encodes images within the cap", async () => {
        const buffer = await solidJpeg(64, 64);

        const output = await service.compress(buffer);

        expect((await sharp(output).metadata()).format).toBe("jpeg");
    });

    it("rejects SVG uploads with 400", async () => {
        const svg = Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><script>alert(1)</script></svg>',
        );

        await expect(service.compressWithFormat(svg)).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });

    it("rejects undecodable non-image content with 400", async () => {
        const html = Buffer.from("<html><script>alert(1)</script></html>");

        await expect(service.compressWithFormat(html)).rejects.toBeInstanceOf(
            BadRequestException,
        );
    });

    it("accepts safe raster formats and reports the decoded format", async () => {
        const webp = await sharp({
            create: { width: 8, height: 8, channels: 3, background: "#000" },
        })
            .webp()
            .toBuffer();

        const result = await service.compressWithFormat(webp);

        expect(result.format).toBe("webp");
        expect(result.buffer).toEqual(webp);
    });
});
