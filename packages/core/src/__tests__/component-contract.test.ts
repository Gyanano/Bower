import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { type AiComponentProposal, BowerError } from "@bower/shared";
import { afterEach, describe, expect, it } from "vitest";
import {
  componentImportRequiresRuntimeDep,
  VaultManager,
  validateComponentSource,
} from "../index.js";

const VALID_CODE = [
  'import { useState } from "react";',
  "",
  "export default function Component() {",
  "  const [active, setActive] = useState(false);",
  '  return <button type="button" onClick={() => setActive((v) => !v)}>{active ? "开" : "关"}</button>;',
  "}",
  "",
].join("\n");

const VALID_PROVENANCE = {
  sourceInspirationIds: ["insp_01abcdef"],
  provider: "gemini" as const,
  model: "gemini-2.5-flash",
  promptHash: "9f2c4d1b7a5e8036c4b2a1908f7e6d5c4b3a291807f6e5d4c3b2a1908f7e6d5c",
  promptVersion: "component-v1",
  brief: "做一个吸光且带弹性的暗色按钮",
  createdAt: "2026-01-01T00:00:00.000Z",
};

const tempRoots: string[] = [];

afterEach(async () => {
  for (const root of tempRoots.splice(0)) {
    await fsp.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  }
});

async function openTestVault(): Promise<{ root: string; vault: VaultManager; vaultDir: string }> {
  const root = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-component-contract-"));
  tempRoots.push(root);
  const vaultDir = path.join(root, "vault");
  const vault = new VaultManager({ cacheRootOverride: path.join(root, "cache") });
  await vault.open(vaultDir, { name: "Component Contract Vault", createIfMissing: true });
  return { root, vault, vaultDir };
}

function expectBowerErrorCode(fn: () => unknown, code: string): BowerError {
  let caught: unknown;
  try {
    fn();
  } catch (error) {
    caught = error;
  }
  expect(BowerError.isBowerError(caught)).toBe(true);
  if (!BowerError.isBowerError(caught)) {
    throw new Error(`Expected BowerError ${code}`);
  }
  expect(caught.code).toBe(code);
  return caught;
}

async function expectAsyncBowerErrorCode(
  fn: () => Promise<unknown>,
  code: string,
): Promise<BowerError> {
  let caught: unknown;
  try {
    await fn();
  } catch (error) {
    caught = error;
  }
  expect(BowerError.isBowerError(caught)).toBe(true);
  if (!BowerError.isBowerError(caught)) {
    throw new Error(`Expected BowerError ${code}`);
  }
  expect(caught.code).toBe(code);
  return caught;
}

