// Test-only dependency injection. No network sender exists in this module.
type MockMessage = { email: string; code: string; purpose: string };
let mock: ((message: MockMessage) => Promise<void>) | undefined;
export function installLocalEmailMock(
  sender: (message: MockMessage) => Promise<void>,
) {
  if (mock) throw new Error("Local mail mock already installed");
  mock = sender;
}
export function localEmailPreviewEnabled(env: {
  ACCOUNT_PREVIEW?: string;
  EMAIL_VERIFICATION_PREVIEW?: string;
}) {
  return (
    env.ACCOUNT_PREVIEW === "isolated-local" &&
    env.EMAIL_VERIFICATION_PREVIEW === "isolated-local"
  );
}
export function localEmailMock(
  env: {
    ACCOUNT_PREVIEW?: string;
    EMAIL_VERIFICATION_PREVIEW?: string;
    EMAIL_CODE_SECRET?: string;
  },
  request: Request,
) {
  if (
    !localEmailPreviewEnabled(env) ||
    new URL(request.url).hostname !== "localhost" ||
    !mock ||
    typeof env.EMAIL_CODE_SECRET !== "string" ||
    !env.EMAIL_CODE_SECRET.startsWith("synthetic-") ||
    env.EMAIL_CODE_SECRET.length < 32
  )
    return null;
  return { send: mock, secret: env.EMAIL_CODE_SECRET };
}
