import type { BuiltinThemeOption } from '../../../../shared/builtin-theme';
import type { PageKind } from '../../../../shared/presentation';

export interface ThemeOption extends BuiltinThemeOption {
  choiceLabels?: Record<string, string>;
}

export interface ThemePreview {
  versionKey: string;
  prefix: string;
  manifest: { name: string; short: string; version: string };
  definition: { id: string; target: PageKind; entry: string; capabilities: string[] };
  values: Record<string, unknown>;
  headCode: string;
  contentHtml: string;
}
