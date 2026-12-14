import { BowerError, deriveTasteTokens } from "@bower/shared";
import { describe, expect, it } from "vitest";
import {
  buildComponentRefinePrompt,
  buildComponentReplicationPrompt,
  buildComponentTasteSummary,
  COMPONENT_PROMPT_VERSION,
  type ComponentCompileCheck,
  refineComponentWithGemini,
  refineComponentWithOpenAiCompatible,
  replicateComponentWithGemini,
  replicateComponentWithOpenAiCompatible,
  validateComponentSource,
} from "../index.js";
import { createSamplePng } from "./test-fixtures.js";

const VALID_CODE = [
  'import { useState } from "react";',
  "",
  "export default function Component() {",
  "  const [active, setActive] = useState(false);",
  '  return <button type="button" onClick={() => setActive((v) => !v)}>{active ? "开" : "关"}</button>;',
  "}",
  "",
].join("\n");

const REFINED_CODE = [
  'import { useState } from "react";',
  "",
  "export default function Component() {",
  "  const [active, setActive] = useState(false);",
  '  return <button type="button" data-compact="true" onClick={() => setActive((v) => !v)}>{active ? "开" : "关"}</button>;',
  "}",
  "",
].join("\n");

function buildProposalPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    summary: "磁吸光标按钮",
    code: VALID_CODE,
    runtimeDeps: ["react"],
    previewParams: {
      viewport: { width: 720, height: 420 },
      background: "taste",
      scale: 1,
      defaultProps: { label: "立即体验" },
      autoplay: true,
      respectReducedMotion: true,
    },
    aestheticTags: ["弹性", "暗色高光"],
    designNotes: "柔和回弹与分层高光",
    ...overrides,
  };
}

function buildRefinePayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ...buildProposalPayload({
      code: REFINED_CODE,
      summary: "磁吸光标按钮 · 紧凑版",
      aestheticTags: ["弹性", "克制"],
    }),
    changeSummary: "缩小圆角并降低回弹幅度",
    ...overrides,
  };
}

function geminiResponse(text: string, finishReason = "STOP"): Response {
  return new Response(
    JSON.stringify({
      candidates: [{ finishReason, content: { parts: [{ text }] } }],
    }),
    { status: 200 },
  );
}

function openAiResponse(text: string, finishReason = "stop"): Response {
  return new Response(
    JSON.stringify({
      choices: [{ finish_reason: finishReason, message: { content: text } }],
    }),
    { status: 200 },
  );
}

function readGeminiBody(body: Record<string, unknown>): {
  text: string;
  inlineDataCount: number;
  generationConfig: Record<string, unknown>;
} {
  const contents = (body.contents ?? []) as Array<{ parts?: Array<Record<string, unknown>> }>;
  const parts = contents[0]?.parts ?? [];
  let text = "";
  let inlineDataCount = 0;
  for (const part of parts) {
    if (typeof part.text === "string") {
      text += `${part.text}\n`;
    }
    if (part.inlineData) {
      inlineDataCount += 1;
    }
  }
  return {
    text,
    inlineDataCount,
    generationConfig: (body.generationConfig ?? {}) as Record<string, unknown>,
  };
}

function readOpenAiBody(body: Record<string, unknown>): {
  text: string;
  imageCount: number;
  responseFormatType: string;
  maxTokens: number | undefined;
} {
  const messages = (body.messages ?? []) as Array<{ role?: string; content?: unknown }>;
  let text = "";
  let imageCount = 0;
  for (const message of messages) {
    if (typeof message.content === "string") {
      text += `${message.content}\n`;
      continue;
    }
    if (Array.isArray(message.content)) {
      for (const part of message.content as Array<Record<string, unknown>>) {
        if (typeof part.text === "string") {
          text += `${part.text}\n`;
        }
        if (part.type === "image_url") {
          imageCount += 1;
        }
      }
    }
  }
  const responseFormat = body.response_format as { type?: string } | undefined;
  return {
    text,
    imageCount,
    responseFormatType: responseFormat?.type ?? "prompt_only",
    maxTokens: typeof body.max_tokens === "number" ? body.max_tokens : undefined,
  };
}

