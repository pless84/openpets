import {
  calculateChatPanelBottom,
  calculateChatPanelY,
  defaultPetChatPanelLayout,
} from "./default-pet-chat-geometry.js";
import { defaultPetWindowSize } from "./display.js";
import type { MotionLayout } from "./pet-motion-layout.js";
import type { PluginBubbleDescriptor } from "./plugin-sdk-bridge.js";
import { defaultPetSprite } from "@open-pets/pet-format/animation";

export type PetShapeRectangle = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

export type PetInteractiveShapeOptions = {
  readonly windowWidth: number;
  readonly windowHeight: number;
  readonly spriteWidth: number;
  readonly spriteHeight: number;
  readonly scale: number;
  readonly motionLayout?: MotionLayout;
  /** Scale used to generate the committed document's overlay CSS, not a live sprite override. */
  readonly motionDocumentScale?: number;
  readonly hasBubble: boolean;
  /** Geometry of the committed pinned HUD; absent when nothing is pinned. */
  readonly pinned?: PinnedBubbleLayout;
  readonly hudScale?: number;
  /** Preferred speech bubble scale; the effective scale is capped by {@link getEffectiveBubbleScale}. */
  readonly bubbleScale?: number;
  /** The transient bubble shows a media preview, which can be larger than a text bubble. */
  readonly bubbleHasMedia?: boolean;
  readonly isExpanded?: boolean;
  readonly isCompactOpen?: boolean;
  /** Practice session overlay: orb + card fill the carrier, so the whole window is interactive. */
  readonly isSessionOpen?: boolean;
  readonly panelWidth?: number;
  readonly panelHeight?: number;
  readonly panelTop?: number;
  readonly panelBottom?: number;
};

export type PetInteractiveShape = {
  readonly shape: readonly PetShapeRectangle[];
  readonly petHitbox: PetShapeRectangle;
  readonly companionLauncher: PetShapeRectangle;
  readonly chatPanel?: PetShapeRectangle;
  readonly compactComposer?: PetShapeRectangle;
};

/**
 * Shared compact-composer envelope. The renderer keeps its normal auto-sized
 * layout, but its textarea and error feedback are bounded to this envelope so
 * the Linux input mask can cover the same maximum geometry.
 */
export const compactComposerGeometry = Object.freeze({
  maxWidth: 196,
  horizontalInset: 8,
  maxHeight: 152,
  bottomGap: 18,
  paddingX: 10,
  paddingY: 8,
  gap: 6,
  borderWidth: 1,
  headerHeight: 20,
  errorMaxHeight: 34,
  textareaMaxHeight: 68,
  controlHeight: 30,
});

export const petBottom = 22;
export const petWindowHitPadding = 28;
const petWindowPinnedLiftUnit = 28;
/** Distance from the carrier bottom to the pinned HUD (matches `.bubble.is-pinned`). */
export const pinnedBubbleBottom = 6;
const bubbleHeight = 156;
const companionLauncherSize = 22;
const companionLauncherInset = 8;
const defaultPanelWidth = 390;
const defaultPanelHeight = 500;
const defaultPanelTop = 14;

// Largest box a transient speech bubble can take at scale 1 (matches the
// `.bubble` max-width and the very-long-message max-height in pet-window-styles).
const bubbleMaxWidth = 220;
// Largest box of a bubble with a media preview (matches `.bubble.has-media`).
const mediaBubbleMaxWidth = 232;
const mediaBubbleMaxHeight = 224;
const bubbleWindowGutter = 18;

function getBubbleMaxHeight(hasMedia: boolean): number {
  return hasMedia ? mediaBubbleMaxHeight : bubbleHeight;
}

/**
 * The speech bubble scale actually rendered. Shrinking is always honored;
 * growing is capped so the largest bubble still fits inside the pet window
 * above the pet, and never drops below the unscaled size. Media bubbles are
 * larger, so they get a tighter cap.
 */
export function getEffectiveBubbleScale(preferredScale: number, windowWidth: number, windowHeight: number, bubbleBottom: number, hasMedia = false): number {
  if (preferredScale <= 1) return preferredScale;
  const maxWidth = hasMedia ? mediaBubbleMaxWidth : bubbleMaxWidth;
  const fitWidth = (windowWidth - bubbleWindowGutter) / maxWidth;
  const fitHeight = (windowHeight - bubbleBottom) / getBubbleMaxHeight(hasMedia);
  return Math.floor(Math.max(1, Math.min(preferredScale, fitWidth, fitHeight)) * 100) / 100;
}

export interface PinnedBubbleLayout {
  /** How far the pet and everything anchored to it moves up. */
  readonly lift: number;
  /** Distance from the carrier bottom to the top edge of the rendered HUD. */
  readonly top: number;
}

