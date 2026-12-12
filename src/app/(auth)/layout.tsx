import Image from 'next/image';
import { GlowBackdrop } from '@/components/GlowBackdrop';

export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="relative flex min-h-screen flex-col overflow-hidden bg-muted/30 md:grid md:grid-cols-2 md:items-stretch">
      {/* Photo panel — full-bleed banner on mobile, full-height half on desktop. */}
      <div className="relative h-44 w-full shrink-0 overflow-hidden md:h-auto">
        <Image
          src="/img/login-cafe.jpg"
          alt="Una persona ingresa a Libres Cobros desde su notebook en un café"
          fill
          sizes="(min-width: 768px) 50vw, 100vw"
          className="object-cover"
          priority
        />
      </div>
      <div className="relative flex flex-1 items-center justify-center overflow-hidden p-4 md:p-8">
        <GlowBackdrop />
        <div className="w-full max-w-sm space-y-6">{children}</div>
      </div>
    </div>
  );
}
