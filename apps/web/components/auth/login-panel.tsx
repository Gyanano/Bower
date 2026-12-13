"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import { UserCheck } from "lucide-react";
import { MagneticButton } from "@/components/smoothui/magnetic-button";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AUTH_STATE_EVENT,
  getAccountStatus,
  getApiErrorMessage,
  loginAccount,
  logoutAccount,
  registerAccount,
  type AccountStatus,
} from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";

export function LoginPanel({ copy }: { copy: CopyDictionary }) {
  const router = useRouter();
  const [mode, setMode] = useState<"register" | "login">("register");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const [accountStatus, setAccountStatus] = useState<AccountStatus | null>(null);

  useEffect(() => {
    async function loadAccountStatus() {
      try {
        const result = await getAccountStatus();
        setAccountStatus(result.data);
      } catch {
        setAccountStatus({ logged_in: false, profile: null });
      }
    }

    function handleAuthStateChange() {
      void loadAccountStatus();
    }

    void loadAccountStatus();
    window.addEventListener("storage", handleAuthStateChange);
    window.addEventListener(AUTH_STATE_EVENT, handleAuthStateChange);

    return () => {
      window.removeEventListener("storage", handleAuthStateChange);
      window.removeEventListener(AUTH_STATE_EVENT, handleAuthStateChange);
    };
  }, []);

  function handleSignOut() {
    logoutAccount();
    setEmail("");
    setPassword("");
    setFeedback(copy.loggedOut);
    setError(null);
    setAccountStatus({ logged_in: false, profile: null });
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    setIsBusy(true);
    try {
      if (mode === "register") {
        const result = await registerAccount({
          display_name: displayName.trim(),
          email: email.trim(),
          password,
        });
        setAccountStatus({ logged_in: true, profile: result.data.profile });
      } else {
        const result = await loginAccount({
          email: email.trim(),
          password,
        });
        setAccountStatus({ logged_in: true, profile: result.data.profile });
      }
      setDisplayName("");
      setEmail("");
      setPassword("");
      setFeedback(copy.accountReady);
      router.push("/inspirations");
    } catch (submissionError) {
      setError(getApiErrorMessage(submissionError));
    } finally {
      setIsBusy(false);
    }
  }

  if (accountStatus?.profile) {
    return (
      <div className="rounded-[1.5rem] border border-border bg-card p-6 apple-shadow-card lg:p-8">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-primary/12 text-primary">
            <UserCheck size={20} strokeWidth={1.8} />
          </div>
          <div>
            <p className="font-headline text-xl font-semibold tracking-tight text-foreground">
              {accountStatus.profile.display_name}
            </p>
            <p className="mt-1 text-[13.5px] text-muted-foreground">
              {accountStatus.profile.email}
            </p>
          </div>
        </div>
        <p className="mt-4 text-[13px] leading-relaxed text-muted-foreground">
          {copy.accountReady}
        </p>
        <div className="mt-6 flex flex-col gap-2.5 sm:flex-row">
          <MagneticButton
            type="button"
            variant="primary"
            size="md"
            onClick={() => router.push("/inspirations")}
          >
            {copy.continueToWorkspace}
          </MagneticButton>
          <Button type="button" variant="outline" onClick={handleSignOut} className="rounded-full">
            {copy.clearLocalAccess}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="rounded-[1.5rem] border border-border bg-card p-6 apple-shadow-card lg:p-8">
      <div className="mb-5">
        <SegmentedControl<"register" | "login">
          layoutId="login-panel-auth-mode"
          size="md"
          ariaLabel={copy.signIn}
          value={mode}
          onValueChange={setMode}
          options={[
            { value: "register", label: copy.registerButton },
            { value: "login", label: copy.loginButton },
          ]}
        />
      </div>

      <form className="space-y-4" onSubmit={handleSubmit}>
        {mode === "register" ? (
          <div className="space-y-1.5">
            <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
              {copy.displayName}
            </label>
            <Input
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder={copy.displayNamePlaceholder}
              value={displayName}
              className="h-10 rounded-xl bg-surface"
            />
          </div>
        ) : null}

        <div className="space-y-1.5">
          <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            {copy.emailAddress}
          </label>
          <Input
            autoComplete="email"
            onChange={(event) => setEmail(event.target.value)}
            placeholder={copy.emailPlaceholder}
            type="email"
            value={email}
            className="h-10 rounded-xl bg-surface"
          />
        </div>

        <div className="space-y-1.5">
          <label className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            {copy.passwordField}
          </label>
          <Input
            autoComplete="current-password"
            onChange={(event) => setPassword(event.target.value)}
            placeholder={copy.passwordPlaceholder}
            type="password"
            value={password}
            className="h-10 rounded-xl bg-surface"
          />
        </div>

        <p className="text-[12.5px] leading-relaxed text-muted-foreground">
          {copy.accountGuestHint}
        </p>

        {feedback ? (
          <p className="rounded-xl border border-success/25 bg-success/10 px-3 py-2 text-[12.5px] text-success">
            {feedback}
          </p>
        ) : null}
        {error ? (
          <p className="rounded-xl border border-destructive/25 bg-destructive/10 px-3 py-2 text-[12.5px] text-destructive">
            {error}
          </p>
        ) : null}

        <MagneticButton type="submit" variant="primary" size="lg" disabled={isBusy} className="w-full">
          {isBusy
            ? mode === "register"
              ? copy.registering
              : copy.loggingIn
            : mode === "register"
              ? copy.registerButton
              : copy.loginButton}
        </MagneticButton>
      </form>
    </div>
  );
}
