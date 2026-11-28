import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/auth/login-form";
import { Skeleton } from "@/components/ui/skeleton";
import { sanitizeCallbackUrl } from "@/lib/redirect";
import {
  isEmailPasswordAuthEnabled,
  isGoogleOAuthConfigured,
} from "@/server/auth";
import { getOptionalSession } from "@/server/dal/auth-guard";

export const metadata: Metadata = {
  title: "Sign in",
  description:
    "Sign in to Folio to manage your tasks, quiet markdown notes, durable reminders, and real-calendar habits.",
  alternates: {
    canonical: "/login",
  },
};

interface LoginPageProps {
  searchParams: Promise<{
    callbackURL?: string;
    reset?: string;
    verified?: string;
    error?: string;
  }>;
}

function AuthCardSkeleton() {
  return (
    <div className="space-y-4 rounded-lg border border-border bg-card p-6">
      <Skeleton className="h-5 w-28" />
      <Skeleton className="h-4 w-52" />
      <Skeleton className="h-9 w-full rounded-md" />
      <Skeleton className="h-9 w-full rounded-md" />
      <Skeleton className="h-9 w-full rounded-md" />
    </div>
  );
}

function signInNotice(error?: string): string | undefined {
  if (!error) return;
  if (error === "suspended") return "This account has been suspended and cannot access Folio.";
  if (error === "access_denied") return "Google sign-in was cancelled. You can try again.";
  if (error === "invalid_code") return "Folio couldn’t complete sign-in with Google. Start a new sign-in to try again.";
  return "Sign-in could not be completed. Please start a new sign-in.";
}

async function LoginPageContent({ searchParams }: LoginPageProps) {
  const [params, existingSession] = await Promise.all([
    searchParams,
    getOptionalSession(),
  ]);
  const callbackURL = sanitizeCallbackUrl(params.callbackURL);
  if (existingSession && !existingSession.user.isSuspended) {
    redirect(callbackURL);
  }

  const emailPasswordEnabled = isEmailPasswordAuthEnabled();

  return (
    <LoginForm
      callbackURL={callbackURL}
      googleEnabled={isGoogleOAuthConfigured()}
      emailPasswordEnabled={emailPasswordEnabled}
      resetSuccess={emailPasswordEnabled && params.reset === "success"}
      verifiedSuccess={emailPasswordEnabled && params.verified === "1"}
      signInNotice={signInNotice(existingSession?.user.isSuspended ? "suspended" : params.error)}
    />
  );
}

export default function LoginPage({ searchParams }: LoginPageProps) {
  return (
    <Suspense fallback={<AuthCardSkeleton />}>
      <LoginPageContent searchParams={searchParams} />
    </Suspense>
  );
}
