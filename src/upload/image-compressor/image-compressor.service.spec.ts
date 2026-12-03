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
});