describe("component AI adapter · both providers", () => {
  it("replicates structured component output with OpenAI-Compatible and Gemini", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 220, height: 160 }));
    const openAiBodies: Record<string, unknown>[] = [];
    const openAiUrls: string[] = [];

    const openAiProposal = await replicateComponentWithOpenAiCompatible({
      apiKey: "sk-component-key",
      baseUrl: "https://api.example.com/v1",
      model: "gpt-4.1-mini",
      images: [png],
      brief: "做一个吸光且带弹性的暗色按钮",
      tasteContext: {
        manifest: { slug: "my-taste", name: "暗色摄影棚", summary: "克制高光", tags: ["暗色"] },
        recentComponents: [
          { slug: "prev-button", name: "前作按钮", summary: "弹簧按钮", tags: ["弹性", "微交互"] },
        ],
      },
      sourceSummaries: [{ inspirationId: "insp_1", title: "霓虹按钮", mediaKind: "image" }],
      targetContext: { slug: "studio-card", version: 2 },
      compileCheck: async () => ({ warnings: ["minor lint"] }),
      fetchImpl: async (input, init) => {
        openAiUrls.push(typeof input === "string" ? input : input.toString());
        openAiBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return openAiResponse(JSON.stringify(buildProposalPayload()));
      },
    });

    expect(openAiUrls).toEqual(["https://api.example.com/v1/chat/completions"]);
    expect(openAiProposal.summary).toBe("磁吸光标按钮");
    expect(openAiProposal.code).toBe(VALID_CODE);
    expect(openAiProposal.runtimeDeps).toEqual(["react"]);
    expect(openAiProposal.aestheticTags).toEqual(["弹性", "暗色高光"]);
    expect(openAiProposal.previewParams?.viewport).toEqual({ width: 720, height: 420 });
    expect(openAiProposal.warnings).toEqual(["minor lint"]);

    const openAiBody = readOpenAiBody(openAiBodies[0] ?? {});
    expect(openAiBody.responseFormatType).toBe("json_schema");
    expect(openAiBody.imageCount).toBe(1);
    expect(openAiBody.maxTokens).toBeGreaterThan(0);
    expect(openAiBody.text).toContain("做一个吸光且带弹性的暗色按钮");
    expect(openAiBody.text).toContain("弹性(x1)");
    expect(openAiBody.text).toContain("暗色摄影棚");
    expect(openAiBody.text).toContain("studio-card v2");

    const geminiBodies: Record<string, unknown>[] = [];
    const geminiUrls: string[] = [];
    const geminiHeaders: Record<string, string>[] = [];
    const geminiProposal = await replicateComponentWithGemini({
      apiKey: "AIza-component-key",
      model: "gemini-2.5-flash",
      images: [png],
      brief: "做一个吸光且带弹性的暗色按钮",
      tasteContext: {
        manifest: { slug: "my-taste", name: "暗色摄影棚", summary: "克制高光", tags: ["暗色"] },
        recentComponents: [
          { slug: "prev-button", name: "前作按钮", summary: "弹簧按钮", tags: ["弹性", "微交互"] },
        ],
      },
      compileCheck: async () => undefined,
      fetchImpl: async (input, init) => {
        geminiUrls.push(typeof input === "string" ? input : input.toString());
        geminiHeaders.push((init?.headers ?? {}) as Record<string, string>);
        geminiBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        return geminiResponse(JSON.stringify(buildProposalPayload()));
      },
    });

    expect(geminiUrls).toEqual([
      "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent",
    ]);
    expect(geminiHeaders[0]?.["x-goog-api-key"]).toBe("AIza-component-key");
    expect(geminiProposal.summary).toBe("磁吸光标按钮");
    expect(geminiProposal.aestheticTags).toEqual(["弹性", "暗色高光"]);
    const geminiBody = readGeminiBody(geminiBodies[0] ?? {});
    expect(geminiBody.generationConfig.responseJsonSchema).toBeDefined();
    expect(geminiBody.inlineDataCount).toBe(1);
    expect(geminiBody.text).toContain("做一个吸光且带弹性的暗色按钮");
    expect(geminiBody.text).toContain("弹性(x1)");
  });

  it("refines with current source, preview params, instruction and last compile errors", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 180, height: 140 }));
    const currentPreview = {
      viewport: { width: 720, height: 420 },
      background: "dark" as const,
      scale: 1,
      defaultProps: { label: "立即体验" },
      autoplay: true,
      respectReducedMotion: true,
    };

    for (const provider of ["openai-compatible", "gemini"] as const) {
      const bodies: Record<string, unknown>[] = [];
      const result =
        provider === "gemini"
          ? await refineComponentWithGemini({
              apiKey: "AIza-refine-key",
              model: "gemini-2.5-flash",
              instruction: "把按钮做得更克制，减小圆角",
              currentCode: VALID_CODE,
              previewParams: currentPreview,
              componentMeta: {
                slug: "studio-card",
                name: "磁吸光标按钮",
                version: 2,
                summary: "原有说明",
                tags: ["弹性"],
              },
              lastCompileErrors: "COMPONENT_COMPILE_FAILED: Unexpected token (line 4, column 12)",
              tasteContext: {
                recentComponents: [{ slug: "prev", tags: ["克制"] }],
              },
              fetchImpl: async (_input, init) => {
                bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
                return geminiResponse(JSON.stringify(buildRefinePayload()));
              },
            })
          : await refineComponentWithOpenAiCompatible({
              apiKey: "sk-refine-key",
              baseUrl: "https://api.example.com/v1",
              model: "gpt-4.1-mini",
              images: [png],
              instruction: "把按钮做得更克制，减小圆角",
              currentCode: VALID_CODE,
              previewParams: currentPreview,
              componentMeta: {
                slug: "studio-card",
                name: "磁吸光标按钮",
                version: 2,
                summary: "原有说明",
                tags: ["弹性"],
              },
              lastCompileErrors: "COMPONENT_COMPILE_FAILED: Unexpected token (line 4, column 12)",
              tasteContext: {
                recentComponents: [{ slug: "prev", tags: ["克制"] }],
              },
              fetchImpl: async (_input, init) => {
                bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
                return openAiResponse(JSON.stringify(buildRefinePayload()));
              },
            });

      expect(result.code).toBe(REFINED_CODE);
      expect(result.summary).toBe("磁吸光标按钮 · 紧凑版");
      expect(result.aestheticTags).toEqual(["弹性", "克制"]);
      expect(result.designNotes).toContain("缩小圆角并降低回弹幅度");
      const body = bodies[0] ?? {};
      const text = provider === "gemini" ? readGeminiBody(body).text : readOpenAiBody(body).text;
      expect(text).toContain("把按钮做得更克制，减小圆角");
      expect(text).toContain("useState(false)");
      expect(text).toContain('"background":"dark"');
      expect(text).toContain("Unexpected token");
      expect(text).toContain("克制(x1)");
    }
  });

  it("downgrades response_format / responseJsonSchema on unsupported 400 responses", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 160, height: 120 }));
    const seenModes: string[] = [];
    let calls = 0;
    const openAiProposal = await replicateComponentWithOpenAiCompatible({
      apiKey: "sk-downgrade",
      baseUrl: "https://api.example.com/v1",
      images: [png],
      brief: "降级测试",
      fetchImpl: async (_input, init) => {
        calls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const mode = readOpenAiBody(body).responseFormatType;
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
        return openAiResponse(JSON.stringify(buildProposalPayload()));
      },
    });
    expect(seenModes).toEqual(["json_schema", "json_object", "prompt_only"]);
    expect(calls).toBe(3);
    expect(openAiProposal.code).toBe(VALID_CODE);

    let geminiCalls = 0;
    const geminiSchemaFlags: boolean[] = [];
    const geminiProposal = await replicateComponentWithGemini({
      apiKey: "AIza-downgrade",
      images: [png],
      brief: "降级测试",
      fetchImpl: async (_input, init) => {
        geminiCalls += 1;
        const body = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
        const parsed = readGeminiBody(body);
        geminiSchemaFlags.push(parsed.generationConfig.responseJsonSchema !== undefined);
        if (geminiCalls === 1) {
          return new Response(
            JSON.stringify({ error: { message: "Unknown field responseJsonSchema" } }),
            { status: 400 },
          );
        }
        return geminiResponse(JSON.stringify(buildProposalPayload()));
      },
    });
    expect(geminiCalls).toBe(2);
    expect(geminiSchemaFlags).toEqual([true, false]);
    expect(geminiProposal.summary).toBe("磁吸光标按钮");
  });

  it("blocks malicious outputs (node:fs, fetch, eval, invalid imports) and repairs exactly once", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 160, height: 120 }));
    const cases: Array<{ label: string; code: string; expectedCode: string }> = [
      {
        label: "node:fs",
        code: 'import fs from "node:fs";\nexport default function Component(){ return null; }\n',
        expectedCode: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
      {
        label: "fetch",
        code: 'export default function Component(){ void fetch("https://evil.example"); return null; }\n',
        expectedCode: "COMPONENT_SOURCE_INVALID",
      },
      {
        label: "eval",
        code: 'export default function Component(){ eval("1 + 1"); return null; }\n',
        expectedCode: "COMPONENT_SOURCE_INVALID",
      },
      {
        label: "invalid import",
        code: 'import _ from "lodash";\nexport default function Component(){ return null; }\n',
        expectedCode: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
      {
        label: "relative import",
        code: 'import x from "./local";\nexport default function Component(){ return null; }\n',
        expectedCode: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
    ];

    for (const provider of ["openai-compatible", "gemini"] as const) {
      for (const testCase of cases) {
        const badPayload = buildProposalPayload({ code: testCase.code });
        const bodies: Record<string, unknown>[] = [];
        let calls = 0;
        const run = async (responses: () => Response) => {
          const fetchImpl = async (_input: string | URL | Request, init?: RequestInit) => {
            calls += 1;
            bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
            return responses();
          };
          if (provider === "gemini") {
            return replicateComponentWithGemini({
              apiKey: "AIza-malicious",
              images: [png],
              brief: "恶意输出测试",
              fetchImpl,
            });
          }
          return replicateComponentWithOpenAiCompatible({
            apiKey: "sk-malicious",
            baseUrl: "https://api.example.com/v1",
            images: [png],
            brief: "恶意输出测试",
            fetchImpl,
          });
        };
        const respond = (body: Record<string, unknown>) =>
          provider === "gemini"
            ? geminiResponse(JSON.stringify(body))
            : openAiResponse(JSON.stringify(body));

        await expect(run(() => respond(badPayload))).rejects.toMatchObject({
          code: testCase.expectedCode,
        });
        expect(calls).toBe(2);
        const repairText =
          provider === "gemini"
            ? readGeminiBody(bodies[1] ?? {}).text
            : readOpenAiBody(bodies[1] ?? {}).text;
        expect(repairText).toContain(testCase.expectedCode);

        calls = 0;
        bodies.length = 0;
        let attempt = 0;
        const fixed = await run(() => {
          attempt += 1;
          return respond(attempt === 1 ? badPayload : buildProposalPayload());
        });
        expect(fixed.code).toBe(VALID_CODE);
        expect(calls).toBe(2);
        const repairSuccessText =
          provider === "gemini"
            ? readGeminiBody(bodies[1] ?? {}).text
            : readOpenAiBody(bodies[1] ?? {}).text;
        expect(repairSuccessText).toContain(testCase.expectedCode);
      }
    }

    expect(() =>
      validateComponentSource(`export default function Component(){ return <div/>; }`, {
        runtimeDeps: ["react"],
      }),
    ).not.toThrow();
    expect(() => validateComponentSource(`import fs from "node:fs";`)).toThrowError(
      expect.objectContaining({ code: "COMPONENT_IMPORT_NOT_ALLOWED" }),
    );
  });

  it("runs compile smoke validation and repairs exactly once with exact esbuild-style errors", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 150, height: 110 }));
    for (const provider of ["openai-compatible", "gemini"] as const) {
      const bodies: Record<string, unknown>[] = [];
      let calls = 0;
      let compileCalls = 0;
      let invalidJsonCalls = 0;
      const invalidJsonBodies: Record<string, unknown>[] = [];
      const invalidJsonFetch = async (_input: string | URL | Request, init?: RequestInit) => {
        invalidJsonCalls += 1;
        invalidJsonBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        if (invalidJsonCalls === 1) {
          return provider === "gemini"
            ? geminiResponse("not-json-at-all")
            : openAiResponse("not-json-at-all");
        }
        return provider === "gemini"
          ? geminiResponse(JSON.stringify(buildProposalPayload()))
          : openAiResponse(JSON.stringify(buildProposalPayload()));
      };
      const repairedJson =
        provider === "gemini"
          ? await replicateComponentWithGemini({
              apiKey: "AIza-json-repair",
              images: [png],
              brief: "JSON 修复",
              compileCheck: async () => ({ warnings: [] }),
              fetchImpl: invalidJsonFetch,
            })
          : await replicateComponentWithOpenAiCompatible({
              apiKey: "sk-json-repair",
              baseUrl: "https://api.example.com/v1",
              images: [png],
              brief: "JSON 修复",
              compileCheck: async () => ({ warnings: [] }),
              fetchImpl: invalidJsonFetch,
            });
      expect(repairedJson.code).toBe(VALID_CODE);
      expect(invalidJsonCalls).toBe(2);
      const invalidJsonRepairText =
        provider === "gemini"
          ? readGeminiBody(invalidJsonBodies[1] ?? {}).text
          : readOpenAiBody(invalidJsonBodies[1] ?? {}).text;
      expect(invalidJsonRepairText).toContain("AI_RESPONSE_INVALID");
      const compileCheck: ComponentCompileCheck = async () => {
        compileCalls += 1;
        if (compileCalls === 1) {
          throw new BowerError(
            "COMPONENT_COMPILE_FAILED",
            "Component compile failed: Unexpected token",
            {
              errors: [
                {
                  text: "Unexpected token",
                  location: {
                    file: "Component.tsx",
                    line: 4,
                    column: 12,
                    lineText: "return <div>;",
                  },
                },
              ],
            },
          );
        }
        return { warnings: ["compiled"] };
      };
      const fetchImpl = async (_input: string | URL | Request, init?: RequestInit) => {
        calls += 1;
        bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        const payload =
          calls === 1
            ? buildProposalPayload({
                code: "export default function Component() {\n  return <div>;\n}\n",
              })
            : buildProposalPayload();
        return provider === "gemini"
          ? geminiResponse(JSON.stringify(payload))
          : openAiResponse(JSON.stringify(payload));
      };
      const result =
        provider === "gemini"
          ? await replicateComponentWithGemini({
              apiKey: "AIza-compile",
              images: [png],
              brief: "编译冒烟",
              compileCheck,
              fetchImpl,
            })
          : await replicateComponentWithOpenAiCompatible({
              apiKey: "sk-compile",
              baseUrl: "https://api.example.com/v1",
              images: [png],
              brief: "编译冒烟",
              compileCheck,
              fetchImpl,
            });
      expect(calls).toBe(2);
      expect(compileCalls).toBe(2);
      expect(result.warnings).toContain("compiled");
      const repairText =
        provider === "gemini"
          ? readGeminiBody(bodies[1] ?? {}).text
          : readOpenAiBody(bodies[1] ?? {}).text;
      expect(repairText).toContain("Unexpected token");
      expect(repairText).toContain("line 4");
      expect(repairText).toContain("column 12");

      let failingCalls = 0;
      const alwaysFail: ComponentCompileCheck = async () => {
        failingCalls += 1;
        throw new BowerError("COMPONENT_COMPILE_FAILED", "Component compile failed: syntax error", {
          errors: [{ text: "syntax error", location: { line: 2, column: 1 } }],
        });
      };
      const failingFetch = async () =>
        provider === "gemini"
          ? geminiResponse(JSON.stringify(buildProposalPayload()))
          : openAiResponse(JSON.stringify(buildProposalPayload()));
      await expect(
        provider === "gemini"
          ? replicateComponentWithGemini({
              apiKey: "AIza-compile",
              images: [png],
              brief: "编译失败",
              compileCheck: alwaysFail,
              fetchImpl: failingFetch,
            })
          : replicateComponentWithOpenAiCompatible({
              apiKey: "sk-compile",
              baseUrl: "https://api.example.com/v1",
              images: [png],
              brief: "编译失败",
              compileCheck: alwaysFail,
              fetchImpl: failingFetch,
            }),
      ).rejects.toMatchObject({ code: "COMPONENT_COMPILE_FAILED" });
      expect(failingCalls).toBe(2);
    }
  });

  it("repairs schema failures once and fails truncated responses cleanly", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 150, height: 110 }));
    for (const provider of ["openai-compatible", "gemini"] as const) {
      let schemaCalls = 0;
      const schemaBodies: Record<string, unknown>[] = [];
      const schemaFetch = async (_input: string | URL | Request, init?: RequestInit) => {
        schemaCalls += 1;
        schemaBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        const payload = schemaCalls === 1 ? { summary: "缺少必填字段" } : buildProposalPayload();
        return provider === "gemini"
          ? geminiResponse(JSON.stringify(payload))
          : openAiResponse(JSON.stringify(payload));
      };
      const result =
        provider === "gemini"
          ? await replicateComponentWithGemini({
              apiKey: "AIza-schema",
              images: [png],
              brief: "格式校验",
              fetchImpl: schemaFetch,
            })
          : await replicateComponentWithOpenAiCompatible({
              apiKey: "sk-schema",
              baseUrl: "https://api.example.com/v1",
              images: [png],
              brief: "格式校验",
              fetchImpl: schemaFetch,
            });
      expect(result.code).toBe(VALID_CODE);
      expect(schemaCalls).toBe(2);
      const repairText =
        provider === "gemini"
          ? readGeminiBody(schemaBodies[1] ?? {}).text
          : readOpenAiBody(schemaBodies[1] ?? {}).text;
      expect(repairText).toContain("AI_SCHEMA_VALIDATION_FAILED");

      let truncationCalls = 0;
      const truncatedFetch = async () => {
        truncationCalls += 1;
        return provider === "gemini"
          ? geminiResponse('{"summary":"cut', "MAX_TOKENS")
          : openAiResponse('{"summary":"cut', "length");
      };
      await expect(
        provider === "gemini"
          ? replicateComponentWithGemini({
              apiKey: "AIza-trunc",
              images: [png],
              brief: "截断失败",
              fetchImpl: truncatedFetch,
            })
          : replicateComponentWithOpenAiCompatible({
              apiKey: "sk-trunc",
              baseUrl: "https://api.example.com/v1",
              images: [png],
              brief: "截断失败",
              fetchImpl: truncatedFetch,
            }),
      ).rejects.toMatchObject({ code: "AI_RESPONSE_INVALID" });
      expect(truncationCalls).toBe(2);

      let recoverCalls = 0;
      const recoverBodies: Record<string, unknown>[] = [];
      const recoverFetch = async (_input: string | URL | Request, init?: RequestInit) => {
        recoverCalls += 1;
        recoverBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
        if (recoverCalls === 1) {
          return provider === "gemini"
            ? geminiResponse('{"summary":"cut', "MAX_TOKENS")
            : openAiResponse('{"summary":"cut', "length");
        }
        return provider === "gemini"
          ? geminiResponse(JSON.stringify(buildProposalPayload()))
          : openAiResponse(JSON.stringify(buildProposalPayload()));
      };
      const recovered =
        provider === "gemini"
          ? await replicateComponentWithGemini({
              apiKey: "AIza-trunc-recover",
              images: [png],
              brief: "截断修复",
              fetchImpl: recoverFetch,
            })
          : await replicateComponentWithOpenAiCompatible({
              apiKey: "sk-trunc-recover",
              baseUrl: "https://api.example.com/v1",
              images: [png],
              brief: "截断修复",
              fetchImpl: recoverFetch,
            });
      expect(recovered.code).toBe(VALID_CODE);
      expect(recoverCalls).toBe(2);
      const recoverText =
        provider === "gemini"
          ? readGeminiBody(recoverBodies[1] ?? {}).text
          : readOpenAiBody(recoverBodies[1] ?? {}).text;
      expect(recoverText).toContain("truncated");
    }
  });

  it("enforces boundOrigin, redirect, metadata-IP, abort and 8-image guards", async () => {
    const png = new Uint8Array(await createSamplePng({ width: 120, height: 90 }));
    let fetchCalls = 0;
    const countingFetch = async () => {
      fetchCalls += 1;
      return openAiResponse(JSON.stringify(buildProposalPayload()));
    };

    await expect(
      replicateComponentWithOpenAiCompatible({
        apiKey: "sk-origin",
        baseUrl: "https://changed.example.com/v1",
        boundOrigin: "https://api.example.com",
        images: [png],
        brief: "origin",
        fetchImpl: countingFetch,
      }),
    ).rejects.toMatchObject({ code: "AI_ENDPOINT_ORIGIN_CHANGED" });

    await expect(
      replicateComponentWithOpenAiCompatible({
        apiKey: "sk-meta",
        baseUrl: "http://169.254.169.254/v1",
        allowLocalLoopback: true,
        images: [png],
        brief: "metadata",
        fetchImpl: countingFetch,
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_URL_BLOCKED" });

    await expect(
      replicateComponentWithGemini({
        apiKey: "AIza-evil",
        baseUrl: "https://proxy.evil.example/v1beta",
        images: [png],
        brief: "gemini origin",
        fetchImpl: countingFetch,
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_URL_BLOCKED" });

    await expect(
      replicateComponentWithOpenAiCompatible({
        apiKey: "sk-redirect",
        baseUrl: "https://api.example.com/v1",
        images: [png],
        brief: "redirect",
        fetchImpl: async () => new Response("", { status: 302 }),
      }),
    ).rejects.toMatchObject({ code: "EXTERNAL_URL_BLOCKED" });

    const controller = new AbortController();
    controller.abort();
    await expect(
      replicateComponentWithGemini({
        apiKey: "AIza-abort",
        images: [png],
        brief: "abort",
        signal: controller.signal,
        fetchImpl: countingFetch,
      }),
    ).rejects.toMatchObject({ code: "AI_JOB_CANCELLED" });

    await expect(
      replicateComponentWithGemini({
        apiKey: "AIza-nine",
        images: Array.from({ length: 9 }, () => png),
        brief: "too many",
        fetchImpl: countingFetch,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(
      replicateComponentWithOpenAiCompatible({
        apiKey: "sk-empty",
        baseUrl: "https://api.example.com/v1",
        images: [],
        brief: "no images",
        fetchImpl: countingFetch,
      }),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });

    await expect(
      replicateComponentWithOpenAiCompatible({
        apiKey: "   ",
        baseUrl: "https://api.example.com/v1",
        images: [png],
        brief: "no key",
        fetchImpl: countingFetch,
      }),
    ).rejects.toMatchObject({ code: "AI_NOT_CONFIGURED" });

    expect(fetchCalls).toBe(0);
  });
});

describe("component prompt and taste memory aggregation", () => {
  it("aggregates adopted component tags and personal rules deterministically", () => {
    const tokens = deriveTasteTokens({ paletteOklch: ["oklch(0.55 0.19 255)"] }).tokens;
    const designMd = [
      "# 我的风格",
      "<!-- bower:derived:end -->",
      "",
      "## Personal Do",
      "",
      "- 边框保持 1px 柔和对比",
      "- 动效只使用透明度与位移",
      "",
      "## Personal Don't",
      "",
      "- 不要大面积纯黑背景",
      "",
    ].join("\n");
    const recentComponents = [
      {
        slug: "old-button",
        name: "旧按钮",
        summary: "初版按钮",
        tags: ["弹性", "微交互"],
        runtimeDeps: ["react"],
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
      {
        slug: "new-card",
        name: "新卡片",
        summary: "玻璃质感卡片",
        tags: ["弹性", "高光"],
        runtimeDeps: ["react", "lucide-react"],
        updatedAt: "2026-01-03T00:00:00.000Z",
      },
    ];
    const summary = buildComponentTasteSummary({
      manifest: { slug: "my-taste", name: "暗色摄影棚", summary: "克制高光", tags: ["暗色"] },
      tokens,
      designMd,
      recentComponents,
    });
    expect(summary).toContain("暗色摄影棚");
    expect(summary).toContain("弹性(x2)");
    expect(summary).toContain("微交互(x1)");
    expect(summary).toContain("新卡片");
    expect(summary).toContain("边框保持 1px 柔和对比");
    expect(summary).toContain("不要大面积纯黑背景");
    expect(summary).toContain("间距=balanced");
    expect(summary.length).toBeLessThanOrEqual(6000);
    expect(
      buildComponentTasteSummary({
        manifest: { slug: "my-taste", name: "暗色摄影棚", summary: "克制高光", tags: ["暗色"] },
        tokens,
        designMd,
        recentComponents,
      }),
    ).toBe(summary);

    const replicationPrompt = buildComponentReplicationPrompt({
      brief: "做一个带弹性的暗色按钮",
      tasteSummary: summary,
      sourceSummaries: [
        { inspirationId: "insp_1", title: "按钮参考", mediaKind: "video", frameCount: 4 },
      ],
      targetContext: { slug: "studio-card", name: "按钮", version: 3 },
    });
    expect(COMPONENT_PROMPT_VERSION).toBe("component-v1");
    expect(replicationPrompt).toContain("做一个带弹性的暗色按钮");
    expect(replicationPrompt).toContain("弹性(x2)");
    expect(replicationPrompt).toContain("视频关键帧");
    expect(replicationPrompt).toContain("studio-card");
    expect(replicationPrompt).toContain("64 KiB");

    const refinePrompt = buildComponentRefinePrompt({
      instruction: "让圆角更小",
      currentCode: VALID_CODE,
      previewParams: {
        viewport: { width: 720, height: 420 },
        background: "dark",
        scale: 1,
        defaultProps: {},
        autoplay: true,
        respectReducedMotion: true,
      },
      componentMeta: { slug: "studio-card", name: "按钮", version: 2, tags: ["弹性"] },
      lastCompileErrors: "COMPONENT_COMPILE_FAILED: syntax error (line 2, column 1)",
      tasteSummary: summary,
    });
    expect(refinePrompt).toContain("让圆角更小");
    expect(refinePrompt).toContain("useState(false)");
    expect(refinePrompt).toContain('"background":"dark"');
    expect(refinePrompt).toContain("syntax error");
    expect(refinePrompt).toContain("changeSummary");
  });
});
