import clsx from 'clsx';
import { useEffect, useState, type ReactNode } from 'react';

/** Draw the divider only when the header floats over page content. / 仅在顶栏悬浮于内容上方时显示分隔线。 */
export function PublicStickyHeader({ children, className }: { children: ReactNode; className?: string }) {
  const [scrolled, setScrolled] = useState(false);
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 4);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  return (
    <header
      className={clsx(
        'sticky top-0 z-40 border-b bg-[var(--polaris-canvas)]/85 backdrop-blur-md transition-[border-color,box-shadow] duration-300',
        scrolled ? 'border-[var(--polaris-line)] shadow-[0_6px_16px_-14px_rgb(0_0_0/0.35)]' : 'border-transparent',
        className,
      )}
    >
      {children}
    </header>
  );
}
