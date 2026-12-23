const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawnSync } = require("node:child_process");
const zlib = require("node:zlib");

const outputDirectory = __dirname;
const sourcePath = path.join(outputDirectory, "app-icon.svg");
const iconSizes = [16, 24, 32, 48, 64, 128, 256, 512];

function findEdge() {
    const candidates = [
        process.env.EDGE_PATH,
        process.env["ProgramFiles(x86)"] &&
            path.join(
                process.env["ProgramFiles(x86)"],
                "Microsoft",
                "Edge",
                "Application",
                "msedge.exe",
            ),
        process.env.ProgramFiles &&
            path.join(
                process.env.ProgramFiles,
                "Microsoft",
                "Edge",
                "Application",
                "msedge.exe",
            ),
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    ].filter(Boolean);
    return candidates.find((candidate) => fs.existsSync(candidate));
}

function assertPngSize(data, expectedSize) {
    const pngSignature = "89504e470d0a1a0a";
    if (data.subarray(0, 8).toString("hex") !== pngSignature) {
        throw new Error(`渲染结果不是 PNG：${expectedSize}px`);
    }
    const width = data.readUInt32BE(16);
    const height = data.readUInt32BE(20);
    if (width !== expectedSize || height !== expectedSize) {
        throw new Error(
            `渲染尺寸错误：期望 ${expectedSize}×${expectedSize}，实际 ${width}×${height}`,
        );
    }
}

function paethPredictor(left, above, upperLeft) {
    const estimate = left + above - upperLeft;
    const leftDistance = Math.abs(estimate - left);
    const aboveDistance = Math.abs(estimate - above);
    const upperLeftDistance = Math.abs(estimate - upperLeft);
    if (leftDistance <= aboveDistance && leftDistance <= upperLeftDistance) {
        return left;
    }
    return aboveDistance <= upperLeftDistance ? above : upperLeft;
}

function decodeRgbaPng(data) {
    assertPngSize(data, data.readUInt32BE(16));
    const idatChunks = [];
    let width = 0;
    let height = 0;
    let position = 8;

    while (position < data.length) {
        const length = data.readUInt32BE(position);
        const type = data.toString("ascii", position + 4, position + 8);
        const chunkData = data.subarray(position + 8, position + 8 + length);
        if (type === "IHDR") {
            width = chunkData.readUInt32BE(0);
            height = chunkData.readUInt32BE(4);
            if (
                chunkData[8] !== 8 ||
                chunkData[9] !== 6 ||
                chunkData[10] !== 0 ||
                chunkData[11] !== 0 ||
                chunkData[12] !== 0
            ) {
                throw new Error("仅支持 8-bit、非隔行 RGBA PNG。 ");
            }
        } else if (type === "IDAT") {
            idatChunks.push(chunkData);
        } else if (type === "IEND") {
            break;
        }
        position += 12 + length;
    }

    const bytesPerPixel = 4;
    const rowLength = width * bytesPerPixel;
    const inflated = zlib.inflateSync(Buffer.concat(idatChunks));
    const pixels = Buffer.alloc(width * height * bytesPerPixel);
    let inputOffset = 0;

    for (let rowIndex = 0; rowIndex < height; rowIndex += 1) {
        const filter = inflated[inputOffset];
        inputOffset += 1;
        const rowOffset = rowIndex * rowLength;
        const previousRowOffset = rowOffset - rowLength;

        for (let column = 0; column < rowLength; column += 1) {
            const left =
                column >= bytesPerPixel
                    ? pixels[rowOffset + column - bytesPerPixel]
                    : 0;
            const above =
                rowIndex > 0 ? pixels[previousRowOffset + column] : 0;
            const upperLeft =
                rowIndex > 0 && column >= bytesPerPixel
                    ? pixels[
                          previousRowOffset + column - bytesPerPixel
                      ]
                    : 0;
            let prediction = 0;
            if (filter === 1) {
                prediction = left;
            } else if (filter === 2) {
                prediction = above;
            } else if (filter === 3) {
                prediction = Math.floor((left + above) / 2);
            } else if (filter === 4) {
                prediction = paethPredictor(left, above, upperLeft);
            } else if (filter !== 0) {
                throw new Error(`不支持的 PNG 行过滤器：${filter}`);
            }
            pixels[rowOffset + column] =
                (inflated[inputOffset + column] + prediction) & 0xff;
        }
        inputOffset += rowLength;
    }

    return { width, height, pixels };
}

