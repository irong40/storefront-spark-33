import {
  createContext,
  useContext,
  useState,
  useEffect,
  useRef,
  useCallback,
  ReactNode,
} from "react";
import { supabase } from "@/integrations/supabase/client";
import type { Json } from "@/integrations/supabase/types";
import type { Product } from "@/hooks/use-products";
import { toast } from "sonner";
import { logger } from "@/lib/logger";
import { useAuth } from "@/contexts/AuthContext";
import { reorderRow, type ReorderItem } from "@/lib/reorder";

export interface GiftCardData {
  recipientEmail: string;
  recipientName?: string;
  message?: string;
  deliveryDate?: string;
}

export interface CartItem {
  id: string;
  product_id: string;
  quantity: number;
  size_id: string | null;
  size_override_id: string | null;
  addon_ids: string[];
  selected_flavor_ids: string[];
  gift_card_data: GiftCardData | null;
  dressing: string | null;
  product: Pick<
    Product,
    "id" | "name" | "slug" | "price" | "image_url" | "is_available"
  >;
  size?: { id: string; name: string; price: number } | null;
  size_override?: { id: string; size_name: string; price: number } | null;
  addons?: { id: string; display_name: string; price: number }[];
  flavors?: { id: string; name: string }[];
}

interface CartContextType {
  items: CartItem[];
  itemCount: number;
  subtotal: number;
  isLoading: boolean;
  /** The cart could not be loaded, so an empty cart is not really empty. */
  loadFailed: boolean;
  retryLoad: () => void;
  isMutating: boolean;
  sessionId: string;
  isOpen: boolean;
  openCart: () => void;
  closeCart: () => void;
  addItem: (
    productId: string,
    quantity?: number,
    sizeId?: string,
    sizeOverrideId?: string,
    addonIds?: string[],
    giftCardData?: GiftCardData,
    selectedFlavorIds?: string[],
    dressing?: string,
  ) => Promise<void>;
  updateQuantity: (itemId: string, quantity: number) => Promise<void>;
  removeItem: (itemId: string) => Promise<void>;
  clearCart: () => Promise<void>;
  reorderItems: (
    items: ReorderItem[],
  ) => Promise<{ success: boolean; addedCount: number; skippedCount: number }>;
}

const CartContext = createContext<CartContextType | undefined>(undefined);

const SESSION_KEY = "cart_session";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

const LOAD_RETRY_DELAYS_MS = [500, 1500];
const CART_WAIT_MS = 15_000;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

// RFC 4122 UUID v4 pattern
const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function isValidUUID(value: string): boolean {
  return UUID_REGEX.test(value);
}

interface StoredSession {
  id: string;
  created: number;
}

function getSessionId(): string {
  try {
    const raw = localStorage.getItem(SESSION_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (
        parsed !== null &&
        typeof parsed === "object" &&
        "id" in parsed &&
        "created" in parsed &&
        typeof (parsed as StoredSession).id === "string" &&
        typeof (parsed as StoredSession).created === "number" &&
        isValidUUID((parsed as StoredSession).id) &&
        Date.now() - (parsed as StoredSession).created < SESSION_TTL_MS
      ) {
        return (parsed as StoredSession).id;
      }
    }
  } catch {
    // Corrupted JSON — fall through to create a new session
  }

  // Generate a fresh session
  const uuid = typeof crypto.randomUUID === "function"
    ? crypto.randomUUID()
    : "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
        const r = (Math.random() * 16) | 0;
        return (c === "x" ? r : (r & 0x3) | 0x8).toString(16);
      });
  const session: StoredSession = { id: uuid, created: Date.now() };
  localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  return session.id;
}

// Type that matches the shape of the product join in the cart_items select.
// Supabase returns a single object (not an array) for to-one foreign-key joins.
type CartItemProductRow = {
  id: string;
  name: string;
  slug: string;
  price: number;
  image_url: string | null;
  is_available: boolean | null;
};

// Type guard: narrows the Supabase Json type to GiftCardData.
function isGiftCardData(value: Json | null | undefined): value is GiftCardData {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const v = value as Record<string, unknown>;
  return typeof v.recipientEmail === "string";
}

// Debounce helper — trailing edge, returns a cancel function
function debounce<T extends unknown[]>(
  fn: (...args: T) => Promise<void>,
  delay: number,
): [(...args: T) => void, () => void] {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const debounced = (...args: T) => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      fn(...args);
    }, delay);
  };
  const cancel = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return [debounced, cancel];
}

