import { createHash } from "node:crypto";
import sharp from "sharp";
import type { PetSpritesheetPath } from "install-pet/spritesheet";
import type { CodexPetMetadata } from "@open-pets/pet-format/metadata";
import type { PetActivity } from "@open-pets/pet-format/activities";
import type { MotionPetMetadata } from "@open-pets/pet-format/motion";
import { motionMaxDecodedPixels } from "@open-pets/pet-format/package";
import type { PetPackage, ValidatedPetPackage } from "@open-pets/pet-format/package-types";
import { validatePetPackageAssets } from "@open-pets/pet-format/node/package-validation";
import {
  readPetActivitySpritesheet as readActivity,
  validateCodexPetOutfitSpritesheet as validateOutfit,
  validateCodexPetSpritesheet as validateBase,
  validatePetActivitySpritesheet as validateActivity,
  validatePetAtlases as validateAtlases,
  type ImageDecoder,
} from "@open-pets/pet-format/node/atlas-validation";

const decodeOptions = { animated: true, failOn: "error" } as const;

const sharpDecoder: ImageDecoder = {
  open(bytes, limitInputPixels) {
    const image = sharp(Buffer.from(bytes), { ...decodeOptions, limitInputPixels });
    return {
      metadata: () => image.metadata(),
      async decode() {
        await image.raw().toBuffer();
      },
      async decodeWithAlpha() {
        const { data, info } = await image.ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        return { data, channels: info.channels };
      },
    };
  },
};

/**
 * Remembers encoded bytes that already passed a full decode. The caller chooses
 * where receipts live; a receipt is never read from the package it describes.
 */
export interface PetDecodeReceipts {
  has(receipt: string): Promise<boolean>;
  /** Record and persist a receipt. Never rejects: losing one only costs a decode. */
  add(receipt: string): Promise<void>;
}

/**
 * Changing this retires every earlier receipt. It covers the bundled codec
 * versions and decode options; raise `policy` when `decode` itself gets stricter.
 */
const decoderIdentity = JSON.stringify({ policy: 1, decodeOptions, versions: sharp.versions });

function createDecodeReceipt(bytes: Uint8Array, limitInputPixels: number): string {
  return createHash("sha256")
    .update(`${decoderIdentity}\n${limitInputPixels}\n`)
    .update(bytes)
    .digest("hex");
}

/** Skip only the pixel decode of known bytes; header facts are always read again. */
function withDecodeReceipts(decoder: ImageDecoder, receipts: PetDecodeReceipts): ImageDecoder {
  return {
    open(bytes, limitInputPixels) {
      const image = decoder.open(bytes, limitInputPixels);
      return {
        ...image,
        async decode() {
          const receipt = createDecodeReceipt(bytes, limitInputPixels);
          if (await receipts.has(receipt)) return;
          await image.decode();
          // Saved per image so that quitting midway keeps the finished decodes.
          await receipts.add(receipt);
        },
      };
    },
  };
}

export function validateCodexPetSpritesheet(bytes: Buffer, metadata: Pick<CodexPetMetadata, "spriteVersionNumber" | "spritesheetPath">): Promise<void> {
  return validateBase(bytes, metadata, sharpDecoder);
}

export function validateCodexPetOutfitSpritesheet(bytes: Buffer, metadata: Pick<CodexPetMetadata, "spriteVersionNumber">, format: PetSpritesheetPath): Promise<void> {
  return validateOutfit(bytes, metadata, format, sharpDecoder);
}

export function validatePetActivitySpritesheet(bytes: Buffer, activity: PetActivity): Promise<void> {
  return validateActivity(bytes, activity, sharpDecoder);
}

export function readPetActivitySpritesheet(directory: string, activity: PetActivity): Promise<Buffer> {
  return readActivity(directory, activity, sharpDecoder);
}

export function validatePetAtlases(
  directory: string,
  metadata: CodexPetMetadata,
  maxBytes: number,
  options: { readonly exactPackage?: boolean; readonly copyTo?: string } = {},
): Promise<void> {
  return validateAtlases(directory, metadata, maxBytes, sharpDecoder, options);
}

/**
 * Validate either package format using the desktop's full Sharp decoder. With
 * `decodeReceipts`, images whose exact bytes were fully decoded before are not
 * decoded again; every other check still runs.
 */
export function validateDesktopPetPackageAssets(
  directory: string,
  petPackage: PetPackage,
  options: {
    readonly exactPackage?: boolean;
    readonly copyTo?: string;
    readonly decodeReceipts?: PetDecodeReceipts;
  } = {},
): Promise<ValidatedPetPackage> {
  const { decodeReceipts, ...validationOptions } = options;
  const decoder = decodeReceipts ? withDecodeReceipts(sharpDecoder, decodeReceipts) : sharpDecoder;
  return validatePetPackageAssets(directory, petPackage, decoder, validationOptions);
}

/** Decode only the neutral clip's first frame for a static UI preview. */
export async function decodeMotionPreviewFrame(encoded: Buffer, geometry: MotionPetMetadata["geometry"]): Promise<Buffer> {
  const image = sharp(encoded, { pages: 1, failOn: "error", limitInputPixels: motionMaxDecodedPixels });
  const facts = await image.metadata();
  if (facts.format !== "webp" || !facts.hasAlpha || facts.width !== geometry.width || (facts.pageHeight ?? facts.height) !== geometry.height) {
    throw new Error("Motion idle clip has invalid preview geometry or format.");
  }
  return image.png().toBuffer();
}
