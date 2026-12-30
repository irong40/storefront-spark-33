import { Pause, Play } from "lucide-react";
import { setMotionPaused, useMotionPaused } from "@/hooks/use-motion-paused";

/** Stops or restarts the moving banners and the rotating juice cards. */
export function MotionToggle() {
  const paused = useMotionPaused();
  const Icon = paused ? Play : Pause;
  return (
    <button
      type="button"
      onClick={() => setMotionPaused(!paused)}
      aria-label={paused ? "Play moving content" : "Pause moving content"}
      className="flex h-8 w-8 flex-shrink-0 items-center justify-center rounded-full bg-brand-olive-dark text-white"
    >
      <Icon className="h-4 w-4" aria-hidden="true" />
    </button>
  );
}
