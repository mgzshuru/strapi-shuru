/**
 * Pure validation for Assessment Model entries.
 *
 * Kept free of Strapi globals so it can be unit-tested in isolation.
 * The lifecycle hooks in ./lifecycles.ts feed it the candidate entry plus
 * its sibling-locale entries and reject the write when it returns errors.
 */

export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const VERSION_RE = /^\d+\.\d+(?:\.\d+)?$/;
/** Weights are decimals (e.g. 33.333); allow only float-noise deviation. */
export const WEIGHT_SUM_TOLERANCE = 0.001;

type Entry = Record<string, any>;

const isBlank = (v: any): boolean => v === null || v === undefined || String(v).trim() === '';
const asArray = (v: any): any[] => (Array.isArray(v) ? v : []);

/** Stable ordering: explicit `order` first, insertion order as tiebreak. */
function sortedByOrder(items: any[]): any[] {
  return items
    .map((item, index) => ({ item, index }))
    .sort((a, b) => (Number(a.item?.order) || 0) - (Number(b.item?.order) || 0) || a.index - b.index)
    .map(({ item }) => item);
}

function normString(v: any): string | null {
  return isBlank(v) ? null : String(v).trim();
}

function normNumber(v: any): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : null;
}

/**
 * Content snapshot used for published-version immutability.
 * Deliberately excludes the only fields allowed to change after publish
 * (active / retiredAt / retirementReason) and all Strapi bookkeeping.
 */
export function contentSnapshot(entry: Entry): string {
  const snapshot = {
    title: normString(entry?.title),
    slug: normString(entry?.slug),
    version: normString(entry?.version),
    subtitle: normString(entry?.subtitle),
    description: normString(entry?.description),
    estimatedMinutes: normString(entry?.estimatedMinutes),
    methodologyBasis: normString(entry?.methodologyBasis),
    methodologySources: normString(entry?.methodologySources),
    disclaimer: normString(entry?.disclaimer),
    dimensions: sortedByOrder(asArray(entry?.dimensions)).map((d) => ({
      name: normString(d?.name),
      shortName: normString(d?.shortName),
      description: normString(d?.description),
      icon: normString(d?.icon),
      weight: normNumber(d?.weight),
      order: normNumber(d?.order) ?? 0,
      questions: sortedByOrder(asArray(d?.questions)).map((q) => ({
        question: normString(q?.question),
        recommendation: normString(q?.recommendation),
        order: normNumber(q?.order) ?? 0,
      })),
    })),
    levels: sortedByOrder(asArray(entry?.levels)).map((l) => ({
      name: normString(l?.name),
      optionLabel: normString(l?.optionLabel),
      description: normString(l?.description),
      result: normString(l?.result),
      order: normNumber(l?.order) ?? 0,
    })),
  };
  return JSON.stringify(snapshot);
}

export function validateSlugVersion(entry: Entry, errors: string[]): void {
  if (!isBlank(entry?.slug) && !SLUG_RE.test(String(entry.slug).trim())) {
    errors.push(`slug "${entry.slug}" must be lowercase kebab-case (a-z, 0-9, single hyphens).`);
  }
  if (!isBlank(entry?.version) && !VERSION_RE.test(String(entry.version).trim())) {
    errors.push(`version "${entry.version}" must look like "1.0" or "1.0.0".`);
  }
}

/** Validate one locale entry as publishable. Pushes human-readable errors. */
export function validateEntry(entry: Entry, locale: string, errors: string[]): void {
  const at = `[${locale}]`;
  if (isBlank(entry?.title)) errors.push(`${at} title is required.`);
  if (isBlank(entry?.slug)) errors.push(`${at} slug is required.`);
  if (isBlank(entry?.version)) errors.push(`${at} version is required.`);
  validateSlugVersion(entry, errors);

  // active / tombstone consistency: retirement is the intentional off-switch.
  const active = entry?.active === true;
  const retired = !isBlank(entry?.retiredAt);
  if (active && retired) {
    errors.push(`${at} active=true conflicts with retiredAt; a retired (tombstoned) model cannot be active.`);
  }
  if (retired && isBlank(entry?.retirementReason)) {
    errors.push(`${at} retirementReason is required when retiredAt is set (tombstone must say why).`);
  }
  if (!retired && !isBlank(entry?.retirementReason)) {
    errors.push(`${at} retirementReason is set but retiredAt is empty; set both or neither.`);
  }

  const dimensions = asArray(entry?.dimensions);
  if (dimensions.length < 1) errors.push(`${at} at least 1 dimension is required.`);
  let weightSum = 0;
  dimensions.forEach((d, i) => {
    const label = `${at} dimension #${i + 1}${isBlank(d?.name) ? '' : ` "${String(d.name).trim()}"`}`;
    if (isBlank(d?.name)) errors.push(`${label}: name is required.`);
    const weight = Number(d?.weight);
    if (!Number.isFinite(weight) || weight <= 0 || weight > 100) {
      errors.push(`${label}: weight must be > 0 and <= 100 (got ${d?.weight}).`);
    } else {
      weightSum += weight;
    }
    const questions = asArray(d?.questions);
    if (questions.length < 1) errors.push(`${label}: at least 1 question is required.`);
    questions.forEach((q, j) => {
      if (isBlank(q?.question)) errors.push(`${label} question #${j + 1}: question text is required.`);
      if (isBlank(q?.recommendation)) {
        errors.push(`${label} question #${j + 1}: recommendation is required.`);
      }
    });
  });
  if (dimensions.length >= 1 && Math.abs(weightSum - 100) > WEIGHT_SUM_TOLERANCE) {
    errors.push(
      `${at} dimension weights must sum to 100 (got ${Math.round(weightSum * 1000) / 1000}).`
    );
  }

  const levels = asArray(entry?.levels);
  if (levels.length < 2) errors.push(`${at} at least 2 levels are required (got ${levels.length}).`);
  levels.forEach((l, i) => {
    if (isBlank(l?.name)) errors.push(`${at} level #${i + 1}: name is required.`);
    if (isBlank(l?.optionLabel)) errors.push(`${at} level #${i + 1}: optionLabel is required.`);
  });
}

