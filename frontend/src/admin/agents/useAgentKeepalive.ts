import { useApiErrorMessage } from '@/api/useApiErrorMessage';
import { useRefreshTimer } from '@/components/status-page/useRefreshTimer';
import { toast } from '@/components/ui/ToastHost';
import { useCallback, useEffect, useRef, useState } from 'react';
import { agentsApi } from './api';
import { keepaliveState, sameKeepalive, type AgentKeepalive, type KeepaliveConfig, type KeepaliveEdit } from './keepalive';

const withTimeout = (controller: AbortController) => AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]);

export function useAgentKeepalive(id: string, commandsAllowed: boolean, online: boolean) {
  const errorMessage = useApiErrorMessage();
  const [remote, setRemote] = useState<AgentKeepalive | null>(null);
  const [edit, setEdit] = useState<KeepaliveEdit | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [saving, setSaving] = useState(false);
  const request = useRef<AbortController | null>(null);
  const writing = useRef(false);
  const state = keepaliveState(remote, edit, Date.now() / 1000);
  const disabled = !commandsAllowed || !remote?.allowed || !state.capacity || state.conflict || saving || Boolean(error);

  const stopOnly = state.pending || !online;
  const canSave = !disabled && state.submission !== null && (!stopOnly || state.stopping);

  const refresh = useCallback(async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    try {
      const response = await agentsApi.keepalive(id, withTimeout(controller));
      if (controller.signal.aborted) return;
      setRemote(response);
      setError(null);
    } catch (reason) {
      if (!controller.signal.aborted) setError(reason);
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [id]);

  // The shared timer suspends while hidden/offline and refreshes on return.
  useRefreshTimer(refresh, state.pending ? 3_000 : 10_000, null, { busy: saving });
  useEffect(() => {
    void refresh();
    return () => { request.current?.abort(); request.current = null; };
  }, [refresh]);

  function update(patch: Partial<KeepaliveConfig>) {
    if (disabled || !remote || writing.current) return;
    const config = { ...state.config, ...patch };
    setEdit(sameKeepalive(config, state.baseline) ? null : { config, revision: remote.desired_revision });
  }

  async function save() {
    const { submission } = state;
    if (!canSave || !remote || !submission || writing.current) return;
    // Cancel any older GET before writing; never roll the returned revision back to that snapshot.
    writing.current = true;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSaving(true);
    try {
      const expected = edit ? edit.revision : remote.desired_revision;
      const result = await agentsApi.saveKeepalive(id, submission, expected, withTimeout(controller));
      if (controller.signal.aborted) return;
      setRemote({ ...remote, start_expired: false, desired: submission, desired_revision: result.revision });
      setEdit(null);
    } catch (reason) {
      if (controller.signal.aborted) return;
      toast.error(errorMessage(reason));
      request.current = null;
      void refresh();
    } finally {
      if (request.current === controller) request.current = null;
      writing.current = false;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  return { ...state, remote, error, disabled, stopOnly, canSave, saving, refresh, update, save, discard: () => setEdit(null) };
}
