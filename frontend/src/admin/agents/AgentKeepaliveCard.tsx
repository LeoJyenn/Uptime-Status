import { useApiErrorMessage } from '@/api/useApiErrorMessage';
import { Select } from '@/components/ui/MotionOverlays';
import { Segmented } from '@/components/ui/Segmented';
import { Button, Checkbox, SelectItem, Switch } from '@heroui/react';
import { Activity, Loader2 } from 'lucide-react';
import { useId } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import { StatusPill } from '../monitors/MonitorIndicators';
import { KEEPALIVE_DURATIONS, type KeepaliveConfig, type KeepaliveReport } from './keepalive';
import type { FleetAgent } from './types';
import { useAgentKeepalive } from './useAgentKeepalive';

function cpu(centi: number, locale: string) {
  return (centi / 100).toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function ReportedLoad({ report }: { report: KeepaliveReport }) {
  const t = useTranslations('admin.agents.keepalive');
  const locale = useLocale();
  const total = report.natural_centi + report.extra_centi;
  const metrics = [
    { label: t('natural'), value: report.natural_centi, color: 'bg-[var(--polaris-accent)]' },
    { label: t('extra'), value: report.extra_centi, color: 'bg-[var(--polaris-ok)]' },
    { label: t('total'), value: total, color: '' },
  ];
  return (
    <div className="border-y border-[var(--polaris-line)] py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{t('distribution')}</span>
        <span className="text-tiny text-[var(--polaris-ink-3)]">vCPU · {(total / report.capacity_centi).toLocaleString(locale, { style: 'percent', maximumFractionDigits: 2 })}</span>
      </div>
      <div aria-hidden="true" className="my-3 flex h-2 overflow-hidden rounded-full bg-[var(--polaris-active)]">
        {metrics.slice(0, 2).map(({ label, value, color }) => (
          <div key={label} className={color} style={{ width: `${total ? 100 * value / Math.max(report.capacity_centi, total) : 0}%` }} />
        ))}
      </div>
      <dl className="grid grid-cols-3 gap-2 [overflow-wrap:anywhere]">
        {metrics.map(({ label, value, color }) => (
          <div key={label} className="flex flex-col justify-between gap-1 last:text-right">
            <dt className="text-tiny text-[var(--polaris-ink-3)]">
              {color ? <span aria-hidden="true" className={`mr-1.5 inline-block size-2 rounded-full ${color}`} /> : null}{label}
            </dt>
            <dd className="polaris-num text-[18px] font-semibold">{cpu(value, locale)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

function Settings({ config, report, disabled, update }: {
  config: KeepaliveConfig;
  report: KeepaliveReport;
  disabled: boolean;
  update: (patch: Partial<KeepaliveConfig>) => void;
}) {
  const t = useTranslations('admin.agents.keepalive');
  const locale = useLocale();
  const slider = useId();
  const value = cpu(config.target_centi, locale);
  const percent = (config.target_centi / report.capacity_centi).toLocaleString(locale, {
    style: 'percent', minimumFractionDigits: 2, maximumFractionDigits: 2,
  });
  return (
    <>
      <Segmented<KeepaliveConfig['mode']>
        label={t('mode')} size="md" value={config.mode} disabled={disabled}
        options={[{ value: 'smart', label: t('smart') }, { value: 'fixed', label: t('fixed') }]}
        className="w-full [&>button]:min-h-9 [&>button]:grow"
        onChange={mode => update({ mode })}
      />
      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <label htmlFor={slider} className="font-medium">{t(config.mode === 'smart' ? 'target' : 'additional')}</label>
          <span className="whitespace-nowrap text-tiny text-[var(--polaris-ink-3)]">
            <output htmlFor={slider} className="polaris-num text-[18px] font-semibold text-[var(--polaris-ink)]">{value}</output> vCPU
          </span>
        </div>
        <input id={slider} type="range" min={1} max={report.capacity_centi} step={1}
          className="block h-11 w-full cursor-pointer accent-[var(--polaris-accent)] disabled:cursor-not-allowed"
          disabled={disabled} value={config.target_centi} onChange={e => update({ target_centi: e.currentTarget.valueAsNumber })}
          aria-valuetext={`${value} vCPU`} aria-describedby={`${slider}-hint`} />
        <p id={`${slider}-hint`} className="text-tiny leading-relaxed text-[var(--polaris-ink-3)]">
          {t(config.mode === 'smart' ? 'smartHint' : 'fixedHint', { percent })}
        </p>
      </div>
      <ReportedLoad report={report} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span>{t('duration')}</span>
        <Select size="sm" variant="bordered" className="max-w-40" aria-label={t('duration')}
          isDisabled={disabled} disallowEmptySelection selectedKeys={[String(config.duration_secs)]}
          onSelectionChange={keys => {
            const duration = KEEPALIVE_DURATIONS.find(seconds => keys !== 'all' && keys.has(String(seconds)));
            if (duration !== undefined) update({ duration_secs: duration });
          }}>
          {KEEPALIVE_DURATIONS.map(seconds => <SelectItem key={String(seconds)}>{t(`duration${seconds}`)}</SelectItem>)}
        </Select>
      </div>
      <Checkbox size="sm" classNames={{ base: 'w-full max-w-full flex-row-reverse justify-between', wrapper: 'mr-0', label: 'text-[13px]' }}
        isDisabled={disabled} isSelected={config.resume} onValueChange={resume => update({ resume })}>
        {t('resume')}
      </Checkbox>
    </>
  );
}

export function AgentKeepaliveCard({ agent, commandsAllowed }: { agent: FleetAgent; commandsAllowed: boolean }) {
  const t = useTranslations('admin.agents');
  const k = useTranslations('admin.agents.keepalive');
  const adminT = useTranslations('admin');
  const locale = useLocale();
  const errorMessage = useApiErrorMessage();
  const unavailable = !agent.active || agent.online !== true;
  const { report, remote, error, config, status, pending, capacity, conflict, stopping, canSave, stopOnly,
    disabled, saving, update, refresh, save, discard, baseline } = useAgentKeepalive(agent.id, commandsAllowed, !unavailable);
  const time = (seconds: number) => new Date(seconds * 1000).toLocaleString(locale, { dateStyle: 'short', timeStyle: 'medium' });
  const label = unavailable ? t(agent.active ? 'stateOffline' : 'statePaused') : k(status);
  const tone = unavailable ? 'idle' : status === 'running' ? 'up' : status === 'error' ? 'down' : pending ? 'pending' : 'idle';
  return (
    <section className="polaris-card min-w-0 space-y-3.5 p-3 text-[13px] sm:p-4">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold"><Activity size={18} className="shrink-0" />{k('title')}</h3>
          <span role="status">
            {error ? <StatusPill tone="down" label={k('error')} /> : remote ? <StatusPill tone={tone} label={label} />
              : <Loader2 size={15} aria-label={t('loading')} className="animate-spin" />}
          </span>
        </div>
        <Switch aria-label={k('title')} classNames={{ base: 'shrink-0', wrapper: 'mr-0' }}
          isSelected={config.enabled} isDisabled={disabled || (stopOnly && !baseline.enabled)}
          onValueChange={enabled => update({ enabled })} />
      </div>
      {error ? <div role="alert" className="flex flex-wrap items-center justify-between gap-2 text-danger-600">
        {errorMessage(error)}<Button size="sm" variant="light" onPress={refresh}>{adminT('action.retry')}</Button>
      </div> : null}
      {remote ? (
        <>
          {config.enabled && report && capacity > 0 ? (
            <Settings config={config} report={report} disabled={disabled || stopOnly} update={update} />
          ) : null}
          <div className="space-y-1 text-tiny leading-relaxed text-[var(--polaris-ink-3)]">
            {!report || !capacity ? <p>{t('waitingTitle')}</p> : null}
            {report && remote.reported_at != null ? <p>{t('colReport')} · {time(remote.reported_at)}</p> : null}
            {report?.expires_at != null ? <p>{k('expires')} · {time(report.expires_at)}</p> : null}
            {report?.error ? <p role="alert" className="break-words text-danger-600">{report.error}</p> : null}
            {!remote.allowed && commandsAllowed ? <p>{t('commandDisabled')}</p> : null}
            {pending ? <p className="text-[var(--polaris-pend-ink)]">{t('configPending')}</p> : null}
            {remote.start_expired ? <p role="alert" className="text-[var(--polaris-warn-ink)]">{k('timeout')}</p> : null}
            {stopping ? <p>{k('stopHint')}</p> : null}
          </div>
          {conflict ? <div role="alert" className="space-y-2">
            <p className="text-[var(--polaris-warn-ink)]">{t('configConflict')}</p>
            <Button size="sm" variant="flat" className="h-auto max-w-full whitespace-normal py-2" onPress={discard}>{t('reloadConfig')}</Button>
          </div> : config.enabled || stopping ? (
            <Button className="h-11 w-full" color={stopping ? 'danger' : 'primary'}
              isDisabled={!canSave} isLoading={saving} onPress={save}>
              {k(stopping ? 'stop' : 'apply')}
            </Button>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
