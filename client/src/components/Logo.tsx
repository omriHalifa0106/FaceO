// src/components/Logo.tsx ג€” the FaceO "O" of faces (public/logo-o.png) + wordmark
import { cn } from '@/components/ui';

const SIZES = {
  sm: { mark: 'h-6', text: 'text-lg' },
  md: { mark: 'h-8', text: 'text-2xl' },
  lg: { mark: 'h-24', text: 'text-3xl' },
} as const;

export default function Logo({ size = 'md', stacked = false, className }: { size?: keyof typeof SIZES; stacked?: boolean; className?: string }) {
  const s = SIZES[size];
  return (
    <span
      dir="ltr"
      className={cn('inline-flex items-center font-bold text-slate-900', stacked ? 'flex-col gap-2' : 'gap-1.5', className)}
    >
      <img src="/logo-o.png" alt="" aria-hidden className={cn(s.mark, 'w-auto')} />
      <span className={s.text}>
        Face<span className="text-teal-500">O</span>
      </span>
    </span>
  );
}
