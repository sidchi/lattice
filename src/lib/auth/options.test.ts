import type { Account, Profile, Session } from "next-auth";
import type { JWT } from "next-auth/jwt";
import type { CredentialsConfig } from "next-auth/providers/credentials";
import { describe, expect, it, vi } from "vitest";

import { type DemoAccounts, DemoCapacityError } from "@/lib/demo/accounts";

import {
  DEMO_PROVIDER_ID,
  SESSION_MAX_AGE,
  buildAuthOptions,
  createAuthCallbacks,
  demoProvider,
  identityFromProfile,
} from "./options";
import { SIGN_IN_PATH } from "./paths";
import { createInMemoryUserStore } from "./users";

// A mocked Google provider: the account and ID-token profile NextAuth hands the callbacks
// after the OAuth code exchange. Synthetic values only.
const googleAccount = {
  provider: "google",
  type: "oauth",
  providerAccountId: "1234567890",
} satisfies Account;

function googleProfile(overrides: Record<string, unknown> = {}): Profile {
  return {
    sub: "1234567890",
    email: "Ada@Example.com",
    email_verified: true,
    name: "Ada Lovelace",
    picture: "https://example.com/ada.png",
    ...overrides,
  } as Profile;
}

const config = {
  secret: "s".repeat(32),
  google: { clientId: "client-id", clientSecret: "client-secret" },
  demo: false,
};

const NOW = Date.parse("2026-11-29T12:00:00.000Z");
const HOUR = 60 * 60 * 1000;

const demoAccount = {
  id: "demo_1",
  email: "demo-1@demo.lattice.invalid",
  name: "Demo candidate",
  expiresAt: new Date(NOW + 24 * HOUR),
};

function fakeDemo(start: DemoAccounts["start"] = async () => demoAccount): DemoAccounts {
  return { start: vi.fn(start) };
}

const demoAccountRef = {
  provider: DEMO_PROVIDER_ID,
  type: "credentials",
  providerAccountId: "demo_1",
} satisfies Account;

describe("identityFromProfile", () => {
  it("maps a verified Google profile", () => {
    expect(identityFromProfile(googleAccount, googleProfile())).toEqual({
      email: "Ada@Example.com",
      name: "Ada Lovelace",
      image: "https://example.com/ada.png",
    });
  });

  it.each([
    ["an unverified email", googleAccount, googleProfile({ email_verified: false })],
    ["a missing email", googleAccount, googleProfile({ email: undefined })],
    ["another provider", { provider: "github" }, googleProfile()],
    ["no account", null, googleProfile()],
    ["no profile", googleAccount, undefined],
  ])("rejects %s", (_label, account, profile) => {
    expect(identityFromProfile(account, profile)).toBeNull();
  });
});

describe("createAuthCallbacks", () => {
  const user = { id: "google-sub", email: "ada@example.com" };

  it("signIn allows verified Google users and refuses the rest", async () => {
    const { signIn } = createAuthCallbacks(createInMemoryUserStore());
    expect(await signIn({ user, account: googleAccount, profile: googleProfile() })).toBe(true);
    expect(
      await signIn({
        user,
        account: googleAccount,
        profile: googleProfile({ email_verified: false }),
      }),
    ).toBe(false);
  });

  it("jwt upserts the user on sign-in and stores our id, not Google's", async () => {
    const store = createInMemoryUserStore();
    const { jwt } = createAuthCallbacks(store);
    const token = await jwt({
      token: { sub: "1234567890", email: "Ada@Example.com" },
      user,
      account: googleAccount,
      profile: googleProfile(),
      trigger: "signIn",
    });

    const saved = store.users.get("ada@example.com");
    expect(saved).toBeDefined();
    expect(token).toMatchObject({
      sub: saved?.id,
      email: "ada@example.com",
      name: "Ada Lovelace",
      picture: "https://example.com/ada.png",
    });
  });

  it("jwt maps repeat sign-ins to the same user", async () => {
    const store = createInMemoryUserStore();
    const { jwt } = createAuthCallbacks(store);
    const signInOnce = () =>
      jwt({ token: {}, user, account: googleAccount, profile: googleProfile(), trigger: "signIn" });

    const [first, second] = [await signInOnce(), await signInOnce()];
    expect(second.sub).toBe(first.sub);
    expect(store.users.size).toBe(1);
  });

  it("jwt passes the token through on ordinary requests without touching the store", async () => {
    const store = createInMemoryUserStore();
    const { jwt } = createAuthCallbacks(store);
    const token: JWT = { sub: "user_1", email: "ada@example.com" };

    expect(await jwt({ token, user, account: null })).toBe(token);
    expect(store.users.size).toBe(0);
  });

  it("jwt refuses an untrusted identity even if signIn was bypassed", async () => {
    const { jwt } = createAuthCallbacks(createInMemoryUserStore());
    await expect(
      jwt({
        token: {},
        user,
        account: googleAccount,
        profile: googleProfile({ email_verified: false }),
      }),
    ).rejects.toThrow(/untrusted identity/);
  });

  it("session exposes our user id and profile", async () => {
    const { session } = createAuthCallbacks(createInMemoryUserStore());
    const base = { expires: "2099-01-01T00:00:00.000Z", user: {} } as Session;
    const result = await session({
      session: base,
      token: { sub: "user_1", email: "ada@example.com", name: "Ada", picture: null },
    } as Parameters<typeof session>[0]);

    expect(result.user).toEqual({
      id: "user_1",
      email: "ada@example.com",
      name: "Ada",
      image: null,
      demoExpiresAt: null,
    });
  });

  it("session leaves an incomplete token's session untouched", async () => {
    const { session } = createAuthCallbacks(createInMemoryUserStore());
    const base = { expires: "2099-01-01T00:00:00.000Z", user: {} } as Session;
    const result = await session({ session: base, token: {} } as Parameters<typeof session>[0]);
    expect(result).toBe(base);
  });
});

