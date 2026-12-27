import { TimedRefresh } from '@/components/status-page/RefreshControl';
import { Drawer, Modal } from '@/components/ui/MotionOverlays';
import { useApiErrorMessage } from '@/api/useApiErrorMessage';
import { Button, DrawerBody, DrawerContent, DrawerFooter, DrawerHeader, ModalBody, ModalContent, ModalFooter, ModalHeader } from '@heroui/react';
import { ArrowUpCircle, Check, Clock3, Info, Loader2, RefreshCw, RotateCw, SearchCheck, SquareTerminal, Trash2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from '@/components/ui/ToastHost';
import { useLocale, useTranslations } from 'use-intl';
import { StatusPill } from '../monitors/MonitorIndicators';
import { AgentKeepaliveCard } from './AgentKeepaliveCard';
import { agentsApi } from './api';
import type { AgentCommandAction, AgentCommandRecord, FleetAgent } from './types';
import { useAgentCommands } from './useAgentCommands';
import { useAgentUpdateCheck } from './useAgentUpdateCheck';

const ACTIONS = [
  { action: 're_report', label: 'commandReReport', icon: RefreshCw },
  { action: 'restart', label: 'commandRestart', icon: RotateCw },
  { action: 'upgrade', label: 'commandUpgrade', icon: ArrowUpCircle },
] as const;

export function AgentCommandsDialog({ agent, onClose, onCommandsLoaded, onUpdated }: {
  agent: FleetAgent;
  onClose: () => void;
  onCommandsLoaded: (id: string, commands: AgentCommandRecord[]) => void;
  onUpdated: () => void | Promise<void>;
}) {
  const t = useTranslations('admin.agents');
  const adminT = useTranslations('admin');
  const locale = useLocale();
  const errorMessage = useApiErrorMessage();
  const updateCheck = useAgentUpdateCheck(onUpdated);
  // Use the shared state without its background poller: the capsule owns the clock.
  const { history, error, setHistory, setError } = useAgentCommands({
    agentId: agent.id, enabled: false, mode: 'dialog', onCommandsLoaded,
  });
  const [refreshing, setRefreshing] = useState(false);
  const request = useRef<AbortController | null>(null);
  const loaded = useRef(onCommandsLoaded);
  loaded.current = onCommandsLoaded;
  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setRefreshing(true);
    try {
      const response = await agentsApi.listCommands(agent.id, 20, controller.signal);
      if (controller.signal.aborted) return;
      setHistory(response);
      setError(null);
      loaded.current(agent.id, response.commands);
    } catch (reason) {
      if (controller.signal.aborted) return;
      setError(reason);
      throw reason;
    } finally {
      if (!controller.signal.aborted) setRefreshing(false);
    }
  }, [agent.id, setHistory, setError]);
  const pending = history?.commands.some(row => row.state === 'pending' || row.state === 'leased');
  const [busy, setBusy] = useState<AgentCommandAction | null>(null);
  const [uninstallTarget, setUninstallTarget] = useState<string | null>(null);
  const uninstallSupported = agent.capabilities.includes('uninstall_v1');
  const confirmingUninstall = uninstallTarget === agent.id;
  const locked = useRef(false);
  const mounted = useRef(false);

  useEffect(() => {
    mounted.current = true;
    void refresh().catch(() => undefined);
    return () => { mounted.current = false; request.current?.abort(); };
  }, [refresh]);

  const blocked = !history ? null : !history.enabled ? t('commandsHint')
    : !agent.capabilities.includes('commands') ? t('commandUnsupported')
      : !agent.active ? t('statePaused') : agent.online !== true ? t('commandOffline') : null;

  function canIssue(action: AgentCommandAction) {
    if (!history || blocked || error || busy !== null) return false;
    if (action === 'uninstall' && !uninstallSupported) return false;
    if (action === 'upgrade' && agent.version_state !== 'behind') return false;
    return !history.commands.some(row => row.action === action && (row.state === 'pending' || row.state === 'leased'));
  }

  async function issue(action: AgentCommandAction) {
    if (locked.current || !canIssue(action)) return;
    if (action === 'uninstall') {
      if (!confirmingUninstall) return;
      setUninstallTarget(null);
    }
    locked.current = true;
    setBusy(action);
    try {
      await agentsApi.issueCommand(agent.id, action);
      toast.success(t('commandQueued'));
      if (mounted.current) await refresh().catch(() => undefined);
    } catch (failure) {
      toast.error(errorMessage(failure));
    } finally {
      locked.current = false;
      if (mounted.current) setBusy(null);
    }
  }

  const commandButton = 'h-auto min-h-11 w-full min-w-0 justify-start whitespace-normal px-3 py-2 text-start [overflow-wrap:anywhere]';
  return (<>
    <Drawer isOpen onClose={onClose} placement="right" size="lg" scrollBehavior="inside">
      <DrawerContent className="bg-[var(--polaris-panel)]">
        <DrawerHeader className="flex flex-col gap-1 border-b border-[var(--polaris-line)] bg-[var(--polaris-card)] px-6 py-5">
          <span className="flex items-center gap-2 text-medium font-semibold"><SquareTerminal size={18} />{t('sectionCommands')}</span>
          <span className="pr-6 text-[13px] font-normal text-[var(--polaris-ink-3)] [overflow-wrap:anywhere]">{agent.name}</span>
        </DrawerHeader>
        <DrawerBody className="gap-5 px-6 py-5">
          {!history && !error ? <div role="status" className="flex items-center gap-2 py-6 text-small text-default-500"><Loader2 size={16} className="animate-spin" />{t('loading')}</div> : null}
          {error ? <div role="alert" className="polaris-well space-y-2 px-4 py-3 text-[13px] text-danger-600"><p>{errorMessage(error)}</p><Button size="sm" variant="light" isDisabled={refreshing} onPress={() => void refresh().catch(() => undefined)}>{adminT('action.retry')}</Button></div> : null}
          {blocked ? <p className="polaris-well px-4 py-3 text-[13px] leading-relaxed text-[var(--polaris-ink-3)]">{blocked}</p> : null}
          <div className="grid grid-cols-2 gap-2">
            <Button variant="bordered" className={commandButton} startContent={updateCheck.checking ? <Loader2 size={15} className="animate-spin" /> : <SearchCheck size={15} />} isDisabled={updateCheck.checking} onPress={() => void updateCheck.check()}>{updateCheck.checking ? adminT('versionStatus.checking') : t('commandCheckUpdate')}</Button>
            {ACTIONS.map(({ action, label, icon: Icon }) => (
              <Button key={action} variant="bordered" className={commandButton} startContent={busy === action ? <Loader2 size={15} className="animate-spin" /> : <Icon size={15} />} isDisabled={!canIssue(action)} onPress={() => void issue(action)}>
                {t(label)}
              </Button>
            ))}
            <Button
              color="danger" variant="flat" className="col-span-2 h-auto min-h-11 w-full whitespace-normal py-2"
              startContent={busy === 'uninstall' ? <Loader2 size={15} className="animate-spin" /> : <Trash2 size={15} />}
              isDisabled={!canIssue('uninstall')}
              aria-describedby={uninstallSupported ? undefined : 'uninstall-unsupported'}
              onPress={() => { if (canIssue('uninstall')) setUninstallTarget(agent.id); }}
            >
              {t('command_uninstall')}
            </Button>
            {!uninstallSupported ? (
              <p id="uninstall-unsupported" className="col-span-2 text-[13px] leading-relaxed text-[var(--polaris-ink-3)]">{t('commandUninstallUnsupported')}</p>
            ) : null}
          </div>
          {agent.capabilities.includes('cpu_keepalive_v1') ? (
            <AgentKeepaliveCard key={agent.id} agent={agent} commandsAllowed={Boolean(history?.enabled && agent.capabilities.includes('commands') && !error)} />
          ) : null}
          <section className="min-w-0">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <h3 className="text-[13px] font-semibold">{t('commandHistory')}</h3>
              <TimedRefresh interval={pending ? 3_000 : 10_000} busy={refreshing || busy !== null} onRefresh={refresh} />
            </div>
            {!history ? null : history.commands.length === 0 ? <div className="polaris-well flex flex-col items-center gap-2 px-4 py-8 text-center text-[13px] text-[var(--polaris-ink-3)]"><Clock3 size={20} className="text-[var(--polaris-ink-4)]" />{t('commandsEmpty')}</div> : <ul className="polaris-card polaris-divide overflow-hidden">
              {history.commands.map(row => {
                const pending = row.state === 'pending' || row.state === 'leased';
                const ok = row.state === 'completed' && row.ok === 1;
                const accepted = ok && row.action === 'uninstall';
                const message = accepted ? t('commandUninstallReceipt') : row.message;
                const status = row.state === 'pending' ? 'commandQueued' : pending ? 'commandPending'
                  : accepted ? 'commandUninstallAccepted' : ok ? 'commandOk' : row.state === 'expired' ? 'commandExpired' : 'commandFailed';
                const Icon = pending ? Loader2 : accepted ? Info : ok ? Check : row.state === 'expired' ? Clock3 : X;
                return <li key={row.id} className="flex gap-3 px-4 py-3">
                  <span className="mt-0.5 shrink-0 text-[var(--polaris-ink-4)]"><Icon size={15} className={pending ? 'animate-spin' : undefined} /></span>
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[13px] font-medium">{t(`command_${row.action}`)}</span>
                      <StatusPill tone={pending ? 'pending' : accepted || row.state === 'expired' ? 'idle' : ok ? 'up' : 'down'} label={t(status)} />
                    </div>
                    <time dateTime={new Date(row.queued_at * 1000).toISOString()} className="polaris-num mt-1 block text-[11.5px] text-[var(--polaris-ink-4)]">{new Date(row.queued_at * 1000).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'short' })}</time>
                    {message ? <p className="mt-1.5 break-words text-[12px] leading-relaxed text-[var(--polaris-ink-3)]">{message}</p> : null}
                  </div>
                </li>;
              })}
            </ul>}
          </section>
        </DrawerBody>
        <DrawerFooter className="border-t border-[var(--polaris-line)] bg-[var(--polaris-card)]"><Button variant="light" onPress={onClose}>{t('close')}</Button></DrawerFooter>
      </DrawerContent>
    </Drawer>
    <Modal isOpen={confirmingUninstall} onClose={() => setUninstallTarget(null)} size="md" scrollBehavior="inside">
      <ModalContent>
        <ModalHeader className="pr-10 text-danger">{t('command_uninstall')}</ModalHeader>
        <ModalBody className="text-small leading-relaxed">
          <bdi className="font-semibold [overflow-wrap:anywhere]">{agent.name}</bdi>
          <p>{t('commandUninstallWarning')}</p>
          <p className="text-[var(--polaris-ink-3)]">{t('commandUninstallReceipt')}</p>
        </ModalBody>
        <ModalFooter className="flex-wrap">
          <Button autoFocus variant="light" className="min-h-11" onPress={() => setUninstallTarget(null)}>{adminT('action.cancel')}</Button>
          <Button color="danger" className="h-auto min-h-11 whitespace-normal py-2" isDisabled={!canIssue('uninstall')} onPress={() => void issue('uninstall')}>
            {t('commandUninstallConfirm')}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  </>);
}
