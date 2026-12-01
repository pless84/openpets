import { getAppStateSnapshot } from "./app-state.js";
import { getCompanionCarrier, isCompanionOnDesktop } from "./companion-carriers.js";
import { isDefaultPetAwayForLan } from "./lan-controller.js";
import { debug, warn } from "./logger.js";
import { getPluginPresenterCandidates, resolvePluginCompanionTarget } from "./plugin-companion-target.js";

const pollIntervalMs = 200;
/** Preparing Motion artwork takes tens of seconds on a busy machine. */
const maxWaitMs = 60_000;

/** A companion that is meant to be on screen but has not committed an appearance yet. */
function isPreparing(companionId: string): boolean {
  const state = getAppStateSnapshot();
  const record = state.companions.companions.find((item) => item.id === companionId);
  if (!record || !isCompanionOnDesktop(record)) return false;
  if (!state.pets.installed.some((pet) => pet.id === record.petId && !pet.broken)) return false;
  if (companionId === state.companions.primaryCompanionId && isDefaultPetAwayForLan()) return false;
  const carrier = getCompanionCarrier(companionId);
  if (!carrier || carrier.getDefaultPetPaused()) return false;
  const window = carrier.getDefaultPetWindowForPlugins();
  if (!window || window.isDestroyed()) return false;
  return resolvePluginCompanionTarget("", companionId) === null;
}

/** The plugin's preferred presenter decides; the primary matters only when the assigned one is unavailable. */
function isPresenterPreparing(pluginId: string): boolean {
  for (const companionId of getPluginPresenterCandidates(pluginId)) {
    if (isPreparing(companionId)) return true;
    if (resolvePluginCompanionTarget(pluginId, companionId)) return false;
  }
  return false;
}

export type PluginPresenterWait = {
  readonly pluginId: string;
  /** False once the plugin must not start anymore. */
  readonly isWanted: () => boolean;
  /** Quitting disposes carriers before it stops plugins; that must not look like readiness. */
  readonly isShuttingDown: () => boolean;
};

/**
 * Wait until the plugin's presenter can show its output. Settles at once when no
 * presenter is on its way, and after a bounded time when it never becomes ready.
 */
export async function waitForPluginPresenter({ pluginId, isWanted, isShuttingDown }: PluginPresenterWait): Promise<void> {
  // Counted in polls, so a sleeping computer does not use up the budget.
  let waitedMs = 0;
  while (isWanted()) {
    if (!isShuttingDown()) {
      if (!isPresenterPreparing(pluginId)) {
        if (waitedMs > 0) debug("plugin", "companion presenter ready", { pluginId, waitedMs });
        return;
      }
      if (waitedMs >= maxWaitMs) {
        warn("plugin", "companion presenter not ready; starting plugin anyway", { pluginId, waitedMs });
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    waitedMs += pollIntervalMs;
  }
}
