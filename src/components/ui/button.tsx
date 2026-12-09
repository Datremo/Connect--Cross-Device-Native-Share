import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'
import { Slot } from 'radix-ui'

// Connect: pill buttons, tonal hierarchy, ≥44px targets on touch.
// Transitions list properties explicitly (no `transition: all`).
const buttonVariants = cva(
  [
    'group/button relative inline-flex shrink-0 items-center justify-center gap-2 rounded-full font-medium whitespace-nowrap select-none',
    'transition-[background-color,color,box-shadow,border-color,transform,filter] duration-200 ease-out active:scale-[0.98]',
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand',
    'disabled:pointer-events-none disabled:opacity-45',
    "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-[18px]",
  ],
  {
    variants: {
      variant: {
        // blue→violet gradient, the same as the landing and workspace primary actions
        default:
          'bg-brand bg-[linear-gradient(90deg,#1E8BF7_0%,#2878F0_45%,#7A6BFF_85%,#875BFF_100%)] text-white shadow-[0_10px_24px_-12px_rgb(40_120_240/0.7),inset_0_1px_0_rgb(255_255_255/0.25)] hover:brightness-[1.06] active:brightness-95',
        tonal: 'bg-brand-tint text-brand-ink hover:bg-[#dde8ff] active:bg-[#d2e0ff]',
        secondary: 'bg-mist text-ink hover:bg-mist-strong active:bg-[#d8e3ff]',
        outline: 'border border-[#DFE6F7] bg-surface text-ink shadow-[0_1px_2px_rgb(17_26_53/0.05)] hover:bg-[#F5F8FF] active:bg-mist',
        ghost: 'text-ink-2 hover:bg-mist hover:text-ink active:bg-mist-strong',
        destructive: 'bg-danger text-white hover:bg-danger-hover active:bg-danger-ink',
        'destructive-soft': 'bg-danger-tint text-danger-ink hover:bg-[#fde4e4] active:bg-[#fcd6d6]',
        link: 'h-auto rounded-md px-0 text-brand-ink underline-offset-4 hover:underline active:scale-100',
      },
      size: {
        sm: 'h-9 px-3.5 text-[13.5px] pointer-coarse:h-11 [&_svg:not([class*=size-])]:size-4',
        default: 'h-10 px-4 text-[14px] pointer-coarse:h-11',
        lg: 'h-12 px-6 text-[15px]',
        icon: 'size-10 pointer-coarse:size-11',
        'icon-sm': 'size-9 pointer-coarse:size-11 [&_svg:not([class*=size-])]:size-4',
        'icon-lg': 'size-12',
      },
    },
    defaultVariants: {
      variant: 'default',
      size: 'default',
    },
  },
)

function Button({
  className,
  variant = 'default',
  size = 'default',
  asChild = false,
  type,
  ...props
}: React.ComponentProps<'button'> &
  VariantProps<typeof buttonVariants> & {
    asChild?: boolean
  }) {
  const Comp = asChild ? Slot.Root : 'button'
  return (
    <Comp
      data-slot="button"
      data-variant={variant}
      data-size={size}
      type={asChild ? undefined : (type ?? 'button')}
      className={cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  )
}

export { Button, buttonVariants }
