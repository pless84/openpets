import { mkdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { readBoundedRegularFile } from "@open-pets/pet-format/node/files";

import { warn } from "./logger.js";
import type { PetDecodeReceipts } from "./pet-atlas-validation.js";
import { getPetsRoot } from "./pet-paths.js";

const receiptsFileVersion = 1;
const maxReceipts = 4096;
const maxReceiptsFileBytes = 512 * 1024;
const receiptPattern = /^[0-9a-f]{64}$/;

let shared: PetDecodeReceipts | undefined;

/**
 * Receipts for this profile. They live beside the pets root, never inside a pet
 * package, so installed or imported artwork cannot supply its own receipts.
 */
export function getPetDecodeReceipts(): PetDecodeReceipts {
  shared ??= createPetDecodeReceipts(join(getPetsRoot(), "..", "pet-decode-receipts.json"));
  return shared;
}

/**
 * Bounded persisted set of receipts. Use within a session keeps a receipt from
 * being dropped first; a session without new receipts does not write. An
 * unreadable or malformed file counts as empty: artwork is just decoded again.
 */
export function createPetDecodeReceipts(path: string): PetDecodeReceipts {
  let loading: Promise<Set<string>> | undefined;
  let saving: Promise<void> = Promise.resolve();

  function load(): Promise<Set<string>> {
    loading ??= readReceipts(path);
    return loading;
  }

  async function write(): Promise<void> {
    const receipts = [...await load()];
    const tempPath = `${path}.tmp`;
    try {
      await mkdir(dirname(path), { recursive: true });
      const contents = JSON.stringify({ version: receiptsFileVersion, receipts });
      // Writes are serialized, so an existing temp file is left over from a crash.
      await rm(tempPath, { force: true });
      await writeFile(tempPath, contents, { encoding: "utf8", mode: 0o600, flag: "wx" });
      await rename(tempPath, path);
    } catch (error) {
      warn("pet.install", "pet decode receipts could not be saved", { error: String(error) });
    }
  }

  return {
    async has(receipt) {
      const receipts = await load();
      if (!receipts.delete(receipt)) return false;
      receipts.add(receipt);
      return true;
    },
    async add(receipt) {
      const receipts = await load();
      receipts.delete(receipt);
      receipts.add(receipt);
      for (const oldest of receipts) {
        if (receipts.size <= maxReceipts) break;
        receipts.delete(oldest);
      }
      saving = saving.then(write);
      await saving;
    },
  };
}

async function readReceipts(path: string): Promise<Set<string>> {
  try {
    const bytes = await readBoundedRegularFile(path, maxReceiptsFileBytes, "Pet decode receipts");
    return new Set(parseReceipts(JSON.parse(bytes.toString("utf8"))));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      warn("pet.install", "ignoring unreadable pet decode receipts", { error: String(error) });
    }
    return new Set();
  }
}

function parseReceipts(value: unknown): string[] {
  if (typeof value !== "object" || value === null) throw new Error("Pet decode receipts must be an object.");
  const { version, receipts } = value as Record<string, unknown>;
  if (version !== receiptsFileVersion || !Array.isArray(receipts) || receipts.length > maxReceipts) {
    throw new Error("Pet decode receipts have an unsupported shape.");
  }
  if (!receipts.every((receipt): receipt is string => typeof receipt === "string" && receiptPattern.test(receipt))) {
    throw new Error("Pet decode receipts contain an invalid entry.");
  }
  return receipts;
}
