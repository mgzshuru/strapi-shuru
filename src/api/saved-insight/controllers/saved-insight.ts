import { factories } from '@strapi/strapi';

// Create is overridden so ownership is assigned server-side: the `user`
// relation is not accepted as content-API input, and any client-supplied
// owner must be ignored anyway (security hotfix 2027-01-02). Read/delete
// ownership is enforced by the is-owner policy on the routes.
export default factories.createCoreController('api::saved-insight.saved-insight', ({ strapi }) => ({
  async create(ctx) {
    const user = ctx.state?.user;
    if (!user) return ctx.unauthorized();
    const { insightId, insightType } = ctx.request.body?.data ?? {};
    if (typeof insightId !== 'string' || !insightId) {
      return ctx.badRequest('insightId is required');
    }
    const allowedTypes = ['article', 'news-item', 'magazine-issue', 'majlis', 'podcast'];
    if (!allowedTypes.includes(insightType)) {
      return ctx.badRequest('insightType is invalid');
    }
    const entry = await strapi.documents('api::saved-insight.saved-insight').create({
      data: { insightId, insightType, user: user.id } as any,
    });
    return { data: entry };
  },
}));
