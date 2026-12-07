import { BadRequestException } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { PutObjectCommand } from "@aws-sdk/client-s3";
import sharp from "sharp";
import { UploadService } from "./upload.service";
import { ImageCompressorService } from "./image-compressor/image-compressor.service";

describe("UploadService", () => {
    const config = {
        getOrThrow: (key: string) =>
            key === "S3_ENDPOINT" ? "http://localhost:9000" : "test-value",
    } as ConfigService;

    function createService() {
        const service = new UploadService(config, new ImageCompressorService());
        const send = jest.fn<Promise<unknown>, [PutObjectCommand]>(
            async () => ({}),
        );
        (service as unknown as { client: { send: typeof send } }).client = {
            send,
        };
        return { service, send };
    }

    it("derives S3 extension and ContentType from decoded bytes, ignoring spoofed client MIME types", async () => {
        const { service, send } = createService();
        const png = await sharp({
            create: { width: 4, height: 4, channels: 3, background: "#fff" },
        })
            .png()
            .toBuffer();

        const saved = await service.save("user-1", {
            buffer: png,
            mimetype: "text/html; x=image",
        } as Express.Multer.File);

        expect(saved.fileExt).toBe("png");
        expect(saved.contentType).toBe("image/png");
        expect(saved.fileNameWithExtension).toMatch(/^[a-f0-9]{32}\.png$/);
        expect(send).toHaveBeenCalledTimes(1);
        const command = send.mock.calls[0][0] as PutObjectCommand;
        expect(command.input.Key).toBe(saved.fileNameWithExtension);
        expect(command.input.ContentType).toBe("image/png");
    });

    it("rejects SVG payloads disguised with a raster MIME type before uploading to S3", async () => {
        const { service, send } = createService();
        const svg = Buffer.from(
            '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><script>alert(1)</script></svg>',
        );

        await expect(
            service.save("user-1", {
                buffer: svg,
                mimetype: "image/png",
            } as Express.Multer.File),
        ).rejects.toBeInstanceOf(BadRequestException);

        expect(send).not.toHaveBeenCalled();
    });
});
