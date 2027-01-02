// Ownership policy for saved-insight (security hotfix 2027-01-02).
// Defense in depth behind the Next.js session fix: even a valid JWT must
// only ever see/create/delete its own saved insights, regardless of any
// user id supplied by the client.
export default async (policyContext: any, _config: any, { strapi }: any) => {
  const user = policyContext.state?.user;
  if (!user) return false;

  const action = policyContext.state?.route?.info?.apiName
    ? policyContext.request?.method
    : policyContext.request?.method;

  // Collection read: force the owner filter, overriding any client filter.
  if (action === 'GET' && !policyContext.params?.id) {
    policyContext.query = policyContext.query || {};
    if (
      typeof policyContext.query.filters !== 'object' ||
      policyContext.query.filters === null ||
      Array.isArray(policyContext.query.filters)
    ) {
      policyContext.query.filters = {};
    }
    const filters = policyContext.query.filters;
    filters.user = { id: { $eq: user.id } };
    return true;
  }

  // Create: ownership is assigned by the controller; strip any
  // client-supplied owner here as well.
  if (action === 'POST') {
    if (policyContext.request.body?.data) delete policyContext.request.body.data.user;
    return true;
  }

  // Single-entry read/update/delete: entry must belong to the caller.
  const documentId = policyContext.params?.id;
  if (!documentId) return false;
  const entry = await strapi
    .documents('api::saved-insight.saved-insight')
    .findOne({ documentId, populate: ['user'] });
  if (!entry || entry.user?.id !== user.id) return false;
  if (action === 'PUT' && policyContext.request.body?.data) {
    delete policyContext.request.body.data.user;
  }
  return true;
};
