import { describe, expect, it } from "vitest";
import {
  AI_MAX_IMAGE_BYTES,
  AI_MAX_IMAGE_EDGE,
  analyzeImageWithGemini,
  analyzeImageWithOpenAiCompatible,
  assertSafeGeminiEndpoint,
  assertSafeOpenAiCompatibleEndpoint,
  DEFAULT_GEMINI_MODEL,
  distillTasteWithGemini,
  distillTasteWithOpenAiCompatible,
  extractFirstBalancedJsonObject,
  prepareImageForAi,
  prepareImagesForAi,
} from "../index.js";
import { createSamplePng } from "./test-fixtures.js";

describe("[B2] AI image preparation & URL / origin / redirect security guards", () => {
  it("resizes oversized images to <= 1568px JPEG < 1.5 MiB and enforces <= 8 image cap", async () => {
    const bigPng = new Uint8Array(await createSamplePng({ width: 2400, height: 1200 }));
    const prepared = await prepareImageForAi(bigPng);
    expect(prepared.mimeType).toBe("image/jpeg");
    expect(Math.max(prepared.width, prepared.height)).toBeLessThanOrEqual(AI_MAX_IMAGE_EDGE);
    expect(prepared.bytes.byteLength).toBeLessThan(AI_MAX_IMAGE_BYTES);

    const nineImages = Array.from({ length: 9 }, () => bigPng);
    await expect(prepareImagesForAi(nineImages)).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });

    const eightImages = Array.from({ length: 8 }, () => bigPng);
    const preparedBatch = await prepareImagesForAi(eightImages);
    expect(preparedBatch).toHaveLength(8);
  });

  it("locks Gemini strictly to https://generativelanguage.googleapis.com and blocks unsafe OpenAI-compatible URLs", () => {
    expect(assertSafeGeminiEndpoint().origin).toBe("https://generativelanguage.googleapis.com");
    expect(() => assertSafeGeminiEndpoint("https://proxy.evil.example/v1beta")).toThrowError(
      expect.objectContaining({ code: "EXTERNAL_URL_BLOCKED" }),
    );
    expect(() =>
      assertSafeGeminiEndpoint("https://user:pass@generativelanguage.googleapis.com/v1beta"),
    ).toThrowError(expect.objectContaining({ code: "EXTERNAL_URL_BLOCKED" }));

    // OpenAI-Compatible SSRF & origin checks
    expect(assertSafeOpenAiCompatibleEndpoint("https://api.openai.com/v1").origin).toBe(
      "https://api.openai.com",
    );
    expect(() => assertSafeOpenAiCompatibleEndpoint("http://127.0.0.1:11434/v1")).toThrowError(
      expect.objectContaining({ code: "EXTERNAL_URL_BLOCKED" }),
    );
    expect(
      assertSafeOpenAiCompatibleEndpoint("http://127.0.0.1:11434/v1", {
        allowLocalLoopback: true,
      }).origin,
    ).toBe("http://127.0.0.1:11434");

    for (const blocked of [
      "https://user:secret@api.openai.com/v1",
      "http://169.254.169.254/latest/meta-data",
      "https://169.254.169.254/v1",
      "http://[fd00:ec2::254]/v1",
      "https://metadata.google.internal/v1",
      "file:///etc/passwd",
    ]) {
      expect(() =>
        assertSafeOpenAiCompatibleEndpoint(blocked, { allowLocalLoopback: true }),
      ).toThrowError(expect.objectContaining({ code: "EXTERNAL_URL_BLOCKED" }));
    }

    expect(() =>
      assertSafeOpenAiCompatibleEndpoint("https://other.example.com/v1", {
        boundOrigin: "https://api.openai.com",
      }),
    ).toThrowError(expect.objectContaining({ code: "AI_ENDPOINT_ORIGIN_CHANGED" }));
  });

  it("extracts first balanced JSON object ignoring prose and braces inside string literals", () => {
    const raw =
      'Here is your JSON:\n```json\n{"summary": "Card {brace} inside string", "notes": "ok"}\n```\nTrailing {ignored: true}';
    expect(extractFirstBalancedJsonObject(raw)).toBe(
      '{"summary": "Card {brace} inside string", "notes": "ok"}',
    );
  });
});