export function CartProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<CartItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isMutating, setIsMutating] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [cartId, setCartId] = useState<string | null>(null);
  // session_id stored on the loaded cart. A signed-in customer's cart may have been
  // saved under an older session than this browser's, and process-payment finds the
  // cart by session_id, so checkout must send this one.
  const [cartSessionId, setCartSessionId] = useState<string | null>(null);
  const { user, isLoading: authLoading } = useAuth();
  const userId = user?.id ?? null;
  const prevUserIdRef = useRef<string | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  // The current cart load, resolving to the cart id or null if it failed. Adding an
  // item waits on it instead of dropping the item. Null until sign-in is known.
  const cartLoadRef = useRef<Promise<string | null> | null>(null);
  const startLoadRef = useRef<(() => Promise<string | null>) | null>(null);

  // Mutex: prevent concurrent mutations from racing each other.
  // All mutation calls enqueue themselves and run sequentially.
  const mutexRef = useRef<Promise<void>>(Promise.resolve());

  // AbortController ref: cancel any in-flight fetchCartItems when a new
  // fetch is initiated so stale responses never overwrite newer state.
  const fetchAbortRef = useRef<AbortController | null>(null);

  // Per-item deduplication: tracks keys for operations currently in-flight.
  // Prevents double-click from queueing duplicate add/update/remove calls.
  // Key format: "add:<productId>", "update:<itemId>", "remove:<itemId>"
  const pendingOps = useRef(new Set<string>());

  const sessionId = getSessionId();

  const itemCount = items.reduce((sum, item) => sum + item.quantity, 0);

  const subtotal = items.reduce((sum, item) => {
    // Prioritize variant override price, then standard size price, then base price
    let itemPrice = Number(item.product.price);
    if (item.size_override) {
      itemPrice = Number(item.size_override.price);
    } else if (item.size) {
      itemPrice = Number(item.size.price);
    }
    // Add addon prices
    if (item.addons && item.addons.length > 0) {
      itemPrice += item.addons.reduce(
        (addonSum, addon) => addonSum + Number(addon.price),
        0,
      );
    }
    return sum + itemPrice * item.quantity;
  }, 0);

  // Core fetch: cancels any previous in-flight call via AbortController.
  // The signal is threaded into the Supabase queries where supported.
  const fetchCartItems = useCallback(async (id: string, throwOnError = false): Promise<void> => {
    // Cancel the previous in-flight fetch
    if (fetchAbortRef.current) {
      fetchAbortRef.current.abort();
    }
    const controller = new AbortController();
    fetchAbortRef.current = controller;

    const { data, error } = await supabase
      .from("cart_items")
      .select(
        `
        id,
        product_id,
        quantity,
        size_id,
        size_override_id,
        addon_ids,
        selected_flavor_ids,
        gift_card_data,
        product:products(id, name, slug, price, image_url, is_available)
      `,
      )
      .eq("cart_id", id)
      .abortSignal(controller.signal);

    // If this fetch was cancelled by a newer call, discard results silently
    if (controller.signal.aborted) return;

    if (error) {
      if (throwOnError) throw error;
      logger.error("Error fetching cart items:", error);
      return;
    }

    if (!data) {
      setItems([]);
      return;
    }

    // Filter out items whose product join returned null (deleted products)
    const validItems = data.filter((item) => item.product !== null);

    // Batch collect all related IDs in a single pass
    const sizeIds = validItems
      .map((i) => i.size_id)
      .filter(Boolean) as string[];
    const overrideIds = validItems
      .map((i) => i.size_override_id)
      .filter(Boolean) as string[];
    const allAddonIds = validItems.flatMap(
      (i) => (i.addon_ids as string[]) || [],
    );
    const allFlavorIds = validItems.flatMap(
      (i) => (i.selected_flavor_ids as string[]) || [],
    );

    // Fetch all related data in a single parallel round-trip
    const [sizesResult, overridesResult, addonsResult, flavorsResult] =
      await Promise.all([
        sizeIds.length > 0
          ? supabase
              .from("product_sizes")
              .select("id, name, price")
              .in("id", sizeIds)
              .abortSignal(controller.signal)
          : { data: [] },
        overrideIds.length > 0
          ? supabase
              .from("product_size_overrides")
              .select("id, size_name, price")
              .in("id", overrideIds)
              .abortSignal(controller.signal)
          : { data: [] },
        allAddonIds.length > 0
          ? supabase
              .from("product_addons")
              .select("id, display_name, price")
              .in("id", allAddonIds)
              .abortSignal(controller.signal)
          : { data: [] },
        allFlavorIds.length > 0
          ? supabase
              .from("products")
              .select("id, name")
              .in("id", allFlavorIds)
              .abortSignal(controller.signal)
          : { data: [] },
      ]);

    // Discard if cancelled mid-flight
    if (controller.signal.aborted) return;

    // Build O(1) lookup maps
    const sizesMap = new Map((sizesResult.data || []).map((s) => [s.id, s]));
    const overridesMap = new Map(
      (overridesResult.data || []).map((o) => [o.id, o]),
    );
    const addonsMap = new Map((addonsResult.data || []).map((a) => [a.id, a]));
    const flavorsMap = new Map(
      (flavorsResult.data || []).map((f) => [f.id, f]),
    );

    // Enrich each cart item with its resolved relations
    const enrichedItems: CartItem[] = validItems.map((item) => {
      // The product join is a to-one FK relation; Supabase returns a plain object.
      const productRow = item.product as CartItemProductRow;
      const giftCardData = isGiftCardData(item.gift_card_data)
        ? item.gift_card_data
        : null;

      return {
      id: item.id,
      product_id: item.product_id ?? "",
      quantity: item.quantity,
      size_id: item.size_id,
      size_override_id: item.size_override_id,
      addon_ids: (item.addon_ids as string[]) || [],
      selected_flavor_ids: (item.selected_flavor_ids as string[]) || [],
      gift_card_data: giftCardData,
      dressing: ((item as unknown as { dressing?: string | null }).dressing ?? null),
      product: {
        id: productRow.id,
        name: productRow.name,
        slug: productRow.slug,
        price: productRow.price,
        image_url: productRow.image_url,
        is_available: productRow.is_available ?? false,
      },
      size: item.size_id ? sizesMap.get(item.size_id) || null : null,
      size_override: item.size_override_id
        ? overridesMap.get(item.size_override_id) || null
        : null,
      addons: ((item.addon_ids as string[]) || [])
        .map((id) => addonsMap.get(id))
        .filter(Boolean) as CartItem["addons"],
      flavors: ((item.selected_flavor_ids as string[]) || [])
        .map((id) => flavorsMap.get(id))
        .filter(Boolean) as CartItem["flavors"],
      };
    });

    setItems(enrichedItems);
  }, []);

  // Debounced wrapper: collapses rapid sequential fetch calls (e.g. from
  // fast +/- clicks) into a single network round-trip after 300 ms of quiet.
  const [debouncedFetch, cancelDebouncedFetch] = debounce(fetchCartItems, 300);

  // Load the cart, and load it again whenever the customer signs in or out. RLS
  // ties a cart to its user, so the cart loaded before signing in is unusable after.
  useEffect(() => {
    if (authLoading) return;

    let cancelled = false;
    const signedOut = prevUserIdRef.current !== null && userId === null;
    prevUserIdRef.current = userId;

    setCartId(null);
    setCartSessionId(null);

    if (signedOut) {
      // Don't leave the account's cart on screen, or reachable by its session id.
      setItems([]);
      localStorage.removeItem(SESSION_KEY);
    }
    const browserSessionId = getSessionId();

    async function loadCart(): Promise<{ id: string; session_id: string }> {
      if (userId) {
        // Returns this user's cart, with this browser's guest cart merged into it.
        const { data, error } = await supabase
          .rpc("claim_user_cart", { p_session_id: browserSessionId })
          .single();
        if (error) throw error;
        return data;
      }

      const findGuestCart = async () => {
        const { data, error } = await supabase
          .from("carts")
          .select("id, session_id")
          .eq("session_id", browserSessionId)
          .maybeSingle();
        if (error) throw error;
        return data;
      };
      const existing = await findGuestCart();
      if (existing) return existing;

      const { data: created, error: insertErr } = await supabase
        .from("carts")
        .insert({ session_id: browserSessionId })
        .select("id, session_id")
        .single();
      if (insertErr) {
        // Another tab or an overlapping load created it first.
        const raced = insertErr.code === "23505" ? await findGuestCart() : null;
        if (raced) return raced;
        throw insertErr;
      }
      return created;
    }

    async function initCart(): Promise<string | null> {
      setIsLoading(true);
      setLoadFailed(false);
      for (let attempt = 0; !cancelled; attempt++) {
        try {
          const cart = await loadCart();
          if (cancelled) return null;
          // Initial load is not debounced — fetch immediately
          await fetchCartItems(cart.id, true);
          if (cancelled) return null;
          setCartId(cart.id);
          setCartSessionId(cart.session_id);
          setIsLoading(false);
          return cart.id;
        } catch (error) {
          if (cancelled) return null;
          if (attempt >= LOAD_RETRY_DELAYS_MS.length) {
            logger.error("Error initializing cart:", error);
            setLoadFailed(true);
            setIsLoading(false);
            return null;
          }
          await wait(LOAD_RETRY_DELAYS_MS[attempt]);
        }
      }
      return null;
    }

    startLoadRef.current = initCart;
    cartLoadRef.current = initCart();

    return () => {
      cancelled = true;
      // Cancel any pending debounced fetch and abort in-flight requests
      cancelDebouncedFetch();
      if (fetchAbortRef.current) {
        fetchAbortRef.current.abort();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId, userId, authLoading]);

  function retryLoad() {
    if (startLoadRef.current) cartLoadRef.current = startLoadRef.current();
  }

  // The loaded cart's id. Waits for a load in progress (following it if sign-in
  // starts a new one) and tries once more if the last load failed.
  async function waitForCartId(): Promise<string | null> {
    const deadline = Date.now() + CART_WAIT_MS;
    let retried = false;
    while (Date.now() < deadline) {
      const load = cartLoadRef.current;
      if (!load) {
        await wait(100);
        continue;
      }
      const id = await Promise.race([
        load,
        wait(deadline - Date.now()).then(() => null),
      ]);
      if (load !== cartLoadRef.current) continue;
      if (id || retried) return id;
      retried = true;
      retryLoad();
    }
    return null;
  }

  // Enqueue a mutation: waits for any running mutation to complete first,
  // then runs the provided async work, then triggers a debounced re-fetch.
  // This is the mutex pattern — sequential, never concurrent.
  function enqueue(
    work: () => Promise<void>,
    refetchId: string | null,
    options?: { immediate?: boolean },
  ): Promise<void> {
    const next = mutexRef.current.then(async () => {
      setIsMutating(true);
      try {
        await work();
        if (refetchId) {
          if (options?.immediate) {
            await fetchCartItems(refetchId);
          } else {
            debouncedFetch(refetchId);
          }
        }
      } finally {
        setIsMutating(false);
      }
    });
    mutexRef.current = next.catch(() => {
      // Prevent unhandled rejection from poisoning the mutex chain
    });
    return next;
  }

  async function addItem(
    productId: string,
    quantity = 1,
    sizeId?: string,
    sizeOverrideId?: string,
    addonIds: string[] = [],
    giftCardData?: GiftCardData,
    selectedFlavorIds: string[] = [],
    dressing?: string,
  ) {
    const opKey = `add:${productId}`;
    if (pendingOps.current.has(opKey)) return;
    pendingOps.current.add(opKey);

    try {
      const targetCartId = await waitForCartId();
      if (!targetCartId) {
        toast.error(
          "We couldn't load your cart, so this wasn't added. Check your connection and try again.",
        );
        return;
      }

      return await enqueue(
        async () => {
          const insertData: Record<string, unknown> = {
            cart_id: targetCartId,
            product_id: productId,
            quantity,
            size_id: sizeId || null,
            size_override_id: sizeOverrideId || null,
            addon_ids: addonIds,
            selected_flavor_ids: selectedFlavorIds,
            gift_card_data: giftCardData || null,
            dressing: dressing || null,
          };

          const { error } = await supabase.from("cart_items").insert(insertData);
          if (error) throw error;

          toast.success("Added to cart");
          setIsOpen(true);
        },
        targetCartId,
        // addItem uses an immediate fetch so the cart drawer opens with fresh data
        { immediate: true },
      );
    } catch (error) {
      // A cart holds one row per product (unique cart_id, product_id).
      if ((error as { code?: string } | null)?.code === "23505") {
        toast.info(
          "This is already in your cart. Change the quantity there, or remove it to choose different options.",
        );
        setIsOpen(true);
        return;
      }
      logger.error("Error adding to cart:", error);
      toast.error("We couldn't add this to your cart. Please try again.");
    } finally {
      pendingOps.current.delete(opKey);
    }
  }

  async function updateQuantity(itemId: string, quantity: number) {
    if (!cartId) return;

    if (quantity <= 0) {
      return removeItem(itemId);
    }

    const opKey = `update:${itemId}`;
    if (pendingOps.current.has(opKey)) return;
    pendingOps.current.add(opKey);

    try {
      return await enqueue(async () => {
        const { error } = await supabase
          .from("cart_items")
          .update({ quantity })
          .eq("id", itemId);
        if (error) throw error;
      }, cartId);
    } catch (error) {
      logger.error("Error updating cart quantity:", error);
      toast.error("We couldn't update the quantity. Please try again.");
    } finally {
      pendingOps.current.delete(opKey);
    }
  }

  async function removeItem(itemId: string) {
    if (!cartId) return;

    const opKey = `remove:${itemId}`;
    if (pendingOps.current.has(opKey)) return;
    pendingOps.current.add(opKey);

    try {
      return await enqueue(
        async () => {
          const { error } = await supabase
            .from("cart_items")
            .delete()
            .eq("id", itemId);
          if (error) throw error;

          toast.success("Item removed from cart");
        },
        cartId,
        { immediate: true },
      );
    } catch (error) {
      logger.error("Error removing cart item:", error);
      toast.error("We couldn't remove this item. Please try again.");
    } finally {
      pendingOps.current.delete(opKey);
    }
  }

  async function clearCart() {
    if (!cartId) return;

    // clearCart is called from Checkout after order submission — use direct
    // fetch so callers can await a settled state before navigating.
    return enqueue(
      async () => {
        const { error } = await supabase
          .from("cart_items")
          .delete()
          .eq("cart_id", cartId);
        if (error) throw error;

        setItems([]);
      },
      null, // No re-fetch needed — we cleared to empty in the mutation itself
    );
  }

  async function reorderItems(
    orderItems: ReorderItem[],
  ): Promise<{ success: boolean; addedCount: number; skippedCount: number }> {
    const targetCartId = await waitForCartId();
    if (!targetCartId) {
      return { success: false, addedCount: 0, skippedCount: orderItems.length };
    }

    let addedCount = 0;
    let skippedCount = 0;

    await enqueue(
      async () => {
        // Check which products are still available
        const productIds = orderItems
          .map((item) => item.product_id)
          .filter(Boolean);

        const [products, overrides, sizes, addons] = await Promise.all([
          supabase
            .from("products")
            .select("id, slug, price, category:categories(slug)")
            .eq("is_available", true)
            .eq("active", true),
          supabase
            .from("product_size_overrides")
            .select("id, product_id, size_name")
            .in("product_id", productIds)
            .eq("active", true),
          supabase.from("product_sizes").select("id, name").eq("active", true),
          supabase.from("product_addons").select("id").eq("active", true),
        ]);
        const lookupError =
          products.error || overrides.error || sizes.error || addons.error;
        if (lookupError) throw lookupError;

        const productById = new Map(products.data.map((p) => [p.id, p]));
        const availableProductIds = new Set(productById.keys());
        const activeAddonIds = new Set(addons.data.map((a) => a.id));

        for (const item of orderItems) {
          const product = productById.get(item.product_id);
          const row =
            product &&
            reorderRow(item, {
              product,
              overrides: overrides.data.filter((o) => o.product_id === product.id),
              sizes: sizes.data,
              activeAddonIds,
              availableProductIds,
            });
          if (row) {
            const insertData: Record<string, unknown> = {
              cart_id: targetCartId,
              product_id: item.product_id,
              quantity: item.quantity,
              gift_card_data: null,
              ...row,
            };
            const { error } = await supabase
              .from("cart_items")
              .insert(insertData as never);

            if (!error) {
              addedCount++;
            } else {
              skippedCount++;
            }
          } else {
            skippedCount++;
          }
        }

        if (addedCount > 0) {
          setIsOpen(true);
        }
      },
      targetCartId,
      { immediate: true },
    );

    return {
      success: addedCount > 0,
      addedCount,
      skippedCount,
    };
  }

  return (
    <CartContext.Provider
      value={{
        items,
        itemCount,
        subtotal,
        sessionId: cartSessionId ?? sessionId,
        isLoading,
        loadFailed,
        retryLoad,
        isMutating,
        isOpen,
        openCart: () => setIsOpen(true),
        closeCart: () => setIsOpen(false),
        addItem,
        updateQuantity,
        removeItem,
        clearCart,
        reorderItems,
      }}
    >
      {children}
    </CartContext.Provider>
  );
}

// eslint-disable-next-line react-refresh/only-export-components
export function useCart() {
  const context = useContext(CartContext);
  if (!context) {
    throw new Error("useCart must be used within CartProvider");
  }
  return context;
}
