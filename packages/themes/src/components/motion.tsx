import { MotionPresence, type MotionPresenceProps } from "@askrjs/ui/motion";

export type MotionProps = MotionPresenceProps & {
  effect?: "fade" | "scale" | "slide" | "collapse";
  side?: "top" | "bottom" | "left" | "right";
};

export function Motion({ effect = "fade", side = "bottom", ...props }: MotionProps) {
  return (
    <MotionPresence
      {...props}
      data-slot="motion"
      data-motion-effect={effect}
      data-side={effect === "slide" ? side : undefined}
    />
  );
}
