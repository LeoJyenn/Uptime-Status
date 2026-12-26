import { Hono } from 'hono';
import type { MiddlewareHandler } from 'hono';
import { PageLayoutValidationError, validatePanelLayouts, type AdminPanelKind, type PageLayoutConfig } from '../../../../../shared/page-layout';
import type { Env } from '../../types';
import { sha256Hex } from '../auth/service';
import { getDB } from '../db/factory';
import { deploymentEnv } from '../db/setup-control';

export const panelLayoutRoutes = new Hono<{ Bindings: Env }>();
export const panelLayoutHeaders: MiddlewareHandler<{ Bindings: Env }> = async (c, next) => {
  await next();
  c.header('cache-control', 'private, no-store');
  c.header('content-type', 'application/json; charset=utf-8');
  c.header('x-content-type-options', 'nosniff');
  c.header('referrer-policy', 'same-origin');
};

// KV is eventually consistent. Import the old value on first write; from then on
// the separate SQL row is authoritative for every reader, including old clients.
async function readPanels(env: Env) {
  const row = await getDB(env).queryOne<{ config_json: string; revision: string }>(
    "SELECT config_json,revision FROM presentation_state WHERE id='admin_panel_layouts'",
  );
  if (row) return { layouts: JSON.parse(row.config_json), revision: row.revision, stored: true };
  const layouts = await deploymentEnv(env).CONFIG?.get<Partial<Record<AdminPanelKind, PageLayoutConfig>>>('admin_panel_layouts', 'json') ?? {};
  return { layouts, revision: 'legacy-' + await sha256Hex(JSON.stringify(layouts)), stored: false };
}

panelLayoutRoutes.get('/api/admin/panel-layouts', async c => {
  const { layouts, revision } = await readPanels(c.env);
  return c.json(c.req.query('versioned') === '1' ? { layouts, revision } : { layouts });
});
panelLayoutRoutes.put('/api/admin/panel-layouts', async c => {
  const body = await c.req.json().catch(() => null);
  const versioned = c.req.query('versioned') === '1' || (body && Object.hasOwn(body, 'revision'));
  const expected = body?.revision;
  if (versioned) {
    if (typeof expected !== 'string' || !expected) return c.json({ error: 'invalid_panel_layout' }, 400);
    delete body.revision;
  }
  let layouts;
  try { layouts = validatePanelLayouts(body); }
  catch (error) { if (error instanceof PageLayoutValidationError) return c.json({ error: error.code }, 400); throw error; }

  // Legacy replacements are supported only until the first conditional save.
  const current = await readPanels(c.env);
  if (versioned ? expected !== current.revision : !current.revision.startsWith('legacy-')) {
    return c.json({ error: 'presentation_conflict' }, 409);
  }
  const db = getDB(c.env);
  const arg = (n: number) => db.type === 'postgres' ? `$${n}` : `?${n}`;
  const revision = (versioned ? '' : 'legacy-') + crypto.randomUUID();
  const raw = JSON.stringify(layouts);
  const params = [raw, revision, Math.floor(Date.now() / 1000)];
  const result = current.stored
    ? await db.execute(`UPDATE presentation_state SET config_json=${arg(1)},revision=${arg(2)},updated_at=${arg(3)} WHERE id='admin_panel_layouts' AND revision=${arg(4)}`, [...params, current.revision])
    : await db.execute(`INSERT INTO presentation_state(id,config_json,revision,updated_at) VALUES('admin_panel_layouts',${arg(1)},${arg(2)},${arg(3)}) ON CONFLICT(id) DO NOTHING`, params);
  if (result.rowsAffected !== 1) return c.json({ error: 'presentation_conflict' }, 409);
  // Keep the old KV mirror for older deployments, not as a second commit point.
  await deploymentEnv(c.env).CONFIG?.put('admin_panel_layouts', raw).catch(() => undefined);
  return c.json(versioned ? { layouts, revision } : { layouts });
});
