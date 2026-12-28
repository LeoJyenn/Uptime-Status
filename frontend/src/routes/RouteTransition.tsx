import { MOTION_EASE } from '@/lib/motion';
import { AnimatePresence, motion, useIsPresent } from 'framer-motion';
import { useReducedMotion } from '@/lib/useReducedMotion';
import { type ReactNode } from 'react';

export function RouteTransition({ routeKey, children }: { routeKey: string; children: ReactNode }) {
  return (
    <AnimatePresence mode="sync" initial={false}>
      <RouteSurface key={routeKey}>{children}</RouteSurface>
    </AnimatePresence>
  );
}

function RouteSurface({ children }: { children: ReactNode }) {
  const present = useIsPresent();
  const reduced = useReducedMotion();

  return (
    <motion.div
      // Let both animations run now. Only the incoming page owns layout, scroll and input.
      style={present ? undefined : { position: 'absolute', inset: 0, overflow: 'clip', pointerEvents: 'none' }}
      inert={!present}
      aria-hidden={present ? undefined : true}
      className="polaris-route-surface relative flex min-h-0 flex-1 flex-col"
      initial={{ opacity: 0.18, transform: reduced ? 'none' : 'translateY(5px)' }}
      animate={{ opacity: 1, transform: 'none', transition: { duration: reduced ? 0.12 : 0.20, ease: MOTION_EASE } }}
      exit={{ opacity: 0, transition: { duration: 0.10, ease: MOTION_EASE } }}
    >
      {children}
    </motion.div>
  );
}
