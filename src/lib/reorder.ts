// Turns a line from a past order back into a cart row. Order lines keep names, not
// size ids, so the size is looked up again and priced at today's price.

import {
  allowsGlobalSize,
  flavorSelectionLimit,
  type PricedProduct,
} from "@/lib/product-pricing";

export interface ReorderItem {
  product_id: string;
  quantity: number;
  size_name?: string | null;
  addons?: unknown;
  selected_flavors?: unknown;
  dressing?: string | null;
}

export interface ReorderCatalog {
  product: PricedProduct;
  /** This product's own active sizes. */
  overrides: { id: string; size_name: string }[];
  /** The shared juice sizes. */
  sizes: { id: string; name: string }[];
  activeAddonIds: Set<string>;
  availableProductIds: Set<string>;
}

export interface ReorderRow {
  size_id: string | null;
  size_override_id: string | null;
  addon_ids: string[];
  selected_flavor_ids: string[];
  dressing: string | null;
}

/** "16oz" and "16 oz" are the same size. */
const sizeKey = (name: string) => name.toLowerCase().replace(/\s+/g, "");

function idsOf(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  return list.flatMap((entry) =>
    entry && typeof entry === "object" && typeof (entry as { id?: unknown }).id === "string"
      ? [(entry as { id: string }).id]
      : [],
  );
}

/** Null when the customer has to choose again on the product page. */
export function reorderRow(
  item: ReorderItem,
  catalog: ReorderCatalog,
): ReorderRow | null {
  const { product, overrides, sizes } = catalog;
  // A gift card needs a recipient, which order lines don't carry.
  if (product.slug === "egift-card") return null;

  const wanted = item.size_name ? sizeKey(item.size_name) : null;
  let sizeId: string | null = null;
  let sizeOverrideId: string | null = null;
  if (overrides.length > 0) {
    sizeOverrideId =
      overrides.find((o) => sizeKey(o.size_name) === wanted)?.id ?? null;
    if (!sizeOverrideId) return null;
  } else if (allowsGlobalSize(product)) {
    sizeId = sizes.find((s) => sizeKey(s.name) === wanted)?.id ?? null;
    if (!sizeId) return null;
  }

  const addonIds = idsOf(item.addons);
  if (!addonIds.every((id) => catalog.activeAddonIds.has(id))) return null;

  const flavorIds = idsOf(item.selected_flavors);
  if (
    flavorIds.length !== flavorSelectionLimit(product.slug) ||
    !flavorIds.every((id) => catalog.availableProductIds.has(id))
  ) {
    return null;
  }

  return {
    size_id: sizeId,
    size_override_id: sizeOverrideId,
    addon_ids: addonIds,
    selected_flavor_ids: flavorIds,
    dressing: item.dressing ?? null,
  };
}