describe("[B2] Gemini adapter", () => {
  it("uses gemini-2.5-flash, x-goog-api-key header, redirect:error, and falls back from responseJsonSchema on 400", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 320, height: 240 }));
    const seenRequests: Array<{
      url: string;
      headers: Record<string, string>;
      redirect: RequestInit["redirect"];
      body: Record<string, unknown>;
    }> = [];

    const mockFetch: typeof fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
      seenRequests.push({
        url,
        headers: (init?.headers ?? {}) as Record<string, string>,
        redirect: init?.redirect,
        body,
      });

      if (seenRequests.length === 1) {
        return new Response(
          JSON.stringify({ error: { message: "Unknown field responseJsonSchema" } }),
          { status: 400 },
        );
      }
      return new Response(
        JSON.stringify({
          candidates: [
            {
              finishReason: "STOP",
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      summary: "Minimal editorial surface",
                      suggestedTags: ["editorial", "minimal"],
                      suggestedDimensions: ["layout", "color"],
                      notes: "Balanced contrast",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const result = await analyzeImageWithGemini({
      apiKey: "AIza-test-gemini-key",
      imageBytes: png,
      fetchImpl: mockFetch,
    });

    expect(result.provider).toBe("gemini");
    expect(result.model).toBe(DEFAULT_GEMINI_MODEL);
    expect(result.summary).toBe("Minimal editorial surface");
    expect(seenRequests).toHaveLength(2);
    expect(seenRequests[0]?.url).toBe(
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    );
    expect(seenRequests[0]?.headers["x-goog-api-key"]).toBe("AIza-test-gemini-key");
    expect(seenRequests[0]?.redirect).toBe("error");
    expect(
      (seenRequests[0]?.body.generationConfig as Record<string, unknown>)?.responseJsonSchema,
    ).toBeDefined();
    expect(
      (seenRequests[1]?.body.generationConfig as Record<string, unknown>)?.responseJsonSchema,
    ).toBeUndefined();
  });

  it("blocks redirects, handles empty candidates / MAX_TOKENS, and supports max 1 schema repair retry", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 200, height: 150 }));

    // Redirect 302 blocked
    await expect(
      analyzeImageWithGemini({
        apiKey: "AIza-key",
        imageBytes: png,
        fetchImpl: async () => new Response("", { status: 302 }),
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_URL_BLOCKED" });

    // Empty candidates
    await expect(
      analyzeImageWithGemini({
        apiKey: "AIza-key",
        imageBytes: png,
        fetchImpl: async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 }),
      }),
    ).rejects.toMatchObject({ code: "AI_RESPONSE_INVALID" });

    // MAX_TOKENS
    await expect(
      analyzeImageWithGemini({
        apiKey: "AIza-key",
        imageBytes: png,
        fetchImpl: async () =>
          new Response(
            JSON.stringify({
              candidates: [{ finishReason: "MAX_TOKENS", content: { parts: [{ text: "{}" }] } }],
            }),
            { status: 200 },
          ),
      }),
    ).rejects.toMatchObject({ code: "AI_RESPONSE_INVALID" });

    // Repair retry succeeds on 2nd call and keeps the source image in the repair request
    let calls = 0;
    const seenBodies: Array<{
      contents?: Array<{ parts?: Array<Record<string, unknown>> }>;
    }> = [];
    const distilled = await distillTasteWithGemini({
      apiKey: "AIza-key",
      images: [png],
      fetchImpl: async (_input, init) => {
        calls += 1;
        seenBodies.push(JSON.parse(String(init?.body ?? "{}")));
        const text =
          calls === 1
            ? '{"summary": "Missing required scales"}'
            : JSON.stringify({
                suggestedName: "Warm Studio",
                summary: "Cohesive warm neutral surface system",
                tags: ["warm", "studio"],
                spacingScale: "balanced",
                radiusScale: "restrained",
                elevationScale: "glass",
                neutralWarmth: "warm",
                personalDo: ["Keep 1px subtle dividers"],
                personalDont: ["Avoid dark neon on light tint"],
              });
        return new Response(
          JSON.stringify({
            candidates: [{ finishReason: "STOP", content: { parts: [{ text }] } }],
          }),
          { status: 200 },
        );
      },
    });
    expect(calls).toBe(2);
    expect(distilled.suggestedName).toBe("Warm Studio");
    const firstParts = seenBodies[0]?.contents?.[0]?.parts ?? [];
    const repairParts = seenBodies[1]?.contents?.[0]?.parts ?? [];
    expect(firstParts.some((part) => "inlineData" in part)).toBe(true);
    expect(repairParts.some((part) => "inlineData" in part)).toBe(true);
  });
});

