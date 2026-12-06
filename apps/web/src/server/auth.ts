import { APIError, betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { z } from "zod";
import { nextCookies } from "better-auth/next-js";
import { and, eq } from "drizzle-orm";
import { ulid } from "ulidx";
import { db } from "@repo/db";
import * as schema from "@repo/db/schema";
import { APP_NAME } from "@repo/core/lib/constants";
import { isAdminEmail } from "@repo/core/policies/admin-policy";
import {
  assertCanLinkAccount,
  isEmailPasswordAuthEnabled,
  isGoogleOAuthConfigured,
  TRUSTED_OAUTH_PROVIDERS,
  UnverifiedAccountLinkingError,
  type AccountLinkingLookup,
} from "@repo/core/policies/auth-policy";
import { createAuthEmailDispatcher } from "@repo/core/providers/auth-email-dispatcher";
import { isValidIanaTimezone } from "@repo/core/services/user-preferences-service";
import { dispatchAuthEmail } from "./providers/dispatch-auth-email";
import { isLoopbackHost, parseHttpOrigin } from "@/lib/loopback-url";

const authEmailDispatcher = createAuthEmailDispatcher();

const drizzleAccountLinkingLookup: AccountLinkingLookup = {
  async findUserAndCredentialAccount(userId: string) {
    const [userRow] = await db
      .select({ emailVerified: schema.users.emailVerified })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);

    if (!userRow) {
      return null;
    }

    const [credentialAccount] = await db
      .select({ id: schema.accounts.id })
      .from(schema.accounts)
      .where(
        and(
          eq(schema.accounts.userId, userId),
          eq(schema.accounts.providerId, "credential")
        )
      )
      .limit(1);

    return {
      emailVerified: userRow.emailVerified,
      hasCredentialAccount: Boolean(credentialAccount),
    };
  },
};

export { isEmailPasswordAuthEnabled, isGoogleOAuthConfigured };

const googleClientId = process.env.GOOGLE_CLIENT_ID?.trim();
const googleClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
const isProduction = process.env.NODE_ENV === "production";
const authOrigin = parseHttpOrigin(process.env.BETTER_AUTH_URL);
const useSecureCookies = authOrigin?.protocol === "https:" || (isProduction && !isLoopbackHost(authOrigin?.hostname ?? ""));
const emailPasswordEnabled = isEmailPasswordAuthEnabled();

export const auth = betterAuth({
  appName: APP_NAME,
  baseURL: process.env.BETTER_AUTH_URL ?? "http://localhost:3000",
  onAPIError: { errorURL: "/login" },
  secret: process.env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(db, {
    provider: "sqlite",
    schema,
    usePlural: true,
  }),
  user: {
    additionalFields: {
      timezone: {
        type: "string",
        required: false,
        defaultValue: "UTC",
        input: true,
        validator: { input: z.string().refine(isValidIanaTimezone, "Invalid timezone.") },
      },
      emailRemindersEnabled: {
        type: "boolean",
        required: false,
        defaultValue: true,
        input: true,
      },
      role: {
        type: "string",
        required: false,
        defaultValue: "user",
        input: false,
      },
      isSuspended: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false,
      },
      handle: {
        type: "string",
        required: false,
        input: false,
      },
      bio: {
        type: "string",
        required: false,
        input: false,
      },
    },
  },
  emailAndPassword: {
    enabled: emailPasswordEnabled,
    requireEmailVerification: true,
    revokeSessionsOnPasswordReset: true,
    minPasswordLength: 8,
    maxPasswordLength: 128,
    sendResetPassword: async ({ user, url }) => {
      await dispatchAuthEmail("password_reset", () =>
        authEmailDispatcher.sendPasswordResetEmail({
          to: user.email,
          recipientName: user.name,
          resetUrl: url,
        })
      );
    },
  },
  emailVerification: {
    sendOnSignUp: emailPasswordEnabled,
    autoSignInAfterVerification: true,
    sendVerificationEmail: async ({ user, url }) => {
      await dispatchAuthEmail("verification", () =>
        authEmailDispatcher.sendVerificationEmail({
          to: user.email,
          recipientName: user.name,
          verificationUrl: url,
        })
      );
    },
  },
  socialProviders:
    googleClientId && googleClientSecret
      ? {
          google: {
            clientId: googleClientId,
            clientSecret: googleClientSecret,
          },
        }
      : {},
  account: {
    accountLinking: {
      enabled: true,
      trustedProviders: [...TRUSTED_OAUTH_PROVIDERS],
      allowDifferentEmails: false,
      allowUnlinkingAll: false,
    },
  },
  session: {
    expiresIn: 60 * 60 * 24 * 14, // 14 days
    updateAge: 60 * 60 * 24, // refresh daily
    // Zero-TTL session validation: revocations and suspensions take effect
    // immediately against Turso rather than lingering in a signed cookie cache.
    cookieCache: {
      enabled: false,
    },
  },
  databaseHooks: {
    user: {
      create: {
        before: async (user) => {
          const normalizedEmail =
            typeof user.email === "string"
              ? user.email.trim().toLowerCase()
              : user.email;
          const shouldPromote =
            Boolean(user.emailVerified) && isAdminEmail(normalizedEmail);
          return {
            data: {
              ...user,
              email: normalizedEmail,
              role: shouldPromote ? "admin" : "user",
              isSuspended: false,
            },
          };
        },
      },
      update: {
        before: async (user) => {
          const normalizedEmail =
            typeof user.email === "string"
              ? user.email.trim().toLowerCase()
              : undefined;
          if (user.emailVerified === true && normalizedEmail) {
            return {
              data: {
                ...user,
                email: normalizedEmail,
                role: isAdminEmail(normalizedEmail) ? "admin" : "user",
              },
            };
          }
          if (normalizedEmail) {
            return { data: { ...user, email: normalizedEmail } };
          }
          return { data: user };
        },
      },
    },
    account: {
      create: {
        before: async (account) => {
          try {
            await assertCanLinkAccount(
              drizzleAccountLinkingLookup,
              {
                userId: account.userId,
                providerId: account.providerId,
              },
              { emailPasswordEnabled }
            );
          } catch (error) {
            if (error instanceof UnverifiedAccountLinkingError) {
              throw new APIError("FORBIDDEN", {
                message:
                  "Unable to sign in with this provider. Please verify your email address first.",
              });
            }
            throw error;
          }
        },
      },
    },
  },
  advanced: {
    useSecureCookies,
    defaultCookieAttributes: {
      httpOnly: true,
      sameSite: "lax",
      secure: useSecureCookies,
    },
    database: {
      joins: true,
      generateId: () => ulid(),
    },
  },
  plugins: [nextCookies()],
});

export type BetterAuthSession = typeof auth.$Infer.Session;