describe("demo sign-in callbacks", () => {
  const demoUser = {
    id: "demo_1",
    email: "demo-1@demo.lattice.invalid",
    name: "Demo candidate",
    demoExpiresAt: NOW + 24 * HOUR,
  };
  const base = { expires: "2099-01-01T00:00:00.000Z", user: {} } as Session;
  type SessionArgs = Parameters<ReturnType<typeof createAuthCallbacks>["session"]>[0];

  it("signIn trusts the account our authorize just created, and nothing else", async () => {
    const { signIn } = createAuthCallbacks(createInMemoryUserStore());
    expect(await signIn({ user: demoUser, account: demoAccountRef })).toBe(true);
    expect(await signIn({ user: { id: "x" }, account: demoAccountRef })).toBe(false);
  });

  it("jwt stores the demo account and its expiry without touching the user store", async () => {
    const store = createInMemoryUserStore();
    const { jwt } = createAuthCallbacks(store);
    const token = await jwt({ token: {}, user: demoUser, account: demoAccountRef });

    expect(token).toEqual({
      sub: "demo_1",
      email: "demo-1@demo.lattice.invalid",
      name: "Demo candidate",
      picture: null,
      demoExpiresAt: NOW + 24 * HOUR,
    });
    expect(store.users.size).toBe(0);
  });

  it("jwt refuses a demo sign-in without an expiry", async () => {
    const { jwt } = createAuthCallbacks(createInMemoryUserStore());
    await expect(
      jwt({ token: {}, user: { id: "demo_1" }, account: demoAccountRef }),
    ).rejects.toThrow(/without an expiry/);
  });

  it("session exposes a live demo user with its expiry", async () => {
    const { session } = createAuthCallbacks(createInMemoryUserStore(), { now: () => NOW });
    const token = { sub: "demo_1", email: demoUser.email, demoExpiresAt: demoUser.demoExpiresAt };
    const result = await session({ session: base, token } as SessionArgs);
    expect(result.user).toMatchObject({ id: "demo_1", demoExpiresAt: NOW + 24 * HOUR });
  });

  it("session reads as signed out once the demo has expired", async () => {
    const { session } = createAuthCallbacks(createInMemoryUserStore(), {
      now: () => NOW + 24 * HOUR,
    });
    const token = { sub: "demo_1", email: demoUser.email, demoExpiresAt: demoUser.demoExpiresAt };
    expect(await session({ session: base, token } as SessionArgs)).toBe(base);
  });
});

describe("demoProvider", () => {
  const authorize = (demo: DemoAccounts, now = () => NOW) =>
    (demoProvider(demo, now).options as CredentialsConfig).authorize({}, {} as never);

  it("creates a demo account at the current time", async () => {
    const demo = fakeDemo();
    expect(await authorize(demo)).toEqual({
      id: "demo_1",
      email: "demo-1@demo.lattice.invalid",
      name: "Demo candidate",
      demoExpiresAt: NOW + 24 * HOUR,
    });
    expect(demo.start).toHaveBeenCalledWith(new Date(NOW));
  });

  it("declines (CredentialsSignin) when demo capacity is reached", async () => {
    const demo = fakeDemo(async () => {
      throw new DemoCapacityError();
    });
    expect(await authorize(demo)).toBeNull();
  });

  it("lets unexpected errors surface", async () => {
    const demo = fakeDemo(async () => {
      throw new Error("database down");
    });
    await expect(authorize(demo)).rejects.toThrow("database down");
  });
});

describe("buildAuthOptions", () => {
  // NextAuth merges a provider's user `options` (where our `id: "demo"` lives) over its
  // defaults at runtime, so read the id the way NextAuth will.
  const providerIds = (opts: ReturnType<typeof buildAuthOptions>) =>
    opts.providers.map((provider) => (provider.options as { id?: string })?.id ?? provider.id);
  const deps = () => ({ users: createInMemoryUserStore(), demo: fakeDemo() });
  const options = buildAuthOptions(config, deps());

  it("uses rolling JWT sessions signed with the configured secret", () => {
    expect(options.secret).toBe(config.secret);
    expect(options.session).toMatchObject({ strategy: "jwt", maxAge: SESSION_MAX_AGE });
  });

  it("configures Google as the only provider", () => {
    expect(providerIds(options)).toEqual(["google"]);
  });

  it("adds the demo provider when demo mode is on, with or without Google", () => {
    const both = buildAuthOptions({ ...config, demo: true }, deps());
    expect(providerIds(both)).toEqual(["google", DEMO_PROVIDER_ID]);
    const demoOnly = buildAuthOptions({ ...config, google: null, demo: true }, deps());
    expect(providerIds(demoOnly)).toEqual([DEMO_PROVIDER_ID]);
  });

  it("routes sign-in and errors to the custom page", () => {
    expect(options.pages).toEqual({ signIn: SIGN_IN_PATH, error: SIGN_IN_PATH });
  });
});
