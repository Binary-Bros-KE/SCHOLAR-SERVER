import { totp } from "../src/account-crypto.js";
const codes = new Map();
export function fixtureRecoveryCode(email) {
  const code = codes.get(email)?.shift();
  if (!code) throw new Error("Fixture recovery codes exhausted");
  return code;
}
export async function authorizePlatformFixture(service, token, email) {
  const state = await service.platformMfaState(token);
  if (state.verified) return;
  if (!state.enrolled) {
    const setup = await service.platformMfaBegin(token),
      result = await service.platformMfaVerify(token, {
        code: totp(setup.secret),
      });
    codes.set(email, result.recoveryCodes);
  } else
    await service.platformMfaVerify(token, {
      code: fixtureRecoveryCode(email),
    });
}
