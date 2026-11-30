import sharp from "sharp";
import { DAILY_ARTWORK_CROPS, DAILY_COVER_LEVELS } from "./daily.constants";
import type { DailyImageKind } from "./daily-image-token";

const COVER_GRID_W = 60;
const COVER_GRID_H = 80;
const ARTWORK_SAMPLE_SIZE = 16;
const COVER_OUTPUT_WIDTH = 400;
const ARTWORK_OUTPUT_WIDTH = 960;

export interface DailyImageCrop {
    fx: number;
    fy: number;
    cx: number;
    cy: number;
    scale: number;
}

function hashSeed(input: string): number {
    let h = 2166136261;
    for (let i = 0; i < input.length; i++) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Picks 6 spatially diverse cover crops moving from outer edges inward while
 * skipping flat dark margins and avoiding title bands / high-frequency lettering.
 */
export async function pickCoverCrops(
    source: Buffer,
    seed: number | string = 0,
): Promise<DailyImageCrop[]> {
    const { data, info } = await sharp(source)
        .resize(COVER_GRID_W, COVER_GRID_H, { fit: "fill" })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

    const pixels = COVER_GRID_W * COVER_GRID_H;
    const lum = new Float32Array(pixels);
    const sat = new Float32Array(pixels);
    for (let i = 0; i < pixels; i++) {
        const r = data[i * info.channels];
        const g = data[i * info.channels + 1];
        const b = data[i * info.channels + 2];
        lum[i] = 0.299 * r + 0.587 * g + 0.114 * b;
        const max = Math.max(r, g, b);
        const min = Math.min(r, g, b);
        sat[i] = max > 0 ? (max - min) / max : 0;
    }

    const regionStats = (
        fx0: number,
        fy0: number,
        fx1: number,
        fy1: number,
    ) => {
        const x0 = Math.max(0, Math.floor(fx0 * COVER_GRID_W));
        const y0 = Math.max(0, Math.floor(fy0 * COVER_GRID_H));
        const x1 = Math.min(
            COVER_GRID_W,
            Math.max(x0 + 1, Math.ceil(fx1 * COVER_GRID_W)),
        );
        const y1 = Math.min(
            COVER_GRID_H,
            Math.max(y0 + 1, Math.ceil(fy1 * COVER_GRID_H)),
        );

        let sum = 0;
        let sumSq = 0;
        let satSum = 0;
        let edgeSum = 0;
        let horizFlips = 0;
        let sharpEdges = 0;
        let textured = 0;
        let blankWhite = 0;
        let blankBlack = 0;
        let brightLowSat = 0;
        let darkCount = 0;
        let n = 0;

        for (let y = y0; y < y1; y++) {
            let prevSign = 0;
            for (let x = x0; x < x1; x++) {
                const idx = y * COVER_GRID_W + x;
                const l = lum[idx];
                const s = sat[idx];
                sum += l;
                sumSq += l * l;
                satSum += s;
                if (l > 240 && s < 0.08) blankWhite++;
                if (l < 16) blankBlack++;
                if (l > 200 && s < 0.3) brightLowSat++;
                if (l < 35) darkCount++;
                let localGrad = 0;
                if (x + 1 < x1) {
                    const dx = lum[idx + 1] - l;
                    const adx = Math.abs(dx);
                    edgeSum += adx;
                    localGrad += adx;
                    if (adx > 55) sharpEdges++;
                    if (adx > 30) {
                        const sign = dx > 0 ? 1 : -1;
                        if (prevSign !== 0 && sign !== prevSign) horizFlips++;
                        prevSign = sign;
                    }
                }
                if (y + 1 < y1) {
                    const ady = Math.abs(lum[idx + COVER_GRID_W] - l);
                    edgeSum += ady;
                    localGrad += ady;
                    if (ady > 55) sharpEdges++;
                }
                if (localGrad >= 8) textured++;
                n++;
            }
        }

        const mean = sum / n;
        const std = Math.sqrt(Math.max(0, sumSq / n - mean * mean));
        const edge = edgeSum / n;
        const sharpRatio = sharpEdges / (n * 2);
        const flipRatio = horizFlips / n;
        const detailRatio = textured / n;
        const blankRatio = Math.max(blankWhite, blankBlack) / n;
        const meanSat = satSum / n;
        const whiteRatio = brightLowSat / n;
        const darkRatio = darkCount / n;

        // Text has rapid alternating horizontal strokes; solid dark-on-white art does not.
        const textRisk =
            (sharpRatio > 0.07 ? sharpRatio * 4.5 : 0) +
            (flipRatio > 0.05 ? flipRatio * 5.0 : 0) +
            (flipRatio >= 0.04 && whiteRatio > 0.05 && darkRatio > 0.12
                ? 1.1
                : 0);

        const topOverlap =
            Math.max(0, Math.min(fy1, 0.2) - fy0) / Math.max(0.01, fy1 - fy0);
        const botOverlap =
            Math.max(0, fy1 - Math.max(fy0, 0.72)) / Math.max(0.01, fy1 - fy0);
        return {
            std,
            edge,
            detailRatio,
            blankRatio,
            meanSat,
            textRisk,
            titleBandOverlap: topOverlap + botOverlap,
        };
    };

    const rng = mulberry32(typeof seed === "number" ? seed : hashSeed(seed));
    const picked: DailyImageCrop[] = [];
    // All cover levels share the same fixed zoom scale; compute the 120 grid cells once per scale.
    type CellBase = DailyImageCrop & {
        alive: boolean;
        baseScore: number;
        dist: number;
        textRisk: number;
        titleBandOverlap: number;
    };
    const cellsByScale = new Map<number, CellBase[]>();
    const getCells = (scale: number): CellBase[] => {
        const cached = cellsByScale.get(scale);
        if (cached) return cached;
        const cells: CellBase[] = [];
        for (let gx = 0; gx < 10; gx++) {
            for (let gy = 0; gy < 12; gy++) {
                const fx = (gx / 9) * (1 - scale);
                const fy = (gy / 11) * (1 - scale);
                const cx = fx + scale / 2;
                const cy = fy + scale / 2;
                const st = regionStats(fx, fy, fx + scale, fy + scale);
                const alive =
                    (st.std >= 11 || st.edge >= 6.5) &&
                    st.blankRatio < 0.72 &&
                    st.detailRatio >= 0.14;
                const dist = Math.hypot(cx - 0.5, cy - 0.43);
                const artBonus =
                    Math.min(st.std, 28) * 0.35 +
                    Math.min(st.edge, 14) * 0.45 +
                    Math.min(st.detailRatio, 0.65) * 28 +
                    st.meanSat * 10;
                const blankPenalty = Math.max(0, st.blankRatio - 0.5) * 140;
                cells.push({
                    fx,
                    fy,
                    cx,
                    cy,
                    scale,
                    alive,
                    baseScore: (alive ? 60 + artBonus : -100) - blankPenalty,
                    dist,
                    textRisk: st.textRisk,
                    titleBandOverlap: st.titleBandOverlap,
                });
            }
        }
        cellsByScale.set(scale, cells);
        return cells;
    };

    for (let lvl = 0; lvl < DAILY_COVER_LEVELS.length; lvl++) {
        const { crop: scale, targetDist, minDist } = DAILY_COVER_LEVELS[lvl];
        const textWeight = lvl < 4 ? 42 : lvl === 4 ? 30 : 22;
        const bandWeight = lvl < 4 ? 42 : lvl === 4 ? 28 : 18;
        const candidates = getCells(scale).map((cell) => {
            const ringPenalty = Math.abs(cell.dist - targetDist) * 75;
            const spreadBonus =
                picked.length > 0
                    ? Math.min(
                          Math.min(
                              ...picked.map((p) =>
                                  Math.hypot(p.cx - cell.cx, p.cy - cell.cy),
                              ),
                          ),
                          0.45,
                      ) * 28
                    : 0;
            const score =
                cell.baseScore -
                ringPenalty -
                cell.textRisk * textWeight -
                cell.titleBandOverlap * bandWeight +
                spreadBonus +
                rng() * 6;
            return { ...cell, score };
        });

        // Prefer alive crops that satisfy full spacing, then tighter spacing, before ever falling back to margins.
        const pickBest = (
            onlyAlive: boolean,
            requiredDist: number,
        ): (DailyImageCrop & { alive: boolean; score: number }) | null => {
            let winner:
                | (DailyImageCrop & { alive: boolean; score: number })
                | null = null;
            for (const c of candidates) {
                if (onlyAlive && !c.alive) continue;
                if (
                    requiredDist > 0 &&
                    picked.some(
                        (p) =>
                            Math.hypot(p.cx - c.cx, p.cy - c.cy) < requiredDist,
                    )
                )
                    continue;
                if (!winner || c.score > winner.score) winner = c;
            }
            return winner;
        };

        const best =
            pickBest(true, minDist) ??
            pickBest(true, minDist * 0.55) ??
            pickBest(true, 0.08) ??
            pickBest(false, minDist) ??
            pickBest(false, 0)!;

        picked.push({
            fx: best.fx,
            fy: best.fy,
            cx: best.cx,
            cy: best.cy,
            scale: best.scale,
        });
    }

    return picked;
}

/**
 * Picks an off-center outer-quadrant focal point with rich detail so macro
 * artwork zoom-out starts on an intriguing detail instead of the center subject.
 */
export async function findArtworkAnchor(
    source: Buffer,
): Promise<{ cx: number; cy: number }> {
    const { data } = await sharp(source)
        .resize(ARTWORK_SAMPLE_SIZE, ARTWORK_SAMPLE_SIZE, { fit: "fill" })
        .removeAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });

    const xs = [0.25, 0.75];
    const ys = [0.3, 0.7];
    let best = { cx: 0.25, cy: 0.3, score: -1 };

    for (const cy of ys) {
        for (const cx of xs) {
            const x0 = Math.max(0, Math.round(cx * ARTWORK_SAMPLE_SIZE) - 2);
            const x1 = Math.min(
                ARTWORK_SAMPLE_SIZE - 1,
                Math.round(cx * ARTWORK_SAMPLE_SIZE) + 2,
            );
            const y0 = Math.max(0, Math.round(cy * ARTWORK_SAMPLE_SIZE) - 2);
            const y1 = Math.min(
                ARTWORK_SAMPLE_SIZE - 1,
                Math.round(cy * ARTWORK_SAMPLE_SIZE) + 2,
            );
            let count = 0;
            let sumL = 0;
            let sumL2 = 0;
            let sumSat = 0;
            for (let y = y0; y <= y1; y++) {
                for (let x = x0; x <= x1; x++) {
                    const i = (y * ARTWORK_SAMPLE_SIZE + x) * 3;
                    const r = data[i];
                    const g = data[i + 1];
                    const b = data[i + 2];
                    const l = 0.299 * r + 0.587 * g + 0.114 * b;
                    sumL += l;
                    sumL2 += l * l;
                    sumSat += Math.max(r, g, b) - Math.min(r, g, b);
                    count++;
                }
            }
            const mean = sumL / count;
            const std = Math.sqrt(Math.max(0, sumL2 / count - mean * mean));
            const score = std + (sumSat / count) * 0.8;
            if (score > best.score) best = { cx, cy, score };
        }
    }
    return { cx: best.cx, cy: best.cy };
}

