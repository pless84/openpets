import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mock } from "node:test";
import { fileURLToPath } from "node:url";

if (!process.execArgv.includes("--experimental-test-module-mocks")) {
  const result = spawnSync(process.execPath, ["--experimental-test-module-mocks", fileURLToPath(import.meta.url)], { stdio: "inherit" });
  assert.equal(result.status, 0);
} else {
  mock.timers.enable({ apis: ["setTimeout"] });

  const makeWindow = () => ({ isDestroyed: () => false });
  const makeCompanion = (id: string) => ({
    record: { id, petId: `${id}-pet`, visible: true },
    pet: { id: `${id}-pet`, broken: false },
    window: makeWindow(),
    paused: false,
    committed: false,
  });
  let companions = { primary: makeCompanion("primary"), assigned: makeCompanion("assigned") };
  let away = false;
  let shownByActivity = new Set<string>();
  let shuttingDown = false;
  let carriersDisposed = false;
  const find = (id: string) => id === "primary" ? companions.primary : companions.assigned;
  const getState = () => ({
    companions: {
      companions: Object.values(companions).map(({ record }) => record),
      primaryCompanionId: "primary",
      pluginPresenters: { "plugin-with-presenter": "assigned" },
    },
    pets: { installed: Object.values(companions).map(({ pet }) => pet) },
  });
  const stub = (name: string, namedExports: Record<string, unknown>) =>
    mock.module(new URL(`../src/${name}.js`, import.meta.url), { namedExports });
  stub("app-state", { getAppStateSnapshot: getState });
  stub("companion-carriers", {
    isCompanionOnDesktop: (record: { readonly id: string; readonly visible: boolean }) =>
      record.visible || shownByActivity.has(record.id),
    getCompanionCarrier: (id: string) => carriersDisposed ? undefined : {
      getDefaultPetPaused: () => find(id).paused,
      getDefaultPetWindowForPlugins: () => find(id).window,
    },
  });
  stub("pet-window", {
    getCommittedCompanionAppearance: (_window: unknown, id: string) =>
      find(id).committed ? { capabilities: { appearanceRevision: "revision" } } : null,
  });
  stub("lan-controller", { isDefaultPetAwayForLan: () => away });
  stub("logger", { debug: () => {}, warn: () => {} });
  const { waitForPluginPresenter } = await import("../src/plugin-companion-readiness.js");

  const flush = async (): Promise<void> => {
    for (let turn = 0; turn < 5; turn += 1) await Promise.resolve();
  };
  const advance = async (milliseconds: number): Promise<void> => {
    for (let elapsed = 0; elapsed < milliseconds; elapsed += 100) {
      mock.timers.tick(100);
      await flush();
    }
  };
  const begin = (pluginId = "plugin", isWanted: () => boolean = () => true) => {
    const wait = { settled: false };
    void waitForPluginPresenter({ pluginId, isWanted, isShuttingDown: () => shuttingDown }).then(() => { wait.settled = true; });
    return wait;
  };
  const reset = (): void => {
    companions = { primary: makeCompanion("primary"), assigned: makeCompanion("assigned") };
    away = false;
    shownByActivity = new Set();
  };

  // A visible pet can take tens of seconds to prepare its artwork.
  const untilCommitted = begin();
  await advance(30_000);
  assert.equal(untilCommitted.settled, false);
  companions.primary.committed = true;
  await advance(1_000);
  assert.equal(untilCommitted.settled, true);

  // A hidden pet that external activity brought back is on its way too.
  reset();
  companions.primary.record.visible = false;
  shownByActivity.add("primary");
  const untilActivityPetCommitted = begin();
  await advance(1_000);
  assert.equal(untilActivityPetCommitted.settled, false);
  companions.primary.committed = true;
  await advance(1_000);
  assert.equal(untilActivityPetCommitted.settled, true);

  // A pet that will not present anything must not hold plugins back.
  for (const makeUnavailable of [
    () => { companions.primary.record.visible = false; },
    () => { companions.primary.paused = true; },
    () => { companions.primary.pet.broken = true; },
    () => { companions.primary.window = { isDestroyed: () => true }; },
    () => { away = true; },
  ]) {
    reset();
    makeUnavailable();
    const immediate = begin();
    await flush();
    assert.equal(immediate.settled, true);
  }

  // Only the plugin's own presenter counts, and the primary stands in for a hidden one.
  reset();
  companions.primary.committed = true;
  const unrelated = begin();
  const assigned = begin("plugin-with-presenter");
  await advance(1_000);
  assert.equal(unrelated.settled, true);
  assert.equal(assigned.settled, false);
  companions.assigned.record.visible = false;
  await advance(1_000);
  assert.equal(assigned.settled, true);

  // The caller losing interest, for example on disable, ends the wait.
  reset();
  let wanted = true;
  const untilUnwanted = begin("plugin", () => wanted);
  await advance(1_000);
  assert.equal(untilUnwanted.settled, false);
  wanted = false;
  await advance(1_000);
  assert.equal(untilUnwanted.settled, true);

  // A pet that never commits delays plugins for a bounded time.
  reset();
  const untilTimeout = begin();
  await advance(120_000);
  assert.equal(untilTimeout.settled, true);

  // Carriers disposed by quitting must not release the plugin before the runtime stops.
  reset();
  wanted = true;
  const untilStopped = begin("plugin", () => wanted);
  await advance(1_000);
  shuttingDown = true;
  carriersDisposed = true;
  await advance(1_000);
  assert.equal(untilStopped.settled, false);
  wanted = false;
  await advance(1_000);
  assert.equal(untilStopped.settled, true);
}
