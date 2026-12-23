"use client"

import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "cn"

function Switch({ className, ...props }: SwitchPrimitive.Root.Props) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      nativeButton
      render={<button type="button" />}
      className={cn(
        "relative h-[22px] w-[38px] shrink-0 rounded-full bg-foreground/15 outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/50 data-checked:bg-primary data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="absolute top-[2px] left-[2px] size-[18px] rounded-full bg-background shadow-[0_1px_2px_rgb(0_0_0/0.2)] transition-transform data-checked:translate-x-4 motion-reduce:transition-none"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
