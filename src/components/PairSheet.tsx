import PairPanel from './PairPanel'
import { Sheet } from './kit'

/** Opened by the session pill, the QR button and "Connect device". Drawer on phones, dialog on desktop. */
export default function PairSheet({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title="Connect another device"
      description="Scan with your phone or open the link on your computer."
      size="md"
    >
      <PairPanel layout="sheet" />
    </Sheet>
  )
}
