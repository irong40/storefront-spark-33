import { useActiveAnnouncements } from "@/hooks/use-announcements";
import { MotionToggle } from "@/components/home/MotionToggle";

export function AnnouncementBanner() {
  const { data: announcements, isLoading } = useActiveAnnouncements();

  if (isLoading || !announcements || announcements.length === 0) {
    return null;
  }

  // Combine all announcements into a single scrolling message
  const combinedMessage = announcements
    .map((a) => `${a.emoji || "✨"} ${a.message}`)
    .join("     •     ");

  return (
    <div className="relative bg-brand-berry text-white py-2 pr-14 min-h-12 flex items-center overflow-hidden">
      <div className="animate-marquee w-full shrink-0 whitespace-nowrap text-sm font-medium">
        {combinedMessage}
      </div>
      <div className="absolute inset-y-0 right-0 flex items-center bg-brand-berry px-3">
        <MotionToggle />
      </div>
    </div>
  );
}