export const noPinnedBubble: PinnedBubbleLayout = Object.freeze({ lift: 0, top: 0 });

type PinnedBubbleContent = Pick<
  PluginBubbleDescriptor,
  "actions" | "hud" | "iconName" | "imagePath" | "indicator" | "input" | "markdownHtml" | "svgPath" | "text"
>;

/**
 * Unscaled height of a pinned bubble. Its rows have fixed heights in
 * pet-window-styles, because pinned text and buttons never wrap.
 */
function getPinnedBubbleHeight(bubble: PinnedBubbleContent): number {
  const partHeights: number[] = [];
  const hasBody = bubble.markdownHtml !== undefined || bubble.text !== undefined;
  if (bubble.indicator) {
    partHeights.push(bubble.indicator.borderColor ? 20 : 18);
    if (hasBody) partHeights.push(17);
  }
  if (bubble.svgPath || bubble.imagePath) partHeights.push(66);
  else if (bubble.iconName) partHeights.push(16);
  if (hasBody) {
    const lineBreaks = bubble.markdownHtml !== undefined
      ? bubble.markdownHtml.match(/<br>/g)
      : bubble.text?.match(/\n/g);
    partHeights.push(16 + 13 * (lineBreaks?.length ?? 0));
  }
  if (bubble.hud) {
    const rows = Math.ceil(bubble.hud.items.length / 2);
    partHeights.push(4 + 14 * rows + 6 * (rows - 1));
  }
  if (bubble.input) partHeights.push(28);
  if (bubble.actions?.length) partHeights.push(22);

  const borderAndPadding = 14;
  const gaps = 6 * Math.max(0, partHeights.length - 1);
  return borderAndPadding + gaps + partHeights.reduce((sum, height) => sum + height, 0);
}

/**
 * Places the pet above a pinned HUD. The HUD's height depends on its content,
 * and each pet format keeps its own padding between hitbox and feet, so the
 * lift makes up whatever that padding does not already clear. It never takes
 * room the pet itself needs: a HUD too tall for the carrier overlaps the pet
 * instead of pushing it out of the window.
 */
export function calculatePinnedBubbleLayout(
  bubble: PinnedBubbleContent | undefined,
  hudScale: number,
  spritePadding: number,
  petHeight: number,
): PinnedBubbleLayout {
  if (!bubble) return noPinnedBubble;
  const top = Math.ceil(pinnedBubbleBottom + getPinnedBubbleHeight(bubble) * hudScale);
  const minimumLift = Math.round(petWindowPinnedLiftUnit * hudScale);
  const liftToClearHud = top - spritePadding;
  const freeHeight = Math.floor(defaultPetWindowSize.height - petHeight - spritePadding * 2);
  return { lift: Math.max(minimumLift, Math.min(liftToClearHud, freeHeight)), top };
}

/** Distance from the carrier bottom to the sprite bottom, including the pinned-HUD lift. */
export function getPetWindowSpriteBottomInset(pinnedLift: number): number {
  return petWindowHitPadding + pinnedLift;
}

/**
 * Computes the Linux input shape for the carrier window.
 * When passive, the shape covers the pet hitbox and speech bubbles. When the
 * compact composer is open, it replaces the bubble region. When expanded, the
 * shape encompasses both the pet at the bottom and the attached chat panel above it.
 */
