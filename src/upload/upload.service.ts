import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import {
    DeleteObjectCommand,
    GetObjectCommand,
    PutObjectCommand,
    S3Client,
} from "@aws-sdk/client-s3";
import crypto from "crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import mimetype from "mime-types";
import {
    ALLOWED_IMAGE_FORMATS,
    ImageCompressorService,
} from "./image-compressor/image-compressor.service";

@Injectable()
export class UploadService {
    private logger = new Logger(UploadService.name);
    private client: S3Client;
    private readonly BUCKET_NAME = "gamenode-user-uploads";

    constructor(
        configService: ConfigService,
        private readonly imageCompressorService: ImageCompressorService,
    ) {
        const endpoint = configService.getOrThrow<string>("S3_ENDPOINT");
        this.client = new S3Client({
            region: "auto",
            endpoint: endpoint,
            credentials: {
                accessKeyId:
                    configService.getOrThrow<string>("S3_ACCESS_KEY_ID"),
                secretAccessKey: configService.getOrThrow<string>(
                    "S3_SECRET_ACCESS_KEY",
                ),
            },
            requestChecksumCalculation: "WHEN_REQUIRED",
            responseChecksumValidation: "WHEN_REQUIRED",
            forcePathStyle: endpoint.includes("localhost"),
        });
    }

    async save(userId: string, file: Express.Multer.File) {
        const { buffer: compressedBuffer, format } =
            await this.imageCompressorService.compressWithFormat(file.buffer);
        // Derive extension and Content-Type from the decoded bytes, never from the client's MIME header.
        const { extension: fileExt, contentType } =
            ALLOWED_IMAGE_FORMATS[format];
        const fileName = crypto.randomBytes(16).toString("hex");
        const fileNameWithExtension = `${fileName}.${fileExt}`;

        const command = new PutObjectCommand({
            Bucket: this.BUCKET_NAME,
            Body: compressedBuffer,
            Key: fileNameWithExtension,
            ContentType: contentType,
            Metadata: {
                userId: userId,
            },
        });

        await this.client.send(command);

        return {
            fileNameWithExtension: fileNameWithExtension,
            fileName,
            fileExt,
            contentType,
        } as const;
    }

    /**
     * Stores an already-processed buffer (e.g. a capture's WebP rendition) without recompressing it.
     */
    async saveBuffer(
        userId: string,
        buffer: Buffer,
        contentType: string,
        extension?: string,
        cacheControl = "public, max-age=31536000, immutable",
    ) {
        const fileName = crypto.randomBytes(16).toString("hex");
        const fileExt = extension || mimetype.extension(contentType) || "webp";
        const fileNameWithExtension = `${fileName}.${fileExt}`;

        const command = new PutObjectCommand({
            Bucket: this.BUCKET_NAME,
            Body: buffer,
            Key: fileNameWithExtension,
            ContentType: contentType,
            CacheControl: cacheControl,
            Metadata: {
                userId: userId,
            },
        });

        await this.client.send(command);

        return {
            fileNameWithExtension: fileNameWithExtension,
            fileName,
            fileExt,
        } as const;
    }

    async saveStoredFile(userId: string, path: string, contentType: string) {
        const fileName = crypto.randomBytes(16).toString("hex");
        const fileExt = mimetype.extension(contentType) || "bin";
        const fileNameWithExtension = `${fileName}.${fileExt}`;

        const command = new PutObjectCommand({
            Bucket: this.BUCKET_NAME,
            Body: createReadStream(path),
            ContentLength: (await stat(path)).size,
            Key: fileNameWithExtension,
            ContentType: contentType,
            CacheControl: "public, max-age=31536000, immutable",
            Metadata: {
                userId: userId,
            },
        });

        await this.client.send(command);

        return {
            fileNameWithExtension: fileNameWithExtension,
            fileName,
            fileExt,
        } as const;
    }

    async read(key: string): Promise<Buffer> {
        const response = await this.client.send(
            new GetObjectCommand({ Bucket: this.BUCKET_NAME, Key: key }),
        );
        return Buffer.from(await response.Body!.transformToByteArray());
    }

    async delete(key: string) {
        await this.client.send(
            new DeleteObjectCommand({
                Bucket: this.BUCKET_NAME,
                Key: key,
            }),
        );
    }
}