describe("[B2] OpenAI-Compatible adapter", () => {
  it("runs 3-level downgrade (json_schema -> json_object -> prompt_only) plus repair retry within <= 4 calls", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 240, height: 180 }));
    const seenModes: string[] = [];

    const mockFetch: typeof fetch = async (_input, init) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        response_format?: { type?: string };
      };
      const mode = body.response_format?.type ?? "prompt_only";
      seenModes.push(mode);

      if (mode === "json_schema") {
        return new Response(
          JSON.stringify({ error: { message: "response_format json_schema is unsupported" } }),
          { status: 400 },
        );
      }
      if (mode === "json_object") {
        return new Response(
          JSON.stringify({ error: { message: "response_format json_object not supported" } }),
          { status: 422 },
        );
      }
      if (seenModes.length === 3) {
        return new Response(
          JSON.stringify({
            choices: [{ finish_reason: "stop", message: { content: "not json at all" } }],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          choices: [
            {
              finish_reason: "stop",
              message: {
                content:
                  'Sure! {"summary": "Balanced glass {UI}", "suggestedTags": ["glass"], "suggestedDimensions": ["texture"], "notes": "Crisp borders"}',
              },
            },
          ],
        }),
        { status: 200 },
      );
    };

    const result = await analyzeImageWithOpenAiCompatible({
      apiKey: "sk-test-openai",
      baseUrl: "https://api.example.com/v1",
      imageBytes: png,
      fetchImpl: mockFetch,
    });

    expect(seenModes).toEqual(["json_schema", "json_object", "prompt_only", "prompt_only"]);
    expect(seenModes.length).toBeLessThanOrEqual(4);
    expect(result.summary).toBe("Balanced glass {UI}");
  });

  it("does NOT downgrade on ordinary 400 errors and cancels cleanly with AI_JOB_CANCELLED", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 200, height: 150 }));
    let calls = 0;

    await expect(
      distillTasteWithOpenAiCompatible({
        apiKey: "sk-test",
        baseUrl: "https://api.example.com/v1",
        images: [png],
        fetchImpl: async () => {
          calls += 1;
          return new Response(
            JSON.stringify({ error: { message: "Invalid model specified: bad-model" } }),
            { status: 400 },
          );
        },
      }),
    ).rejects.toMatchObject({ code: "AI_RESPONSE_INVALID" });
    expect(calls).toBe(1);

    const controller = new AbortController();
    controller.abort();
    await expect(
      analyzeImageWithOpenAiCompatible({
        apiKey: "sk-test",
        baseUrl: "https://api.example.com/v1",
        imageBytes: png,
        signal: controller.signal,
        fetchImpl: async () => new Response("{}", { status: 200 }),
      }),
    ).rejects.toMatchObject({ code: "AI_JOB_CANCELLED" });
  });
});
