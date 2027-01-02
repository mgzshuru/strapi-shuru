// Self-only, allowlisted user update (security hotfix 2027-01-02): an
// authenticated user may update only their own record via
// PUT /api/users/:id, and only username/email — role/confirmed/blocked/
// provider/password fields from the client are dropped, never forwarded.
// Admin-panel user management uses a different (admin) auth path.
export default (plugin: any) => {
  const originalUpdate = plugin.controllers.user.update;
  plugin.controllers.user.update = async (ctx: any) => {
    const caller = ctx.state?.user;
    if (!caller || String(ctx.params?.id) !== String(caller.id)) {
      return ctx.forbidden('You can only update your own profile.');
    }
    const body = ctx.request.body ?? {};
    const allowed: Record<string, unknown> = {};
    if (typeof body.username === 'string') allowed.username = body.username;
    if (typeof body.email === 'string') allowed.email = body.email;
    ctx.request.body = allowed;
    return originalUpdate(ctx);
  };
  return plugin;
};
