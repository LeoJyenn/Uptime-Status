import clsx from 'clsx';
import { useEffect, useId, useMemo, useRef, useState, type PointerEvent } from 'react';
import { createPortal } from 'react-dom';
import { useFormatter } from 'use-intl';
import { STATUS_DOT, type PublicStatus } from './status';

const fill: Record<PublicStatus, string> = {
  up: 'fill-[var(--polaris-rail-up)]',
  down: 'fill-danger',
  warn: 'fill-warning',
  pending: 'fill-warning',
  unknown: 'fill-[var(--polaris-rail-empty)]',
};

type Reading = {
  time: Date | string;
  status: string;
  latency: number | null;
  http?: number;
  detail?: string;
};
type Cursor = { frame: ReturnType<typeof measure>; slot: number; keyboard: boolean };

// Use a fixed width and choose a side once for all readings in this row. No
// tooltip measurement or flipping as HTTP codes, metrics and messages change.
// 同一行的提示固定宽度和方向，滑动时不测量内容，也不因文案长短反复翻转。
function measure(rail: HTMLElement) {
  const rect = rail.getBoundingClientRect();
  const viewport = window.visualViewport;
  const left = (viewport?.offsetLeft ?? 0) + 10;
  const top = (viewport?.offsetTop ?? 0) + 10;
  const width = Math.max(0, (viewport?.width ?? document.documentElement.clientWidth) - 20);
  const bottom = top + (viewport?.height ?? window.innerHeight) - 20;
  const above = rect.top - 10 - top;
  const below = bottom - rect.bottom - 10;
  const up = above >= 180 || above >= below;
  const cardWidth = Math.min(240, width);
  return {
    rect,
    position(slot: number, max: number) {
      const x = rect.left + rect.width * (slot + 0.5) / max;
      return {
        width: cardWidth,
        left: Math.max(left, Math.min(x - cardWidth / 2, left + width - cardWidth)),
        top: up ? Math.min(bottom, rect.top - 10) : Math.max(top, rect.bottom + 10),
        maxHeight: Math.max(0, Math.min(bottom - top, up ? above : below)),
        transform: up ? 'translateY(-100%)' : undefined,
      };
    },
  };
}

