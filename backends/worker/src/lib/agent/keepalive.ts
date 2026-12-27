import type { Context } from 'hono';
import type { Env } from '../../types';
import { getDB } from '../db/factory';
import { readBoundedBody } from '../http/binary';
import { COMMAND_CAPABILITY, commandsEnabled } from './commands';
import { hostSQL } from './host-monitor';
import { agentIsOnline, agentStaleAfterSec } from './liveness';

type Config = {
  enabled: boolean; mode: 'smart' | 'fixed'; target_centi: number;
  duration_secs: 0 | 1800 | 3600 | 21600; resume: boolean;
};
type Report = {
  revision: string | null; config: Config; capacity_centi: number; running: boolean;
  natural_centi: number; extra_centi: number; expires_at: number | null; error: string | null;
};
type Pending = { desired_json: string | null; desired_revision: string | null; issued_at: number | string | null };
export type KeepaliveLive = {
  reported_at: number | string | null; report_interval_secs: number | null; probe_capabilities: string | null;
};
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const revision = (value: unknown) => value === null || typeof value === 'string' && /^[a-f0-9]{32}$/.test(value);
const metric = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0;
const positive = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

function validConfig(value: unknown, capacity: number): value is Config {
  return record(value) && Object.keys(value).length === 5 && typeof value.enabled === 'boolean' &&
    (value.mode === 'smart' || value.mode === 'fixed') && positive(value.target_centi) && value.target_centi <= capacity &&
    typeof value.duration_secs === 'number' && [0, 1800, 3600, 21600].includes(value.duration_secs) && typeof value.resume === 'boolean';
}

export function validKeepaliveReport(value: unknown): value is Report {
  return record(value) && Object.keys(value).length === 8 && revision(value.revision) && positive(value.capacity_centi) &&
    validConfig(value.config, value.capacity_centi) && typeof value.running === 'boolean' &&
    metric(value.natural_centi) && metric(value.extra_centi) &&
    (value.expires_at === null || Number.isSafeInteger(value.expires_at) && metric(value.expires_at)) &&
    (value.error === null || typeof value.error === 'string' && value.error.length <= 512);
}

export function agentCapabilities(live: KeepaliveLive | null): string[] {
  try {
    const list: unknown = JSON.parse(live?.probe_capabilities ?? '[]');
    if (Array.isArray(list) && list.every(item => typeof item === 'string')) return list;
  } catch { /* Malformed capabilities must not authorize a command. */ }
  return [];
}
const supported = (caps: string[]) => caps.includes(COMMAND_CAPABILITY) && caps.includes('cpu_keepalive_v1');
const online = (active: number, live: KeepaliveLive | null, now: number) => active === 1 &&
  agentIsOnline(live?.reported_at, now, agentStaleAfterSec(live?.report_interval_secs)) === true;

export async function handleAgentKeepalive(c: Context<{ Bindings: Env }>): Promise<Response> {
  c.header('cache-control', 'private, no-store');
  const id = c.req.param('id') ?? '';
  const db = getDB(c.env);
  const row = await db.queryOne<KeepaliveLive & Pending & { active: number; reported_json: string | null; received: number | string | null }>(hostSQL(db,
    `SELECT a.active,m.reported_at,m.report_interval_secs,m.probe_capabilities,k.reported_json,k.reported_at AS received,k.desired_json,k.desired_revision,k.issued_at
     FROM agents a LEFT JOIN machine_live m ON m.agent_id=a.id LEFT JOIN agent_keepalive k ON k.agent_id=a.id WHERE a.id=?`), [id]);
  if (!row) return c.json({ error: 'agent_not_found' }, 404);
  const enabled = await commandsEnabled(c.env, true);
  const reported: Report | null = row.reported_json ? JSON.parse(row.reported_json) : null;
  const allowed = enabled && supported(agentCapabilities(row));
  const desired: Config | null = row.desired_json ? JSON.parse(row.desired_json) : null;
  // Only the server clock decides if an unconfirmed start can still be delivered.
  const timedOut = desired?.enabled && row.desired_revision !== reported?.revision &&
    Math.floor(Date.now() / 1000) - Number(row.issued_at) >= 900;
  if (c.req.method === 'GET') return c.json({
    ...(timedOut ? { start_expired: true } : {}),
    reported, reported_at: row.received === null ? null : Number(row.received),
    desired, desired_revision: row.desired_revision, allowed,
  });
  if (!enabled) return c.json({ error: 'commands_disabled' }, 403);
  if (!allowed || !reported) return c.json({ error: 'agent_unsupported' }, 409);
  let input: unknown;
  try { input = JSON.parse(new TextDecoder().decode(await readBoundedBody(c.req.raw.body, 4096))); }
  catch { return c.json({ error: 'agent_config_invalid' }, 400); }
  if (!record(input) || Object.keys(input).length !== 2 || !revision(input.expected_revision) || !validConfig(input.config, reported.capacity_centi)) {
    return c.json({ error: 'agent_config_invalid' }, 400);
  }
  const now = Math.floor(Date.now() / 1000);
  if (input.config.enabled && !online(row.active, row, now)) return c.json({ error: 'agent_offline' }, 409);
  const next = crypto.randomUUID().replaceAll('-', '');
  const compare = db.type === 'postgres' ? 'IS NOT DISTINCT FROM' : 'IS';
  const gate = db.type === 'postgres'
    ? `SELECT 1 FROM runtime_settings WHERE id='main' AND json::jsonb->'security.allowAgentCommands'='true'::jsonb FOR SHARE`
    : `SELECT 1 FROM runtime_settings WHERE id='main' AND json_extract(json,'$."security.allowAgentCommands"')=1`;
  const result = await db.execute(hostSQL(db, `UPDATE agent_keepalive SET desired_json=?,desired_revision=?,issued_at=?
    WHERE agent_id=? AND desired_revision ${compare} ? AND EXISTS(${gate})`), [JSON.stringify(input.config), next, now, id, input.expected_revision]);
  if (!result.rowsAffected) return c.json({ error: 'agent_config_conflict' }, 409);
  return c.json({ ok: true, revision: next });
}

/** A revision is a one-shot order: a stopped/expired report must never restart it. */
export async function exchangeKeepalive(env: Env, agent: { id: string; active: number }, live: KeepaliveLive | null,
  caps: string[], report: Report | null, enabled: boolean) {
  const db = getDB(env);
  const now = Math.floor(Date.now() / 1000);
  const row = report && await db.queryOne<Pending>(hostSQL(db,
    `INSERT INTO agent_keepalive(agent_id,reported_json,reported_at) VALUES(?,?,?)
     ON CONFLICT(agent_id) DO UPDATE SET reported_json=excluded.reported_json,reported_at=excluded.reported_at
     RETURNING desired_json,desired_revision,issued_at`), [agent.id, JSON.stringify(report), now]);
  // Basic capability registration may race the first config poll. Do not fence a local resume in that case.
  if (!enabled) return { keepalive_allowed: false, keepalive: null };
  if (!supported(caps)) return { keepalive: null };
  let keepalive = null;
  if (row?.desired_revision && row.desired_revision !== report?.revision && row.desired_json && row.issued_at != null) {
    const config: Config = JSON.parse(row.desired_json);
    const issued_at = Number(row.issued_at);
    // Never delay a stop for liveness, capacity or expiry. Starts expire like queued commands.
    if (!config.enabled || (online(agent.active, live, now) && now - issued_at < 900 && config.target_centi <= report!.capacity_centi)) {
      keepalive = { revision: row.desired_revision, issued_at, config };
    }
  }
  return { keepalive_allowed: true, keepalive };
}
