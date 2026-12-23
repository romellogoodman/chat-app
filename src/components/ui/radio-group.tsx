"use client"

import { Radio as RadioPrimitive } from "@base-ui/react/radio"
import { RadioGroup as RadioGroupPrimitive } from "@base-ui/react/radio-group"

/** One choice of a few. Arrow keys move and choose; Tab goes to the chosen one. No look of its own. */
function RadioGroup<Value>(props: RadioGroupPrimitive.Props<Value>) {
  return <RadioGroupPrimitive data-slot="radio-group" {...props} />
}

/** A real button, as these are drawn as buttons and swatches. `data-checked` when chosen. */
function RadioGroupItem<Value>(props: RadioPrimitive.Root.Props<Value>) {
  return (
    <RadioPrimitive.Root
      data-slot="radio-group-item"
      nativeButton
      render={<button type="button" />}
      {...props}
    />
  )
}

export { RadioGroup, RadioGroupItem }
