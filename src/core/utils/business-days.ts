/*
 * Business-day D+3 settlement calculator.
 *
 * Excludes:
 *   - Weekends (Saturday & Sunday)
 *   - Europe TARGET2 / Portugal / Spain national holidays
 *   - Brazil national holidays (fixed + movable Carnival, Good Friday, Easter, Corpus Christi)
 */

const formatIsoDate = (date: Date): string => {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
};

const addUtcDays = (date: Date, days: number): Date => {
  const next = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  next.setUTCDate(next.getUTCDate() + days);
  return next;
};

/**
 * Anonymous Gregorian Easter algorithm (returns UTC Date for Easter Sunday).
 */
export function computeEasterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31); // 3=March, 4=April
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(Date.UTC(year, month - 1, day));
}

export function getEuAndBrazilHolidays(year: number): Set<string> {
  const holidays = new Set<string>();

  // Fixed Europe (TARGET2 / PT / ES) + Brazil national holidays
  const fixedDates = [
    `${year}-01-01`, // New Year's Day (EU + PT + ES + BR)
    `${year}-01-06`, // Epiphany (ES)
    `${year}-04-21`, // Tiradentes (BR)
    `${year}-04-25`, // Dia da Liberdade (PT)
    `${year}-05-01`, // Labour Day (EU TARGET2 + PT + ES + BR)
    `${year}-06-10`, // Dia de Portugal (PT)
    `${year}-08-15`, // Assumption of Mary (PT + ES)
    `${year}-09-07`, // Independência do Brasil (BR)
    `${year}-10-05`, // Implantação da República (PT)
    `${year}-10-12`, // Nossa Senhora Aparecida (BR) + Fiesta Nacional (ES)
    `${year}-11-01`, // All Saints' Day (PT + ES)
    `${year}-11-02`, // Finados (BR)
    `${year}-11-15`, // Proclamação da República (BR)
    `${year}-11-20`, // Consciência Negra (BR)
    `${year}-12-01`, // Restauração da Independência (PT)
    `${year}-12-06`, // Día de la Constitución (ES)
    `${year}-12-08`, // Imaculada Conceição (PT + ES)
    `${year}-12-25`, // Christmas Day (EU TARGET2 + PT + ES + BR)
    `${year}-12-26`  // Boxing Day / St Stephen's (EU TARGET2)
  ];

  for (const iso of fixedDates) holidays.add(iso);

  // Movable holidays anchored to Easter Sunday
  const easter = computeEasterSunday(year);
  holidays.add(formatIsoDate(addUtcDays(easter, -48))); // Carnival Monday (BR)
  holidays.add(formatIsoDate(addUtcDays(easter, -47))); // Carnival Tuesday (BR / PT)
  holidays.add(formatIsoDate(addUtcDays(easter, -2)));  // Good Friday (EU TARGET2 + PT + ES + BR)
  holidays.add(formatIsoDate(easter));                   // Easter Sunday (PT + ES + BR)
  holidays.add(formatIsoDate(addUtcDays(easter, 1)));   // Easter Monday (EU TARGET2)
  holidays.add(formatIsoDate(addUtcDays(easter, 60)));  // Corpus Christi (PT + BR)

  return holidays;
}

export function isBusinessDay(date: Date): boolean {
  const day = date.getUTCDay();
  if (day === 0 || day === 6) return false;
  const holidays = getEuAndBrazilHolidays(date.getUTCFullYear());
  return !holidays.has(formatIsoDate(date));
}

export function addBusinessDays(fromDate: Date, businessDays: number): Date {
  let cursor = new Date(Date.UTC(fromDate.getUTCFullYear(), fromDate.getUTCMonth(), fromDate.getUTCDate()));
  let added = 0;

  while (added < businessDays) {
    cursor = addUtcDays(cursor, 1);
    if (isBusinessDay(cursor)) {
      added += 1;
    }
  }

  return cursor;
}

export function calculateDPlus3ReleaseDate(fromDate: Date = new Date()): string {
  return formatIsoDate(addBusinessDays(fromDate, 3));
}
