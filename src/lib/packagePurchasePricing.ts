import type { Database } from "@/integrations/supabase/types";

type Pet = Pick<
  Database["public"]["Tables"]["pets"]["Row"],
  "id" | "name" | "size" | "coat_type" | "species" | "active"
>;
type PackagePricing = Database["public"]["Tables"]["package_pricing"]["Row"];

/** Resolve catalog package price for a pet from package_pricing rows. */
export function resolvePetPackageAmount(rows: PackagePricing[], pet: Pet): number | null {
  const candidates = rows
    .filter((r) => r.is_active)
    .filter((r) => r.pet_size === null || r.pet_size === pet.size)
    .filter((r) => r.coat_type === null || r.coat_type === pet.coat_type)
    .sort((a, b) => {
      const aScore = Number(a.pet_size !== null) + Number(a.coat_type !== null);
      const bScore = Number(b.pet_size !== null) + Number(b.coat_type !== null);
      return bScore - aScore;
    });
  return candidates[0]?.amount_aed ?? null;
}

/**
 * True when amount is unresolved specifically because the pet has no coat_type
 * and the package's size-eligible rates require a coat tier.
 */
export function isMissingCoatTypePricingMatch(
  rows: PackagePricing[],
  pet: Pet,
  amount: number | null,
): boolean {
  if (amount != null || pet.coat_type != null) return false;
  const sizeEligible = rows.filter(
    (r) => r.is_active && (r.pet_size === null || r.pet_size === pet.size),
  );
  if (sizeEligible.length === 0) return false;
  const hasCoatSpecific = sizeEligible.some((r) => r.coat_type !== null);
  const hasCoatAgnostic = sizeEligible.some((r) => r.coat_type === null);
  return hasCoatSpecific && !hasCoatAgnostic;
}

const PACKAGE_SIZE_ORDER = ["small", "medium", "large"] as const;

export type PackageSizeTier = (typeof PACKAGE_SIZE_ORDER)[number];

const PACKAGE_SIZE_LABEL: Record<PackageSizeTier, string> = {
  small: "Small",
  medium: "Medium",
  large: "Large",
};

function coatPriceLabel(coat: PackagePricing["coat_type"]): string {
  if (coat === "mid_length") return "mid";
  if (coat === "long") return "long";
  if (coat === "short") return "short";
  return "";
}

/** Reference prices for the package picker. One entry per size, never collapsed to Small. */
export function packageSizeReferencePrices(rows: PackagePricing[]): Array<{
  size: PackageSizeTier;
  label: string;
  text: string;
}> {
  const active = rows.filter((row) => row.is_active && row.pet_size != null);
  if (active.length === 0) return [];
  return PACKAGE_SIZE_ORDER.map((size) => {
    const matches = active.filter((row) => row.pet_size === size);
    let text = "—";
    if (matches.length === 1) {
      text = `AED ${matches[0].amount_aed.toFixed(2)}`;
    } else if (matches.length > 1) {
      text = matches
        .map((row) => {
          const coat = coatPriceLabel(row.coat_type);
          return `${coat ? `${coat} ` : ""}AED ${row.amount_aed.toFixed(2)}`;
        })
        .join(" / ");
    }
    return { size, label: PACKAGE_SIZE_LABEL[size], text };
  });
}

/** Unresolved catalog price (null) — not a legitimate AED 0.00 rate. */
export function hasUnresolvedPackagePricing(
  perPetPreview: Array<{ amount: number | null }>,
): boolean {
  return perPetPreview.some((row) => row.amount == null);
}
