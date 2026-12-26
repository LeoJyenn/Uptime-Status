import { requestJson } from '@/api/client';
import { ApiError } from '@/api/errors';
import useSWR, { mutate } from 'swr';
import type { PageKind, PageSettings, PresentationState } from '../../../../shared/presentation';
import type { PageLayoutConfig } from '@/lib/page-layout';
import { PANEL_LAYOUTS_KEY, type PanelLayoutsResponse } from '../settings/panel-layouts-api';
import { PRESENTATION_KEY } from '../settings/presentation-api';
import type { ThemePreview } from './types';

export const themesApi = {
  preview: (short: string, version: string, theme: string) =>
    requestJson<ThemePreview>(`/api/themes/${encodeURIComponent(short)}/preview?${new URLSearchParams({ version, theme })}`),
};

// An editor must submit the exact revision it started from, never a freshly
// fetched revision with an old draft applied over it. No automatic 409 retries.
export async function saveThemePage(base: PresentationState, kind: PageKind, page: PageSettings) {
  const config = { ...base.config, pages: { ...base.config.pages, [kind]: page } };
  const next = await requestJson<PresentationState>(PRESENTATION_KEY, {
    method: 'PUT', body: JSON.stringify({ revision: base.revision, config }),
  });
  if (!next?.config?.pages?.[kind] || !next.revision || next.revision === base.revision) {
    throw new ApiError('invalid_response', 200);
  }
  await mutate(PRESENTATION_KEY, next, false);
}

const panelKey = `${PANEL_LAYOUTS_KEY}?versioned=1`;
type Panels = PanelLayoutsResponse & { revision: string };

async function panels(init?: RequestInit) {
  const state = await requestJson<Panels>(panelKey, init);
  // Fail closed on a mixed deployment: the old API omits the revision.
  if (!state?.layouts || typeof state.layouts !== 'object' || Array.isArray(state.layouts) ||
      typeof state.revision !== 'string' || !state.revision) {
    throw new ApiError('invalid_response', 200);
  }
  return state;
}

export function useEditorPanels() {
  return useSWR(panelKey, () => panels(), { shouldRetryOnError: false });
}

export async function savePanelLayout(base: Panels, key: string, layout: PageLayoutConfig) {
  const next = await panels({
    method: 'PUT',
    body: JSON.stringify({ revision: base.revision, layouts: { ...base.layouts, [key]: layout } }),
  });
  if (next.revision === base.revision) throw new ApiError('invalid_response', 200);
  await Promise.all([
    mutate(panelKey, next, false),
    mutate(PANEL_LAYOUTS_KEY, { layouts: next.layouts }, false),
  ]);
}