/** Recent checks, newest on the right. / 最近检查从左至右排列，最新在右。 */
export function HistoryRail<T>({ items, max, height, className, label, status, describe }: {
  items: T[];
  max: number;
  height: string;
  className?: string;
  label: string;
  status: (item: T) => PublicStatus;
  describe: (item: T) => Reading;
}) {
  const format = useFormatter();
  const id = useId();
  const box = useRef<HTMLDivElement>(null);
  const touch = useRef<number | null>(null);
  const preventClick = useRef(false);
  const [cursor, setCursor] = useState<Cursor | null>(null);
  const start = items.length - max;
  const pad = Math.max(0, -start);
  const empty = pad >= max;
  const active = cursor && cursor.slot >= pad && cursor.slot < max ? cursor : null;
  const showing = !!active;

  // Batch the rounded 6×24 blocks into one path per colour. Moving the cursor
  // updates only the marker and card, not 30–60 nodes/animations per row.
  // 按颜色合并圆角块；横滑仅更新指示标和卡片，不逐格更新或播放动画。
  const paths = useMemo(() => {
    const groups = new Map<string, string>();
    for (let slot = 0; slot < max; slot++) {
      const colour = fill[slot < pad ? 'unknown' : status(items[start + slot])];
      const block = `M${slot * 8 + 3} 0h2q2 0 2 2v20q0 2-2 2h-2q-2 0-2-2V2q0-2 2-2Z`;
      groups.set(colour, (groups.get(colour) ?? '') + block);
    }
    return Array.from(groups, ([colour, d]) => <path key={colour} className={colour} d={d} />);
  }, [items, max, pad, start, status]);

  useEffect(() => {
    const rail = box.current;
    if (!rail || empty) return;
    // Rows/cards are already links. Use their tab stop rather than nesting
    // another focusable control; detail views use the rail itself.
    // 列表复用外层链接的焦点；独立详情页则由状态条接收键盘操作。
    const target = rail.closest<HTMLElement>('a[href]') ?? rail;
    if (target === rail) rail.tabIndex = 0;
    const focus = () => {
      if (target.matches(':focus-visible')) setCursor({ frame: measure(rail), slot: max - 1, keyboard: true });
    };
    const blur = () => setCursor(null);
    const keydown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const key = event.key;
      if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(key)) return;
      event.preventDefault();
      const frame = measure(rail);
      setCursor(previous => {
        const current = previous?.slot ?? max - 1;
        const slot = key === 'Home' ? pad : key === 'End' ? max - 1 : current + (key === 'ArrowLeft' ? -1 : 1);
        return { frame, slot: Math.min(max - 1, Math.max(pad, slot)), keyboard: true };
      });
    };
    target.addEventListener('focus', focus);
    target.addEventListener('blur', blur);
    target.addEventListener('keydown', keydown);
    return () => {
      if (target === rail) rail.removeAttribute('tabindex');
      target.removeEventListener('focus', focus);
      target.removeEventListener('blur', blur);
      target.removeEventListener('keydown', keydown);
    };
  }, [empty, max, pad]);

  useEffect(() => {
    const rail = box.current;
    if (!showing || !rail) return;
    const target = rail.closest<HTMLElement>('a[href]') ?? rail;
    const described = target.getAttribute('aria-describedby');
    target.setAttribute('aria-describedby', described ? `${described} ${id}` : id);
    const dismiss = () => {
      touch.current = null;
      setCursor(null);
    };
    const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') dismiss(); };
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', dismiss);
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    window.visualViewport?.addEventListener('scroll', dismiss);
    window.visualViewport?.addEventListener('resize', dismiss);
    return () => {
      const remaining = target.getAttribute('aria-describedby')?.split(/\s+/).filter(item => item !== id).join(' ');
      if (remaining) target.setAttribute('aria-describedby', remaining);
      else target.removeAttribute('aria-describedby');
      window.removeEventListener('keydown', escape);
      window.removeEventListener('blur', dismiss);
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
      window.visualViewport?.removeEventListener('scroll', dismiss);
      window.visualViewport?.removeEventListener('resize', dismiss);
    };
  }, [showing, id]);

  const move = (event: PointerEvent<HTMLDivElement>) => {
    if (empty || (event.pointerType !== 'mouse' && touch.current !== event.pointerId)) return;
    const frame = active?.frame ?? measure(event.currentTarget);
    const { rect } = frame;
    if (!rect.width) return;
    const slot = Math.max(0, Math.min(max - 1, Math.floor((event.clientX - rect.left) * max / rect.width)));
    if (slot < pad) setCursor(null);
    else if (slot !== active?.slot || active.keyboard) setCursor({ frame, slot, keyboard: false });
  };
  const down = (event: PointerEvent<HTMLDivElement>) => {
    if (empty || !event.isPrimary) return;
    preventClick.current = event.pointerType !== 'mouse';
    if (preventClick.current) {
      touch.current = event.pointerId;
      // Some WebViews only provide implicit capture, or have already cancelled the touch.
      try { event.currentTarget.setPointerCapture?.(event.pointerId); } catch { /* implicit capture */ }
    }
    move(event);
  };
  const end = (event: PointerEvent<HTMLDivElement>) => {
    if (event.pointerId !== touch.current) return;
    touch.current = null;
    setCursor(null);
  };

  const item = active ? items[start + active.slot] : undefined;
  const tone = item ? status(item) : null;
  const reading = item ? describe(item) : null;
  return (
    <div
      ref={box}
      role="img"
      aria-label={label}
      className={clsx('select-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--polaris-chart)]', height, className)}
      style={{ touchAction: 'pan-y pinch-zoom', WebkitTouchCallout: 'none' }}
      onPointerDown={down}
      onPointerEnter={move}
      onPointerMove={move}
      onPointerLeave={() => { if (touch.current === null && !active?.keyboard) setCursor(null); }}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onClick={event => {
        // A touch inspection must not activate the enclosing detail link.
        if (preventClick.current && event.detail !== 0) {
          event.preventDefault();
          event.stopPropagation();
        }
        preventClick.current = false;
      }}
    >
      <svg aria-hidden="true" className="polaris-grow pointer-events-none block h-full w-full overflow-visible" viewBox={`0 0 ${max * 8} 24`} preserveAspectRatio="none">
        <g opacity={active ? 0.55 : 1}>{paths}</g>
        {tone && active ? <rect x={active.slot * 8 + 1} y={-2} width={6} height={28} rx={2} className={fill[tone]} /> : null}
      </svg>
      {active && tone && reading ? createPortal(
        <div id={id} role="tooltip" aria-live={active.keyboard ? 'polite' : undefined} data-react-aria-top-layer="true"
          style={active.frame.position(active.slot, max)}
          className="polaris-num pointer-events-none fixed z-[100000] overflow-hidden rounded-[10px] border border-[var(--polaris-line)] bg-[var(--polaris-card)] px-3 py-2.5 text-[12px] text-[var(--polaris-ink-3)] shadow-[var(--polaris-shadow-float)] [overflow-wrap:anywhere]">
          <p className="text-[11.5px] text-[var(--polaris-ink-4)]">
            {typeof reading.time === 'string' ? reading.time : format.dateTime(reading.time, { dateStyle: 'medium', timeStyle: 'medium' })}
            {reading.http ? ` · HTTP ${reading.http}` : null}
          </p>
          <p className="mt-1.5 flex items-center gap-2">
            <span aria-hidden="true" className={clsx('h-2 w-2 shrink-0 rounded-[3px]', STATUS_DOT[tone])} />
            <span>{reading.status}</span>
            {reading.latency !== null && Number.isFinite(reading.latency) ? (
              <span className="ml-auto text-[13px] font-semibold text-[var(--polaris-ink)]">{Math.round(reading.latency)}ms</span>
            ) : null}
          </p>
          {reading.detail ? <p className="mt-1 text-[var(--polaris-ink-2)]">{reading.detail}</p> : null}
        </div>, document.body,
      ) : null}
    </div>
  );
}
