"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { UserCheck, UserPlus } from "lucide-react";
import { MagneticButton } from "@/components/smoothui/magnetic-button";
import { SegmentedControl } from "@/components/smoothui/segmented-control";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  AUTH_STATE_EVENT,
  deleteAccount,
  getAccountStatus,
  getApiErrorMessage,
  loginAccount,
  logoutAccount,
  registerAccount,
  updateAccountProfile,
  type AccountStatus,
} from "@/lib/api";
import type { CopyDictionary } from "@/lib/i18n";

export function AccountCard({
  copy,
  authMode = "full",
}: {
  copy: CopyDictionary;
  authMode?: "full" | "manageOnly";
}) {
  const [accountStatus, setAccountStatus] = useState<AccountStatus | null>(null);
  const [mode, setMode] = useState<"register" | "login">("register");
  const [displayName, setDisplayName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [profileName, setProfileName] = useState("");
  const [profileEmail, setProfileEmail] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [feedback, setFeedback] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isBusy, setIsBusy] = useState(false);

  async function refreshAccountStatus() {
    try {
      const result = await getAccountStatus();
      setAccountStatus(result.data);
      if (result.data.profile) {
        setProfileName(result.data.profile.display_name);
        setProfileEmail(result.data.profile.email);
      }
    } catch {
      setAccountStatus({ logged_in: false, profile: null });
    }
  }

  useEffect(() => {
    void refreshAccountStatus();

    function handleAuthStateChange() {
      void refreshAccountStatus();
    }

    window.addEventListener("storage", handleAuthStateChange);
    window.addEventListener(AUTH_STATE_EVENT, handleAuthStateChange);
    return () => {
      window.removeEventListener("storage", handleAuthStateChange);
      window.removeEventListener(AUTH_STATE_EVENT, handleAuthStateChange);
    };
  }, []);

  async function handleRegister(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    setIsBusy(true);
    try {
      const result = await registerAccount({
        display_name: displayName.trim(),
        email: email.trim(),
        password,
      });
      setAccountStatus({ logged_in: true, profile: result.data.profile });
      setProfileName(result.data.profile.display_name);
      setProfileEmail(result.data.profile.email);
      setDisplayName("");
      setEmail("");
      setPassword("");
      setFeedback(copy.accountReady);
    } catch (submissionError) {
      setError(getApiErrorMessage(submissionError));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    setIsBusy(true);
    try {
      const result = await loginAccount({
        email: email.trim(),
        password,
      });
      setAccountStatus({ logged_in: true, profile: result.data.profile });
      setProfileName(result.data.profile.display_name);
      setProfileEmail(result.data.profile.email);
      setEmail("");
      setPassword("");
      setFeedback(copy.accountReady);
    } catch (submissionError) {
      setError(getApiErrorMessage(submissionError));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleProfileSave(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setFeedback(null);
    setIsBusy(true);

    try {
      const result = await updateAccountProfile({
        display_name: profileName.trim(),
        email: profileEmail.trim(),
        current_password: currentPassword || undefined,
        new_password: newPassword || undefined,
      });
      setAccountStatus({ logged_in: true, profile: result.data });
      setProfileName(result.data.display_name);
      setProfileEmail(result.data.email);
      setCurrentPassword("");
      setNewPassword("");
      setFeedback(copy.profileSaved);
    } catch (submissionError) {
      setError(getApiErrorMessage(submissionError));
    } finally {
      setIsBusy(false);
    }
  }

  async function handleDeleteAccount() {
    if (!window.confirm(copy.deleteAccountConfirm)) {
      return;
    }

    setError(null);
    setFeedback(null);
    setIsBusy(true);
    try {
      await deleteAccount();
      setAccountStatus({ logged_in: false, profile: null });
      setProfileName("");
      setProfileEmail("");
      setCurrentPassword("");
      setNewPassword("");
      setFeedback(copy.accountDeleted);
    } catch (submissionError) {
      setError(getApiErrorMessage(submissionError));
    } finally {
      setIsBusy(false);
    }
  }

  function handleLogout() {
    logoutAccount();
    setAccountStatus({ logged_in: false, profile: null });
    setFeedback(copy.loggedOut);
    setError(null);
    setCurrentPassword("");
    setNewPassword("");
  }

  const loggedInProfile = accountStatus?.profile;

  if (loggedInProfile) {
    return (
      <section className="space-y-5 rounded-[1.5rem] border border-border bg-card p-5 apple-shadow-card sm:p-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-3">
            <div className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-primary/12 text-primary">
              <UserCheck size={19} strokeWidth={1.8} />
            </div>
            <div className="space-y-0.5">
              <h2 className="font-headline text-[17px] font-semibold tracking-tight text-foreground">
                {loggedInProfile.display_name}
              </h2>
              <p className="text-[13px] text-muted-foreground">{loggedInProfile.email}</p>
            </div>
          </div>
          <span className="rounded-full bg-success/12 px-2.5 py-0.5 text-[11px] font-medium text-success">
            {copy.accountLabel}
          </span>
        </div>

        <form className="space-y-4" onSubmit={handleProfileSave}>
          <div className="grid gap-4 md:grid-cols-2">
            <label className="space-y-1.5">
              <span className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.displayName}
              </span>
              <Input
                value={profileName}
                onChange={(event) => setProfileName(event.target.value)}
                className="h-10 rounded-xl bg-surface"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.emailAddress}
              </span>
              <Input
                type="email"
                value={profileEmail}
                onChange={(event) => setProfileEmail(event.target.value)}
                className="h-10 rounded-xl bg-surface"
              />
            </label>
          </div>

          <div className="grid gap-4 md:grid-cols-2">
            <label className="space-y-1.5">
              <span className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.currentPassword}
              </span>
              <Input
                type="password"
                value={currentPassword}
                onChange={(event) => setCurrentPassword(event.target.value)}
                className="h-10 rounded-xl bg-surface"
              />
            </label>
            <label className="space-y-1.5">
              <span className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
                {copy.newPassword}
              </span>
              <Input
                type="password"
                value={newPassword}
                onChange={(event) => setNewPassword(event.target.value)}
                className="h-10 rounded-xl bg-surface"
              />
            </label>
          </div>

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

          <div className="flex flex-wrap gap-2.5">
            <MagneticButton type="submit" variant="primary" size="md" disabled={isBusy}>
              {isBusy ? copy.saving : copy.saveProfile}
            </MagneticButton>
            <Button
              type="button"
              variant="outline"
              disabled={isBusy}
              onClick={handleLogout}
              className="rounded-full"
            >
              {copy.logoutButton}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={isBusy}
              onClick={() => void handleDeleteAccount()}
              className="rounded-full text-destructive hover:text-destructive"
            >
              {copy.deleteAccountButton}
            </Button>
          </div>
        </form>
      </section>
    );
  }

  if (authMode === "manageOnly") {
    return (
      <section className="flex flex-col gap-4 rounded-[1.5rem] border border-border bg-card p-5 apple-shadow-card sm:flex-row sm:items-center sm:justify-between sm:p-6">
        <div className="flex items-start gap-3">
          <div className="flex size-10 shrink-0 items-center justify-center rounded-2xl bg-primary/12 text-primary">
            <UserPlus size={19} strokeWidth={1.8} />
          </div>
          <div className="space-y-0.5">
            <h2 className="font-headline text-[17px] font-semibold tracking-tight text-foreground">
              {copy.accountLabel}
            </h2>
            <p className="text-[13px] leading-relaxed text-muted-foreground">
              {copy.accountGuestHint}
            </p>
          </div>
        </div>

        <MagneticButton variant="primary" size="md" className="shrink-0">
          <Link href="/login">{copy.signIn}</Link>
        </MagneticButton>
      </section>
    );
  }

  return (
    <section className="space-y-5 rounded-[1.5rem] border border-border bg-card p-5 apple-shadow-card sm:p-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="space-y-0.5">
          <h2 className="font-headline text-[17px] font-semibold tracking-tight text-foreground">
            {copy.accountLabel}
          </h2>
          <p className="text-[13px] leading-relaxed text-muted-foreground">
            {copy.accountGuestHint}
          </p>
        </div>

        <SegmentedControl<"register" | "login">
          layoutId="account-card-auth-mode"
          size="sm"
          ariaLabel={copy.accountLabel}
          value={mode}
          onValueChange={setMode}
          options={[
            { value: "register", label: copy.registerButton },
            { value: "login", label: copy.loginButton },
          ]}
        />
      </div>

      <form className="space-y-4" onSubmit={mode === "register" ? handleRegister : handleLogin}>
        {mode === "register" ? (
          <label className="block space-y-1.5">
            <span className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
              {copy.displayName}
            </span>
            <Input
              value={displayName}
              onChange={(event) => setDisplayName(event.target.value)}
              placeholder={copy.displayNamePlaceholder}
              required
              className="h-10 rounded-xl bg-surface"
            />
          </label>
        ) : null}

        <label className="block space-y-1.5">
          <span className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            {copy.emailAddress}
          </span>
          <Input
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder={copy.emailPlaceholder}
            required
            className="h-10 rounded-xl bg-surface"
          />
        </label>

        <label className="block space-y-1.5">
          <span className="text-[11.5px] font-semibold uppercase tracking-[0.04em] text-muted-foreground">
            {copy.passwordField}
          </span>
          <Input
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            placeholder={copy.passwordPlaceholder}
            required
            className="h-10 rounded-xl bg-surface"
          />
        </label>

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

        <MagneticButton type="submit" variant="primary" size="md" disabled={isBusy}>
          {isBusy
            ? mode === "register"
              ? copy.registering
              : copy.loggingIn
            : mode === "register"
              ? copy.registerButton
              : copy.loginButton}
        </MagneticButton>
      </form>
    </section>
  );
}
