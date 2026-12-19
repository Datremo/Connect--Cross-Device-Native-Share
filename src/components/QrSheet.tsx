import { QRCodeSVG } from 'qrcode.react'
import { Sheet } from './kit'
import { copyLinkFor, isLocalOnly } from '../lib/util/copyLink'

/** Text drawn as a QR code: another phone scans it with its camera app. Nothing is sent anywhere. */
export default function QrSheet({ text, open, onOpenChange }: { text: string; open: boolean; onOpenChange: (v: boolean) => void }) {
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title="Scan to copy" description="Scan with any phone camera, open the link, tap Copy. The text travels inside the code, never through a server.">
      <div className="flex flex-col items-center gap-4 pb-2">
        <div className="rounded-[20px] bg-white p-4 ring-1 ring-[#DFE6F7]">
          <QRCodeSVG value={copyLinkFor(text)} size={260} level={text.length > 500 ? 'L' : 'M'} marginSize={1} className="h-auto w-[min(260px,70vw)]" />
        </div>
        {isLocalOnly() && (
          <p className="max-w-sm rounded-[14px] bg-[#FFF5E3] px-3.5 py-2.5 text-[13px] text-[#9A5B00]">
            This page runs on <b>localhost</b>, which a phone can’t open. Use the deployed app (or <code>npm run dev:lan</code>) for the code to work on another phone.
          </p>
        )}
        <p className="line-clamp-3 max-w-sm text-center text-[13.5px] break-words text-[#56627E]">{text}</p>
      </div>
    </Sheet>
  )
}
