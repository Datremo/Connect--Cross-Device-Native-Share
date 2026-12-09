import { Toaster as Sonner, type ToasterProps } from 'sonner'
import { CircleCheckIcon, InfoIcon, TriangleAlertIcon, OctagonXIcon, Loader2Icon } from 'lucide-react'

// Light-only app: no theme provider. Toasts are white floating pills.
const Toaster = ({ ...props }: ToasterProps) => (
  <Sonner
    theme="light"
    className="toaster group"
    icons={{
      success: <CircleCheckIcon className="size-[18px] text-live" />,
      info: <InfoIcon className="size-[18px] text-brand" />,
      warning: <TriangleAlertIcon className="size-[18px] text-caution" />,
      error: <OctagonXIcon className="size-[18px] text-danger" />,
      loading: <Loader2Icon className="size-[18px] animate-spin text-ink-2" />,
    }}
    style={
      {
        '--normal-bg': 'var(--color-surface)',
        '--normal-text': 'var(--color-ink)',
        '--normal-border': 'var(--color-hairline)',
        '--border-radius': '16px',
      } as React.CSSProperties
    }
    toastOptions={{
      classNames: {
        toast: '!shadow-float !font-sans !text-[14px] !gap-2.5 !py-3 !px-4',
        description: '!text-ink-2',
      },
    }}
    {...props}
  />
)

export { Toaster }
