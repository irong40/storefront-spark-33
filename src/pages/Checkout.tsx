import { useState, useMemo, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { z } from "zod";
import { Layout } from "@/components/layout/Layout";
import { useCart } from "@/contexts/CartContext";
import { CartNotLoaded } from "@/components/cart/CartNotLoaded";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import { ProductImage } from "@/components/ui/ProductImage";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { logger } from "@/lib/logger";
import { generateGiftCardCode, generateOrderNumber } from "@/lib/utils";
import { useDocumentTitle } from "@/hooks/use-document-title";
import { isInDeliveryZone, DELIVERY_ZONE_LABEL } from "@/lib/delivery-zones";

// ---------------------------------------------------------------------------
// Checkout validation schema — conditional on fulfillment_type
// ---------------------------------------------------------------------------
const checkoutSchema = z
  .object({
    email: z.string().min(1, "Email is required").email("Invalid email address"),
    customerName: z.string().optional(),
    phone: z.string().optional(),
    notes: z.string().optional(),
    fulfillment_type: z.enum(["pickup", "delivery"]),
    // delivery fields
    addressLine1: z.string().optional(),
    addressLine2: z.string().optional(),
    city: z.string().optional(),
    state: z.string().optional(),
    zip: z.string().optional(),
    // pickup fields
    pickupDate: z.string().optional(),
    pickupTime: z.string().optional(),
    // delivery time window + date
    deliveryDate: z.string().optional(),
    deliveryTimeWindow: z.string().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.fulfillment_type === "delivery") {
      if (!data.addressLine1?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["addressLine1"],
          message: "Street address is required for delivery",
        });
      }
      if (!data.city?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["city"],
          message: "City is required for delivery",
        });
      }
      if (!data.state?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["state"],
          message: "State is required for delivery",
        });
      }
      if (!data.zip?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["zip"],
          message: "ZIP code is required for delivery",
        });
      } else if (!/^\d{5}(-\d{4})?$/.test(data.zip.trim())) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["zip"],
          message: "ZIP code must be 5 digits (or ZIP+4)",
        });
      } else if (!isInDeliveryZone(data.zip)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["zip"],
          message: `We only deliver inside ${DELIVERY_ZONE_LABEL}. Please use an address in our service area, or call us to arrange your order.`,
        });
      }
      if (!data.deliveryDate?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["deliveryDate"],
          message: "Delivery date is required",
        });
      } else if (!isDeliveryDateAllowed(data.deliveryDate)) {
        // Guards a tab left open across the renovation cutover — the date list
        // is memoized for the session and can go stale.
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["deliveryDate"],
          message:
            "We're no longer delivering on that date. Please refresh the page and choose pickup.",
        });
      }
      if (!data.deliveryTimeWindow?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["deliveryTimeWindow"],
          message: "Please choose a preferred delivery window",
        });
      }
    }

    if (data.fulfillment_type === "pickup") {
      if (!data.pickupDate?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["pickupDate"],
          message: "Pickup date is required",
        });
      } else if (!isPickupDateAllowed(data.pickupDate)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["pickupDate"],
          message:
            "The shop isn't open for pickup on that date. Please choose a later date.",
        });
      }
      if (!data.pickupTime?.trim()) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["pickupTime"],
          message: "Pickup time is required",
        });
      }
    }
  });

type CheckoutFormErrors = Partial<Record<string, string>>;
import {
  Loader2,
  ShoppingBag,
  MapPin,
  Truck,
  CreditCard,
  Gift,
  X,
  Check,
  Clock,
  Info,
} from "lucide-react";
import { Link } from "react-router-dom";
import {
  SquarePaymentForm,
  PaymentResult,
  type CheckoutOrderDetails,
  type ServerCreatedOrder,
} from "@/components/checkout/SquarePaymentForm";
import {
  CHECKOUT_CONFIG,
  getAvailableTimeSlots,
  getFulfillmentAvailability,
  isDeliveryDateAllowed,
  isPickupDateAllowed,
  type FulfillmentMode,
} from "@/config/checkout";
import { useGiftCard } from "@/hooks/use-gift-card";
import { useBusinessSettings } from "@/hooks/use-business";
import { FALLBACK_HOURS, PICKUP_LOCATION_NAME, STREET_ADDRESS } from "@/config/business";
import { formatHoursLines } from "@/lib/format-hours";
import { useLoyaltyRedemptions, type LoyaltyRedemption } from "@/hooks/use-loyalty";

interface AppliedGiftCard {
  code: string;
  amountApplied: number;
  balance: number;
}

