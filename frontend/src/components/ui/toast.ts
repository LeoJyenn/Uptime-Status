import { toast } from 'sonner';

/**
 * Single toast entry for every page and viewport.
 *
 * All notice types (success, error, warning, info, loading) render through the
 * shared Sonner host so desktop, mobile, admin and public pages keep one card
 * style. The old desktop-only success island is intentionally bypassed.
 */
export { toast };
