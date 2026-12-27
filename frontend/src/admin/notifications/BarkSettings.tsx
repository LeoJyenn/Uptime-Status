import { Select } from '@/components/ui/MotionOverlays';
import { Input, SelectItem, Switch } from '@heroui/react';
import { ChevronDown } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { NOTIFICATION_META } from './providers';

type Config = Record<string, string>;

const levels = ['critical', 'timeSensitive', 'active', 'passive'];
const sounds = ['healthnotification', 'bell', 'chime', 'default'];

/** Empty disables links; null blocks saving. Check raw input before URL normalizes e.g. /a/.. to /. */
export function barkOrigin(value = ''): string | null {
  const input = value.trim();
  if (!input) return '';
  if (!/^https:\/\/(?:\[[\da-f:.]+\]|[^\s\\/?#@:%]+)(?::\d+)?\/?$/i.test(input)) return null;
  try {
    return new URL(input).origin;
  } catch {
    return null;
  }
}

function currentOrigin() {
  return typeof window === 'undefined' ? '' : barkOrigin(window.location.origin) ?? '';
}

export function initialBarkConfig(saved?: Config): Config {
  const config: Config = {
    fault_level: saved?.fault_level || 'critical',
    fault_sound: saved?.fault_sound || 'healthnotification',
    recovery_level: saved?.recovery_level || 'active',
    recovery_sound: saved?.recovery_sound || 'chime',
    auto_group: saved?.auto_group || 'true',
  };
  // Keep the provider fields, not retired options. The form handles language separately.
  for (const { key } of NOTIFICATION_META.bark.fields) {
    if (saved?.[key] !== undefined) config[key] = saved[key];
  }
  // Only new channels opt into links to the current panel.
  const origin = saved ? saved.panel_origin?.trim() : currentOrigin();
  if (origin) config.panel_origin = origin;
  return config;
}

export function BarkSettings({ config, origin, disabled, onChange }: {
  config: Config;
  origin: string | null;
  disabled: boolean;
  onChange: (next: Config) => void;
}) {
  const t = useTranslations('admin.notify.bark');
  const manualGroup = Boolean(config.group?.trim());
  const linkEnabled = config.panel_origin !== undefined;

  function select(field: string, values: string[]) {
    return (
      <Select
        size="sm"
        variant="bordered"
        label={t(field)}
        items={values.map(value => ({ value, label: t(value) }))}
        selectedKeys={[config[field]]}
        disallowEmptySelection
        isDisabled={disabled}
        onChange={(e) => {
          const value = e.target.value;
          if (value === config[field] || !values.includes(value)) return;
          onChange({ ...config, [field]: value });
        }}
      >
        {(item) => <SelectItem key={item.value} textValue={item.label}>{item.label}</SelectItem>}
      </Select>
    );
  }

  return (
    <details className="group min-w-0 rounded-xl border border-[var(--polaris-line)]">
      <summary className="flex cursor-pointer list-none items-center gap-2 p-3 text-small font-medium [&::-webkit-details-marker]:hidden">
        <span className="min-w-0 flex-1">
          {t('advanced')}
          {origin ? (
            <span className="block text-tiny font-normal text-default-500 group-open:hidden">
              {t('panel_origin')} · <span className="break-all">{origin}</span>
            </span>
          ) : null}
          {origin === null ? <span role="alert" className="block text-tiny text-danger group-open:hidden">{t('originInvalid')}</span> : null}
        </span>
        <ChevronDown size={16} aria-hidden="true" className="shrink-0 group-open:rotate-180" />
      </summary>
      <div className="flex min-w-0 flex-col gap-3 px-3 pb-3">
        <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2">
          {select('fault_level', levels)}
          {select('fault_sound', sounds)}
          {select('recovery_level', levels)}
          {select('recovery_sound', sounds)}
        </div>
        <div>
          <Switch size="sm" isDisabled={disabled || manualGroup} isSelected={!manualGroup && config.auto_group === 'true'}
            onValueChange={(on) => onChange({ ...config, auto_group: String(on) })}>
            {t('auto_group')}
          </Switch>
          {manualGroup ? <p className="text-tiny text-default-500">{t('groupOverride')}</p> : null}
        </div>
        <Switch size="sm" isDisabled={disabled} isSelected={linkEnabled} onValueChange={(on) => {
          const next = { ...config };
          if (on) next.panel_origin = currentOrigin();
          else delete next.panel_origin;
          onChange(next);
        }}>
          {t('openDetails')}
        </Switch>
        {linkEnabled ? (
          <Input
            size="sm"
            variant="bordered"
            inputMode="url"
            autoCapitalize="none"
            spellCheck="false"
            label={t('panel_origin')}
            description={t('originHint')}
            isInvalid={origin === null}
            errorMessage={t('originInvalid')}
            value={config.panel_origin}
            onValueChange={(value) => onChange({ ...config, panel_origin: value })}
            isDisabled={disabled}
          />
        ) : null}
      </div>
    </details>
  );
}