export default function Checkout() {
  useDocumentTitle("Checkout");
  const navigate = useNavigate();
  const { toast } = useToast();
  const {
    items,
    subtotal,
    clearCart,
    isLoading: cartLoading,
    loadFailed: cartLoadFailed,
    retryLoad: retryCartLoad,
    sessionId,
  } = useCart();
  const { user, profile } = useAuth();
  const {
    checkBalance,
    redeemGiftCard,
    isLoading: giftCardLoading,
  } = useGiftCard();
  const { data: businessSettings } = useBusinessSettings();
  const taxRate =
    businessSettings?.tax_rate != null
      ? Number(businessSettings.tax_rate)
      : CHECKOUT_CONFIG.TAX_RATE;
  // Pickup hours come from the business_settings row (same as the rest of the site).
  const pickupHoursLabel = formatHoursLines(
    businessSettings?.hours ?? FALLBACK_HOURS,
  ).join(", ");

  const [isSubmitting, setIsSubmitting] = useState(false);
  // Which fulfillment modes are bookable right now, and the dates for each.
  // Computed once per mount — must be declared before the state that seeds from it.
  const availability = useMemo(() => getFulfillmentAvailability(), []);
  const [fulfillmentType, setFulfillmentType] = useState<FulfillmentMode>(
    () => availability.defaultMode,
  );
  const [paymentComplete, setPaymentComplete] = useState(false);
  const [paymentResult, setPaymentResult] = useState<PaymentResult | null>(
    null,
  );
  const [formErrors, setFormErrors] = useState<CheckoutFormErrors>({});

  // Gift card state
  const [giftCardCode, setGiftCardCode] = useState("");
  const [appliedGiftCards, setAppliedGiftCards] = useState<AppliedGiftCard[]>(
    [],
  );
  const [giftCardError, setGiftCardError] = useState<string | null>(null);

  // Loyalty reward state (one per order)
  const { data: allRedemptions } = useLoyaltyRedemptions();
  const [appliedRedemption, setAppliedRedemption] =
    useState<LoyaltyRedemption | null>(null);
  const [loyaltyError, setLoyaltyError] = useState<string | null>(null);

  const [formData, setFormData] = useState(() => {
    const defaults = {
      email: profile?.email || user?.email || "",
      phone: profile?.phone || "",
      customerName: profile?.full_name || "",
      notes: "",
      addressLine1: "",
      addressLine2: "",
      city: "",
      state: "",
      zip: "",
      pickupDate: "",
      pickupTime: "",
      deliveryDate: "",
      deliveryTimeWindow: "",
    };
    try {
      const saved = localStorage.getItem("checkout-form");
      if (saved) {
        const parsed = JSON.parse(saved);
        return { ...defaults, ...parsed, notes: "", pickupDate: "", pickupTime: "", deliveryDate: "", deliveryTimeWindow: "" };
      }
    } catch { /* ignore */ }
    return defaults;
  });

  useEffect(() => {
    try {
      const { notes: _n, pickupDate: _d, pickupTime: _t, deliveryDate: _dd, deliveryTimeWindow: _w, ...persist } = formData;
      localStorage.setItem("checkout-form", JSON.stringify(persist));
    } catch { /* quota or disabled */ }
  }, [formData]);

  // Get available time slots for the selected pickup date
  const availableTimeSlots = useMemo(
    () =>
      formData.pickupDate ? getAvailableTimeSlots(formData.pickupDate) : [],
    [formData.pickupDate],
  );

  // Calculate totals with gift card discount
  const giftCardDiscount = appliedGiftCards.reduce(
    (sum, gc) => sum + gc.amountApplied,
    0,
  );
  const tax = subtotal * taxRate;
  // Supabase returns numeric columns as strings — coerce to Number before any .toFixed/arithmetic
  const deliveryFee =
    businessSettings?.delivery_fee != null
      ? Number(businessSettings.delivery_fee)
      : CHECKOUT_CONFIG.DELIVERY_FEE;
  const deliveryFreeThreshold =
    businessSettings?.delivery_free_threshold != null
      ? Number(businessSettings.delivery_free_threshold)
      : CHECKOUT_CONFIG.DELIVERY_FREE_THRESHOLD;
  const deliveryWindows =
    businessSettings?.delivery_windows ?? CHECKOUT_CONFIG.DELIVERY_WINDOWS;
  const shipping =
    fulfillmentType === "delivery"
      ? subtotal >= deliveryFreeThreshold
        ? 0
        : deliveryFee
      : 0;
  // Loyalty reward preview (server is source of truth — this matches its math)
  const activeRedemptions = useMemo(
    () =>
      (allRedemptions ?? []).filter(
        (r) =>
          r.status === "active" &&
          new Date(r.expires_at).getTime() > Date.now(),
      ),
    [allRedemptions],
  );

  const computeLoyaltyDiscount = (
    redemption: LoyaltyRedemption | null,
  ): { discount: number; error: string | null; freeShipping: boolean } => {
    if (!redemption || !redemption.reward) {
      return { discount: 0, error: null, freeShipping: false };
    }
    const reward = redemption.reward;
    const minOrder = Number(reward.min_order_amount ?? 0);
    if (subtotal < minOrder) {
      return {
        discount: 0,
        error: `Minimum order $${minOrder.toFixed(2)} required for this reward`,
        freeShipping: false,
      };
    }
    if (reward.reward_type === "discount_fixed") {
      return {
        discount: Math.min(Number(reward.reward_value ?? 0), subtotal),
        error: null,
        freeShipping: false,
      };
    }
    if (reward.reward_type === "discount_percent") {
      return {
        discount: subtotal * (Number(reward.reward_value ?? 0) / 100),
        error: null,
        freeShipping: false,
      };
    }
    if (reward.reward_type === "free_shipping") {
      return { discount: 0, error: null, freeShipping: true };
    }
    if (reward.reward_type === "free_product") {
      // Eligible line = matches reward.product_id, else any 10 oz line
      const eligibleLines = items
        .map((item) => {
          const sizeName =
            item.size_override?.size_name ?? item.size?.name ?? null;
          const unitPrice = getItemEffectiveUnitPriceFromCart(item);
          const is10oz = sizeName === "10 oz";
          const matchesProduct = reward.product_id
            ? item.product_id === reward.product_id
            : is10oz;
          return { matchesProduct, unitPrice };
        })
        .filter((e) => e.matchesProduct && e.unitPrice > 0)
        .sort((a, b) => a.unitPrice - b.unitPrice);
      if (eligibleLines.length === 0) {
        return {
          discount: 0,
          error: reward.product_id
            ? "Add the matching product to your cart to use this reward"
            : "Add a 10 oz juice to your cart to use this reward",
          freeShipping: false,
        };
      }
      return { discount: eligibleLines[0].unitPrice, error: null, freeShipping: false };
    }
    return { discount: 0, error: null, freeShipping: false };
  };

  // Local-scope helper used by computeLoyaltyDiscount above. Mirrors the
  // getItemEffectiveUnitPrice defined later in this component — duplicated
  // here only because the discount preview needs it during render math.
  function getItemEffectiveUnitPriceFromCart(
    item: (typeof items)[number],
  ): number {
    const basePrice =
      item.size_override?.price ?? item.size?.price ?? item.product.price;
    const addonTotal = item.addons?.reduce((sum, a) => sum + a.price, 0) ?? 0;
    return basePrice + addonTotal;
  }

  const { discount: loyaltyDiscount, error: loyaltyAppliedError, freeShipping: loyaltyFreeShipping } =
    computeLoyaltyDiscount(appliedRedemption);

  const totalBeforeGiftCard = subtotal + tax + (loyaltyFreeShipping ? 0 : shipping) - loyaltyDiscount;
  const total = Math.max(0, totalBeforeGiftCard - giftCardDiscount);
  const totalInCents = Math.round(total * 100);

  // Apply gift card handler
  const handleApplyGiftCard = async () => {
    const trimmed = giftCardCode.trim();
    if (!trimmed) return;

    setGiftCardError(null);

    // Validate format before making any API call.
    // Accept both formatted (GC-XXXX-XXXX-XXXX) and raw (GCXXXXXXXXXXXX) input.
    const normalised = trimmed.replace(/-/g, "").toUpperCase();
    if (!/^GC[A-Z0-9]{12}$/.test(normalised)) {
      setGiftCardError("Gift card code must be in GC-XXXX-XXXX-XXXX format");
      return;
    }

    // Check if already applied
    if (
      appliedGiftCards.some(
        (gc) => gc.code.toUpperCase() === trimmed.toUpperCase(),
      )
    ) {
      setGiftCardError("This gift card has already been applied");
      return;
    }

    const result = await checkBalance(trimmed);

    if (!result) {
      setGiftCardError("Gift card not found or expired");
      return;
    }

    if (result.status !== "active") {
      setGiftCardError("This gift card is no longer active");
      return;
    }

    if (result.balance <= 0) {
      setGiftCardError("This gift card has no remaining balance");
      return;
    }

    // Calculate how much to apply (remaining total after other gift cards)
    const remainingTotal =
      totalBeforeGiftCard -
      appliedGiftCards.reduce((sum, gc) => sum + gc.amountApplied, 0);
    const amountToApply = Math.min(result.balance, remainingTotal);

    if (amountToApply <= 0) {
      setGiftCardError("Order is already fully covered by other gift cards");
      return;
    }

    setAppliedGiftCards((prev) => [
      ...prev,
      {
        code: result.code,
        amountApplied: amountToApply,
        balance: result.balance,
      },
    ]);

    setGiftCardCode("");
    toast({
      title: "Gift Card Applied",
      description: `$${amountToApply.toFixed(2)} will be deducted from your order.`,
    });
  };

  const removeGiftCard = (code: string) => {
    setAppliedGiftCards((prev) => prev.filter((gc) => gc.code !== code));
  };

  // Apply a loyalty redemption. One-per-order: replaces any previous selection.
  const handleApplyRedemption = (redemption: LoyaltyRedemption) => {
    setLoyaltyError(null);
    const preview = computeLoyaltyDiscount(redemption);
    if (preview.error) {
      setLoyaltyError(preview.error);
      return;
    }
    setAppliedRedemption(redemption);
    toast({
      title: "Loyalty reward applied",
      description: redemption.reward?.name ?? "Reward applied to your order",
    });
  };

  const removeRedemption = () => {
    setAppliedRedemption(null);
    setLoyaltyError(null);
  };

  // If the cart changes and the currently-applied redemption is no longer
  // valid (e.g., user removed the eligible 10 oz juice), surface the error
  // and auto-clear so the customer doesn't get a confusing checkout failure.
  useEffect(() => {
    if (appliedRedemption && loyaltyAppliedError) {
      setLoyaltyError(loyaltyAppliedError);
      setAppliedRedemption(null);
    }
  }, [appliedRedemption, loyaltyAppliedError]);

  const handleChange = (
    e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>,
  ) => {
    setFormData((prev) => ({
      ...prev,
      [e.target.name]: e.target.value,
    }));
  };

  const handleSelectChange = (name: string, value: string) => {
    setFormData((prev) => {
      const newData = { ...prev, [name]: value };
      // Reset time when date changes
      if (name === "pickupDate") {
        newData.pickupTime = "";
      }
      return newData;
    });
  };

  const validateForm = (): boolean => {
    const result = checkoutSchema.safeParse({
      ...formData,
      fulfillment_type: fulfillmentType,
    });

    if (!result.success) {
      const fieldErrors: CheckoutFormErrors = {};
      result.error.errors.forEach((err) => {
        const field = err.path[0] as string;
        if (field && !fieldErrors[field]) {
          fieldErrors[field] = err.message;
        }
      });
      setFormErrors(fieldErrors);
      return false;
    }

    setFormErrors({});
    return true;
  };

  const isFormValid = () => {
    // Lightweight synchronous check used to gate the payment UI —
    // full error messages are surfaced via validateForm() on submission.
    if (!formData.email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) return false;
    if (fulfillmentType === "pickup") {
      if (!formData.pickupDate || !formData.pickupTime) return false;
    }
    if (fulfillmentType === "delivery") {
      if (
        !formData.addressLine1 ||
        !formData.city ||
        !formData.state ||
        !formData.zip ||
        !formData.deliveryDate ||
        !formData.deliveryTimeWindow
      ) {
        return false;
      }
    }
    return true;
  };

  // Details process-payment needs to create the order. Items, prices and gift card
  // balances are not sent: the server reads them from the cart and the database.
  const orderDetails: CheckoutOrderDetails = {
    email: formData.email,
    phone: formData.phone || null,
    customerName: formData.customerName || null,
    notes: formData.notes || null,
    pickupDate: fulfillmentType === "pickup" ? formData.pickupDate : null,
    pickupTime: fulfillmentType === "pickup" ? formData.pickupTime : null,
    deliveryDate: fulfillmentType === "delivery" ? formData.deliveryDate : null,
    deliveryTimeWindow:
      fulfillmentType === "delivery" ? formData.deliveryTimeWindow || null : null,
    shippingAddress:
      fulfillmentType === "delivery"
        ? {
            line1: formData.addressLine1,
            line2: formData.addressLine2,
            city: formData.city,
            state: formData.state,
            zip: formData.zip,
          }
        : null,
  };
  const giftCardCodes = appliedGiftCards.map((gc) => gc.code);

  const handlePaymentSuccess = async (result: PaymentResult) => {
    setPaymentResult(result);
    setPaymentComplete(true);

    if (result.order) {
      // The server already created the order; never bail out here.
      await finishServerOrder(result.order);
      return;
    }

    // Older process-payment without order creation: create the order with payment info
    if (!validateForm()) return;
    await createOrder(result);
  };

  // After process-payment created the order: deliver due gift cards, email the
  // confirmation, clear the cart and show the confirmation page.
  const finishServerOrder = async (order: ServerCreatedOrder) => {
    const today = new Date().toISOString().slice(0, 10);
    for (const card of order.giftCards) {
      if (card.delivery_date <= today) {
        supabase.functions
          .invoke("send-gift-card", { body: { giftCardId: card.id } })
          .catch((err) =>
            logger.error("Gift card immediate delivery failed (non-fatal):", err),
          );
      }
    }

    supabase.functions
      .invoke("send-order-confirmation", {
        body: {
          email: formData.email,
          customerName: formData.customerName || undefined,
          orderNumber: order.orderNumber,
          items: order.items,
          subtotal: order.subtotal,
          tax: order.tax,
          shipping: order.shipping,
          giftCardDiscount: order.giftCardDiscount,
          total: order.total,
          fulfillmentType,
          pickupDate: orderDetails.pickupDate || undefined,
          pickupTime: orderDetails.pickupTime || undefined,
          deliveryDate: orderDetails.deliveryDate || undefined,
          deliveryTimeWindow: orderDetails.deliveryTimeWindow || undefined,
          shippingAddress: orderDetails.shippingAddress ?? undefined,
          paymentStatus: "completed",
        },
      })
      .then(({ error }) => {
        if (error) {
          logger.error("Failed to send order confirmation email:", error);
        }
      });

    await clearCart();
    try { localStorage.removeItem("checkout-form"); } catch { /* ignore */ }
    navigate(`/order-confirmation/${order.id}`);
  };

  const handlePaymentError = (message: string) => {
    toast({
      title: "Payment Failed",
      description: message,
      variant: "destructive",
    });
  };

  // Handle zero-dollar orders (fully covered by gift cards)
  // No card is charged; process-payment checks the gift card balances itself.
  const handleZeroPaymentOrder = async () => {
    if (!validateForm()) return;
    setIsSubmitting(true);
    try {
      const { data, error } = await supabase.functions.invoke("process-payment", {
        body: {
          sessionId,
          fulfillmentType,
          order: orderDetails,
          giftCardCodes,
        },
      });
      if (error) {
        let detail = "";
        try {
          const body = await (error as { context?: Response }).context?.json();
          if (body && typeof body.error === "string") detail = body.error;
        } catch { /* body not JSON or already consumed */ }
        throw new Error(detail || "Could not place the order");
      }
      if (!data?.order) throw new Error(data?.error || "Could not place the order");
      await finishServerOrder(data.order as ServerCreatedOrder);
    } catch (err) {
      handlePaymentError(err instanceof Error ? err.message : "Could not place the order");
    } finally {
      setIsSubmitting(false);
    }
  };

  // Compute the effective unit price for a cart item, matching CartContext subtotal logic
  const getItemEffectiveUnitPrice = (item: (typeof items)[number]): number => {
    const basePrice = item.size_override?.price ?? item.size?.price ?? item.product.price;
    const addonTotal = item.addons?.reduce((sum, a) => sum + a.price, 0) ?? 0;
    return basePrice + addonTotal;
  };

  const createOrder = async (payment: PaymentResult) => {
    if (items.length === 0) {
      toast({
        title: "Cart is empty",
        description: "Please add items to your cart before checking out.",
        variant: "destructive",
      });
      return;
    }

    // Stock availability check — verify products are still active before charging
    const productIds = [...new Set(items.map((item) => item.product_id))];
    const { data: availableProducts, error: stockError } = await supabase
      .from("products")
      .select("id, name, active, is_available")
      .in("id", productIds);

    if (stockError) {
      logger.error("Stock check error:", stockError);
      // Non-blocking: proceed if we can't verify (avoids false rejections)
    } else if (availableProducts) {
      const unavailable = items.filter((item) => {
        const product = availableProducts.find((p) => p.id === item.product_id);
        return !product || product.active === false || product.is_available === false;
      });

      if (unavailable.length > 0) {
        const names = unavailable.map((item) => item.product.name).join(", ");
        toast({
          title: "Item no longer available",
          description: `The following item(s) are no longer available: ${names}. Please update your cart.`,
          variant: "destructive",
        });
        return;
      }
    }

    setIsSubmitting(true);

    try {
      // Generate order ID and number client-side so we don't need a SELECT
      // after insert (guest users fail the SELECT RLS policy: null = null is false)
      const orderId = crypto.randomUUID();
      const orderNumber = generateOrderNumber();

      const { error: orderError } = await supabase
        .from("orders")
        .insert({
          id: orderId,
          order_number: orderNumber,
          user_id: user?.id || null,
          email: formData.email,
          phone: formData.phone || null,
          customer_name: formData.customerName || null,
          fulfillment_type: fulfillmentType,
          subtotal: subtotal,
          tax: tax,
          shipping: shipping,
          total: total,
          notes: formData.notes || null,
          payment_id: payment.paymentId,
          payment_status: "completed",
          pickup_date:
            fulfillmentType === "pickup" ? formData.pickupDate : null,
          pickup_time:
            fulfillmentType === "pickup" ? formData.pickupTime : null,
          delivery_date:
            fulfillmentType === "delivery" ? formData.deliveryDate : null,
          shipping_address:
            fulfillmentType === "delivery"
              ? {
                  line1: formData.addressLine1,
                  line2: formData.addressLine2,
                  city: formData.city,
                  state: formData.state,
                  zip: formData.zip,
                }
              : null,
          delivery_time_window:
            fulfillmentType === "delivery"
              ? formData.deliveryTimeWindow || null
              : null,
        });

      if (orderError) throw orderError;

      // Link the consumed loyalty redemption to the order for audit/history.
      // process-payment already marked the redemption 'used' before charging,
      // but couldn't know the order_id (this row is inserted client-side).
      if (payment.loyaltyApplied?.redemption_id) {
        const { error: linkErr } = await supabase.rpc(
          "link_redemption_to_order",
          {
            p_redemption_id: payment.loyaltyApplied.redemption_id,
            p_order_id: orderId,
          },
        );
        if (linkErr) {
          logger.error("Failed to link redemption to order (non-fatal):", linkErr);
        }
      }

      // Create order items with effective prices (respects size overrides + addons)
      const orderItems = items.map((item) => {
        const effectivePrice = getItemEffectiveUnitPrice(item);
        const sizeName = item.size_override?.size_name ?? item.size?.name ?? null;
        const sizePrice =
          item.size_override?.price ?? item.size?.price ?? null;
        const addons = (item.addons ?? []).map((a) => ({
          id: a.id,
          display_name: a.display_name,
          price: a.price,
        }));
        const flavors = (item.flavors ?? []).map((f) => ({
          id: f.id,
          name: f.name,
        }));
        return {
          order_id: orderId,
          product_id: item.product_id,
          product_name: item.product.name,
          product_price: effectivePrice,
          quantity: item.quantity,
          total: effectivePrice * item.quantity,
          size_name: sizeName,
          size_price: sizePrice,
          addons,
          selected_flavors: flavors,
          dressing: item.dressing ?? null,
        };
      });

      // Insert order items with single retry on failure (Fix 19)
      let itemsError: Error | null = null;
      for (let attempt = 0; attempt < 2; attempt++) {
        const { error } = await supabase
          .from("order_items")
          .insert(orderItems);
        if (!error) {
          itemsError = null;
          break;
        }
        itemsError = error;
        if (attempt === 0) await new Promise((r) => setTimeout(r, 800));
      }
      if (itemsError) throw itemsError;

      // Provision purchased gift cards (non-fatal — order already created)
      try {
        const today = new Date().toISOString().slice(0, 10);
        const giftCardsToInsert: Array<{
          id: string;
          code: string;
          amount: number;
          balance: number;
          purchaser_email: string;
          recipient_email: string | null;
          recipient_name: string | null;
          is_for_self: boolean;
          personal_message: string | null;
          delivery_date: string;
          status: string;
          order_id: string;
        }> = [];
        for (const item of items) {
          const gcd = item.gift_card_data;
          if (!gcd) continue;
          const isSelf = gcd.recipientType === "myself";
          const deliveryDate = (gcd.deliveryDate || new Date().toISOString()).slice(0, 10);
          for (let i = 0; i < item.quantity; i++) {
            giftCardsToInsert.push({
              id: crypto.randomUUID(),
              code: generateGiftCardCode(),
              amount: gcd.amount,
              balance: gcd.amount,
              purchaser_email: formData.email,
              recipient_email: isSelf ? null : (gcd.recipientEmail || null),
              recipient_name: isSelf ? null : (gcd.recipientName || null),
              is_for_self: isSelf,
              personal_message: gcd.message || null,
              delivery_date: isSelf ? today : deliveryDate,
              status: "active",
              order_id: orderId,
            });
          }
        }

        if (giftCardsToInsert.length > 0) {
          // No .select(): guests cannot read gift_cards back through RLS, so the ids are
          // generated here (same as orderId) instead of returned by the insert.
          const { error: gcInsertErr } = await supabase
            .from("gift_cards")
            .insert(giftCardsToInsert);
          if (gcInsertErr) {
            logger.error("Gift card row insert failed (non-fatal):", gcInsertErr);
          } else {
            // Fire immediate delivery for any card whose delivery_date is today/past.
            // Future-dated cards stay delivered=false and are picked up by the daily cron.
            for (const card of giftCardsToInsert) {
              if (card.delivery_date && card.delivery_date <= today) {
                supabase.functions
                  .invoke("send-gift-card", { body: { giftCardId: card.id } })
                  .catch((err) =>
                    logger.error("Gift card immediate delivery failed (non-fatal):", err),
                  );
              }
            }
          }
        }
      } catch (gcErr) {
        logger.error("Gift card provisioning error (non-fatal):", gcErr);
      }

      // Redeem applied gift cards (non-fatal — order already created)
      for (const gc of appliedGiftCards) {
        try {
          await redeemGiftCard(gc.code, gc.amountApplied, orderId);
        } catch (gcErr) {
          logger.error("Gift card redemption failed (non-fatal):", gcErr);
        }
      }

      // Send order confirmation email (non-blocking)
      supabase.functions
        .invoke("send-order-confirmation", {
          body: {
            email: formData.email,
            customerName: formData.customerName || undefined,
            orderNumber: orderNumber,
            items: orderItems.map((item) => ({
              product_name: item.product_name,
              quantity: item.quantity,
              product_price: item.product_price,
              total: item.total,
            })),
            subtotal,
            tax,
            shipping,
            giftCardDiscount,
            total,
            fulfillmentType,
            pickupDate: formData.pickupDate || undefined,
            pickupTime: formData.pickupTime || undefined,
            deliveryDate: formData.deliveryDate || undefined,
            deliveryTimeWindow: formData.deliveryTimeWindow || undefined,
            shippingAddress:
              fulfillmentType === "delivery"
                ? {
                    line1: formData.addressLine1,
                    line2: formData.addressLine2,
                    city: formData.city,
                    state: formData.state,
                    zip: formData.zip,
                  }
                : undefined,
            paymentStatus: "completed",
          },
        })
        .then(({ error }) => {
          if (error) {
            logger.error("Failed to send order confirmation email:", error);
          }
        });

      // Clear cart
      await clearCart();

      try { localStorage.removeItem("checkout-form"); } catch { /* ignore */ }

      // Navigate to confirmation
      navigate(`/order-confirmation/${orderId}`);
    } catch (error) {
      logger.error("Order creation error:", error);
      toast({
        title: "Error",
        description:
          "Payment was successful but order creation failed. Please contact support with your payment ID: " +
          payment.paymentId,
        variant: "destructive",
      });
    } finally {
      setIsSubmitting(false);
    }
  };

  // After a failed load, items on screen may belong to a cart this customer can't pay for.
  if (cartLoadFailed || (items.length === 0 && cartLoading)) {
    return (
      <Layout>
        <div className="container px-4 py-20">
          <CartNotLoaded failed={cartLoadFailed} onRetry={retryCartLoad} />
        </div>
      </Layout>
    );
  }

  if (items.length === 0) {
    return (
      <Layout>
        <div className="container px-4 py-20 text-center">
          <ShoppingBag className="h-16 w-16 mx-auto text-muted-foreground mb-4" />
          <h1 className="text-2xl font-bold mb-4">Your cart is empty</h1>
          <p className="text-muted-foreground mb-6">
            Add some items to your cart before checking out.
          </p>
          <Button asChild>
            <Link to="/products">Browse Products</Link>
          </Button>
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="container px-4 py-8">
        <h1 className="text-3xl font-display font-bold text-foreground mb-8">
          Checkout
        </h1>

        <div className="grid lg:grid-cols-2 gap-12">
          {/* Form Section */}
          <div className="space-y-8">
            {/* Contact Info */}
            <div>
              <h2 className="text-xl font-semibold mb-4">
                Contact Information
              </h2>
              <div className="space-y-4">
                <div className="space-y-2">
                  <Label htmlFor="email">Email *</Label>
                  <Input
                    id="email"
                    name="email"
                    type="email"
                    value={formData.email}
                    onChange={(e) => {
                      handleChange(e);
                      if (formErrors.email) setFormErrors((prev) => ({ ...prev, email: undefined }));
                    }}
                    required
                    disabled={isSubmitting || paymentComplete}
                    aria-invalid={!!formErrors.email}
                    aria-describedby={formErrors.email ? "email-error" : undefined}
                  />
                  {formErrors.email && (
                    <p id="email-error" role="alert" className="text-sm text-destructive">{formErrors.email}</p>
                  )}
                </div>
                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="space-y-2">
                    <Label htmlFor="customerName">Name</Label>
                    <Input
                      id="customerName"
                      name="customerName"
                      value={formData.customerName}
                      onChange={handleChange}
                      disabled={isSubmitting || paymentComplete}
                    />
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="phone">Phone</Label>
                    <Input
                      id="phone"
                      name="phone"
                      type="tel"
                      value={formData.phone}
                      onChange={handleChange}
                      disabled={isSubmitting || paymentComplete}
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Fulfillment Type */}
            <div>
              <h2 className="text-xl font-semibold mb-4">Fulfillment</h2>
              {availability.modes.length === 0 ? (
                <div className="rounded-xl border-2 border-border p-4 text-sm text-muted-foreground">
                  Online ordering is temporarily unavailable. Please call us to
                  place an order.
                </div>
              ) : availability.modes.length === 1 ? (
                // Only one mode is bookable — show it as already selected rather
                // than a disabled radio, which just invites "why can't I click
                // this?" support calls.
                <div className="grid sm:grid-cols-2 gap-4">
                  <div className="flex items-center gap-4 p-4 rounded-xl border-2 border-primary bg-primary/5">
                    <div className="flex items-center gap-3">
                      {availability.modes[0] === "pickup" ? (
                        <>
                          <MapPin className="h-5 w-5 text-primary" />
                          <div>
                            <div className="font-medium">Pickup</div>
                            <div className="text-xs text-muted-foreground">
                              Free • {pickupHoursLabel}
                            </div>
                          </div>
                        </>
                      ) : (
                        <>
                          <Truck className="h-5 w-5 text-primary" />
                          <div>
                            <div className="font-medium">Delivery</div>
                            <div className="text-xs text-muted-foreground">
                              ${deliveryFee.toFixed(2)} • Free over ${deliveryFreeThreshold.toFixed(0)}
                            </div>
                          </div>
                        </>
                      )}
                    </div>
                  </div>
                </div>
              ) : (
                <RadioGroup
                  value={fulfillmentType}
                  onValueChange={(v) => setFulfillmentType(v as FulfillmentMode)}
                  className="grid sm:grid-cols-2 gap-4"
                  disabled={isSubmitting || paymentComplete}
                >
                  <Label
                    htmlFor="pickup"
                    className={`flex items-center gap-4 p-4 rounded-xl border-2 cursor-pointer transition-colors ${
                      fulfillmentType === "pickup"
                        ? "border-primary bg-primary/5"
                        : "border-border hover:border-primary/50"
                    } ${isSubmitting || paymentComplete ? "opacity-50 cursor-not-allowed" : ""}`}
                  >
                    <RadioGroupItem value="pickup" id="pickup" />
                    <div className="flex items-center gap-3">
                      <MapPin className="h-5 w-5 text-primary" />
                      <div>
                        <div className="font-medium">Pickup</div>
                        <div className="text-xs text-muted-foreground">
                          Free • {pickupHoursLabel}
                        </div>
                      </div>
                    </div>
                  </Label>
                  <Label
                    htmlFor="delivery"
                    className={`flex items-center gap-4 p-4 rounded-xl border-2 cursor-pointer transition-colors ${
                      fulfillmentType === "delivery"
                        ? "border-primary bg-primary/5"
                        : "border-border hover:border-primary/50"
                    } ${isSubmitting || paymentComplete ? "opacity-50 cursor-not-allowed" : ""}`}
                  >
                    <RadioGroupItem value="delivery" id="delivery" />
                    <div className="flex items-center gap-3">
                      <Truck className="h-5 w-5 text-primary" />
                      <div>
                        <div className="font-medium">Delivery</div>
                        <div className="text-xs text-muted-foreground">
                          ${deliveryFee.toFixed(2)} • Free over ${deliveryFreeThreshold.toFixed(0)}
                        </div>
                      </div>
                    </div>
                  </Label>
                </RadioGroup>
              )}
              {availability.notice && (
                <p className="text-sm text-muted-foreground mt-3">
                  {availability.notice}
                </p>
              )}
            </div>

            {/* Pickup Scheduling */}
            {fulfillmentType === "pickup" && availability.modes.includes("pickup") && (
              <div>
                <h2 className="text-xl font-semibold mb-4 flex items-center gap-2">
                  <Clock className="h-5 w-5" />
                  Pickup Details
                </h2>
                <div className="rounded-lg border border-brand-olive/30 bg-brand-kraft/30 p-4 mb-4 flex items-start gap-3">
                  <MapPin className="h-5 w-5 text-brand-olive mt-0.5 flex-shrink-0" />
                  <div className="text-sm">
                    <p className="font-semibold text-brand-brown mb-1">
                      Pick up at {PICKUP_LOCATION_NAME}
                    </p>
                    <p className="text-brand-warm-gray">
                      {STREET_ADDRESS}, Portsmouth, VA 23704
                    </p>
                    <a
                      href="https://www.google.com/maps/search/?api=1&query=719+High+St+Portsmouth+VA+23704"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-brand-berry-dark underline text-xs font-medium inline-block mt-1"
                    >
                      Open in Maps
                      <span className="sr-only"> (opens in a new tab)</span> →
                    </a>
                  </div>
                </div>
                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="pickupDate">Pickup Date *</Label>
                    <Select
                      value={formData.pickupDate}
                      onValueChange={(value) => {
                        handleSelectChange("pickupDate", value);
                        if (formErrors.pickupDate) setFormErrors((prev) => ({ ...prev, pickupDate: undefined }));
                      }}
                      disabled={isSubmitting || paymentComplete}
                    >
                      <SelectTrigger id="pickupDate" aria-invalid={!!formErrors.pickupDate}>
                        <SelectValue placeholder="Select a date" />
                      </SelectTrigger>
                      <SelectContent>
                        {availability.pickupDates.map((date) => (
                          <SelectItem key={date.value} value={date.value}>
                            {date.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {formErrors.pickupDate && (
                      <p className="text-sm text-destructive">{formErrors.pickupDate}</p>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="pickupTime">Pickup Time *</Label>
                    <Select
                      value={formData.pickupTime}
                      onValueChange={(value) => {
                        handleSelectChange("pickupTime", value);
                        if (formErrors.pickupTime) setFormErrors((prev) => ({ ...prev, pickupTime: undefined }));
                      }}
                      disabled={
                        isSubmitting || paymentComplete || !formData.pickupDate
                      }
                    >
                      <SelectTrigger id="pickupTime" aria-invalid={!!formErrors.pickupTime}>
                        <SelectValue
                          placeholder={
                            formData.pickupDate
                              ? "Select a time"
                              : "Select a date first"
                          }
                        />
                      </SelectTrigger>
                      <SelectContent>
                        {availableTimeSlots.map((slot) => (
                          <SelectItem key={slot.value} value={slot.value}>
                            {slot.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {formErrors.pickupTime && (
                      <p className="text-sm text-destructive">{formErrors.pickupTime}</p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Delivery Address */}
            {fulfillmentType === "delivery" && availability.modes.includes("delivery") && (
              <div>
                <h2 className="text-xl font-semibold mb-4">Delivery Address</h2>

                {/* Delivery Info Banner */}
                <div className="flex items-start gap-3 p-4 bg-primary/5 border border-primary/20 rounded-xl mb-4">
                  <Info className="h-5 w-5 text-primary shrink-0 mt-0.5" />
                  <div className="text-sm">
                    <p className="font-medium text-foreground">
                      Delivery ${deliveryFee.toFixed(2)} (free on orders ${deliveryFreeThreshold.toFixed(0)}+)
                    </p>
                    <p className="text-muted-foreground mt-1">
                      Choose your preferred delivery window below. We'll notify
                      you when your order is on the way.
                    </p>
                  </div>
                </div>

                <div className="space-y-4">
                  <div className="space-y-2">
                    <Label htmlFor="addressLine1">Address *</Label>
                    <Input
                      id="addressLine1"
                      name="addressLine1"
                      value={formData.addressLine1}
                      onChange={(e) => {
                        handleChange(e);
                        if (formErrors.addressLine1) setFormErrors((prev) => ({ ...prev, addressLine1: undefined }));
                      }}
                      required
                      disabled={isSubmitting || paymentComplete}
                      placeholder="Street address"
                      aria-invalid={!!formErrors.addressLine1}
                    />
                    {formErrors.addressLine1 && (
                      <p className="text-sm text-destructive">{formErrors.addressLine1}</p>
                    )}
                  </div>
                  <div className="space-y-2">
                    <Label htmlFor="addressLine2">Apt, Suite, etc.</Label>
                    <Input
                      id="addressLine2"
                      name="addressLine2"
                      value={formData.addressLine2}
                      onChange={handleChange}
                      disabled={isSubmitting || paymentComplete}
                    />
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
                    <div className="space-y-2 col-span-2 sm:col-span-1">
                      <Label htmlFor="city">City *</Label>
                      <Input
                        id="city"
                        name="city"
                        value={formData.city}
                        onChange={(e) => {
                          handleChange(e);
                          if (formErrors.city) setFormErrors((prev) => ({ ...prev, city: undefined }));
                        }}
                        required
                        disabled={isSubmitting || paymentComplete}
                        aria-invalid={!!formErrors.city}
                      />
                      {formErrors.city && (
                        <p className="text-sm text-destructive">{formErrors.city}</p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="state">State *</Label>
                      <Input
                        id="state"
                        name="state"
                        value={formData.state}
                        onChange={(e) => {
                          handleChange(e);
                          if (formErrors.state) setFormErrors((prev) => ({ ...prev, state: undefined }));
                        }}
                        required
                        disabled={isSubmitting || paymentComplete}
                        aria-invalid={!!formErrors.state}
                      />
                      {formErrors.state && (
                        <p className="text-sm text-destructive">{formErrors.state}</p>
                      )}
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="zip">ZIP *</Label>
                      <Input
                        id="zip"
                        name="zip"
                        value={formData.zip}
                        onChange={(e) => {
                          handleChange(e);
                          if (formErrors.zip) setFormErrors((prev) => ({ ...prev, zip: undefined }));
                        }}
                        required
                        disabled={isSubmitting || paymentComplete}
                        aria-invalid={!!formErrors.zip}
                      />
                      {formErrors.zip && (
                        <p className="text-sm text-destructive">{formErrors.zip}</p>
                      )}
                    </div>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="deliveryDate">Delivery Date *</Label>
                    <Select
                      value={formData.deliveryDate}
                      onValueChange={(value) => {
                        handleSelectChange("deliveryDate", value);
                        if (formErrors.deliveryDate)
                          setFormErrors((prev) => ({ ...prev, deliveryDate: undefined }));
                      }}
                      disabled={isSubmitting || paymentComplete}
                    >
                      <SelectTrigger
                        id="deliveryDate"
                        aria-invalid={!!formErrors.deliveryDate}
                      >
                        <SelectValue placeholder="Choose a delivery date" />
                      </SelectTrigger>
                      <SelectContent>
                        {availability.deliveryDates.map((date) => (
                          <SelectItem key={date.value} value={date.value}>
                            {date.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {formErrors.deliveryDate && (
                      <p className="text-sm text-destructive">{formErrors.deliveryDate}</p>
                    )}
                    <p className="text-xs text-muted-foreground">
                      Orders placed after 3 PM ET are scheduled for the day after tomorrow at the earliest.
                    </p>
                  </div>

                  <div className="space-y-2">
                    <Label htmlFor="deliveryTimeWindow">Preferred Delivery Window *</Label>
                    <Select
                      value={formData.deliveryTimeWindow}
                      onValueChange={(value) => {
                        handleSelectChange("deliveryTimeWindow", value);
                        if (formErrors.deliveryTimeWindow)
                          setFormErrors((prev) => ({ ...prev, deliveryTimeWindow: undefined }));
                      }}
                      disabled={isSubmitting || paymentComplete}
                    >
                      <SelectTrigger
                        id="deliveryTimeWindow"
                        aria-invalid={!!formErrors.deliveryTimeWindow}
                      >
                        <SelectValue placeholder="Choose a delivery window" />
                      </SelectTrigger>
                      <SelectContent>
                        {deliveryWindows.map((window) => (
                          <SelectItem key={window} value={window}>
                            {window}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {formErrors.deliveryTimeWindow && (
                      <p className="text-sm text-destructive">
                        {formErrors.deliveryTimeWindow}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* Notes */}
            <div>
              <h2 id="order-notes-heading" className="text-xl font-semibold mb-4">Order Notes</h2>
              <Textarea
                aria-labelledby="order-notes-heading"
                name="notes"
                value={formData.notes}
                onChange={handleChange}
                disabled={isSubmitting || paymentComplete}
                placeholder="Special instructions or requests..."
                rows={3}
              />
            </div>

            {/* Payment Section */}
            <div>
              <h2 className="text-xl font-semibold mb-4 flex items-center gap-2">
                <CreditCard className="h-5 w-5" />
                Payment
              </h2>

              {!isFormValid() ? (
                <div className="p-4 bg-muted rounded-xl text-center">
                  <p className="text-muted-foreground text-sm">
                    {fulfillmentType === "pickup" &&
                    (!formData.pickupDate || !formData.pickupTime)
                      ? "Please select a pickup date and time to proceed with payment."
                      : fulfillmentType === "delivery" &&
                        !formData.deliveryTimeWindow
                        ? "Please choose a preferred delivery window to proceed with payment."
                        : "Please fill in the required fields above to proceed with payment."}
                  </p>
                </div>
              ) : paymentComplete ? (
                <div className="p-4 bg-primary/10 border border-primary/20 rounded-xl">
                  <div className="flex items-center gap-2 text-primary font-medium">
                    <svg
                      className="h-5 w-5"
                      fill="none"
                      viewBox="0 0 24 24"
                      stroke="currentColor"
                    >
                      <path
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        strokeWidth={2}
                        d="M5 13l4 4L19 7"
                      />
                    </svg>
                    {total === 0 ? "Order Placed" : "Payment Successful"}
                  </div>
                  {paymentResult?.cardDetails && (
                    <p className="text-sm text-muted-foreground mt-1">
                      {paymentResult.cardDetails.brand} ending in{" "}
                      {paymentResult.cardDetails.last4}
                    </p>
                  )}
                  {total === 0 && (
                    <p className="text-sm text-muted-foreground mt-1">
                      Fully paid with gift card
                    </p>
                  )}
                </div>
              ) : total === 0 ? (
                <div className="space-y-4">
                  <div className="p-4 bg-brand-olive/10 border border-brand-olive/20 rounded-xl">
                    <div className="flex items-center gap-2 text-brand-olive font-medium">
                      <Gift className="h-5 w-5" />
                      No payment required
                    </div>
                    <p className="text-sm text-muted-foreground mt-1">
                      Your order is fully covered by gift card(s).
                    </p>
                  </div>
                  <Button
                    onClick={handleZeroPaymentOrder}
                    disabled={isSubmitting || cartLoading || giftCardLoading}
                    className="w-full bg-brand-berry hover:bg-brand-berry/90"
                  >
                    {isSubmitting ? (
                      <>
                        <Loader2 className="h-4 w-4 mr-2 animate-spin" />
                        Placing Order...
                      </>
                    ) : (
                      "Place Order"
                    )}
                  </Button>
                </div>
              ) : (
                <SquarePaymentForm
                  amountInCents={totalInCents}
                  sessionId={sessionId}
                  redemptionId={appliedRedemption?.id ?? null}
                  fulfillmentType={fulfillmentType}
                  orderDetails={orderDetails}
                  giftCardCodes={giftCardCodes}
                  onSuccess={handlePaymentSuccess}
                  onError={handlePaymentError}
                  disabled={isSubmitting || cartLoading || giftCardLoading}
                />
              )}
            </div>
          </div>

          {/* Order Summary */}
          <div>
            {/* The tinted panel needs darker secondary text to reach 4.5:1. */}
            <div className="bg-secondary/30 rounded-2xl p-6 sticky top-24 [--muted-foreground:0_0%_28%]">
              <h2 className="text-xl font-semibold mb-4">Order Summary</h2>

              <div className="space-y-4 mb-6">
                {items.map((item) => (
                  <div key={item.id} className="flex gap-4">
                    <div className="w-16 h-16 rounded-lg bg-secondary flex items-center justify-center shrink-0">
                      {item.product.image_url ? (
                        <ProductImage
                          src={item.product.image_url}
                          alt={item.product.name}
                          className="w-full h-full object-cover rounded-lg"
                          width={64}
                          height={64}
                        />
                      ) : (
                        <span className="text-2xl">🍹</span>
                      )}
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="font-medium truncate">
                        {item.product.name}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        Qty: {item.quantity}
                      </p>
                    </div>
                    <p className="font-medium">
                      ${(getItemEffectiveUnitPrice(item) * item.quantity).toFixed(2)}
                    </p>
                  </div>
                ))}
              </div>

              <Separator className="my-4" />

              {/* Gift Card Section */}
              <div className="mb-4">
                <h3 className="text-sm font-medium mb-2 flex items-center gap-2">
                  <Gift className="h-4 w-4 text-brand-olive" />
                  Gift Card
                </h3>
                <div className="flex gap-2">
                  <Input
                    aria-label="Gift card code"
                    placeholder="GC-XXXX-XXXX-XXXX"
                    value={giftCardCode}
                    onChange={(e) => {
                      // Auto-format as GC-XXXX-XXXX-XXXX while typing
                      const clean = e.target.value
                        .replace(/[^A-Za-z0-9]/g, "")
                        .toUpperCase();
                      const parts: string[] = [];
                      if (clean.length > 0) parts.push(clean.slice(0, 2));
                      if (clean.length > 2) parts.push(clean.slice(2, 6));
                      if (clean.length > 6) parts.push(clean.slice(6, 10));
                      if (clean.length > 10) parts.push(clean.slice(10, 14));
                      setGiftCardCode(parts.join("-"));
                      setGiftCardError(null);
                    }}
                    disabled={
                      isSubmitting || paymentComplete || giftCardLoading
                    }
                    maxLength={17}
                    className="flex-1 font-mono uppercase tracking-wider"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={handleApplyGiftCard}
                    disabled={
                      !giftCardCode.trim() ||
                      isSubmitting ||
                      paymentComplete ||
                      giftCardLoading
                    }
                    className="shrink-0"
                  >
                    {giftCardLoading ? (
                      <>
                        <Loader2 className="h-4 w-4 animate-spin" />
                        <span className="sr-only">Applying gift card…</span>
                      </>
                    ) : (
                      "Apply"
                    )}
                  </Button>
                </div>
                {giftCardError && (
                  <p className="text-sm text-destructive mt-1">
                    {giftCardError}
                  </p>
                )}

                {/* Applied Gift Cards */}
                {appliedGiftCards.length > 0 && (
                  <div className="mt-3 space-y-2">
                    <p className="text-xs text-muted-foreground">Balance confirmed at submission</p>
                    {appliedGiftCards.map((gc) => (
                      <div
                        key={gc.code}
                        className="flex items-center justify-between p-2 bg-brand-olive/10 rounded-lg text-sm"
                      >
                        <div className="flex items-center gap-2">
                          <Check className="h-4 w-4 text-brand-olive" />
                          <span className="font-mono">{gc.code}</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-brand-olive font-medium">
                            -${gc.amountApplied.toFixed(2)}
                          </span>
                          {!paymentComplete && (
                            <button
                              type="button"
                              onClick={() => removeGiftCard(gc.code)}
                              className="text-muted-foreground hover:text-destructive transition-colors"
                              aria-label="Remove gift card"
                            >
                              <X className="h-4 w-4" />
                            </button>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Loyalty Reward Section */}
              {activeRedemptions.length > 0 && !paymentComplete && (
                <>
                  <Separator className="my-4" />
                  <div className="mb-4">
                    <h3 className="text-sm font-medium mb-2 flex items-center gap-2">
                      <Gift className="h-4 w-4 text-brand-olive" />
                      Loyalty Reward
                    </h3>
                    {appliedRedemption ? (
                      <div className="flex items-center justify-between p-2 bg-brand-olive/10 rounded-lg text-sm">
                        <div className="flex items-center gap-2">
                          <Check className="h-4 w-4 text-brand-olive" />
                          <span>
                            {appliedRedemption.reward?.name ?? "Reward"}
                          </span>
                        </div>
                        <div className="flex items-center gap-2">
                          <span className="text-brand-olive font-medium">
                            {loyaltyFreeShipping
                              ? "Free delivery"
                              : `-$${loyaltyDiscount.toFixed(2)}`}
                          </span>
                          <button
                            type="button"
                            onClick={removeRedemption}
                            className="text-muted-foreground hover:text-destructive transition-colors"
                            aria-label="Remove loyalty reward"
                          >
                            <X className="h-4 w-4" />
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <p className="text-xs text-muted-foreground">
                          One reward per order
                        </p>
                        {activeRedemptions.map((r) => {
                          const preview = computeLoyaltyDiscount(r);
                          const eligible = !preview.error;
                          return (
                            <div
                              key={r.id}
                              className="flex items-center justify-between gap-2 p-2 border rounded-lg text-sm"
                            >
                              <div className="flex-1 min-w-0">
                                <p className="font-medium truncate">
                                  {r.reward?.name ?? r.code}
                                </p>
                                <p className="text-xs text-muted-foreground truncate">
                                  Code: {r.code}
                                  {!eligible && preview.error
                                    ? ` · ${preview.error}`
                                    : ""}
                                </p>
                              </div>
                              <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => handleApplyRedemption(r)}
                                disabled={!eligible || isSubmitting}
                              >
                                Apply
                              </Button>
                            </div>
                          );
                        })}
                      </div>
                    )}
                    {loyaltyError && (
                      <p className="text-sm text-destructive mt-1">
                        {loyaltyError}
                      </p>
                    )}
                  </div>
                </>
              )}

              <Separator className="my-4" />

              <div className="space-y-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Subtotal</span>
                  <span>${subtotal.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">Tax ({(taxRate * 100).toFixed(0)}%)</span>
                  <span>${tax.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-muted-foreground">
                    {fulfillmentType === "delivery" ? "Delivery" : "Shipping"}
                  </span>
                  <span>{shipping > 0 ? `$${shipping.toFixed(2)}` : "Free"}</span>
                </div>
                {loyaltyDiscount > 0 && (
                  <div className="flex justify-between text-brand-olive">
                    <span>
                      Loyalty Reward
                      {appliedRedemption?.reward?.name
                        ? ` · ${appliedRedemption.reward.name}`
                        : ""}
                    </span>
                    <span>-${loyaltyDiscount.toFixed(2)}</span>
                  </div>
                )}
                {loyaltyFreeShipping && (
                  <div className="flex justify-between text-brand-olive">
                    <span>Loyalty Reward · Free Delivery</span>
                    <span>-${shipping.toFixed(2)}</span>
                  </div>
                )}
                {giftCardDiscount > 0 && (
                  <div className="flex justify-between text-brand-olive">
                    <span>Gift Card</span>
                    <span>-${giftCardDiscount.toFixed(2)}</span>
                  </div>
                )}
              </div>

              <Separator className="my-4" />

              <div className="flex justify-between text-lg font-semibold mb-6">
                <span>Total</span>
                <span>${total.toFixed(2)}</span>
              </div>

              {isSubmitting && (
                <div
                  className="flex items-center justify-center gap-2 text-primary py-4"
                  role="status"
                >
                  <Loader2
                    className="h-5 w-5 animate-spin"
                    aria-hidden="true"
                  />
                  <span>Creating your order...</span>
                </div>
              )}

              <p className="text-xs text-muted-foreground text-center mt-4">
                By placing your order, you agree to our{" "}
                <Link to="/terms" className="underline">
                  Terms of Service
                </Link>{" "}
                and{" "}
                <Link to="/privacy-policy" className="underline">
                  Privacy Policy
                </Link>
                .
              </p>
            </div>
          </div>
        </div>
      </div>
    </Layout>
  );
}
