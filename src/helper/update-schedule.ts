const day = 24 * 60 * 60_000;
export const nextUpdateCheck = (now = Date.now()) =>
  now + day + Math.floor(Math.random() * 60 * 60_000);
