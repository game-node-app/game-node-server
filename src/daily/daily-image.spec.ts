import sharp from "sharp";
import {
    findArtworkAnchor,
    pickCoverCrops,
    renderDailyImage,
} from "./daily-image";

/** Generates a synthetic image with a colorful patch over a dark canvas. */
async function makeFixture(
    width: number,
    height: number,
    blocks: {
        left: number;
        top: number;
        width: number;
        height: number;
        color?: { r: number; g: number; b: number };
    }[],
): Promise<Buffer> {
    const composites = await Promise.all(
        blocks.map(async (block) => ({
            input: await sharp({
                create: {
                    width: block.width,
                    height: block.height,
                    channels: 3,
                    background: block.color ?? { r: 230, g: 110, b: 20 },
                },
            })
                .png()
                .toBuffer(),
            left: block.left,
            top: block.top,
        })),
    );

    return sharp({
        create: {
            width,
            height,
            channels: 3,
            background: { r: 10, g: 10, b: 12 },
        },
    })
        .composite(composites)
        .png()
        .toBuffer();
}

/** Measures mean channel spread (max - min per pixel) to distinguish grayscale vs color. */
async function meanChroma(buf: Buffer): Promise<number> {
    const { data, info } = await sharp(buf)
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    let sum = 0;
    const pixels = info.width * info.height;
    for (let i = 0; i < pixels; i++) {
        const r = data[i * 3];
        const g = data[i * 3 + 1];
        const b = data[i * 3 + 2];
        sum += Math.max(r, g, b) - Math.min(r, g, b);
    }
    return sum / pixels;
}

describe("daily image rendering", () => {
    it("picks 6 deterministic, spatially distinct cover crops moving edge to center", async () => {
        // Multi-colored patches spanning periphery and center so every ring has detail
        const cover = await makeFixture(528, 704, [
            {
                left: 20,
                top: 150,
                width: 120,
                height: 140,
                color: { r: 40, g: 160, b: 230 },
            },
            {
                left: 390,
                top: 160,
                width: 120,
                height: 140,
                color: { r: 220, g: 90, b: 40 },
            },
            {
                left: 40,
                top: 380,
                width: 140,
                height: 130,
                color: { r: 80, g: 200, b: 120 },
            },
            {
                left: 360,
                top: 380,
                width: 140,
                height: 130,
                color: { r: 210, g: 180, b: 50 },
            },
            {
                left: 190,
                top: 240,
                width: 160,
                height: 180,
                color: { r: 190, g: 60, b: 200 },
            },
        ]);

        const cropsA = await pickCoverCrops(cover, "p:42");
        const cropsB = await pickCoverCrops(cover, "p:42");

        expect(cropsA).toHaveLength(6);
        expect(cropsA).toEqual(cropsB);

        // Crops should be spatially spread apart rather than repeating the same box
        for (let i = 0; i < cropsA.length; i++) {
            for (let j = i + 1; j < cropsA.length; j++) {
                const dist = Math.hypot(
                    cropsA[i].cx - cropsA[j].cx,
                    cropsA[i].cy - cropsA[j].cy,
                );
                expect(dist).toBeGreaterThanOrEqual(0.15);
            }
        }

        // First clue starts closer to the outer edge than the final clue
        const dist0 = Math.hypot(cropsA[0].cx - 0.5, cropsA[0].cy - 0.43);
        const dist5 = Math.hypot(cropsA[5].cx - 0.5, cropsA[5].cy - 0.43);
        expect(dist0).toBeGreaterThan(dist5);
    });

    it("renders cover L1-L2 in grayscale, L3-L6 in color, and full at native size", async () => {
        const cover = await makeFixture(528, 704, [
            {
                left: 0,
                top: 140,
                width: 528,
                height: 420,
                color: { r: 230, g: 70, b: 20 },
            },
            {
                left: 120,
                top: 220,
                width: 280,
                height: 260,
                color: { r: 30, g: 140, b: 240 },
            },
        ]);

        const level0 = await renderDailyImage(cover, "cover", 0, "p:7");
        const level1 = await renderDailyImage(cover, "cover", 1, "p:7");
        const level2 = await renderDailyImage(cover, "cover", 2, "p:7");
        const level5 = await renderDailyImage(cover, "cover", 5, "p:7");
        const full = await renderDailyImage(cover, "cover", "full", "p:7");

        expect(await sharp(level0).metadata()).toMatchObject({
            format: "webp",
            width: 400,
        });
        expect(await sharp(full).metadata()).toMatchObject({
            format: "webp",
            width: 528,
            height: 704,
        });
        // L1-L2 desaturated, L3 & L6 preserve color
        expect(await meanChroma(level0)).toBeLessThan(3);
        expect(await meanChroma(level1)).toBeLessThan(3);
        expect(await meanChroma(level2)).toBeGreaterThan(30);
        expect(await meanChroma(level5)).toBeGreaterThan(30);
        expect(level0.equals(level1)).toBe(false);
    });

    it("avoids empty white margins on minimalist covers", async () => {
        // Pure-white cover with a thin red top bar and a central subject (like Hitman Go)
        const topBar = await sharp({
            create: {
                width: 528,
                height: 40,
                channels: 3,
                background: { r: 210, g: 30, b: 30 },
            },
        })
            .png()
            .toBuffer();
        const subject = await sharp({
            create: {
                width: 140,
                height: 260,
                channels: 3,
                background: { r: 35, g: 38, b: 42 },
            },
        })
            .png()
            .toBuffer();
        const tie = await sharp({
            create: {
                width: 24,
                height: 120,
                channels: 3,
                background: { r: 190, g: 20, b: 25 },
            },
        })
            .png()
            .toBuffer();
        const cover = await sharp({
            create: {
                width: 528,
                height: 704,
                channels: 3,
                background: { r: 252, g: 252, b: 252 },
            },
        })
            .composite([
                { input: topBar, left: 0, top: 0 },
                { input: subject, left: 194, top: 200 },
                { input: tie, left: 252, top: 260 },
            ])
            .png()
            .toBuffer();

        const crops = await pickCoverCrops(cover, "p:107");
        // Every crop should stay near the central subject rather than empty white sides
        for (const crop of crops) {
            expect(crop.cx).toBeGreaterThan(0.25);
            expect(crop.cx).toBeLessThan(0.75);
        }
    });

    it("anchors artwork on the richest outer quadrant and zooms out cleanly", async () => {
        const artwork = await makeFixture(1280, 720, [
            {
                left: 840,
                top: 420,
                width: 280,
                height: 200,
                color: { r: 240, g: 130, b: 30 },
            },
        ]);

        const anchor = await findArtworkAnchor(artwork);
        expect(anchor).toEqual({ cx: 0.75, cy: 0.7 });

        const art0 = await renderDailyImage(artwork, "artwork", 0);
        const art5 = await renderDailyImage(artwork, "artwork", 5);
        expect(await sharp(art0).metadata()).toMatchObject({
            format: "webp",
            width: 960,
            height: 540,
        });
        expect(art0.equals(art5)).toBe(false);
    });
});
