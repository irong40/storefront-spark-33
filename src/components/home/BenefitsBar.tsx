import { Leaf, Sun, Heart, Recycle, Sparkles } from "lucide-react";
import { MotionToggle } from "@/components/home/MotionToggle";

const benefits = [
  { icon: Leaf, text: "All Natural" },
  { icon: Sun, text: "Pressed Fresh Daily" },
  { icon: Heart, text: "Made with Love" },
  { icon: Recycle, text: "Eco-Friendly Packaging" },
  { icon: Sparkles, text: "No Preservatives" },
];

export function BenefitsBar() {
  return (
    <section
      aria-label="What goes into our juice"
      className="relative bg-brand-olive py-4 pr-14 overflow-hidden"
    >
      <div className="animate-scroll flex gap-16">
        {/* Duplicate for seamless loop; screen readers hear one copy */}
        {[...benefits, ...benefits].map((benefit, index) => (
          <div
            key={index}
            aria-hidden={index >= benefits.length || undefined}
            className="flex items-center gap-3 text-white whitespace-nowrap flex-shrink-0"
          >
            <benefit.icon className="h-5 w-5 opacity-80" aria-hidden="true" />
            <span className="text-sm font-medium tracking-wide">
              {benefit.text}
            </span>
          </div>
        ))}
      </div>
      <div className="absolute inset-y-0 right-0 flex items-center bg-brand-olive px-3">
        <MotionToggle />
      </div>
    </section>
  );
}
