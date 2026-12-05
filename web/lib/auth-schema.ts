export const accountPasswordMinLength = 8;

export const authSchema = {
  user: { modelName: "auth_user" },
  session: {
    modelName: "auth_session",
    expiresIn: 60 * 60 * 24 * 7,
    cookieCache: { enabled: false },
  },
  account: { modelName: "auth_account", encryptOAuthTokens: true },
  // The cron removes expired verification rows. Auth still checks expiry.
  verification: { modelName: "auth_verification", disableCleanup: true },
  rateLimit: { enabled: false },
};
