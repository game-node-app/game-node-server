import { BadRequestException, Injectable } from "@nestjs/common";
import sharp from "sharp";

// Fits a 50 MP phone photo; a tiny file with huge dimensions decodes to gigabytes when re-encoded.
export const MAX_IMAGE_PIXELS = 50_000_000;

export const ALLOWED_IMAGE_FORMATS = {
    jpeg: { extension: "jpeg", contentType: "image/jpeg" },
    png: { extension: "png", contentType: "image/png" },
    webp: { extension: "webp", contentType: "image/webp" },
    gif: { extension: "gif", contentType: "image/gif" },
} as const;

export type AllowedImageFormat = keyof typeof ALLOWED_IMAGE_FORMATS;

function isAllowedImageFormat(
    format: string | undefined,
): format is AllowedImageFormat {
    return format !== undefined && format in ALLOWED_IMAGE_FORMATS;
}

@Injectable()
export class ImageCompressorService {
    async compress(buffer: Buffer): Promise<Buffer> {
        return (await this.compressWithFormat(buffer)).buffer;
    }

    async compressWithFormat(
        buffer: Buffer,
    ): Promise<{ buffer: Buffer; format: AllowedImageFormat }> {
        const image = sharp(buffer);
        let metadata: sharp.Metadata;
        try {
            metadata = await image.metadata();
        } catch {
            throw new BadRequestException("Unsupported or invalid image.");
        }
        if (!isAllowedImageFormat(metadata.format)) {
            throw new BadRequestException("Unsupported image format.");
        }
        if ((metadata.width ?? 0) * (metadata.height ?? 0) > MAX_IMAGE_PIXELS) {
            throw new BadRequestException("Image dimensions are too large.");
        }

        const format = metadata.format;
        switch (format) {
            case "jpeg":
                return {
                    format,
                    buffer: await image
                        .jpeg({
                            mozjpeg: true,
                            quality: 80,
                        })
                        .toBuffer(),
                };
            case "png":
                return {
                    format,
                    buffer: await image
                        .png({
                            compressionLevel: 5,
                        })
                        .toBuffer(),
                };

            default:
                return { format, buffer };
        }
    }
}
