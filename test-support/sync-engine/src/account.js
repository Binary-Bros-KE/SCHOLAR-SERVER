import { isUuid, validateServerOrigin } from "../../contracts/index.js";
import { createHttpTransport } from "./transport.js";
import { createSyncClient } from "./client.js";
import { createOfflineAccess, verifyOfflineGrant } from "./offline-access.js";

export function createCloudAccount({
  store,
  vault,
  fetchImpl = fetch,
  now = Date.now,
  userBinding,
}) {
  let credentials;
  let client;
  let authRequired = false;
  let busy = false;
  function update(saved) {
    vault.write(saved);
    credentials = saved;
  }
  const access = createOfflineAccess({ read: () => credentials, update, now });
  function denyObserved(code) {
    if (
      credentials &&
      [
        "FORBIDDEN",
        "INVALID_DEVICE",
        "DEVICE_UNAVAILABLE",
        "SCOPED_WORKSPACE_REQUIRED",
        "SCHOOL_SESSION_REVOKED",
      ].includes(code)
    ) {
      update({ ...credentials, knownDenied: true });
      access.lock();
    }
  }
  async function obtainGrant(saved, signal) {
    const grant = await createHttpTransport({
      ...saved,
      fetchImpl,
      signal,
    }).request(`/v1/schools/${saved.schoolId}/offline-grant`, {
      method: "POST",
    });
    if (
      credentials?.serverOrigin === saved.serverOrigin &&
      credentials?.offlineGrant?.publicKey &&
      credentials.offlineGrant.publicKey !== grant.publicKey
    )
      throw new Error("OFFLINE_TRUST_KEY_CHANGED");
    // PIN attempts/unlocks may finish while the HTTP grant request is in flight.
    const sameAccount =
      credentials?.userId === saved.userId &&
      credentials?.schoolId === saved.schoolId &&
      credentials?.deviceId === saved.deviceId &&
      credentials?.serverOrigin === saved.serverOrigin;
    const localMetadata = sameAccount
      ? {
          offlinePin: credentials.offlinePin,
          pinFailures: credentials.pinFailures,
          pinLockedUntil: credentials.pinLockedUntil,
        }
      : {};
    const updated = {
      ...saved,
      ...localMetadata,
      offlineGrant: grant,
      knownDenied: false,
      lastSeenAt: Math.max(
        now(),
        sameAccount ? (credentials.lastSeenAt ?? 0) : 0,
      ),
    };
    const claims = verifyOfflineGrant(updated, now());
    updated.role = claims.role;
    return updated;
  }

  function configure(saved) {
    if (
      !saved ||
      saved.deviceId !== store.getIdentity().deviceId ||
      !isUuid(saved.schoolId) ||
      typeof saved.accessToken !== "string" ||
      typeof saved.deviceToken !== "string" ||
      !Number.isFinite(Date.parse(saved.expiresAt))
    )
      throw new Error("INVALID_SAVED_ACCOUNT");
    store.assertCompatible(saved.schoolId, saved.serverOrigin);
    if (!store.getBinding()) throw new Error("ENROLLMENT_NOT_FINISHED");
    credentials = saved;
    const transport = createHttpTransport({ ...saved, fetchImpl });
    client = createSyncClient({ store, transport, schoolId: saved.schoolId });
    authRequired = now() >= Date.parse(saved.expiresAt) || !!saved.knownDenied;
  }
  try {
    const saved = vault.read();
    if (saved) configure(saved);
  } catch {
    authRequired = true;
  }

  return {
    async peopleRequest(path, options, signal) {
      const grant = access.authorize("read");
      if (grant.role !== "owner") throw new Error("LOCAL_ROLE_FORBIDDEN");
      if (!/^(?:people|academics|admissions)(?:[/?]|$)/.test(path))
        throw new Error("INVALID_PEOPLE_REQUEST");
      try {
        return await createHttpTransport({
          ...credentials,
          fetchImpl,
          signal,
        }).request(`/v1/schools/${credentials.schoolId}/${path}`, options);
      } catch (error) {
        denyObserved(error.code);
        throw error;
      }
    },
    getStatus() {
      return {
        configured: !!credentials,
        authRequired,
        busy,
        serverOrigin: credentials?.serverOrigin ?? null,
        schoolId: credentials?.schoolId ?? null,
        userId: credentials?.userId ?? null,
        role: credentials?.role ?? null,
        expiresAt: credentials?.expiresAt ?? null,
        localAccess: access.status(),
      };
    },
    authorize: (type = "read") => access.authorize(type),
    lockLocal: () => access.lock(),
    unlockOffline: (pin) => access.unlock(pin),
    async setOfflinePin(pin) {
      access.authorize("read");
      if (!credentials || authRequired)
        throw new Error("ONLINE_SIGN_IN_REQUIRED");
      try {
        update(await obtainGrant(credentials));
        await access.setPin(pin);
        return access.status();
      } catch (error) {
        denyObserved(error.code);
        throw error;
      }
    },
    async connect(input, signal) {
      if (busy) throw new Error("ACCOUNT_BUSY");
      if (
        !input ||
        typeof input !== "object" ||
        typeof input.email !== "string" ||
        typeof input.password !== "string" ||
        typeof input.deviceName !== "string" ||
        !input.deviceName.trim() ||
        input.deviceName.trim().length > 100
      )
        throw new Error("INVALID_ACCOUNT_INPUT");
      const serverOrigin = validateServerOrigin(input.serverUrl);
      busy = true;
      let session;
      let loginTransport;
      try {
        const publicTransport = createHttpTransport({
          serverOrigin,
          fetchImpl,
          signal,
        });
        session = await publicTransport.request("/v1/auth/login", {
          method: "POST",
          body: {
            email: input.email,
            password: input.password,
            ...(input.schoolId ? { schoolId: input.schoolId } : {}),
          },
        });
        if (
          !/^[A-Za-z0-9_-]{43}$/.test(session.accessToken) ||
          !Number.isFinite(Date.parse(session.expiresAt))
        )
          throw new Error("INVALID_ACCOUNT_RESPONSE");
        loginTransport = createHttpTransport({
          serverOrigin,
          accessToken: session.accessToken,
          fetchImpl,
          signal,
        });
        const me = await loginTransport.request("/v1/me");
        if (!Array.isArray(me.schools) || !isUuid(me.user?.id))
          throw new Error("INVALID_ACCOUNT_RESPONSE");
        if (userBinding?.read() && userBinding.read() !== me.user.id)
          throw new Error("OFFICE_PROFILE_DIFFERENT_USER");
        if (
          userBinding &&
          credentials?.userId &&
          credentials.userId !== me.user.id
        )
          throw new Error("OFFICE_PROFILE_DIFFERENT_USER");
        const schoolId =
          input.schoolId ??
          (me.schools.length === 1 ? me.schools[0].schoolId : undefined);
        const school = me.schools.find((item) => item.schoolId === schoolId);
        if (
          !school ||
          !isUuid(schoolId) ||
          !["owner", "admin", "staff", "viewer"].includes(school.role)
        )
          throw new Error("SELECT_AUTHORIZED_SCHOOL");
        store.assertCompatible(schoolId, serverOrigin);
        const profile = await loginTransport.request(`/v1/schools/${schoolId}`);
        if (
          profile.id !== schoolId ||
          typeof profile.name !== "string" ||
          !profile.name.trim() ||
          profile.name.trim().length > 200
        )
          throw new Error("INVALID_ACCOUNT_RESPONSE");
        const deviceId = store.getIdentity().deviceId;
        let device;
        // Registration recovery also covers a lost first registration response or credential file.
        try {
          device = await loginTransport.request(
            `/v1/schools/${schoolId}/devices`,
            {
              method: "POST",
              body: { deviceId, name: input.deviceName.trim() },
            },
          );
        } catch (error) {
          if (error.status !== 409) throw error;
          device = await loginTransport.request(
            `/v1/schools/${schoolId}/devices/${deviceId}/credential`,
            { method: "POST" },
          );
        }
        if (
          device.deviceId !== deviceId ||
          device.schoolId !== schoolId ||
          !/^[A-Za-z0-9_-]{43}$/.test(device.deviceToken)
        )
          throw new Error("INVALID_ACCOUNT_RESPONSE");
        let saved = {
          serverOrigin,
          schoolId,
          deviceId,
          userId: me.user.id,
          role: school.role,
          accessToken: session.accessToken,
          expiresAt: session.expiresAt,
          deviceToken: device.deviceToken,
        };
        if (
          credentials?.userId === saved.userId &&
          credentials?.schoolId === schoolId &&
          credentials?.serverOrigin === serverOrigin
        ) {
          saved = {
            ...saved,
            offlinePin: credentials.offlinePin,
            pinFailures: credentials.pinFailures,
            pinLockedUntil: credentials.pinLockedUntil,
          };
        }
        saved = await obtainGrant(saved, signal);
        store.assertCompatible(schoolId, serverOrigin);
        signal?.throwIfAborted();
        vault.write(saved);
        store.enrollSchool({ schoolId, name: profile.name, serverOrigin });
        configure(saved);
        access.openOnline();
        userBinding?.write(me.user.id);
        return { schoolId, userId: me.user.id, role: saved.role };
      } catch (error) {
        if (loginTransport) {
          try {
            await loginTransport.request("/v1/auth/logout", { method: "POST" });
          } catch {
            /* expires server-side */
          }
        }
        throw error;
      } finally {
        busy = false;
      }
    },
    async disconnect(signal) {
      if (busy) throw new Error("ACCOUNT_BUSY");
      busy = true;
      const old = credentials;
      try {
        vault.clear();
        credentials = undefined;
        client = undefined;
        authRequired = false;
        access.lock();
        if (old) {
          try {
            await createHttpTransport({ ...old, fetchImpl, signal }).request(
              "/v1/auth/logout",
              { method: "POST" },
            );
          } catch {
            /* local sign-out succeeds offline; the server session still expires */
          }
        }
      } finally {
        busy = false;
      }
    },
    async sync(signal) {
      if (busy) return { state: "pending" };
      if (!client)
        return { state: authRequired ? "auth-required" : "not-configured" };
      if (authRequired || now() >= Date.parse(credentials.expiresAt)) {
        authRequired = true;
        return { state: "auth-required" };
      }
      const result = await client.sync(signal);
      if (result.state === "auth-required") {
        authRequired = true;
        denyObserved(result.code);
      } else {
        let claims;
        try {
          claims = verifyOfflineGrant(credentials, now());
        } catch {
          /* renew while authorized online */
        }
        if (
          !claims ||
          now() - claims.issuedAt >= 3_600_000 ||
          result.authorization?.role !== claims.role
        ) {
          try {
            update(await obtainGrant(credentials, signal));
          } catch (error) {
            if (error.status === 401 || error.status === 403) {
              authRequired = true;
              denyObserved(error.code);
              return { state: "auth-required", code: error.code };
            }
            throw error;
          }
        }
      }
      return result;
    },
  };
}
