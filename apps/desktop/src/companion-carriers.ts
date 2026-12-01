import type { BrowserWindow } from "electron";

import { getAppStateSnapshot, getCompanionSnapshot, setCompanionDesktopPosition, updateCompanion } from "./app-state.js";
import { createCompanionCarrierPool } from "./companion-carrier-pool.js";
import { createPetController } from "./companion-carrier.js";
import type { CompanionRecord, CompanionSnapshot } from "./companion-state.js";
import { normalizeDefaultPetPositionState } from "./default-pet-position-state.js";
import { bindDefaultPetChatWindow, collapseDefaultPetChat, openDefaultPetCheckIn, unbindDefaultPetChatWindow } from "./default-pet-chat.js";

type Carrier = ReturnType<typeof createPetController>;
type Pool = ReturnType<typeof createCompanionCarrierPool<Carrier>>;

let pool: Pool | undefined;
let disposing = false;
let selectedChatWindow: BrowserWindow | null = null;
let lastAway = false;
const borrows = new Map<string, Set<symbol>>();
const canonicalVisibility = new Map<string, boolean>();
/** Hidden primaries that external activity brought back; never persisted. */
const shownByActivity = new Set<string>();
const desktopVisibilityListeners = new Set<() => void>();

function findCompanion(id: string): CompanionRecord | undefined {
  return getCompanionSnapshot().companions.find((record) => record.id === id);
}

/** Whether a companion belongs on the desktop, by saved choice or external activity. */
export function isCompanionOnDesktop(record: Pick<CompanionRecord, "id" | "visible">): boolean {
  return record.visible || shownByActivity.has(record.id);
}

/** The companion snapshot with activity-shown companions reported as visible. */
export function getDesktopCompanionSnapshot(): CompanionSnapshot {
  return withDesktopVisibility(getCompanionSnapshot());
}

function withDesktopVisibility(snapshot: CompanionSnapshot): CompanionSnapshot {
  return {
    ...snapshot,
    companions: snapshot.companions.map((record) => ({ ...record, visible: isCompanionOnDesktop(record) })),
  };
}

/** Notified when external activity, or undoing it, changes a companion's desktop visibility. */
export function subscribeDesktopVisibility(listener: () => void): () => void {
  desktopVisibilityListeners.add(listener);
  return () => desktopVisibilityListeners.delete(listener);
}

function notifyDesktopVisibility(): void {
  for (const listener of desktopVisibilityListeners) listener();
}

/** Forget that activity showed this companion; its saved visibility applies again. */
export function clearShownByActivity(companionId: string): void {
  if (shownByActivity.delete(companionId)) notifyDesktopVisibility();
}

function selectChatWindow(window: BrowserWindow | null): void {
  if (selectedChatWindow === window) return;
  if (selectedChatWindow) {
    collapseDefaultPetChat();
    unbindDefaultPetChatWindow();
  }
  selectedChatWindow = window;
  if (window) bindDefaultPetChatWindow(window);
}

function createPool(): Pool {
  const previousRecords = new WeakMap<Carrier, CompanionRecord>();
  return createCompanionCarrierPool<Carrier>({
    isEligible: (record) => getAppStateSnapshot().pets.installed.some((pet) => pet.id === record.petId && !pet.broken),
    create: (record) => {
      const companionId = record.id;
      let lastRecord = record;
      const currentRecord = (): CompanionRecord | undefined => {
        const current = findCompanion(companionId);
        if (current) lastRecord = current;
        return current;
      };
      const isSelected = (): boolean => getCompanionSnapshot().primaryCompanionId === companionId;
      return createPetController({
        getPetId: () => (currentRecord() ?? lastRecord).petId,
        motionHandleId: companionId,
        getPositionState: () => normalizeDefaultPetPositionState(currentRecord() ?? lastRecord),
        recordPosition: (position, displayKey) => setCompanionDesktopPosition(companionId, position, displayKey),
        resetPosition: (position) => setCompanionDesktopPosition(companionId, position),
        setVisibleIntent: (visible) => {
          if (!visible) {
            borrows.delete(companionId);
            clearShownByActivity(companionId);
          }
          if (currentRecord()) updateCompanion(companionId, { visible });
        },
        getVisibleIntent: () => currentRecord()?.visible ?? false,
        isOnDesktop: () => {
          const current = currentRecord();
          return current !== undefined && isCompanionOnDesktop(current);
        },
        shouldShowForExternalEvent: (_visible, paused) => {
          const current = currentRecord();
          if (paused || !current) return false;
          // Activity is an explicit display trigger; saved visibility only controls startup.
          return current.visible || isSelected();
        },
        noteExternalShow: () => {
          const current = currentRecord();
          if (!current || current.visible || !isSelected() || shownByActivity.has(companionId)) return;
          shownByActivity.add(companionId);
          reconcileCompanionCarriers(getCompanionSnapshot(), lastAway);
          notifyDesktopVisibility();
        },
        noteTemporaryHide: () => clearShownByActivity(companionId),
        bindChatWindow: (window) => {
          if (isSelected()) selectChatWindow(window);
        },
        collapseChatWindow: (window) => {
          if (selectedChatWindow === window) collapseDefaultPetChat();
        },
        unbindChatWindow: (window) => {
          if (selectedChatWindow === window) selectChatWindow(null);
        },
        openManagerCheckIn: () => {
          if (isSelected()) openDefaultPetCheckIn();
        },
      });
    },
    sync: (carrier, record, away) => {
      const previous = previousRecords.get(carrier) ?? null;
      previousRecords.set(carrier, record);
      const selected = getCompanionSnapshot().primaryCompanionId === record.id;
      carrier.syncDefaultCompanion(record, previous, away && selected);
    },
    release: (carrier) => carrier.destroyDefaultPet(),
    select: (carrier, record) => {
      const selected = record && getCompanionSnapshot().primaryCompanionId === record.id;
      selectChatWindow(selected ? carrier?.getDefaultPetWindowForPlugins() ?? null : null);
    },
  });
}

