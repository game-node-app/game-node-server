import { BadRequestException, Injectable } from "@nestjs/common";
import sharp from "sharp";

// Fits a 50 MP phone photo; a tiny file with huge dimensions decodes to gigabytes when re-encoded.
export const MAX_IMAGE_PIXELS = 50_000_000;

@Injectable()
export class ImageCompressorService {
    async compress(buffer: Buffer): Promise<Buffer> {
        const image = sharp(buffer);
        const metadata = await image.metadata();
        if ((metadata.width ?? 0) * (metadata.height ?? 0) > MAX_IMAGE_PIXELS) {
            throw new BadRequestException("Image dimensions are too large.");
        }

        switch (metadata.format) {
            case "jpeg":
                return await image
                    .jpeg({
                        mozjpeg: true,
                        quality: 80,
                    })
                    .toBuffer();
            case "png":
                return await image
                    .png({
                        compressionLevel: 5,
                    })
                    .toBuffer();

            default:
                return buffer;
        }
    }
}
