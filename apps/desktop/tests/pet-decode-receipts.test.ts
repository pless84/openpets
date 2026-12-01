import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { register } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const root = await realpath(await mkdtemp(join(tmpdir(), "openpets-decode-receipts-")));
const petDirectory = join(root, "pets", "receipt-cat");
const clipPath = join(petDirectory, "clips", "idle.webp");
const receiptsPath = join(root, "pet-decode-receipts.json");
const mock = (source: string): string => `data:text/javascript,${encodeURIComponent(source)}`;
const electron = mock(`
  export const app = { getPath: () => ${JSON.stringify(root)} };
  export const shell = {};
  export default { app, shell };
`);
const paths = mock(`
  export function getPetsRoot() { return ${JSON.stringify(join(root, "pets"))}; }
  export function getPetDir(id) { return getPetsRoot() + '/' + id; }
`);
// Modules imported with a launch query form their own graph, like a new app process.
register(mock(`
  const mocks = new Map([['electron', ${JSON.stringify(electron)}], ['./pet-paths.js', ${JSON.stringify(paths)}]]);
  export async function resolve(specifier, context, nextResolve) {
    if (mocks.has(specifier)) return { url: mocks.get(specifier), shortCircuit: true };
    const result = await nextResolve(specifier, context);
    const launch = context.parentURL?.match(/[?]launch=\\d+$/)?.[0];
    return launch && specifier === './pet-decode-receipts.js' ? { ...result, url: result.url + launch } : result;
  }
`), import.meta.url);

type SnapshotModule = typeof import("../src/pet-motion-snapshot.js");

// Every full decode in the Sharp adapter goes through raw().
let decodes = 0;
const originalRaw = sharp.prototype.raw;
sharp.prototype.raw = function countedRaw(this: sharp.Sharp, ...args: Parameters<typeof originalRaw>) {
  decodes += 1;
  return originalRaw.apply(this, args);
};

let launches = 0;

/** Prepare the pet as a new launch would and report how many images it decoded. */
async function launchPet(): Promise<{ readonly decodes: number; readonly clip: Buffer }> {
  launches += 1;
  const modulePath = `../src/pet-motion-snapshot.js?launch=${launches}`;
  const snapshots: SnapshotModule = await import(modulePath);
  const before = decodes;
  try {
    const descriptor = await snapshots.prepareInstalledMotionSnapshot("receipt-cat");
    return { decodes: decodes - before, clip: await readFile(fileURLToPath(descriptor.urls.idle!)) };
  } finally {
    await snapshots.cleanupAllMotionSnapshots();
  }
}

async function createClip(shade: number): Promise<Buffer> {
  const pixels = Buffer.alloc(16 * 32 * 4, shade);
  pixels[3] = 0;
  for (let offset = 16 * 16 * 4; offset < pixels.length; offset += 4) pixels[offset] = shade >> 1;
  return sharp(pixels, { raw: { width: 16, height: 32, channels: 4, pageHeight: 16 } })
    .webp({ lossless: true, loop: 0, delay: [100, 120] })
    .toBuffer();
}

/** Damage the last frame's pixels only, so the header facts stay valid. */
async function createDamagedClip(shade: number): Promise<Buffer> {
  const clip = await createClip(shade);
  clip.fill(0xff, clip.lastIndexOf("VP8L") + 13);
  return clip;
}

async function writeManifest(width: number, extraClip = false): Promise<void> {
  await writeFile(join(petDirectory, "pet.json"), JSON.stringify({
    format: "motion", version: 1, id: "receipt-cat", displayName: "Receipt Cat", description: "Receipt fixture",
    geometry: { width, height: 16, pixelsPerUnit: 1, footAnchor: { x: 8, y: 16 } },
    clips: {
      idle: { file: "clips/idle.webp", frames: 2 },
      ...(extraClip ? { wave: { file: "clips/wave.webp", frames: 2 } } : {}),
    },
    animations: { idle: { play: "loop", loop: "idle" } },
    bindings: { idle: [{ animation: "idle" }], movement: { left: "idle", right: "idle" } },
  }));
}

beforeEach(async () => {
  await rm(receiptsPath, { force: true });
  await rm(petDirectory, { recursive: true, force: true });
  await mkdir(join(petDirectory, "clips"), { recursive: true });
  await writeManifest(16);
  await writeFile(clipPath, await createClip(200));
});

after(async () => {
  sharp.prototype.raw = originalRaw;
  await rm(root, { recursive: true, force: true });
});

test("a relaunch copies unchanged artwork without decoding it again", async () => {
  assert.equal((await launchPet()).decodes, 1);
  const relaunch = await launchPet();
  assert.equal(relaunch.decodes, 0);
  assert.deepEqual(relaunch.clip, await readFile(clipPath));
});

test("changed artwork is decoded, and undecodable artwork stays rejected", async () => {
  await launchPet();
  await writeFile(clipPath, await createClip(100));
  assert.equal((await launchPet()).decodes, 1);

  const damaged = await createDamagedClip(100);
  await writeFile(clipPath, damaged);
  assert.equal((await sharp(damaged, { animated: true }).metadata()).pages, 2);
  await assert.rejects(launchPet());
  await assert.rejects(launchPet(), "a failed decode leaves no receipt");
});

test("decodes finished before preparation stopped are kept", async () => {
  await writeManifest(16, true);
  const wavePath = join(petDirectory, "clips", "wave.webp");
  await writeFile(wavePath, await createDamagedClip(100));
  await assert.rejects(launchPet());
  await writeFile(wavePath, await createClip(100));
  assert.equal((await launchPet()).decodes, 1, "only the repaired clip is decoded");
});

test("a receipt does not replace the manifest checks", async () => {
  await launchPet();
  await writeManifest(20);
  await assert.rejects(launchPet());
});

test("an unusable receipts file only costs a decode", async () => {
  await writeFile(receiptsPath, "{ not json");
  assert.equal((await launchPet()).decodes, 1);
  assert.equal((await launchPet()).decodes, 0, "the damaged file was replaced");
});

test("receipts are not read through a symlink", async () => {
  await launchPet();
  const elsewhere = join(root, "elsewhere.json");
  await writeFile(elsewhere, await readFile(receiptsPath));
  await rm(receiptsPath);
  await symlink(elsewhere, receiptsPath);
  assert.equal((await launchPet()).decodes, 1);
});