describe("component contract SSOT and optimistic locking", () => {
  it("reads legacy meta.json with zero migration and rebuilds index from legacy files", async () => {
    const { vault, vaultDir } = await openTestVault();
    try {
      await vault.upsertComponent({
        slug: "legacy-card",
        name: "Legacy Card",
        category: "surfaces",
        code: "export function LegacyCard() { return <div />; }\n",
      });
      const metaPath = path.join(vaultDir, "components", "legacy-card", "meta.json");
      const createdAt = "2025-01-01T00:00:00.000Z";
      const legacyMeta = {
        slug: "legacy-card",
        name: "Legacy Card",
        category: "surfaces",
        framework: "react-tailwind",
        sourceInspirationIds: [],
        isDemo: false,
        status: "canonical",
        version: 3,
        createdAt,
        updatedAt: createdAt,
      };
      await fsp.writeFile(metaPath, `${JSON.stringify(legacyMeta, null, 2)}\n`, "utf8");

      const detail = await vault.getComponent("legacy-card");
      expect(detail?.meta.slug).toBe("legacy-card");
      expect(detail?.meta.version).toBe(3);
      expect(detail?.meta.status).toBe("canonical");
      expect(detail?.meta.instanceUid).toBeUndefined();
      expect(detail?.meta.summary).toBeUndefined();
      expect(detail?.meta.runtimeDeps).toBeUndefined();
      expect(detail?.meta.publication).toBeUndefined();

      const rebuild = await vault.rebuildIndex();
      expect(rebuild.counts.components).toBe(1);
      const listed = vault.listComponents().find((item) => item.slug === "legacy-card");
      expect(listed?.version).toBe(3);
      expect(listed?.instanceUid).toBeUndefined();
    } finally {
      vault.close();
    }
  });

  it("writes and reads all new optional fields, increments version and keeps instanceUid stable", async () => {
    const { vault } = await openTestVault();
    try {
      const created = await vault.upsertComponent({
        slug: "studio-card",
        name: "Studio Card",
        category: "surfaces",
        tasteSlug: "my-taste",
        sourceInspirationIds: ["insp_01abcdef", "insp_01abcdef"],
        summary: "光环随光标吸附并带弹性回弹的按钮",
        tags: ["弹性", "微交互", "弹性"],
        origin: "manual",
        runtimeDeps: ["react", "lucide-react", "react"],
        previewParams: {
          viewport: { width: 720, height: 420 },
          background: "taste",
          scale: 1,
          defaultProps: { label: "立即体验", delayMs: 120, active: true, optional: null },
          autoplay: true,
          respectReducedMotion: true,
        },
        aiReplication: VALID_PROVENANCE,
        publication: {
          visibility: "public",
          slug: "studio-card-public",
          freeCopyQuota: 2,
          pricingTier: "pro",
        },
        status: "canonical",
        code: VALID_CODE,
      });

      expect(created.meta.version).toBe(1);
      expect(created.meta.instanceUid).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
      );
      expect(created.meta.summary).toBe("光环随光标吸附并带弹性回弹的按钮");
      expect(created.meta.tags).toEqual(["弹性", "微交互"]);
      expect(created.meta.origin).toBe("manual");
      expect(created.meta.runtimeDeps).toEqual(["react", "lucide-react"]);
      expect(created.meta.previewParams?.viewport).toEqual({ width: 720, height: 420 });
      expect(created.meta.aiReplication).toEqual(VALID_PROVENANCE);
      expect(created.meta.publication).toEqual({
        visibility: "public",
        slug: "studio-card-public",
        freeCopyQuota: 2,
        pricingTier: "pro",
      });

      const updated = await vault.upsertComponent({
        slug: "studio-card",
        name: "Studio Card V2",
        category: "surfaces",
        code: VALID_CODE,
      });
      expect(updated.meta.version).toBe(2);
      expect(updated.meta.instanceUid).toBe(created.meta.instanceUid);
      expect(updated.meta.summary).toBe(created.meta.summary);
      expect(updated.meta.tags).toEqual(["弹性", "微交互"]);
      expect(updated.meta.publication).toEqual(created.meta.publication);
      expect(updated.meta.previewParams).toEqual(created.meta.previewParams);
      expect((await vault.getComponent("studio-card"))?.code).toBe(VALID_CODE);
    } finally {
      vault.close();
    }
  });

  it("enforces expectedVersion and expectedInstanceUid optimistic locks", async () => {
    const { vault } = await openTestVault();
    try {
      const created = await vault.upsertComponent({
        slug: "locked-card",
        name: "Locked Card",
        category: "surfaces",
        code: VALID_CODE,
      });
      const instanceUid = created.meta.instanceUid ?? "";

      const conflict = await expectAsyncBowerErrorCode(
        () =>
          vault.upsertComponent({
            slug: "locked-card",
            name: "Stale Update",
            category: "surfaces",
            code: VALID_CODE,
            expectedVersion: 2,
          }),
        "VERSION_CONFLICT",
      );
      expect(conflict.details?.actualVersion).toBe(1);

      const mismatch = await expectAsyncBowerErrorCode(
        () =>
          vault.upsertComponent({
            slug: "locked-card",
            name: "Wrong Instance",
            category: "surfaces",
            code: VALID_CODE,
            expectedInstanceUid: "0b9d5f1e-7a0a-4e2e-9e95-6a2f0f2a2c11",
          }),
        "ENTITY_INSTANCE_MISMATCH",
      );
      expect(mismatch.details?.actualInstanceUid).toBe(instanceUid);

      const updated = await vault.upsertComponent({
        slug: "locked-card",
        name: "Locked Card V2",
        category: "surfaces",
        code: VALID_CODE,
        expectedVersion: 1,
        expectedInstanceUid: instanceUid,
      });
      expect(updated.meta.version).toBe(2);
      expect(updated.meta.instanceUid).toBe(instanceUid);
    } finally {
      vault.close();
    }
  });

  it("backfills stable instanceUid lazily for components via ensureEntityInstanceUid", async () => {
    const { vault, vaultDir } = await openTestVault();
    try {
      await vault.upsertComponent({
        slug: "legacy-uid",
        name: "Legacy UID",
        category: "surfaces",
        code: "export function LegacyUid() { return <div />; }\n",
      });
      const metaPath = path.join(vaultDir, "components", "legacy-uid", "meta.json");
      const parsed = JSON.parse(await fsp.readFile(metaPath, "utf8")) as Record<string, unknown>;
      const legacy = { ...parsed };
      delete legacy.instanceUid;
      await fsp.writeFile(metaPath, `${JSON.stringify(legacy, null, 2)}\n`, "utf8");

      const first = await vault.ensureEntityInstanceUid("component", "legacy-uid");
      expect(first.backfilled).toBe(true);
      expect(first.entity.meta.instanceUid).toBeDefined();
      const uid = first.entity.meta.instanceUid;

      const second = await vault.ensureEntityInstanceUid("component", "legacy-uid");
      expect(second.backfilled).toBe(false);
      expect(second.entity.meta.instanceUid).toBe(uid);
      expect(fs.existsSync(metaPath)).toBe(true);

      await vault.upsertComponent({
        slug: "demo-card",
        name: "Demo Card",
        category: "surfaces",
        isDemo: true,
        code: "export function DemoCard() { return <div />; }\n",
      });
      await expectAsyncBowerErrorCode(
        () => vault.ensureEntityInstanceUid("component", "demo-card", { rejectDemoForAi: true }),
        "DEMO_ASSET_READONLY_FOR_AI",
      );
    } finally {
      vault.close();
    }
  });

  it("applies AI component proposals with origin, tags merge, provenance and version locking", async () => {
    const { vault } = await openTestVault();
    try {
      const session = vault.getSessionRef();
      const proposal: AiComponentProposal = {
        summary: "磁吸光标按钮",
        code: VALID_CODE,
        runtimeDeps: ["react"],
        aestheticTags: ["弹性", "暗色高光"],
        warnings: [],
      };

      const created = await vault.applyComponentAiProposal({
        session,
        slug: "ai-card",
        proposal,
        jobId: "job_mock_1",
        provider: "gemini",
        model: "gemini-2.5-flash",
        promptHash: VALID_PROVENANCE.promptHash,
        promptVersion: "component-v1",
        brief: "做一个磁吸按钮",
        sourceInspirationIds: ["insp_01abcdef"],
      });
      expect(created.meta.version).toBe(1);
      expect(created.meta.origin).toBe("ai-replicate");
      expect(created.meta.tags).toEqual(["弹性", "暗色高光"]);
      expect(created.meta.aiReplication?.provider).toBe("gemini");
      expect(created.meta.aiReplication?.jobId).toBe("job_mock_1");
      expect(created.meta.sourceInspirationIds).toEqual(["insp_01abcdef"]);
      expect(created.code).toBe(VALID_CODE);

      const secondProposal: AiComponentProposal = {
        ...proposal,
        summary: "磁吸光标按钮改进版",
        aestheticTags: ["弹性", "柔和"],
      };
      const updated = await vault.applyComponentAiProposal({
        session,
        slug: "ai-card",
        proposal: secondProposal,
        expectedVersion: 1,
        expectedInstanceUid: created.meta.instanceUid,
        jobId: "job_mock_2",
        provider: "gemini",
        model: "gemini-2.5-flash-lite",
        promptHash: VALID_PROVENANCE.promptHash,
      });
      expect(updated.meta.version).toBe(2);
      expect(updated.meta.instanceUid).toBe(created.meta.instanceUid);
      expect(updated.meta.tags).toEqual(["弹性", "暗色高光", "柔和"]);
      expect(updated.meta.aiReplication?.jobId).toBe("job_mock_2");
      expect(updated.meta.aiReplication?.baseComponentVersion).toBe(1);

      await expectAsyncBowerErrorCode(
        () =>
          vault.applyComponentAiProposal({
            session,
            slug: "ai-card",
            proposal: secondProposal,
            expectedVersion: 1,
          }),
        "VERSION_CONFLICT",
      );

      await vault.upsertComponent({
        slug: "demo-ai-card",
        name: "Demo AI Card",
        category: "surfaces",
        isDemo: true,
        code: VALID_CODE,
      });
      await expectAsyncBowerErrorCode(
        () =>
          vault.applyComponentAiProposal({
            session,
            slug: "demo-ai-card",
            proposal,
          }),
        "DEMO_ASSET_READONLY_FOR_AI",
      );
    } finally {
      vault.close();
    }
  });
});

