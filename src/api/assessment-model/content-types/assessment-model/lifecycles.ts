/**
 * Assessment Model lifecycles — server-side publish gate + immutability.
 *
 * Rules enforced here (see ../../README.md for the editorial workflow):
 *  1. slug/version format on every save; (slug, version) unique across
 *     documents at publish — each version is its own document sharing
 *     the slug (draft clones may temporarily reuse it until bumped).
 *  2. Publish gate: when a write sets publishedAt, the whole locale set
 *     must be valid and structurally identical (weights > 0 summing to
 *     100, >= 1 dimension, >= 1 question/dimension, >= 2 levels, all
 *     required text present in every locale). See ./validation.ts.
 *  3. Immutability: once a locale is published, its content (including
 *     slug/version) cannot change in draft or published form. The only
 *     mutable fields are active / retiredAt / retirementReason, so a
 *     model can be intentionally switched off (tombstone) without
 *     rewriting history. Content changes require a new document with a
 *     new version.
 *  4. At most one active published version per slug per locale.
 *
 * Reads only — this hook never writes, so it cannot recurse.
 */

import { contentSnapshot, validateLocaleSet, validateSlugVersion } from './validation';

declare const strapi: any;

const UID = 'api::assessment-model.assessment-model';
const POPULATE = { dimensions: { populate: { questions: true } }, levels: true };

class ValidationError extends Error {
  status = 400;
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

export default {
  async beforeCreate(event: any) {
    await guard(event);
  },
  async beforeUpdate(event: any) {
    await guard(event);
  },
};

async function guard(event: any): Promise<void> {
  const data = event?.params?.data ?? {};
  const where = event?.params?.where;
  // Only look up an existing row when the write targets a specific row;
  // an unscoped findOne on create would match an unrelated published row.
  const existing =
    where && (where.id !== undefined || where.documentId !== undefined)
      ? await strapi.db.query(UID).findOne({ where, populate: POPULATE })
      : null;

  const candidate: Record<string, any> = { ...(existing ?? {}), ...data };
  candidate.dimensions = await resolveComponents(
    data.dimensions,
    existing?.dimensions,
    'assessment.dimension',
    'questions'
  );
  candidate.levels = await resolveComponents(data.levels, existing?.levels, 'assessment.level');

  const errors: string[] = [];
  validateSlugVersion(candidate, errors);

  // Sibling rows of this document/locale (draft + published).
  let publishedRow: any = null;
  if (existing && candidate.documentId && candidate.locale) {
    const rows = await strapi.db.query(UID).findMany({
      where: { documentId: candidate.documentId, locale: candidate.locale },
      populate: POPULATE,
    });
    publishedRow = (rows ?? []).find((row: any) => row.publishedAt) ?? null;
  }

  // Immutability of a published version.
  const baseline = existing?.publishedAt ? existing : publishedRow;
  if (baseline && contentSnapshot(candidate) !== contentSnapshot(baseline)) {
    errors.push(
      `This version (${candidate.slug} ${candidate.version}, ${candidate.locale}) is already ` +
        `published and immutable. Only active/retiredAt/retirementReason may change; ` +
        `clone it into a new document with a new version to change content.`
    );
  }

  // Publish gate.
  if (candidate.publishedAt) {
    const requiredLocales = await requiredLocalesList(candidate.locale);
    const entriesByLocale: Record<string, any> = {};
    for (const locale of requiredLocales) {
      if (locale === candidate.locale || !candidate.documentId) {
        entriesByLocale[locale] = locale === candidate.locale ? candidate : null;
        continue;
      }
      const rows = await strapi.db.query(UID).findMany({
        where: { documentId: candidate.documentId, locale },
        populate: POPULATE,
      });
      // Validate the draft that is about to be published next, if any.
      entriesByLocale[locale] =
        (rows ?? []).find((row: any) => !row.publishedAt) ?? (rows ?? [])[0] ?? null;
    }
    errors.push(...validateLocaleSet(entriesByLocale, requiredLocales));

    // (slug, version) must identify exactly one document. Checked at
    // publish, not on draft save, so an admin clone can be created first
    // and have its version bumped before publishing.
    if (candidate.slug && candidate.version) {
      const rows = await strapi.db
        .query(UID)
        .findMany({ where: { slug: candidate.slug, version: candidate.version } });
      const conflict = (rows ?? []).some(
        (row: any) => !candidate.documentId || row.documentId !== candidate.documentId
      );
      if (conflict) {
        errors.push(
          `slug "${candidate.slug}" version "${candidate.version}" already exists on another ` +
            `document; bump the version for a new revision instead of reusing it.`
        );
      }
    }

    // One active published version per slug per locale.
    if (candidate.active === true && candidate.slug && candidate.locale) {
      const rows = await strapi.db.query(UID).findMany({
        where: { slug: candidate.slug, locale: candidate.locale, active: true },
      });
      const otherActive = (rows ?? []).some(
        (row: any) => row.publishedAt && row.documentId !== candidate.documentId
      );
      if (otherActive) {
        errors.push(
          `Another version of "${candidate.slug}" is already active in ${candidate.locale}; ` +
            `retire it (active=false + retiredAt + retirementReason, republish) before ` +
            `activating this version.`
        );
      }
    }
  }

  if (errors.length > 0) {
    throw new ValidationError(`Assessment model rejected:\n- ${errors.join('\n- ')}`);
  }
}

async function requiredLocalesList(candidateLocale?: string): Promise<string[]> {
  const locales = new Set<string>(['ar', 'en']);
  if (candidateLocale) locales.add(candidateLocale);
  try {
    const configured = await strapi.plugin('i18n').service('locales').find();
    for (const locale of configured ?? []) {
      if (locale?.code) locales.add(locale.code);
    }
  } catch {
    // i18n unavailable (isolated tests): ar/en baseline still applies.
  }
  return [...locales];
}

/**
 * Lifecycle `data` may carry components as full objects, as { set: [...] },
 * or as bare id references (publish copies). Normalise to full objects,
 * falling back to the stored value when the field is untouched.
 */
async function resolveComponents(
  value: any,
  fallback: any,
  componentUid: string,
  nestedKey?: string
): Promise<any[]> {
  if (value === undefined) return Array.isArray(fallback) ? fallback : [];
  const items = Array.isArray(value) ? value : value?.set ?? value?.connect ?? [];
  const resolved: any[] = [];
  for (const item of items) {
    let component = item;
    // Publish copies may carry extra bookkeeping keys (e.g. __temp_key__);
    // a reference is bare when it has an id but none of the content fields.
    const isBareRef =
      component &&
      typeof component === 'object' &&
      component.id !== undefined &&
      component.name === undefined &&
      component.question === undefined;
    if (isBareRef) {
      try {
        component =
          (await strapi.db.query(componentUid).findOne({
            where: { id: component.id },
            populate: nestedKey ? { [nestedKey]: true } : undefined,
          })) ?? component;
      } catch {
        // Keep the bare reference; validation will flag missing fields.
      }
    }
    if (nestedKey && component && typeof component === 'object') {
      const nestedUid = nestedKey === 'questions' ? 'assessment.question' : undefined;
      if (nestedUid && component[nestedKey] !== undefined) {
        component = {
          ...component,
          [nestedKey]: await resolveComponents(component[nestedKey], undefined, nestedUid),
        };
      }
    }
    resolved.push(component);
  }
  return resolved;
}
