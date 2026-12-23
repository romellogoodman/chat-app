/** The words in a button of the composer's bottom row. With a pane open beside the chat the box is
 *  too narrow for them all, so only the icons show. Needs the composer's `@container`. */
export const controlLabel = "@max-xl:sr-only";

/** A quiet control in the composer's bottom row (Attach, Dictate): words beside a small icon, no
 *  tooltip needed. */
export const controlButton =
  "no-drag inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-[9px] text-sm text-muted-foreground outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-[15px]";

/** A 30px button holding one icon: headers, panels, a message's actions. */
export const iconButton =
  "no-drag flex size-[30px] items-center justify-center rounded-lg text-faint outline-none hover:bg-foreground/6 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50";
