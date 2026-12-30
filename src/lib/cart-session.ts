// This browser's cart session id. The database only lets a visitor who is not
// signed in open the cart whose session id they can present, so the Supabase
// client sends it with every cart request (src/integrations/supabase/client.ts).

export const CART_SESSION_HEADER = "x-cart-session";

export const SESSION_KEY = "cart_session";
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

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

// The session of the cart open in this tab. Storage is shared by every tab and
// can move to a new session (sign-out elsewhere, 24 hours passing) while this
// tab still has the old cart on screen, so requests must not read it from there.
let openSessionId: string | null = null;

/** Starts, or picks up, this browser's session for the cart this tab is loading. */
export function openCartSession(): string {
  openSessionId = getSessionId();
  return openSessionId;
}

/** The session id to send with cart requests: the open cart's. */
export function openCartSessionId(): string | null {
  return openSessionId;
}