export function reconcileCompanionCarriers(snapshot: CompanionSnapshot, away: boolean): void {
  if (disposing) return;
  lastAway = away;
  const installed = getAppStateSnapshot().pets.installed;
  const presentIds = new Set(snapshot.companions.map((record) => record.id));
  for (const id of canonicalVisibility.keys()) {
    if (!presentIds.has(id)) canonicalVisibility.delete(id);
  }
  for (const id of shownByActivity) {
    if (id !== snapshot.primaryCompanionId) shownByActivity.delete(id);
  }
  for (const record of snapshot.companions) {
    if (canonicalVisibility.get(record.id) === true && !record.visible) borrows.delete(record.id);
    if (record.visible) shownByActivity.delete(record.id);
    canonicalVisibility.set(record.id, record.visible);
  }
  for (const id of borrows.keys()) {
    const record = snapshot.companions.find((item) => item.id === id);
    if (!record || !installed.some((pet) => pet.id === record.petId && !pet.broken)) {
      borrows.delete(id);
    }
  }
  const effectiveSnapshot: CompanionSnapshot = {
    ...snapshot,
    companions: snapshot.companions.map((record) =>
      !record.visible && (borrows.has(record.id) || isCompanionOnDesktop(record)) ? { ...record, visible: true } : record),
  };
  pool ??= createPool();
  pool.reconcile(effectiveSnapshot, away);
}

/** Temporarily show an existing companion without changing its saved visibility. */
export function borrowCompanionForPet(petId: string): {
  readonly companionId: string;
  readonly carrier: Carrier;
  readonly isActive: () => boolean;
  readonly release: () => void;
} | undefined {
  if (disposing) return undefined;
  const snapshot = getCompanionSnapshot();
  if (!pool) reconcileCompanionCarriers(snapshot, lastAway);
  const activePool = pool;
  if (!activePool) return undefined;
  const record = snapshot.companions.find((item) => item.petId === petId);
  if (!record || !getAppStateSnapshot().pets.installed.some((pet) => pet.id === petId && !pet.broken)) {
    return undefined;
  }
  const carrier = activePool.get(record.id);
  if (!carrier) return undefined;

  const holders = borrows.get(record.id) ?? new Set<symbol>();
  const token = Symbol("companion-borrow");
  holders.add(token);
  borrows.set(record.id, holders);
  try {
    reconcileCompanionCarriers(snapshot, lastAway);
  } catch (error) {
    holders.delete(token);
    if (borrows.get(record.id) === holders && holders.size === 0) borrows.delete(record.id);
    throw error;
  }
  if (pool !== activePool || borrows.get(record.id) !== holders || activePool.get(record.id) !== carrier) {
    holders.delete(token);
    if (borrows.get(record.id) === holders && holders.size === 0) borrows.delete(record.id);
    return undefined;
  }

  return {
    companionId: record.id,
    carrier,
    isActive: () => pool === activePool && borrows.get(record.id) === holders && holders.has(token),
    release: () => {
      if (pool !== activePool || borrows.get(record.id) !== holders || !holders.delete(token)) return;
      if (holders.size === 0) borrows.delete(record.id);
      reconcileCompanionCarriers(getCompanionSnapshot(), lastAway);
    },
  };
}

export function getCompanionCarrier(id: string): Carrier | undefined {
  return pool?.get(id);
}

export function listCompanionCarriers(): ReadonlyArray<readonly [string, Carrier]> {
  return pool?.list() ?? [];
}

export function getPrimaryCompanionCarrier(): Carrier | undefined {
  if (!pool) return undefined;
  return pool.get(getCompanionSnapshot().primaryCompanionId);
}

export function disposeCompanionCarriers(): void {
  if (!pool || disposing) return;
  disposing = true;
  try {
    borrows.clear();
    canonicalVisibility.clear();
    shownByActivity.clear();
    pool.dispose();
    pool = undefined;
    lastAway = false;
  } finally {
    disposing = false;
  }
}
