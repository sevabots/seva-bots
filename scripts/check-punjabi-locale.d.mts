export declare const CHOSEN_GROUPS: string[];

export interface PunjabiLocaleGroupCount {
  group: string;
  done: number;
  total: number;
}

export interface PunjabiLocaleReport {
  ok: boolean;
  errors: string[];
  totalEn: number;
  totalPa: number;
  chosenDone: number;
  chosenTotal: number;
  chosenBreakdown: PunjabiLocaleGroupCount[];
  untranslatedGroups: Array<{ group: string; total: number }>;
}

export declare function validatePunjabiLocale(
  en?: Record<string, string>,
  pa?: Record<string, string>,
): PunjabiLocaleReport;