describe("component source static validation", () => {
  it("accepts allowlisted imports and ignores forbidden words inside comments and strings", () => {
    const result = validateComponentSource(
      [
        '// fetch("https://example.com") eval( localStorage',
        'import { motion } from "motion/react";',
        'import { motion as m } from "motion";',
        "",
        "export default function Component() {",
        '  const label = "eval(fetch(localStorage)) window.parent";',
        "  return <m.div>{label}</m.div>;",
        "}",
      ].join("\n"),
      { runtimeDeps: ["react", "motion"] },
    );
    expect(result.imports).toEqual(["motion/react", "motion"]);
    expect(result.requiredRuntimeDeps).toEqual(["motion"]);
    expect(componentImportRequiresRuntimeDep("react-dom/client")).toBe("react-dom");
    expect(componentImportRequiresRuntimeDep("lodash")).toBeNull();
  });

  it("rejects malicious fixtures in static validation", () => {
    const cases: Array<{ code: string; expected: string; runtimeDeps?: ["react"] }> = [
      {
        code: 'import fs from "node:fs"; export default function C(){return null;}',
        expected: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
      {
        code: 'import x from "electron"; export default function C(){return null;}',
        expected: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
      {
        code: 'import x from "./local"; export default function C(){return null;}',
        expected: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
      {
        code: 'import x from "../escape"; export default function C(){return null;}',
        expected: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
      {
        code: 'import x from "lodash"; export default function C(){return null;}',
        expected: "COMPONENT_IMPORT_NOT_ALLOWED",
      },
      {
        code: 'import x from "lucide-react"; export default function C(){return null;}',
        expected: "COMPONENT_IMPORT_NOT_ALLOWED",
        runtimeDeps: ["react"],
      },
      {
        code: 'export default function C(){ return import("react"); }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ eval("1"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ new Function("return 1")(); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ fetch("https://example.com"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: "export default function C(){ new XMLHttpRequest(); return null; }",
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ new WebSocket("wss://x"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ window.parent.postMessage("x", "*"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ window.top.location.href = "/"; return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: "export default function C(){ return document.cookie; }",
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ localStorage.getItem("x"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ require("fs"); return null; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: ["```const label = `$", '{eval("1")}`;```'].join(""),
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ return <img src="https://evil.example/tracker.png" />; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
      {
        code: 'export default function C(){ return <a href="http://evil.example/">x</a>; }',
        expected: "COMPONENT_SOURCE_INVALID",
      },
    ];
    for (const testCase of cases) {
      expectBowerErrorCode(
        () =>
          validateComponentSource(testCase.code, {
            runtimeDeps: testCase.runtimeDeps ?? ["react"],
          }),
        testCase.expected,
      );
    }
    const oversized = `export default function C(){ return null; }\n${"a".repeat(65536)}`;
    expectBowerErrorCode(() => validateComponentSource(oversized), "COMPONENT_SOURCE_INVALID");
  });

  it("rejects malicious code at upsertComponent without writing component files", async () => {
    const { vault, vaultDir } = await openTestVault();
    try {
      await expectAsyncBowerErrorCode(
        () =>
          vault.upsertComponent({
            slug: "evil-card",
            name: "Evil Card",
            category: "surfaces",
            runtimeDeps: ["react"],
            code: 'export default function Component(){ fetch("https://evil.example"); return null; }\n',
          }),
        "COMPONENT_SOURCE_INVALID",
      );
      expect(fs.existsSync(path.join(vaultDir, "components", "evil-card"))).toBe(false);
      expect(await vault.getComponent("evil-card")).toBeNull();

      await expectAsyncBowerErrorCode(
        () =>
          vault.upsertComponent({
            slug: "evil-import",
            name: "Evil Import",
            category: "surfaces",
            code: 'import x from "lodash"; export default function Component(){ return null; }\n',
          }),
        "COMPONENT_IMPORT_NOT_ALLOWED",
      );
    } finally {
      vault.close();
    }
  });
});
