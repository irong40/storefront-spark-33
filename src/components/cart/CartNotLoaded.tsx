import { Button } from "@/components/ui/button";
import { Loader2 } from "lucide-react";

interface CartNotLoadedProps {
  failed: boolean;
  onRetry: () => void;
}

/** Shown instead of "Your cart is empty" until we know what is in the cart. */
export function CartNotLoaded({ failed, onRetry }: CartNotLoadedProps) {
  return (
    <div
      className="flex-1 flex flex-col items-center justify-center text-center p-6"
      role={failed ? "alert" : "status"}
    >
      {failed ? (
        <>
          <p className="text-lg font-medium">We couldn't load your cart</p>
          <p className="text-muted-foreground mb-4">
            Your items are saved. Check your connection and try again.
          </p>
          <Button onClick={onRetry}>Try again</Button>
        </>
      ) : (
        <>
          <Loader2 className="h-8 w-8 animate-spin text-muted-foreground mb-4" />
          <p className="text-muted-foreground">Loading your cart</p>
        </>
      )}
    </div>
  );
}
