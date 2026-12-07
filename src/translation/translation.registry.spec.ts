import { CaptureAlbumItem } from "../captures/entities/capture-album-item.entity";
import { CaptureAlbum } from "../captures/entities/capture-album.entity";
import { CaptureComment } from "../captures/entities/capture-comment.entity";
import { Capture } from "../captures/entities/capture.entity";
import {
    ContentTranslationSourceType,
    TRANSLATION_SOURCES,
} from "./translation.registry";

describe("translation registry", () => {
    it("maps every capture source to its text and FK columns", () => {
        expect(
            TRANSLATION_SOURCES[ContentTranslationSourceType.CAPTURE_CAPTION],
        ).toMatchObject({
            entity: Capture,
            textColumn: "caption",
            fkColumn: "captureId",
            idColumn: "id",
        });
        expect(
            TRANSLATION_SOURCES[ContentTranslationSourceType.CAPTURE_COMMENT],
        ).toMatchObject({
            entity: CaptureComment,
            textColumn: "content",
            fkColumn: "captureCommentId",
            idColumn: "id",
        });
        expect(
            TRANSLATION_SOURCES[
                ContentTranslationSourceType.CAPTURE_ALBUM_INTRO
            ],
        ).toMatchObject({
            entity: CaptureAlbum,
            textColumn: "intro",
            fkColumn: "captureAlbumId",
            idColumn: "id",
        });
        expect(
            TRANSLATION_SOURCES[
                ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE
            ],
        ).toMatchObject({
            entity: CaptureAlbumItem,
            textColumn: "narrativeText",
            fkColumn: "captureAlbumItemId",
            idColumn: "id",
        });
    });

    it("exposes the capture source types as snake_case enum values", () => {
        expect(ContentTranslationSourceType.CAPTURE_CAPTION).toBe(
            "capture_caption",
        );
        expect(ContentTranslationSourceType.CAPTURE_COMMENT).toBe(
            "capture_comment",
        );
        expect(ContentTranslationSourceType.CAPTURE_ALBUM_INTRO).toBe(
            "capture_album_intro",
        );
        expect(ContentTranslationSourceType.CAPTURE_ALBUM_ITEM_NARRATIVE).toBe(
            "capture_album_item_narrative",
        );
    });
});
