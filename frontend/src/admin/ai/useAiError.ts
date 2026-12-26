import { ApiError } from '@/api/errors';
import { useApiErrorMessage } from '@/api/useApiErrorMessage';
import { useTranslations } from 'use-intl';
import { useCallback } from 'react';

export function useAiError() {
  const t = useTranslations('admin.ai');
  const fallback = useApiErrorMessage();
  return useCallback((error: unknown) => {
    const key = error instanceof ApiError ? `errors.${error.code}` : '';
    if (key && t.has(key)) {
      const outcome = error instanceof ApiError && error.code === 'ai_models_unavailable' && typeof error.details?.outcome === 'string' ? error.details.outcome : '';
      return outcome && t.has(`outcomes.${outcome}`) ? `${t(key)} ${t(`outcomes.${outcome}`)}` : t(key);
    }
    return fallback(error);
  }, [t, fallback]);
}
