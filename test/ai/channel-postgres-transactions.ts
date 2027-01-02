import assert from 'node:assert/strict';
import postgres from 'postgres';
import { setTimeout as delay } from 'node:timers/promises';
import { AiStore } from '../../backends/worker/src/lib/ai/store';
import { PostgresAdapter } from '../../backends/worker/src/lib/db/postgres';
import type { DBAdapter } from '../../backends/worker/src/lib/db/adapter';

/** Observe actual PostgreSQL lock waits; elapsed time alone is not evidence of serialization. */
export async function verifyPostgresChannelTransactions(url: string) {
  const db = new PostgresAdapter(url), observer = postgres(url, { max: 1, onnotice() {} });
  const store = new AiStore(db), ids: string[] = [], material = 'fixture-pg-transaction-material';
  const beforeFetch = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('Unexpected network in PostgreSQL transaction fixture'); };
  async function blocked<T>(table: 'ai_channels' | 'ai_runtime', id: string | number,
    mutate: (tx: DBAdapter) => Promise<void>, write: () => Promise<T>) {
    let release!: () => void, ready!: () => void, settled = false;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const locked = new Promise<void>(resolve => { ready = resolve; });
    const holder = db.transaction(async tx => {
      await tx.queryOne(`SELECT id FROM ${table} WHERE id=$1 FOR UPDATE`, [id]);
      await mutate(tx); ready(); await gate;
    });
    await Promise.race([locked, holder.then(() => { throw new Error('Lock holder ended before ready'); })]);
    const pending = write().then(value => ({ value, error: undefined }), error => ({ value: undefined, error }))
      .finally(() => { settled = true; });
    try {
      let observed = false;
      for (let attempt = 0; attempt < 250; attempt++) {
        const [row] = await observer`SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname=current_database() AND pid<>pg_backend_pid()
            AND wait_event_type='Lock' AND cardinality(pg_blocking_pids(pid))>0
            AND position(${table} in query)>0 AND position('FOR UPDATE' in query)>0`;
        if (row.n > 0) { observed = true; break; }
        if (settled) break;
        await delay(20);
      }
      assert.equal(observed, true, `${table}: competing production write must visibly wait on row lock`);
      assert.equal(settled, false, 'write cannot complete before lock holder commits');
    } finally {
      release(); await holder;
    }
    return pending;
  }
  const createChannel = async (name: string) => {
    const channel = await store.saveChannel({ name, baseUrl: 'https://provider.example/v1', protocol: 'openai',
      apiKey: 'fixture-pg-transaction-key', intervalSec: 300, enabled: true, isPublic: false }, material);
    ids.push(channel.id); return channel;
  };
  try {
    // A channel policy transaction commits while a model creation waits. Validation must use the committed policy.
    const channel = await createChannel('PG channel row lock');
    const rejectedModel = await blocked('ai_channels', channel.id, async tx => {
      await tx.execute('UPDATE ai_channels SET interval_sec=60 WHERE id=$1', [channel.id]);
    }, () => store.saveModel({ channelId: channel.id, name: 'must-not-exist', modelId: 'must-not-exist', timeoutMs: 60000 }));
    assert.equal(rejectedModel.error?.code, 'invalid_request');
    assert.equal((await observer`SELECT id FROM ai_models WHERE channel_id=${channel.id}`).length, 0);
    await db.execute('UPDATE ai_channels SET interval_sec=300 WHERE id=$1', [channel.id]);
    const model = await store.saveModel({ channelId: channel.id, name: 'lock-model', modelId: 'lock-model', timeoutMs: 1000 });
    const rejectedChannel = await blocked('ai_channels', channel.id, async tx => {
      await tx.execute('UPDATE ai_models SET timeout_ms=60000 WHERE id=$1', [model.id]);
    }, () => store.saveChannel({ ...channel, intervalSec: 60 }, material, channel.id, channel.revision));
    assert.equal(rejectedChannel.error?.code, 'invalid_request');
    assert.equal((await store.channel(channel.id)).interval_sec, 300);
    assert.equal((await store.model(model.id)).timeoutMs, 60000);
    console.log('PASS AI PostgreSQL channel row locks: observed pg_blocking_pids, model/channel revalidation after commit and rejected-write rollback');

    // Channel revision CAS: exactly one simultaneous writer wins, without modifying check-affecting policy.
    const contenders = await Promise.allSettled(['A', 'B'].map(suffix =>
      store.saveChannel({ ...channel, name: 'PG CAS ' + suffix }, material, channel.id, channel.revision)));
    assert.equal(contenders.filter(result => result.status === 'fulfilled').length, 1);
    const loser = contenders.find(result => result.status === 'rejected') as PromiseRejectedResult;
    assert.equal(loser.reason.code, 'revision_conflict');
    const current = (await store.channels()).find(value => value.id === channel.id)!;

    // Simulate a tick committing a new runtime revision while policy editing waits on the singleton lock.
    const oldRuntime = await store.runtime(), sentinel = crypto.randomUUID(), committedRevision = crypto.randomUUID();
    const edited = await blocked('ai_runtime', 1, async tx => {
      const state = structuredClone(oldRuntime.state);
      state.channels[sentinel] = { revision: sentinel, nextAllowedAt: 1234567890, nextSyncAt: 1234567891 };
      await tx.execute('UPDATE ai_runtime SET json=$1,revision=$2 WHERE id=1', [JSON.stringify(state), committedRevision]);
    }, () => store.saveChannel({ ...current, intervalSec: 600 }, material, current.id, current.revision));
    assert.ifError(edited.error);
    assert.equal(edited.value!.intervalSec, 600);
    const merged = await store.runtime();
    assert.deepEqual(merged.state.channels[sentinel], { revision: sentinel, nextAllowedAt: 1234567890, nextSyncAt: 1234567891 });
    assert.notEqual(merged.revision, oldRuntime.revision);
    assert.notEqual(merged.revision, committedRevision);
    const stale = await db.execute('UPDATE ai_runtime SET json=$1,revision=$2 WHERE id=1 AND revision=$3',
      [JSON.stringify(oldRuntime.state), crypto.randomUUID(), oldRuntime.revision]);
    assert.equal(stale.rowsAffected, 0, 'stale tick CAS cannot overwrite the merged runtime');
    assert.deepEqual((await store.runtime()).state, merged.state);
    console.log('PASS AI PostgreSQL runtime CAS: singleton row-lock wait, concurrent tick state retained, policy merged and stale revision rejected');
  } finally {
    globalThis.fetch = beforeFetch;
    for (const id of ids) {
      const channel = await store.channel(id); await store.remove('channels', id, channel.revision);
    }
    await db.close(); await observer.end();
  }
}