/**
 * Renders a daily hint image with no blur or pixelation:
 * - cover: 6 distinct fixed-zoom crops moving edge -> center (L1-L2 grayscale)
 * - artwork: clean macro zoom-out anchored on an off-center detail quadrant
 */
export async function renderDailyImage(
    source: Buffer,
    kind: DailyImageKind,
    level: number | "full",
    seed: number | string = 0,
): Promise<Buffer> {
    if (level === "full") return sharp(source).webp({ effort: 2 }).toBuffer();

    const { width, height } = await sharp(source).metadata();
    if (!width || !height) return sharp(source).webp({ effort: 2 }).toBuffer();

    if (kind === "cover") {
        const config = DAILY_COVER_LEVELS[level];
        const crop = (await pickCoverCrops(source, seed))[level];
        const cropW = Math.max(1, Math.round(width * crop.scale));
        const cropH = Math.max(1, Math.round(height * crop.scale));
        const left = Math.max(
            0,
            Math.min(width - cropW, Math.round(crop.fx * width)),
        );
        const top = Math.max(
            0,
            Math.min(height - cropH, Math.round(crop.fy * height)),
        );
        const outHeight = Math.max(
            1,
            Math.round((COVER_OUTPUT_WIDTH * height) / width),
        );

        let pipeline = sharp(source)
            .extract({ left, top, width: cropW, height: cropH })
            .resize({
                width: COVER_OUTPUT_WIDTH,
                height: outHeight,
                fit: "fill",
            });
        if (config.grayscale) pipeline = pipeline.grayscale();
        return pipeline.webp({ effort: 2 }).toBuffer();
    }

    const scale = DAILY_ARTWORK_CROPS[level];
    const anchor = await findArtworkAnchor(source);
    const cropW = Math.max(1, Math.round(width * scale));
    const cropH = Math.max(1, Math.round(height * scale));
    const left = Math.max(
        0,
        Math.min(width - cropW, Math.round(anchor.cx * width - cropW / 2)),
    );
    const top = Math.max(
        0,
        Math.min(height - cropH, Math.round(anchor.cy * height - cropH / 2)),
    );
    const outHeight = Math.max(
        1,
        Math.round((ARTWORK_OUTPUT_WIDTH * height) / width),
    );

    return sharp(source)
        .extract({ left, top, width: cropW, height: cropH })
        .resize({ width: ARTWORK_OUTPUT_WIDTH, height: outHeight, fit: "fill" })
        .webp({ effort: 2 })
        .toBuffer();
}
