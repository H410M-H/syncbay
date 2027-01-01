import { NextAuthOptions, getServerSession } from "next-auth";
import { buildAuthCookies } from "@/lib/auth-cookies";
import GitHubProvider from "next-auth/providers/github";
import GoogleProvider from "next-auth/providers/google";
import CredentialsProvider from "next-auth/providers/credentials";
import { PrismaAdapter } from "@next-auth/prisma-adapter";
import type { AdapterAccount } from "next-auth/adapters";
import { db } from "@/lib/db";
import { z } from "zod";
import bcrypt from "bcryptjs";
import { serverEnv } from "@/lib/env";
import { encryptNullableToken, prepareAccountForLink } from "@/lib/crypto/account-tokens";

/** https://syncbay.app or any https://*.syncbay.app origin. */
function isTrustedRedirect(url: URL): boolean {
  if (url.protocol !== "https:") return false;
  if (url.port) return false;
  const host = url.hostname.toLowerCase();
  return host === "syncbay.app" || host.endsWith(".syncbay.app");
}

const prismaAdapter = PrismaAdapter(db);

export const authOptions: NextAuthOptions = {
  // Wrap linkAccount so OAuth tokens are encrypted at rest; the stock
  // adapter would otherwise write access/refresh/id tokens in plaintext.
  adapter: {
    ...prismaAdapter,
    // prepareAccountForLink never throws: a missing/malformed
    // VAR_ENCRYPTION_KEY nulls token fields instead of failing sign-in
    // with "Authentication error: Callback" (and never stores plaintext).
    linkAccount: async (account: AdapterAccount) =>
      prismaAdapter.linkAccount!(
        prepareAccountForLink(account, (error) =>
          console.error("[auth] OAuth token encryption failed; linking account without stored tokens:", error)
        ) as AdapterAccount
      ),
  },
  // Surface callback failures with their NextAuth error code in server logs
  // (Vercel runtime logs / Sentry request-error capture) instead of only
  // showing the user a bare "Authentication error: Callback".
  logger: {
    error(code, metadata) {
      console.error(`[auth][${code}]`, metadata);
    },
    warn(code) {
      console.warn(`[auth][${code}]`);
    },
    debug() {},
  },
  session: {
    strategy: "jwt",
  },
  // Production: session cookie scoped to AUTH_COOKIE_DOMAIN (.syncbay.app) so service hosts see it
  cookies: buildAuthCookies(),
  providers: [
    GoogleProvider({
      clientId: serverEnv.GOOGLE_CLIENT_ID ?? "",
      clientSecret: serverEnv.GOOGLE_CLIENT_SECRET ?? "",
      allowDangerousEmailAccountLinking: true,
    }),
    GitHubProvider({
      clientId: serverEnv.GITHUB_CLIENT_ID ?? "",
      clientSecret: serverEnv.GITHUB_CLIENT_SECRET ?? "",
      issuer: "https://github.com/login/oauth",
      allowDangerousEmailAccountLinking: true,
      authorization: {
        params: {
          scope: "read:user user:email repo",
        },
      },
      token: {
        url: "https://github.com/login/oauth/access_token",
        async request({ params, provider }) {
          const res = await fetch("https://github.com/login/oauth/access_token", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Accept: "application/json",
            },
            body: JSON.stringify({
              client_id: provider.clientId,
              client_secret: provider.clientSecret,
              code: params.code,
              redirect_uri: provider.callbackUrl,
            }),
          });
          const tokens = await res.json();
          if (tokens.error) {
            console.error("[GitHub OAuth Token Exchange Error]", {
              error: tokens.error,
              description: tokens.error_description,
              callbackUrl: provider.callbackUrl,
            });
            throw new Error(`GitHub OAuth error: ${tokens.error_description || tokens.error}`);
          }
          return { tokens };
        },
      },
      profile(profile) {
        return {
          id: String(profile.id),
          name: profile.name ?? profile.login ?? null,
          email: profile.email ?? `${profile.id}+${profile.login}@users.noreply.github.com`,
          image: profile.avatar_url,
        };
      },
    }),
    CredentialsProvider({
      name: "Email & Password",
      credentials: {
        email: { label: "Email", type: "email" },
        password: { label: "Password", type: "password" },
      },
      async authorize(credentials) {
        const parsed = z
          .object({ email: z.string().email(), password: z.string().min(8) })
          .safeParse(credentials);

        if (!parsed.success) return null;

        const user = await db.user.findUnique({
          where: { email: parsed.data.email },
        });

        if (!user || !user.passwordHash) return null;

        const valid = await bcrypt.compare(
          parsed.data.password,
          user.passwordHash
        );

        if (!valid) return null;

        return { id: user.id, email: user.email, name: user.name };
      },
    }),
  ],
  callbacks: {
    async redirect({ url, baseUrl }) {
      // Allows relative callback URLs starting with "/" while preventing protocol-relative bypasses
      if (url.startsWith("/")) {
        if (!url.startsWith("//") && !url.startsWith("/\\")) {
          return `${baseUrl}${url}`;
        }
        return baseUrl;
      }
      // Allows callback URLs on the same origin and syncbay.app (+ subdomains)
      try {
        const parsedUrl = new URL(url);
        const hasCredentials = Boolean(parsedUrl.username || parsedUrl.password);
        if (!hasCredentials && (parsedUrl.origin === new URL(baseUrl).origin || isTrustedRedirect(parsedUrl))) {
          return url;
        }
      } catch {
        // Fallback on malformed URL
      }
      return baseUrl;
    },
    async jwt({ token, user, account }) {
      if (user) {
        token.id = user.id;
      }
      if ((account?.provider === "github" || account?.provider === "google") && account.access_token) {
        token.accessToken = account.access_token;
        const targetUserId = user?.id || (token.id as string);
        if (targetUserId) {
          try {
            await db.account.upsert({
              where: {
                provider_providerAccountId: {
                  provider: account.provider,
                  providerAccountId: account.providerAccountId,
                },
              },
              update: {
                userId: targetUserId,
                access_token: encryptNullableToken(account.access_token),
                token_type: account.token_type,
                scope: account.scope,
                // Preserve stored refresh/id tokens when the provider omits
                // them on re-sign-in (Google only issues refresh on consent).
                ...(account.refresh_token
                  ? { refresh_token: encryptNullableToken(account.refresh_token) }
                  : {}),
                ...(account.id_token
                  ? { id_token: encryptNullableToken(account.id_token) }
                  : {}),
                expires_at: account.expires_at,
              },
              create: {
                userId: targetUserId,
                type: account.type,
                provider: account.provider,
                providerAccountId: account.providerAccountId,
                access_token: encryptNullableToken(account.access_token),
                token_type: account.token_type,
                scope: account.scope,
                refresh_token: encryptNullableToken(account.refresh_token),
                id_token: encryptNullableToken(account.id_token),
                expires_at: account.expires_at,
              },
            });
          } catch (error) {
            console.error("[auth] Failed to persist OAuth account tokens:", error);
          }
        }
      }
      return token;
    },
    async session({ session, token }) {
      if (token.id) {
        session.user = { ...session.user, id: token.id as string };
      }
      return session;
    },
    async signIn({ user, account }) {
      // Auth.js may invoke this callback before the Prisma adapter has inserted the
      // OAuth user/account row. In that phase, a lookup by provider+account ID can
      // legitimately be empty, so we should allow the login to continue and let the
      // adapter complete the persistence flow.
      // A transient DB failure here must not fail the whole OAuth callback:
      // the adapter persists user/account and the jwt callback re-upserts
      // tokens, so log and continue with persistedUser = null (the OAuth
      // branch below allows sign-in). Suspended/workspace checks only run
      // when the lookup actually succeeded.
      let persistedUser: Awaited<ReturnType<typeof db.user.findUnique>> = null;
      try {
        persistedUser =
          (account?.provider && account.providerAccountId
            ? (
                await db.account.findUnique({
                  where: {
                    provider_providerAccountId: {
                      provider: account.provider,
                      providerAccountId: account.providerAccountId,
                    },
                  },
                  include: { user: true },
                })
              )?.user ?? null
            : null) ??
          (user.id
            ? await db.user.findUnique({ where: { id: user.id } })
            : null) ??
          (user.email
            ? await db.user.findUnique({ where: { email: user.email } })
            : null);
      } catch (error) {
        console.error("[auth] signIn persisted-user lookup failed; continuing OAuth sign-in:", error);
      }

      if (!persistedUser) {
        const hasOAuthIdentity = Boolean(
          account?.provider && account?.providerAccountId
        );

        if (hasOAuthIdentity) {
          console.warn("[v0] OAuth user not yet persisted; allowing sign-in to continue", {
            provider: account?.provider,
            providerAccountId: account?.providerAccountId,
            email: user.email,
          });
          return true;
        }

        console.error("[v0] OAuth user was not persisted before sign-in", {
          provider: account?.provider,
          providerAccountId: account?.providerAccountId,
        });
        return false;
      }
      user.id = persistedUser.id;
      // Suspended by Syncbay staff: no new sessions.
      if ((persistedUser as { suspendedAt?: Date | null }).suspendedAt) return "/auth/signin?error=AccountSuspended";

      // Auto-create personal workspace on first sign-in — FR-AUTH-04
      try {
        const existing = await db.workspace.findFirst({
          where: {
            members: { some: { userId: persistedUser.id } },
            isPersonal: true,
          },
        });
        if (!existing) {
          const baseName = persistedUser.name ?? "user";
          const slug = `${baseName
            .toLowerCase()
            .replace(/\s+/g, "-")
            .replace(/[^a-z0-9-]/g, "")
            .slice(0, 24)}-${persistedUser.id.slice(0, 6)}`;

          const workspace = await db.workspace.create({
            data: {
              name: persistedUser.name ?? "My Workspace",
              slug,
              isPersonal: true,
              members: {
                create: {
                  user: { connect: { id: persistedUser.id } },
                  role: "OWNER",
                },
              },
            },
          });

          // Append-only audit log — DR-04
          await db.auditLogEntry.create({
            data: {
              workspaceId: workspace.id,
              actorUserId: persistedUser.id,
              action: "workspace.created",
              metadata: { isPersonal: true },
            },
          });
        }
      } catch (error) {
        // Workspace provisioning must not reject an otherwise valid OAuth login.
        console.error("[v0] Personal workspace provisioning failed", error);
      }

      return true;
    },
  },
  pages: {
    signIn: "/auth/signin",
    error: "/auth/signin",
  },
  secret: serverEnv.NEXTAUTH_SECRET,
};

export const auth = () => getServerSession(authOptions);

