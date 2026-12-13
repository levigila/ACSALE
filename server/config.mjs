export async function resolveRuntimeConfig(env, hashPassword) {
  const production = env.NODE_ENV === "production";
  const publicOrigin = env.PUBLIC_ORIGIN || (production && env.RENDER_EXTERNAL_HOSTNAME ? `https://${env.RENDER_EXTERNAL_HOSTNAME}` : "");
  const passwordBytes = env.ADMIN_PASSWORD ? Buffer.byteLength(env.ADMIN_PASSWORD, "utf8") : 0;
  if (!env.DATABASE_URL || !env.SESSION_SECRET || env.SESSION_SECRET.length < 32 || !env.ADMIN_USERNAME ||
      (!env.ADMIN_PASSWORD && !env.ADMIN_PASSWORD_HASH) || !publicOrigin) {
    throw new Error("Configuração incompleta. Configure o banco, segredo de sessão, usuário, senha administrativa e origem pública.");
  }
  const origin = new URL(publicOrigin);
  if (origin.origin !== publicOrigin || (production && origin.protocol !== "https:")) {
    throw new Error("A origem pública deve ser exata, HTTPS em produção, sem barra final.");
  }
  if (env.ADMIN_PASSWORD && env.ADMIN_PASSWORD_HASH) {
    throw new Error("Configure apenas ADMIN_PASSWORD ou ADMIN_PASSWORD_HASH, não ambos.");
  }
  if (env.ADMIN_PASSWORD && (passwordBytes < 16 || passwordBytes > 72)) {
    throw new Error("A senha administrativa deve ter entre 16 e 72 bytes UTF-8.");
  }
  if (env.ADMIN_PASSWORD_HASH && !/^\$2[aby]\$\d\d\$[./A-Za-z0-9]{53}$/.test(env.ADMIN_PASSWORD_HASH)) {
    throw new Error("ADMIN_PASSWORD_HASH deve conter um hash bcrypt válido.");
  }
  return {
    databaseUrl: env.DATABASE_URL,
    sessionSecret: env.SESSION_SECRET,
    username: env.ADMIN_USERNAME,
    passwordHash: env.ADMIN_PASSWORD_HASH ?? await hashPassword(env.ADMIN_PASSWORD, 12),
    publicOrigin,
    production,
    port: Number(env.PORT || 3000)
  };
}
