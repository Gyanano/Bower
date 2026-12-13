import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { EncryptedFileSecretStore, type SecretCipher } from "../index.js";

function createDelayedCipher(delayMs = 25): SecretCipher {
  const delay = () => new Promise((resolve) => setTimeout(resolve, delayMs));
  return {
    isAvailable: () => true,
    encrypt: async (plaintext) => {
      await delay();
      return Buffer.from(`delayed:${plaintext}`, "utf8").toString("base64");
    },
    decrypt: async (ciphertext) => {
      await delay();
      const decoded = Buffer.from(ciphertext, "base64").toString("utf8");
      if (!decoded.startsWith("delayed:")) {
        throw new Error("Invalid ciphertext");
      }
      return decoded.slice("delayed:".length);
    },
  };
}

describe("[B6] EncryptedFileSecretStore concurrent serialization", () => {
  const tempDirs: string[] = [];

  async function makeCredsDir(): Promise<string> {
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "bower-b6-"));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    for (const dir of tempDirs.splice(0)) {
      await fsp.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
    }
  });

  it("serializes concurrent double-saves for both providers without losing updates", async () => {
    const credentialsDir = await makeCredsDir();
    const cipher = createDelayedCipher(30);
    const store = new EncryptedFileSecretStore({ credentialsDir, cipher });

    await Promise.all([
      store.setAiApiKey("openai-compatible", "sk-openai-concurrent-1111"),
      store.setAiApiKey("gemini", "AIza-gemini-concurrent-2222"),
    ]);

    const freshReader = new EncryptedFileSecretStore({ credentialsDir, cipher });
    const openaiStatus = await freshReader.getAiKeyStatus("openai-compatible");
    const geminiStatus = await freshReader.getAiKeyStatus("gemini");
    expect(openaiStatus.configured).toBe(true);
    expect(geminiStatus.configured).toBe(true);
    expect(await freshReader.getAiApiKeyForInternalUse("openai-compatible")).toBe(
      "sk-openai-concurrent-1111",
    );
    expect(await freshReader.getAiApiKeyForInternalUse("gemini")).toBe(
      "AIza-gemini-concurrent-2222",
    );
  });

  it("serializes concurrent save + delete across providers without resurrection or lost save", async () => {
    const credentialsDir = await makeCredsDir();
    const cipher = createDelayedCipher(30);
    const store = new EncryptedFileSecretStore({ credentialsDir, cipher });

    await store.setAiApiKey("gemini", "AIza-initial-gemini");
    await store.setAiApiKey("openai-compatible", "sk-initial-openai");

    await Promise.all([
      store.setAiApiKey("openai-compatible", "sk-updated-openai-9999"),
      store.deleteAiApiKey("gemini"),
    ]);

    const freshReader = new EncryptedFileSecretStore({ credentialsDir, cipher });
    expect((await freshReader.getAiKeyStatus("openai-compatible")).configured).toBe(true);
    expect(await freshReader.getAiApiKeyForInternalUse("openai-compatible")).toBe(
      "sk-updated-openai-9999",
    );
    expect((await freshReader.getAiKeyStatus("gemini")).configured).toBe(false);
    expect(await freshReader.getAiApiKeyForInternalUse("gemini")).toBeNull();
  });
});
