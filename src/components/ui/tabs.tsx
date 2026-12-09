import * as React from 'react'
import { cva, type VariantProps } from 'class-variance-authority'
import { cn } from 'cn'
import { Tabs as TabsPrimitive } from 'radix-ui'

function Tabs({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Root>) {
  return <TabsPrimitive.Root data-slot="tabs" className={cn('flex flex-col gap-2', className)} {...props} />
}

// segmented: a mist track with a raised white thumb (lobby Start / Join)
// pills: free-floating filter chips; the active highlight is drawn by the caller (motion layoutId)
const tabsListVariants = cva('group/tabs-list relative flex items-center', {
  variants: {
    variant: {
      segmented: 'h-12 w-full rounded-full bg-mist p-1',
      pills: 'gap-1.5',
    },
  },
  defaultVariants: { variant: 'segmented' },
})

function TabsList({ className, variant = 'segmented', ...props }: React.ComponentProps<typeof TabsPrimitive.List> & VariantProps<typeof tabsListVariants>) {
  return <TabsPrimitive.List data-slot="tabs-list" data-variant={variant} className={cn(tabsListVariants({ variant }), className)} {...props} />
}

function TabsTrigger({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Trigger>) {
  return (
    <TabsPrimitive.Trigger
      data-slot="tabs-trigger"
      className={cn(
        'relative inline-flex items-center justify-center gap-1.5 rounded-full font-medium whitespace-nowrap select-none',
        'transition-[color,background-color,box-shadow] duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand disabled:pointer-events-none disabled:opacity-50',
        "[&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        // segmented
        'group-data-[variant=segmented]/tabs-list:h-full group-data-[variant=segmented]/tabs-list:flex-1 group-data-[variant=segmented]/tabs-list:text-[14.5px] group-data-[variant=segmented]/tabs-list:text-ink-2',
        'group-data-[variant=segmented]/tabs-list:hover:text-ink group-data-[variant=segmented]/tabs-list:data-active:bg-surface group-data-[variant=segmented]/tabs-list:data-active:text-ink group-data-[variant=segmented]/tabs-list:data-active:shadow-[0_1px_3px_rgb(15_23_42/0.1),0_1px_1px_rgb(15_23_42/0.04)]',
        // pills
        'group-data-[variant=pills]/tabs-list:h-9 group-data-[variant=pills]/tabs-list:px-3.5 group-data-[variant=pills]/tabs-list:text-[13.5px] group-data-[variant=pills]/tabs-list:text-ink-2 group-data-[variant=pills]/tabs-list:hover:text-ink group-data-[variant=pills]/tabs-list:data-active:text-brand-ink pointer-coarse:group-data-[variant=pills]/tabs-list:h-10',
        className,
      )}
      {...props}
    />
  )
}

function TabsContent({ className, ...props }: React.ComponentProps<typeof TabsPrimitive.Content>) {
  return <TabsPrimitive.Content data-slot="tabs-content" className={cn('flex-1 outline-none', className)} {...props} />
}

export { Tabs, TabsList, TabsTrigger, TabsContent, tabsListVariants }