function resizeRgba(source, targetSize) {
    const output = Buffer.alloc(targetSize * targetSize * 4);
    const horizontalScale = source.width / targetSize;
    const verticalScale = source.height / targetSize;

    for (let targetY = 0; targetY < targetSize; targetY += 1) {
        const sourceTop = targetY * verticalScale;
        const sourceBottom = (targetY + 1) * verticalScale;
        const firstSourceY = Math.floor(sourceTop);
        const lastSourceY = Math.ceil(sourceBottom);

        for (let targetX = 0; targetX < targetSize; targetX += 1) {
            const sourceLeft = targetX * horizontalScale;
            const sourceRight = (targetX + 1) * horizontalScale;
            const firstSourceX = Math.floor(sourceLeft);
            const lastSourceX = Math.ceil(sourceRight);
            let totalWeight = 0;
            let alphaWeight = 0;
            let redWeight = 0;
            let greenWeight = 0;
            let blueWeight = 0;

            for (
                let sourceY = firstSourceY;
                sourceY < lastSourceY;
                sourceY += 1
            ) {
                const verticalWeight =
                    Math.min(sourceY + 1, sourceBottom) -
                    Math.max(sourceY, sourceTop);
                for (
                    let sourceX = firstSourceX;
                    sourceX < lastSourceX;
                    sourceX += 1
                ) {
                    const horizontalWeight =
                        Math.min(sourceX + 1, sourceRight) -
                        Math.max(sourceX, sourceLeft);
                    const weight = horizontalWeight * verticalWeight;
                    const sourceOffset =
                        (sourceY * source.width + sourceX) * 4;
                    const alpha = source.pixels[sourceOffset + 3] / 255;
                    totalWeight += weight;
                    alphaWeight += alpha * weight;
                    redWeight += source.pixels[sourceOffset] * alpha * weight;
                    greenWeight +=
                        source.pixels[sourceOffset + 1] * alpha * weight;
                    blueWeight +=
                        source.pixels[sourceOffset + 2] * alpha * weight;
                }
            }

            const outputOffset = (targetY * targetSize + targetX) * 4;
            output[outputOffset] =
                alphaWeight > 0 ? Math.round(redWeight / alphaWeight) : 0;
            output[outputOffset + 1] =
                alphaWeight > 0 ? Math.round(greenWeight / alphaWeight) : 0;
            output[outputOffset + 2] =
                alphaWeight > 0 ? Math.round(blueWeight / alphaWeight) : 0;
            output[outputOffset + 3] = Math.round(
                (alphaWeight / totalWeight) * 255,
            );
        }
    }

    return { width: targetSize, height: targetSize, pixels: output };
}

const crcTable = Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
        value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    return value >>> 0;
});

function crc32(data) {
    let crc = 0xffffffff;
    for (const byte of data) {
        crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    }
    return (crc ^ 0xffffffff) >>> 0;
}

function createPngChunk(type, data) {
    const typeData = Buffer.from(type, "ascii");
    const chunk = Buffer.alloc(12 + data.length);
    chunk.writeUInt32BE(data.length, 0);
    typeData.copy(chunk, 4);
    data.copy(chunk, 8);
    chunk.writeUInt32BE(crc32(Buffer.concat([typeData, data])), 8 + data.length);
    return chunk;
}

function encodeRgbaPng(image) {
    const rowLength = image.width * 4;
    const raw = Buffer.alloc((rowLength + 1) * image.height);
    for (let row = 0; row < image.height; row += 1) {
        const outputOffset = row * (rowLength + 1);
        raw[outputOffset] = 0;
        image.pixels.copy(
            raw,
            outputOffset + 1,
            row * rowLength,
            (row + 1) * rowLength,
        );
    }

    const header = Buffer.alloc(13);
    header.writeUInt32BE(image.width, 0);
    header.writeUInt32BE(image.height, 4);
    header[8] = 8;
    header[9] = 6;
    const signature = Buffer.from("89504e470d0a1a0a", "hex");
    return Buffer.concat([
        signature,
        createPngChunk("IHDR", header),
        createPngChunk("IDAT", zlib.deflateSync(raw, { level: 9 })),
        createPngChunk("IEND", Buffer.alloc(0)),
    ]);
}

function renderPng(edgePath, temporaryDirectory, renderPagePath, size) {
    const profilePath = path.join(temporaryDirectory, `profile-${size}`);
    const outputPath = path.join(temporaryDirectory, `app-icon-${size}.png`);
    fs.mkdirSync(profilePath, { recursive: true });

    const result = spawnSync(
        edgePath,
        [
            "--headless",
            "--disable-gpu",
            "--hide-scrollbars",
            "--force-device-scale-factor=1",
            "--default-background-color=00000000",
            "--run-all-compositor-stages-before-draw",
            "--virtual-time-budget=1000",
            `--window-size=${size},${size}`,
            `--user-data-dir=${profilePath}`,
            `--screenshot=${outputPath}`,
            pathToFileURL(renderPagePath).href,
        ],
        { encoding: "utf8" },
    );

    if (result.status !== 0 || !fs.existsSync(outputPath)) {
        throw new Error(
            `无法渲染 ${size}px PNG：${result.stderr || result.stdout || "未知错误"}`,
        );
    }

    const data = fs.readFileSync(outputPath);
    assertPngSize(data, size);
    return data;
}

