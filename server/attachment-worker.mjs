import { parentPort, workerData } from "node:worker_threads";
import { createRequire } from "node:module";
import { dirname, extname, join } from "node:path";
import { copyFile } from "node:fs/promises";
import yauzl from "yauzl";
import { SaxesParser } from "saxes";

const require = createRequire(import.meta.url);
const supported = new Set([
  ".docx",
  ".doc",
  ".xlsx",
  ".xls",
  ".pptx",
  ".ppt",
  ".pdf",
  ".zip",
  ".jpg",
  ".jpeg",
  ".png",
  ".txt",
  ".csv",
]);
const sections = [],
  warnings = [];
let bytes = 0,
  characters = 0,
  files = 0,
  ocrWorker;
function add(source, text) {
  const clean = text.replaceAll("\u0000", "").trim();
  if (!clean) return;
  const available = 32000 - characters;
  if (clean.length > available && !warnings.includes("正文超过 32000 字，已截取前段。"))
    warnings.push("正文超过 32000 字，已截取前段。");
  const part = clean.slice(0, available);
  if (part) {
    sections.push({ source, text: part });
    characters += part.length;
  }
}
async function archive(buffer, accept) {
  const zip = await yauzl.fromBufferPromise(buffer, { lazyEntries: true });
  const members = new Map();
  try {
    if (zip.entryCount > 1600) throw Error("压缩包条目过多");
    for await (const entry of zip.eachEntry()) {
      if (entry.fileName.endsWith("/") || !accept(entry.fileName)) continue;
      if (entry.isEncrypted()) throw Error("文件已加密");
      if (
        entry.uncompressedSize > 24 * 1024 * 1024 ||
        bytes + entry.uncompressedSize > 48 * 1024 * 1024
      )
        throw Error("解压后内容过大");
      const stream = await zip.openReadStreamPromise(entry),
        chunks = [];
      for await (const chunk of stream) {
        bytes += chunk.length;
        if (bytes > 48 * 1024 * 1024) throw Error("解压后内容过大");
        chunks.push(chunk);
      }
      members.set(entry.fileName, Buffer.concat(chunks));
    }
  } finally {
    zip.close();
  }
  return members;
}
function paragraphs(buffer) {
  const parser = new SaxesParser({ xmlns: true });
  let text = "",
    inside = false;
  parser.on("opentag", (tag) => {
    if (tag.local === "t") inside = true;
    if (tag.local === "tab") text += "\t";
    if (tag.local === "br") text += "\n";
  });
  parser.on("text", (s) => {
    if (inside) text += s;
  });
  parser.on("closetag", (tag) => {
    if (tag.local === "t") inside = false;
    if (tag.local === "p") text += "\n";
  });
  parser.write(buffer.toString("utf8")).close();
  return text;
}
async function ocr(buffer) {
  if (!ocrWorker) {
    const { createWorker } = await import("tesseract.js");
    await Promise.all(
      ["eng", "chi_sim"].map((code) =>
        copyFile(
          join(
            dirname(require.resolve("@tesseract.js-data/" + code)),
            "4.0.0_best_int",
            code + ".traineddata.gz",
          ),
          join(workerData.temp, code + ".traineddata.gz"),
        ),
      ),
    );
    ocrWorker = await createWorker("eng+chi_sim", 1, {
      langPath: workerData.temp,
      cacheMethod: "none",
    });
  }
  return (await ocrWorker.recognize(buffer)).data.text;
}
function imageArea(data, ext) {
  if (ext === ".png" && data.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])))
    return data.readUInt32BE(16) * data.readUInt32BE(20);
  if (ext !== ".png" && data.readUInt16BE(0) === 0xffd8) {
    for (let p = 2; p + 9 < data.length;) {
      if (data[p++] !== 255) break;
      while (data[p] === 255) p++;
      const marker = data[p++],
        len = data.readUInt16BE(p);
      if ([192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207].includes(marker))
        return data.readUInt16BE(p + 3) * data.readUInt16BE(p + 5);
      if (len < 2) break;
      p += len;
    }
  }
  throw Error("图片格式不正确");
}
async function pdf(data, source) {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const base = dirname(require.resolve("pdfjs-dist/package.json"));
  const urls = (dir) => join(base, dir) + "/";
  const loading = getDocument({
    data: new Uint8Array(data),
    useSystemFonts: true,
    cMapUrl: urls("cmaps"),
    cMapPacked: true,
    standardFontDataUrl: urls("standard_fonts"),
    wasmUrl: urls("wasm"),
    maxImageSize: 12000000,
  });
  const doc = await loading.promise;
  try {
    const count = Math.min(doc.numPages, 40);
    if (count < doc.numPages) warnings.push(source + "：仅读取前 40 页");
    let scanned = 0;
    for (let i = 1; i <= count && characters < 32000; i++) {
      const page = await doc.getPage(i);
      const tokens = (await page.getTextContent()).items;
      let text = tokens.map((t) => ("str" in t ? t.str + (t.hasEOL ? "\n" : " ") : "")).join("");
      if (!text.trim()) {
        if (++scanned > 8) {
          warnings.push(source + "：仅识别前 8 张扫描页");
          continue;
        }
        const { createCanvas } = await import("@napi-rs/canvas");
        const unit = page.getViewport({ scale: 1 }),
          viewport = page.getViewport({
            scale: Math.min(2, 2400 / Math.max(unit.width, unit.height)),
          });
        const canvas = createCanvas(
          Math.max(1, Math.ceil(viewport.width)),
          Math.max(1, Math.ceil(viewport.height)),
        );
        await page.render({ canvas, canvasContext: canvas.getContext("2d"), viewport }).promise;
        text = await ocr(canvas.toBuffer("image/png"));
      }
      add(source + " · 第 " + i + " 页", text);
      page.cleanup();
    }
  } finally {
    await loading.destroy();
  }
}
function oldSlides(data) {
  const cfb = require("cfb"),
    doc = cfb.read(data, { type: "buffer" }),
    entry = cfb.find(doc, "PowerPoint Document");
  if (!entry) throw Error("无法读取旧版 PowerPoint 文档");
  const bytes = Buffer.from(entry.content),
    lines = [];
  function scan(start, end, level) {
    if (level > 40) throw Error("幻灯片结构过深");
    for (let p = start; p + 8 <= end;) {
      const flag = bytes.readUInt16LE(p) & 15,
        type = bytes.readUInt16LE(p + 2),
        next = p + 8 + bytes.readUInt32LE(p + 4);
      if (next > end) break;
      if (flag === 15) scan(p + 8, next, level + 1);
      else if (type === 4000 || type === 4008)
        lines.push(bytes.toString(type === 4000 ? "utf16le" : "latin1", p + 8, next));
      p = next;
    }
  }
  scan(0, bytes.length, 0);
  return lines.join("\n");
}
async function embeddedPictures(members, source) {
  const images = [...members].filter(([name]) => /\/media\/[^/]+\.(?:jpe?g|png)$/iu.test(name));
  if (images.length > 4) warnings.push(source + "：仅识别前 4 张内嵌图片");
  for (const [name, image] of images.slice(0, 4)) {
    if (characters >= 32000) break;
    try {
      const pixels = imageArea(image, extname(name).toLowerCase());
      if (pixels > 16000000) throw Error("图片过大");
      if (pixels >= 10000) add(source + " · " + name, await ocr(image));
    } catch {
      warnings.push(source + "：" + name + " 未识别");
    }
  }
}
async function read(data, name, depth = 0) {
  const ext = extname(name).toLowerCase();
  if (!supported.has(ext)) throw Error("不支持此文件类型");
  if (++files > 32) throw Error("压缩包内最多识别 32 个文件");
  if (ext === ".zip") {
    if (depth >= 2) throw Error("压缩包嵌套过深");
    const members = await archive(
      data,
      (n) => !n.startsWith("__MACOSX/") && !n.split("/").at(-1).startsWith("."),
    );
    for (const [path, contents] of members) {
      if (characters >= 32000 || files >= 32) {
        warnings.push("压缩包剩余内容未读取");
        break;
      }
      if (!supported.has(extname(path).toLowerCase())) {
        warnings.push("已跳过 " + path);
        continue;
      }
      try {
        await read(contents, name + "/" + path, depth + 1);
      } catch (e) {
        warnings.push(path + "：" + e.message);
      }
    }
  } else if (ext === ".docx" || ext === ".pptx") {
    const word = ext === ".docx";
    const members = await archive(
      data,
      (n) =>
        /^(?:ppt|word)\/media\/[^/]+\.(?:png|jpe?g)$/iu.test(n) ||
        (word ? n === "word/document.xml" : /^ppt\/slides\/slide\d+\.xml$/.test(n)),
    );
    if (!members.size) throw Error("未找到文档正文");
    for (const [path, part] of [...members].sort(([a], [b]) =>
      a.localeCompare(b, "en", { numeric: true }),
    )) {
      if (!path.endsWith(".xml")) continue;
      add(word ? name : name + " · 幻灯片 " + path.match(/slide(\d+)\.xml/)[1], paragraphs(part));
    }
    await embeddedPictures(members, name);
  } else if (ext === ".xlsx" || ext === ".xls") {
    const members = ext === ".xlsx" ? await archive(data, () => true) : undefined;
    const XLSX = require("xlsx"),
      book = XLSX.read(data, {
        type: "buffer",
        sheetRows: 501,
        dense: true,
        cellHTML: false,
        dateNF: "yyyy-mm-dd",
      });
    for (const sheet of book.SheetNames) {
      const s = book.Sheets[sheet];
      if (!s["!ref"]) continue;
      const original = XLSX.utils.decode_range(s["!fullref"] ?? s["!ref"]);
      if (original.e.r >= 500 || original.e.c >= 100)
        warnings.push(sheet + "：仅读取前 500 行、100 列");
      const end = { r: Math.min(original.e.r, 499), c: Math.min(original.e.c, 99) };
      const rows = XLSX.utils.sheet_to_json(s, {
        header: 1,
        raw: false,
        range: { s: { r: 0, c: 0 }, e: end },
        blankrows: false,
      });
      add(name + " · " + sheet, rows.map((r) => r.join("\t")).join("\n"));
      if (characters >= 32000) break;
    }
    if (members) await embeddedPictures(members, name);
  } else if (ext === ".doc") {
    const WordExtractor = require("word-extractor"),
      doc = await new WordExtractor().extract(data);
    add(name, doc.getBody());
  } else if (ext === ".ppt") add(name, oldSlides(data));
  else if (ext === ".pdf") await pdf(data, name);
  else if ([".png", ".jpg", ".jpeg"].includes(ext)) {
    if (imageArea(data, ext) > 16000000) throw Error("图片超过 1600 万像素，请先缩小");
    add(name, await ocr(data));
  } else add(name, data.toString("utf8"));
}
try {
  await read(Buffer.from(workerData.data), workerData.name);
  if (!sections.length)
    throw Error(warnings[0] ?? "未识别出文字，请检查文件是否加密或图片是否清晰");
  parentPort.postMessage({ name: workerData.name, sections, warnings: warnings.slice(0, 30) });
} catch (error) {
  parentPort.postMessage({ error: String(error.message ?? "解析失败").slice(0, 240) });
} finally {
  await ocrWorker?.terminate();
}