export function calculatePetInteractiveShape(options: PetInteractiveShapeOptions): PetInteractiveShape {
  const scaledWidth = Math.ceil(options.motionLayout?.bodyBounds.width ?? options.spriteWidth * options.scale);
  const scaledHeight = Math.ceil(options.motionLayout?.bodyBounds.height ?? options.spriteHeight * options.scale);
  const overlayHeight = options.motionLayout
    ? Math.ceil(defaultPetSprite.frameHeight * (options.motionDocumentScale ?? options.scale))
    : scaledHeight;
  const pinnedLift = options.pinned?.lift ?? 0;

  if (options.isSessionOpen) {
    const fullWindow: PetShapeRectangle = { x: 0, y: 0, width: options.windowWidth, height: options.windowHeight };
    return {
      shape: [fullWindow],
      petHitbox: fullWindow,
      companionLauncher: { x: 0, y: 0, width: 0, height: 0 },
    };
  }

  const classicHitbox: PetShapeRectangle = {
    x: Math.round((options.windowWidth - (scaledWidth + petWindowHitPadding * 2)) / 2),
    y: Math.round(options.windowHeight - Math.max(0, petBottom - petWindowHitPadding) - pinnedLift - (scaledHeight + petWindowHitPadding * 2)),
    width: scaledWidth + petWindowHitPadding * 2,
    height: scaledHeight + petWindowHitPadding * 2,
  };
  const translateMotionRect = (rect: PetShapeRectangle, layout: MotionLayout): PetShapeRectangle => {
    const x = rect.x + (options.windowWidth - layout.input.windowWidth) / 2;
    const y = rect.y + options.windowHeight - layout.input.windowHeight;
    const left = Math.floor(x);
    const top = Math.floor(y);
    return { x: left, y: top, width: Math.ceil(x + rect.width) - left, height: Math.ceil(y + rect.height) - top };
  };
  const petHitbox = options.motionLayout ? translateMotionRect(options.motionLayout.hitboxBounds, options.motionLayout) : classicHitbox;
  const companionLauncher: PetShapeRectangle = {
    x: petHitbox.x + petHitbox.width - companionLauncherInset - companionLauncherSize,
    y: petHitbox.y + petHitbox.height - companionLauncherInset - companionLauncherSize,
    width: companionLauncherSize,
    height: companionLauncherSize,
  };
  const shape: PetShapeRectangle[] = [petHitbox];
  if (options.motionLayout) shape.push(translateMotionRect(options.motionLayout.bodyBounds, options.motionLayout));

  if (options.pinned && options.pinned.top > 0 && !options.isExpanded) {
    const rawHudWidth = 188;
    const effectiveHudScale = options.hudScale ?? 1;
    const maxHudWidth = Math.max(0, options.windowWidth - 16);
    const hudWidth = Math.min(maxHudWidth, Math.ceil(rawHudWidth * effectiveHudScale));
    const hudHeight = Math.min(options.windowHeight, Math.max(Math.ceil(64 * effectiveHudScale) + pinnedBubbleBottom, options.pinned.top));
    shape.push({
      x: Math.round((options.windowWidth - hudWidth) / 2),
      y: options.windowHeight - hudHeight,
      width: hudWidth,
      height: hudHeight,
    });
  }

  let chatPanel: PetShapeRectangle | undefined;
  let compactComposer: PetShapeRectangle | undefined;
  if (options.isExpanded) {
    const width = options.panelWidth ?? defaultPanelWidth;
    const height = options.panelHeight ?? defaultPanelHeight;
    const panelBottom = options.panelBottom ?? calculateChatPanelBottom(overlayHeight, petBottom, defaultPetChatPanelLayout.gap, pinnedLift);
    const y = options.panelTop !== undefined
      ? options.panelTop
      : calculateChatPanelY(options.windowHeight, height, panelBottom);
    chatPanel = {
      x: Math.round((options.windowWidth - width) / 2),
      y,
      width,
      height,
    };
    shape.push(chatPanel);
  } else if (options.isCompactOpen) {
    const width = Math.min(compactComposerGeometry.maxWidth, Math.max(0, options.windowWidth - compactComposerGeometry.horizontalInset * 2));
    const height = Math.min(compactComposerGeometry.maxHeight, options.windowHeight);
    const compactComposerBottom = Math.ceil(petBottom + overlayHeight + compactComposerGeometry.bottomGap) + pinnedLift;
    compactComposer = {
      x: Math.round((options.windowWidth - width) / 2),
      y: options.windowHeight - compactComposerBottom - height,
      width,
      height,
    };
    shape.push(compactComposer);
  }

  if (options.hasBubble && !options.isExpanded && !options.isCompactOpen) {
    const bubbleBottom = Math.ceil(petBottom + overlayHeight + 8) + pinnedLift;
    const hasMedia = options.bubbleHasMedia === true;
    const bubbleScale = getEffectiveBubbleScale(options.bubbleScale ?? 1, options.windowWidth, options.windowHeight, bubbleBottom, hasMedia);
    const scaledBubbleHeight = Math.ceil(getBubbleMaxHeight(hasMedia) * bubbleScale);
    shape.push({
      x: 0,
      y: Math.max(0, options.windowHeight - bubbleBottom - scaledBubbleHeight),
      width: options.windowWidth,
      height: Math.min(scaledBubbleHeight, options.windowHeight),
    });
  }

  return {
    shape,
    petHitbox,
    companionLauncher,
    ...(chatPanel ? { chatPanel } : {}),
    ...(compactComposer ? { compactComposer } : {}),
  };
}

export function isRectangleContained(inner: PetShapeRectangle, outer: PetShapeRectangle): boolean {
  return inner.x >= outer.x
    && inner.y >= outer.y
    && inner.x + inner.width <= outer.x + outer.width
    && inner.y + inner.height <= outer.y + outer.height;
}
