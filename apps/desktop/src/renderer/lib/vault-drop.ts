import { extractHtmlPageMeta, isHtmlDropFile } from "@/lib/vault-workspace";

function sanitizeFileName(raw: string): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 80);
  return cleaned || "长网页收藏";
}

function wrapCanvasText(
  context: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  maxLines: number,
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const char of text) {
    const next = current + char;
    if (context.measureText(next).width > maxWidth && current) {
      lines.push(current);
      current = char;
      if (lines.length >= maxLines) {
        return lines;
      }
    } else {
      current = next;
    }
  }
  if (current && lines.length < maxLines) {
    lines.push(current);
  }
  return lines;
}

/**
 * Converts a dropped/selected HTML page into a tall PNG cover using the renderer Canvas 2D API
 * so the local vault can ingest it through the standard image pipeline (file buffer compatible).
 */
export async function htmlFileToTallPngFile(file: File): Promise<File> {
  const html = await file.text();
  const meta = extractHtmlPageMeta(html);
  if (
    typeof document === "undefined" ||
    typeof document.createElement !== "function" ||
    typeof HTMLCanvasElement === "undefined"
  ) {
    throw new Error("当前环境无法渲染 HTML 预览图");
  }
  const canvas = document.createElement("canvas");
  const width = 960;
  const height = 1800;
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) {
    throw new Error("无法创建画布预览");
  }
  context.fillStyle = "#F8F5EF";
  context.fillRect(0, 0, width, height);
  context.fillStyle = "#242323";
  context.fillRect(0, 0, width, 72);
  context.fillStyle = "#FFCD81";
  context.font = "600 22px sans-serif";
  context.fillText("BOWER · 长网页收藏", 40, 46);

  context.fillStyle = "#242323";
  context.font = "700 42px sans-serif";
  const titleLines = wrapCanvasText(context, meta.title, width - 96, 3);
  let y = 150;
  for (const line of titleLines) {
    context.fillText(line, 48, y);
    y += 56;
  }

  y += 16;
  context.fillStyle = "#676561";
  context.font = "400 22px sans-serif";
  const bodyText =
    meta.excerpt ||
    "这是一张离线收藏的长网页。可在暗房里继续检索、加标签或送入组件工坊 50/50 对照参考。";
  const bodyLines = wrapCanvasText(context, bodyText, width - 96, 46);
  for (const line of bodyLines) {
    context.fillText(line, 48, y);
    y += 34;
  }

  context.strokeStyle = "rgba(37, 24, 5, 0.13)";
  context.lineWidth = 2;
  for (let lineY = 260; lineY < height - 40; lineY += 96) {
    context.beginPath();
    context.moveTo(48, lineY);
    context.lineTo(width - 48, lineY);
    context.stroke();
  }

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => {
      if (result) resolve(result);
      else reject(new Error("HTML 预览图生成失败"));
    }, "image/png");
  });
  return new File([blob], `${sanitizeFileName(meta.title)}.png`, { type: "image/png" });
}

export async function prepareVaultImportFiles(files: readonly File[]): Promise<{
  files: File[];
  errors: string[];
}> {
  const out: File[] = [];
  const errors: string[] = [];
  for (const file of files) {
    if (!isHtmlDropFile(file)) {
      out.push(file);
      continue;
    }
    try {
      out.push(await htmlFileToTallPngFile(file));
    } catch (error) {
      errors.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  return { files: out, errors };
}
