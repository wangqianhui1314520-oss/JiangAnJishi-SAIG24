// 江岸集事 · 文档文本提取
// 零依赖：txt / md / csv / json / html 直接读；docx、xlsx 用内置 zlib 解压后取 XML 文本。
// 图片（jpg/png/webp/gif）不在这里处理，交给 ai.mjs 的视觉模型。

import { inflateRawSync } from 'node:zlib';
import { extname } from 'node:path';

export const IMAGE_EXTS = ['.jpg', '.jpeg', '.png', '.webp', '.gif'];
export const TEXT_EXTS = ['.txt', '.md', '.markdown', '.csv', '.json', '.html', '.htm'];
export const OFFICE_EXTS = ['.docx', '.xlsx'];
export const ACCEPT_EXTS = [...TEXT_EXTS, ...OFFICE_EXTS, ...IMAGE_EXTS];

export const MAX_FILE_BYTES = 8 * 1024 * 1024;

export function extOf(filename) {
  return extname(String(filename || '')).toLowerCase();
}

export function isImage(filename) {
  return IMAGE_EXTS.includes(extOf(filename));
}

const MIME = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};
export const imageMime = (filename) => MIME[extOf(filename)] || 'application/octet-stream';

// ───────────────────────── ZIP 读取（docx / xlsx 都是 zip） ─────────────────────────
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65558); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('不是有效的 Office 文档（找不到 zip 目录）');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const files = {};
  for (let i = 0; i < count; i++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const method = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const localOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const lNameLen = buf.readUInt16LE(localOffset + 26);
    const lExtraLen = buf.readUInt16LE(localOffset + 28);
    const start = localOffset + 30 + lNameLen + lExtraLen;
    const data = buf.subarray(start, start + compSize);
    try {
      if (method === 0) files[name] = data;
      else if (method === 8) files[name] = inflateRawSync(data);
    } catch {
      /* 单个文件损坏不影响其他 */
    }
    p += 46 + nameLen + extraLen + commentLen;
  }
  return files;
}

const decodeXml = (s) =>
  String(s)
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&amp;/g, '&');

const stripTags = (xml) => decodeXml(String(xml).replace(/<[^>]+>/g, ''));

function docxText(buf) {
  const files = readZip(buf);
  const xml = files['word/document.xml'];
  if (!xml) throw new Error('Word 文档里没有正文');
  const text = xml
    .toString('utf8')
    .replace(/<w:tab\/>/g, '\t')
    .replace(/<w:br\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeXml(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function xlsxText(buf) {
  const files = readZip(buf);
  const sharedXml = files['xl/sharedStrings.xml']?.toString('utf8') || '';
  const shared = [...sharedXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => stripTags(m[1]));
  // 找到第一张工作表（不同软件可能不叫 sheet1.xml）
  let sheetName = Object.keys(files).find((n) => /^xl\/worksheets\/sheet1\.xml$/.test(n));
  if (!sheetName) sheetName = Object.keys(files).find((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n));
  if (!sheetName) throw new Error('Excel 文件里没有工作表');
  const sheet = files[sheetName].toString('utf8');
  const lines = [];
  for (const row of sheet.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells = [];
    for (const c of row[1].matchAll(/<c([^>]*)>([\s\S]*?)<\/c>/g)) {
      const attrs = c[1];
      const inner = c[2];
      const type = /t="([^"]+)"/.exec(attrs)?.[1] || '';
      let val = '';
      if (type === 's') {
        const idx = Number(/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] || '');
        val = shared[idx] || '';
      } else if (type === 'inlineStr') {
        val = stripTags(inner);
      } else {
        val = (/<v>([\s\S]*?)<\/v>/.exec(inner)?.[1] || '').trim();
      }
      cells.push(val);
    }
    const line = cells.join('\t').trim();
    if (line) lines.push(line);
  }
  return lines.join('\n');
}

function htmlText(html) {
  const text = String(html)
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(br|\/p|\/div|\/li|\/h[1-6]|\/tr)[^>]*>/gi, '\n')
    .replace(/<[^>]+>/g, '');
  return decodeXml(text)
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** 从文本类 / Office 文件中提取纯文本；图片请走 aiImport */
export function extractText(filename, buf) {
  const ext = extOf(filename);
  if (isImage(filename)) throw new Error('图片请交给 AI 识别');
  if (ext === '.docx') return docxText(buf).slice(0, 12000);
  if (ext === '.xlsx') return xlsxText(buf).slice(0, 12000);
  if (!TEXT_EXTS.includes(ext)) {
    throw new Error(`暂不支持 ${ext || '该'} 格式，请用 txt / md / docx / xlsx / csv / json 或图片`);
  }
  if (buf.length > MAX_FILE_BYTES) throw new Error('文件超过 8 MB，请精简后再导入');
  const raw = buf.toString('utf8').replace(/^\ufeff/, '');
  if (!raw.trim()) throw new Error('文件是空的');
  return (ext === '.html' || ext === '.htm' ? htmlText(raw) : raw).slice(0, 12000);
}