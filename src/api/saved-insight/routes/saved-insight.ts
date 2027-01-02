import { factories } from '@strapi/strapi';

const ownerPolicy = ['api::saved-insight.is-owner'];

export default factories.createCoreRouter('api::saved-insight.saved-insight', {
  config: {
    find: { policies: ownerPolicy },
    findOne: { policies: ownerPolicy },
    create: { policies: ownerPolicy },
    update: { policies: ownerPolicy },
    delete: { policies: ownerPolicy },
  },
});