function presenceParity(
  ref: Entry,
  other: Entry,
  field: string,
  refLocale: string,
  locale: string,
  errors: string[]
): void {
  if (isBlank(ref?.[field]) !== isBlank(other?.[field])) {
    errors.push(
      `[${locale}] "${field}" must be filled in both locales or neither (present in ` +
        `${isBlank(ref?.[field]) ? locale : refLocale} only).`
    );
  }
}

/**
 * Validate the full locale set of one document as publishable:
 * every required locale present, each entry valid, and structural parity
 * across locales (same slug/version/active state, same dimension weights
 * and question counts by position, same level count, optional localized
 * text present in all locales or none).
 */
export function validateLocaleSet(
  entriesByLocale: Record<string, Entry | null | undefined>,
  requiredLocales: string[]
): string[] {
  const errors: string[] = [];
  for (const locale of requiredLocales) {
    if (!entriesByLocale[locale]) {
      errors.push(`[${locale}] locale is missing; the model must exist in every locale before publishing.`);
    }
  }
  const present = requiredLocales.filter((l) => entriesByLocale[l]);
  for (const locale of present) validateEntry(entriesByLocale[locale] as Entry, locale, errors);
  if (present.length < 2) return errors;

  const refLocale = present[0];
  const ref = entriesByLocale[refLocale] as Entry;
  const refDims = sortedByOrder(asArray(ref.dimensions));
  const refLevels = sortedByOrder(asArray(ref.levels));

  for (const locale of present.slice(1)) {
    const entry = entriesByLocale[locale] as Entry;
    const at = `[${locale}]`;
    for (const field of ['slug', 'version', 'estimatedMinutes', 'methodologySources']) {
      if (normString(ref[field]) !== normString(entry[field])) {
        errors.push(`${at} "${field}" must match [${refLocale}] ("${ref[field]}" vs "${entry[field]}").`);
      }
    }
    if ((ref.active === true) !== (entry.active === true)) {
      errors.push(`${at} "active" must match [${refLocale}]; toggle it in every locale before publishing.`);
    }
    const refRetired = isBlank(ref.retiredAt) ? null : new Date(ref.retiredAt).getTime();
    const retired = isBlank(entry.retiredAt) ? null : new Date(entry.retiredAt).getTime();
    if (refRetired !== retired) {
      errors.push(`${at} "retiredAt" must match [${refLocale}]; retire/un-retire in every locale.`);
    }
    for (const field of ['subtitle', 'description', 'methodologyBasis', 'disclaimer']) {
      presenceParity(ref, entry, field, refLocale, locale, errors);
    }

    const dims = sortedByOrder(asArray(entry.dimensions));
    if (dims.length !== refDims.length) {
      errors.push(`${at} dimension count (${dims.length}) must match [${refLocale}] (${refDims.length}).`);
    } else {
      dims.forEach((d, i) => {
        if (normNumber(d?.weight) !== normNumber(refDims[i]?.weight)) {
          errors.push(
            `${at} dimension #${i + 1} weight (${d?.weight}) must match [${refLocale}] (${refDims[i]?.weight}).`
          );
        }
        if (asArray(d?.questions).length !== asArray(refDims[i]?.questions).length) {
          errors.push(`${at} dimension #${i + 1} question count must match [${refLocale}].`);
        }
        presenceParity(refDims[i], d, 'shortName', refLocale, locale, errors);
        presenceParity(refDims[i], d, 'description', refLocale, locale, errors);
      });
    }

    const levels = sortedByOrder(asArray(entry.levels));
    if (levels.length !== refLevels.length) {
      errors.push(`${at} level count (${levels.length}) must match [${refLocale}] (${refLevels.length}).`);
    } else {
      levels.forEach((l, i) => {
        presenceParity(refLevels[i], l, 'description', refLocale, locale, errors);
        presenceParity(refLevels[i], l, 'result', refLocale, locale, errors);
      });
    }
  }
  return errors;
}