function createIco(images) {
    const headerSize = 6;
    const entrySize = 16;
    const directorySize = headerSize + images.length * entrySize;
    const header = Buffer.alloc(directorySize);

    header.writeUInt16LE(0, 0);
    header.writeUInt16LE(1, 2);
    header.writeUInt16LE(images.length, 4);

    let dataOffset = directorySize;
    images.forEach(({ size, data }, index) => {
        const offset = headerSize + index * entrySize;
        header.writeUInt8(size >= 256 ? 0 : size, offset);
        header.writeUInt8(size >= 256 ? 0 : size, offset + 1);
        header.writeUInt8(0, offset + 2);
        header.writeUInt8(0, offset + 3);
        header.writeUInt16LE(1, offset + 4);
        header.writeUInt16LE(32, offset + 6);
        header.writeUInt32LE(data.length, offset + 8);
        header.writeUInt32LE(dataOffset, offset + 12);
        dataOffset += data.length;
    });

    return Buffer.concat([header, ...images.map(({ data }) => data)]);
}

function createIcns(imagesBySize) {
    const chunkDefinitions = [
        ["icp4", 16],
        ["icp5", 32],
        ["icp6", 64],
        ["ic07", 128],
        ["ic08", 256],
        ["ic09", 512],
        ["ic10", 1024],
        ["ic11", 32],
        ["ic12", 64],
        ["ic13", 256],
        ["ic14", 512],
    ];
    const chunks = chunkDefinitions.map(([type, size]) => {
        const data = imagesBySize.get(size);
        const chunk = Buffer.alloc(8 + data.length);
        chunk.write(type, 0, 4, "ascii");
        chunk.writeUInt32BE(chunk.length, 4);
        data.copy(chunk, 8);
        return chunk;
    });
    const totalLength = 8 + chunks.reduce((total, chunk) => total + chunk.length, 0);
    const header = Buffer.alloc(8);
    header.write("icns", 0, 4, "ascii");
    header.writeUInt32BE(totalLength, 4);
    return Buffer.concat([header, ...chunks]);
}

function exportMobileIcons(source) {
    const directory = path.resolve(__dirname, "../../src/mobile/public/assets");
    fs.mkdirSync(directory, { recursive: true });
    for (const size of [192, 512]) {
        const icon = encodeRgbaPng(resizeRgba(source, size));
        assertPngSize(icon, size);
        fs.writeFileSync(path.join(directory, `transmit-v1-${size}.png`), icon);
    }
}

function main() {
    if (process.argv.includes("--mobile")) {
        exportMobileIcons(decodeRgbaPng(fs.readFileSync(path.join(outputDirectory, "icon.png"))));
        return;
    }
    const edgePath = findEdge();
    if (!edgePath) {
        throw new Error(
            "未找到 Microsoft Edge 或 Google Chrome；可通过 EDGE_PATH 指定 Chromium 可执行文件。",
        );
    }

    const temporaryDirectory = fs.mkdtempSync(
        path.join(os.tmpdir(), "transmit-app-icon-"),
    );
    try {
        const sourceRenderPagePath = path.join(
            temporaryDirectory,
            "render-source.html",
        );
        const sourceUrl = pathToFileURL(sourcePath).href;
        fs.writeFileSync(
            sourceRenderPagePath,
            `<!doctype html><meta charset="utf-8"><style>html,body{width:100%;height:100%;margin:0;overflow:hidden;background:transparent}img{display:block;width:100%;height:100%;object-fit:fill}</style><img src="${sourceUrl}" alt="">`,
        );
        const sourcePng = renderPng(
            edgePath,
            temporaryDirectory,
            sourceRenderPagePath,
            1024,
        );
        const decodedSource = decodeRgbaPng(sourcePng);
        exportMobileIcons(decodedSource);
        const imagesBySize = new Map([
            [1024, sourcePng],
            ...iconSizes.map((size) => [
                size,
                encodeRgbaPng(resizeRgba(decodedSource, size)),
            ]),
        ]);

        fs.writeFileSync(
            path.join(outputDirectory, "icon.png"),
            imagesBySize.get(1024),
        );
        fs.writeFileSync(
            path.join(outputDirectory, "icon.ico"),
            createIco(
                [16, 24, 32, 48, 64, 128, 256].map((size) => ({
                    size,
                    data: imagesBySize.get(size),
                })),
            ),
        );
        fs.writeFileSync(
            path.join(outputDirectory, "icon.icns"),
            createIcns(imagesBySize),
        );
    } finally {
        fs.rmSync(temporaryDirectory, { recursive: true, force: true });
    }
}

try {
    main();
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
}
