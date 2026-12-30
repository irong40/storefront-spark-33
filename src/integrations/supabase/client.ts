import { createClient } from "@supabase/supabase-js";
import type { Database } from "./types";
import { CART_SESSION_HEADER, openCartSessionId } from "@/lib/cart-session";

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL;
// Support both key names: VITE_SUPABASE_ANON_KEY is the standard name,
// VITE_SUPABASE_PUBLISHABLE_KEY is the legacy Lovable-generated name.
const SUPABASE_ANON_KEY =
  import.meta.env.VITE_SUPABASE_ANON_KEY ||
  import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY;

if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
  throw new Error(
    "Missing Supabase configuration. Please set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY environment variables.",
  );
}

const CART_REQUEST = /\/rest\/v1\/(carts|cart_items)(\?|$)/;

// Names this browser's cart on cart requests only. See src/lib/cart-session.ts.
const fetchWithCartSession: typeof fetch = (input, init) => {
  const url = input instanceof Request ? input.url : String(input);
  const sessionId = CART_REQUEST.test(url) ? openCartSessionId() : null;
  if (!sessionId) return fetch(input, init);
  const headers = new Headers(
    init?.headers ?? (input instanceof Request ? input.headers : undefined),
  );
  headers.set(CART_SESSION_HEADER, sessionId);
  return fetch(input, { ...init, headers });
};

export const supabase = createClient<Database>(SUPABASE_URL, SUPABASE_ANON_KEY, {
  auth: {
    storage: localStorage,
    persistSession: true,
    autoRefreshToken: true,
  },
  global: { fetch: fetchWithCartSession },
});

supabase.auth.onAuthStateChange((event, session) => {
  if (event === "TOKEN_REFRESHED" && !session) {
    // Token refresh failed — session could not be renewed silently.
    console.warn("Session expired. Please log in again.");
  }
});
