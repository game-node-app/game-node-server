import "reflect-metadata";
import sharp from "sharp";
import { IsNull, MoreThan } from "typeorm";
import { ConfigService } from "@nestjs/config";
import { AppDataSource } from "../data-source";
import { Capture } from "../src/captures/entities/capture.entity";
import {
    CAPTURE_PREVIEW_EXTENSION,
    CAPTURE_PREVIEW_MIME_TYPE,
    CapturesImageService,
} from "../src/captures/captures-image.service";
import { UploadService } from "../src/upload/upload.service";
import { ImageCompressorService } from "../src/upload/image-compressor/image-compressor.service";

/**
 * One-off backfill: stores the link-preview JPEG for captures uploaded before previews existed.
 * Safe to re-run; it only touches rows whose `previewStorageKey` is still NULL.
 */
export async function capturePreviewsCommand() {
    await AppDataSource.initialize();
    const repository = AppDataSource.getRepository(Capture);
    const uploads = new UploadService(
        new ConfigService(),
        new ImageCompressorService(),
    );
    const images = new CapturesImageService();
    let created = 0;
    let failed = 0;
    // Keyset over ids so a capture that keeps failing is not retried forever.
    let lastId = "";
    try {
        for (;;) {
            const batch = await repository.find({
                select: { id: true, profileUserId: true, storageKey: true },
                where: { previewStorageKey: IsNull(), id: MoreThan(lastId) },
                order: { id: "ASC" },
                take: 50,
            });
            if (batch.length === 0) break;

            for (const capture of batch) {
                lastId = capture.id;
                try {
                    if (!capture.storageKey) continue;
                    const source = await uploads.read(capture.storageKey);
                    const preview = await images.createPreview(
                        sharp(source).rotate(),
                    );
                    const stored = await uploads.saveBuffer(
                        capture.profileUserId,
                        preview,
                        CAPTURE_PREVIEW_MIME_TYPE,
                        CAPTURE_PREVIEW_EXTENSION,
                    );
                    await repository.update(
                        { id: capture.id },
                        { previewStorageKey: stored.fileNameWithExtension },
                    );
                    created++;
                } catch (error) {
                    failed++;
                    console.error(`Capture ${capture.id}: ${error}`);
                }
            }
        }
    } finally {
        await AppDataSource.destroy();
    }
    return { created, failed };
}

if (require.main === module)
    capturePreviewsCommand()
        .then((result) => console.log(JSON.stringify(result)))
        .catch((error) => {
            console.error(error instanceof Error ? error.message : error);
            process.exitCode = 1;
        });
