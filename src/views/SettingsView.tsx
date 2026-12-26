import { useEffect, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { Download, Eye, EyeOff, Trash2 } from "lucide-react";
import { api } from "../api";
import { errMsg, labelCls, readAllDrafts, writeAllDrafts, type Ctx, type Sort } from "../app/shared";
import { Avatar, SortBar } from "../components/ui";

export function SettingsView({ ctx, oled, setOled, compact, setCompact, defaultSort, setDefaultSort }: {
  ctx: Ctx;
  oled: boolean; setOled: (v: boolean) => void;
  compact: boolean; setCompact: (v: boolean) => void;
  defaultSort: Sort; setDefaultSort: (s: Sort) => void;
}) {
  const me = ctx.me;
  const [newPassword, setNewPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [pwError, setPwError] = useState("");
  const [contact, setContact] = useState(me?.contact ?? "");
  const [contactError, setContactError] = useState("");
  const [exporting, setExporting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deletePassword, setDeletePassword] = useState("");
  const [showDeletePw, setShowDeletePw] = useState(false);
  const [deletePosts, setDeletePosts] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  useEffect(() => { setContact(me?.contact ?? ""); }, [me?.contact]);

  const updateContact = useMutation({
    mutationFn: () => {
      if (!me) throw new Error("Sign in first.");
      return api.saveProfile({
        handle: me.handle,
        name: me.name,
        bio: me.bio,
        location: me.location,
        contact: contact.trim(),
        theme: me.theme,
        pattern: me.pattern,
        hideFromSearch: me.hideFromSearch,
      });
    },
    onSuccess: () => {
      setContactError("");
      ctx.invalidate();
      ctx.notify("Contact info saved.");
    },
    onError: (e) => setContactError(errMsg(e)),
  });

  const updatePassword = useMutation({
    mutationFn: () => {
      if (!me) throw new Error("Sign in first.");
      return api.saveProfile({
        handle: me.handle,
        name: me.name,
        bio: me.bio,
        location: me.location,
        theme: me.theme,
        pattern: me.pattern,
        hideFromSearch: me.hideFromSearch,
        password: newPassword,
      });
    },
    onSuccess: () => {
      setNewPassword("");
      setPwError("");
      ctx.notify("Password updated.");
    },
    onError: (e) => setPwError(errMsg(e)),
  });

  const toggleHideFromSearch = useMutation({
    mutationFn: (nextVal: boolean) => {
      if (!me) throw new Error("Sign in first.");
      return api.saveProfile({
        handle: me.handle,
        name: me.name,
        bio: me.bio,
        location: me.location,
        theme: me.theme,
        pattern: me.pattern,
        hideFromSearch: nextVal,
        activityVisibility: me.activityVisibility,
      });
    },
    onSuccess: (r) => {
      ctx.invalidate();
      ctx.notify(r.profile.hideFromSearch ? "Profile hidden from search." : "Profile visible to search engines.");
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  const setActivityVisibility = useMutation({
    mutationFn: (vis: "public" | "followers" | "private") => {
      if (!me) throw new Error("Sign in first.");
      return api.saveProfile({
        handle: me.handle,
        name: me.name,
        bio: me.bio,
        location: me.location,
        theme: me.theme,
        pattern: me.pattern,
        hideFromSearch: me.hideFromSearch,
        activityVisibility: vis,
      });
    },
    onSuccess: (r) => {
      ctx.invalidate();
      const label = r.profile.activityVisibility === "public"
        ? "Public"
        : r.profile.activityVisibility === "followers"
        ? "Followers only"
        : "Private";
      ctx.notify(`Profile activity set to ${label}.`);
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  const setDmPolicy = useMutation({
    mutationFn: (dmPolicy: "everyone" | "followers" | "none") => {
      if (!me) throw new Error("Sign in first.");
      return api.saveProfile({
        handle: me.handle,
        name: me.name,
        bio: me.bio,
        location: me.location,
        theme: me.theme,
        pattern: me.pattern,
        hideFromSearch: me.hideFromSearch,
        activityVisibility: me.activityVisibility,
        dmPolicy,
      });
    },
    onSuccess: (r) => {
      ctx.invalidate();
      const label = r.profile.dmPolicy === "everyone"
        ? "Everyone"
        : r.profile.dmPolicy === "followers"
        ? "Followers only"
        : "Nobody";
      ctx.notify(`Direct messages set to ${label}.`);
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  const toggleOnline = useMutation({
    mutationFn: (showOnline: boolean) => {
      if (!me) throw new Error("Sign in first.");
      return api.saveProfile({
        handle: me.handle,
        name: me.name,
        bio: me.bio,
        location: me.location,
        theme: me.theme,
        pattern: me.pattern,
        hideFromSearch: me.hideFromSearch,
        activityVisibility: me.activityVisibility,
        dmPolicy: me.dmPolicy,
        showOnline,
      });
    },
    onSuccess: (r) => {
      ctx.invalidate();
      ctx.notify(r.profile.showOnline ? "Online status turned on." : "You now appear offline.");
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  const signOutMut = useMutation({
    mutationFn: () => api.signOut({}),
    onSuccess: () => {
      void import("../lib/firebase-auth").then((m) => m.signOutFirebase()).catch(() => undefined);
      ctx.resetSessionCache();
      ctx.notify("Signed out.");
      ctx.go({ kind: "feed" });
    },
    onError: (e) => ctx.notify(errMsg(e)),
  });

  const deleteAccountMut = useMutation({
    mutationFn: () => api.deleteAccount({ password: deletePassword, deletePosts }),
    onSuccess: () => {
      void import("../lib/firebase-auth").then((m) => m.signOutFirebase()).catch(() => undefined);
      if (me) {
        writeAllDrafts(readAllDrafts().filter((d) => d.handle !== me.handle));
      }
      setConfirmDelete(false);
      setDeletePassword("");
      setDeleteError("");
      ctx.resetSessionCache();
      ctx.notify("Your account has been deleted.");
      ctx.go({ kind: "feed" });
    },
    onError: (e) => setDeleteError(errMsg(e)),
  });

  const exportMyData = async () => {
    if (!me) return;
    setExporting(true);
    try {
      const data = await api.getProfile({ handle: me.handle });
      const blob = new Blob([JSON.stringify({ exportedAt: new Date().toISOString(), ...data }, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `banyan-${me.handle}-export.json`;
      a.click();
      URL.revokeObjectURL(url);
      ctx.notify("Export downloaded.");
    } catch (e) {
      ctx.notify(errMsg(e));
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-4">
      <h1 className="border-b border-[var(--border)] pb-2.5 font-serif-display text-2xl font-bold">Settings</h1>

      {/* Account & Security */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">Account &amp; Security</h2>
        {!me ? (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <p className="text-sm text-[var(--dim)]">Sign in to manage your password, privacy, and data export.</p>
            {ctx.canWrite && (
              <button type="button" onClick={ctx.openProfileForm}
                className="rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                Sign in
              </button>
            )}
          </div>
        ) : (
          <div className="mt-3 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <div className="flex min-w-0 items-center gap-2.5">
                <Avatar profile={me} size={34} />
                <div className="min-w-0">
                  <p className="truncate text-sm font-bold">{me.name}</p>
                  <p className="truncate text-xs text-[var(--dim)]">@{me.handle}</p>
                </div>
              </div>
              <button type="button" onClick={ctx.openProfileForm}
                className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3 py-1.5 text-xs font-semibold hover:bg-[var(--surface2)]">
                Edit profile
              </button>
            </div>

            <form className="space-y-2" onSubmit={(e) => {
              e.preventDefault();
              if (!contact.trim()) { setContactError("Enter an email address or phone number."); return; }
              setContactError("");
              updateContact.mutate();
            }}>
              <label htmlFor="settings-contact" className={labelCls}>Email or phone</label>
              <div className="flex flex-wrap gap-2">
                <input id="settings-contact" value={contact} onChange={(e) => setContact(e.target.value)}
                  placeholder="you@example.com or (555) 555-0199" autoComplete="email"
                  className="min-w-0 flex-1 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 py-2 text-[16px] focus:border-[var(--accent)] focus:outline-none sm:min-w-52 sm:text-sm" />
                <button type="submit" disabled={updateContact.isPending || !contact.trim() || contact.trim() === (me.contact ?? "")}
                  className="shrink-0 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                  {updateContact.isPending ? "Saving…" : "Save"}
                </button>
              </div>
              <p className="text-xs text-[var(--dim)]">Used for sign-in and account recovery. Never shown publicly on your profile.</p>
              {contactError && <p className="text-xs font-medium text-[var(--danger)]">{contactError}</p>}
            </form>

            <form className="space-y-2" onSubmit={(e) => {
              e.preventDefault();
              if (newPassword.length < 8) { setPwError("Password must be at least 8 characters."); return; }
              setPwError("");
              updatePassword.mutate();
            }}>
              <label htmlFor="settings-new-pw" className={labelCls}>Change password</label>
              <div className="flex flex-wrap gap-2">
                <div className="relative min-w-0 flex-1 sm:min-w-52">
                  <input id="settings-new-pw" type={showPassword ? "text" : "password"} value={newPassword}
                    onChange={(e) => setNewPassword(e.target.value)}
                    placeholder="Min. 8 characters" autoComplete="new-password"
                    className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] py-2 pl-3 pr-10 text-[16px] focus:border-[var(--accent)] focus:outline-none sm:text-sm" />
                  <button type="button" onClick={() => setShowPassword((v) => !v)}
                    aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}
                    className="absolute inset-y-0 right-1 flex w-8 items-center justify-center rounded-md text-[var(--dim)] hover:text-[var(--text)]">
                    {showPassword ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
                  </button>
                </div>
                <button type="submit" disabled={updatePassword.isPending || newPassword.length < 8}
                  className="shrink-0 rounded-lg bg-[var(--accent)] px-4 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
                  {updatePassword.isPending ? "Updating…" : "Update"}
                </button>
              </div>
              {pwError && <p className="text-xs font-medium text-[var(--danger)]">{pwError}</p>}
            </form>

            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border)] pt-3">
              <button type="button" disabled={exporting} onClick={() => void exportMyData()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border)] px-3.5 py-1.5 text-xs font-semibold hover:bg-[var(--surface2)]">
                <Download size={14} aria-hidden /> {exporting ? "Exporting…" : "Export my data (JSON)"}
              </button>
              <div className="flex items-center gap-2">
                <button type="button" disabled={signOutMut.isPending} onClick={() => signOutMut.mutate()}
                  className="rounded-lg border border-[var(--border)] px-3.5 py-1.5 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--text)]">
                  Sign out
                </button>
                <button type="button" onClick={() => { setConfirmDelete((v) => !v); setDeleteError(""); }}
                  className="inline-flex items-center gap-1 rounded-lg border border-[var(--danger)]/40 px-3.5 py-1.5 text-xs font-semibold text-[var(--danger)] hover:bg-[var(--danger)]/10">
                  <Trash2 size={13} aria-hidden /> Delete account
                </button>
              </div>
            </div>

            {confirmDelete && (
              <form className="space-y-3 rounded-xl border border-[var(--danger)]/40 bg-[var(--danger)]/5 p-3.5"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!deletePassword) { setDeleteError("Enter your password to confirm."); return; }
                  setDeleteError("");
                  deleteAccountMut.mutate();
                }}>
                <div>
                  <p className="text-sm font-bold text-[var(--danger)]">Delete @{me.handle}?</p>
                  <p className="mt-0.5 text-xs text-[var(--dim)]">
                    This permanently deletes your profile, email/phone, saves, votes, and drafts. This can&apos;t be undone.
                  </p>
                </div>

                <label htmlFor="settings-delete-posts" className="flex cursor-pointer items-start gap-2 text-xs">
                  <input id="settings-delete-posts" type="checkbox" checked={deletePosts}
                    onChange={(e) => setDeletePosts(e.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--danger)]" />
                  <span className="text-[var(--text)]">
                    Also delete all my posts and comments <span className="text-[var(--dim)]">(otherwise they stay attributed to &ldquo;Former member&rdquo;)</span>
                  </span>
                </label>

                <div>
                  <label htmlFor="settings-delete-pw" className="text-xs font-semibold">
                    Confirm your password <span className="font-normal text-[var(--dim)]">(or type @{me.handle} if you signed in with Google)</span>
                  </label>
                  <div className="relative mt-1">
                    <input id="settings-delete-pw" type={showDeletePw ? "text" : "password"} value={deletePassword}
                      onChange={(e) => setDeletePassword(e.target.value)}
                      placeholder={`Password or @${me.handle}`} autoComplete="current-password"
                      className="w-full rounded-lg border border-[var(--border)] bg-[var(--surface)] py-2 pl-3 pr-10 text-[16px] focus:border-[var(--danger)] focus:outline-none sm:text-sm" />
                    <button type="button" onClick={() => setShowDeletePw((v) => !v)}
                      aria-label={showDeletePw ? "Hide password" : "Show password"} aria-pressed={showDeletePw}
                      className="absolute inset-y-0 right-1 flex w-8 items-center justify-center rounded-md text-[var(--dim)] hover:text-[var(--text)]">
                      {showDeletePw ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
                    </button>
                  </div>
                </div>

                {deleteError && <p className="text-xs font-medium text-[var(--danger)]">{deleteError}</p>}

                <div className="flex items-center justify-end gap-2">
                  <button type="button" onClick={() => { setConfirmDelete(false); setDeletePassword(""); setDeleteError(""); }}
                    className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-3.5 py-1.5 text-xs font-semibold hover:bg-[var(--surface2)]">
                    Cancel
                  </button>
                  <button type="submit" disabled={deleteAccountMut.isPending || !deletePassword}
                    className="rounded-lg bg-[var(--danger)] px-4 py-1.5 text-xs font-semibold text-white hover:opacity-90">
                    {deleteAccountMut.isPending ? "Deleting…" : "Permanently delete account"}
                  </button>
                </div>
              </form>
            )}
          </div>
        )}
      </section>

      {/* Privacy */}
      {me && (
        <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
          <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">Privacy</h2>
          <div className="mt-3 space-y-3">
            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <p className="text-xs font-semibold text-[var(--text)]">Who can see my profile activity</p>
              <p className="mt-0.5 text-xs text-[var(--dim)]">Controls who can view your posts, comments, and joined boards on your profile page.</p>
              <div className="mt-2.5 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Profile activity visibility">
                {([
                  { id: "public", label: "Public" },
                  { id: "followers", label: "Followers only" },
                  { id: "private", label: "Private" },
                ] as const).map((opt) => (
                  <button key={opt.id} type="button" role="radio" aria-checked={me.activityVisibility === opt.id}
                    disabled={setActivityVisibility.isPending}
                    onClick={() => setActivityVisibility.mutate(opt.id)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${me.activityVisibility === opt.id ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <p className="text-xs font-semibold text-[var(--text)]">Who can send me chat messages</p>
              <p className="mt-0.5 text-xs text-[var(--dim)]">Block unwanted direct messages before they reach your inbox.</p>
              <div className="mt-2.5 grid grid-cols-3 gap-1.5" role="radiogroup" aria-label="Direct message privacy">
                {([
                  { id: "everyone", label: "Everyone" },
                  { id: "followers", label: "Followers" },
                  { id: "none", label: "Nobody" },
                ] as const).map((opt) => (
                  <button key={opt.id} type="button" role="radio" aria-checked={me.dmPolicy === opt.id}
                    disabled={setDmPolicy.isPending}
                    onClick={() => setDmPolicy.mutate(opt.id)}
                    className={`rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition-colors ${me.dmPolicy === opt.id ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--on-accent)]" : "border-[var(--border)] bg-[var(--surface)] text-[var(--dim)] hover:text-[var(--text)]"}`}>
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <label htmlFor="settings-online" className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <input id="settings-online" type="checkbox" checked={me.showOnline}
                disabled={toggleOnline.isPending}
                onChange={(e) => toggleOnline.mutate(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]" />
              <span className="min-w-0 text-xs leading-relaxed">
                <span className="block font-semibold text-[var(--text)]">Show online status</span>
                <span className="block text-[var(--dim)]">
                  Displays a green online dot on your avatar in profiles and chats. Turn off to appear offline.
                </span>
              </span>
            </label>

            <label htmlFor="settings-hide-search" className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-3">
              <input id="settings-hide-search" type="checkbox" checked={me.hideFromSearch}
                disabled={toggleHideFromSearch.isPending}
                onChange={(e) => toggleHideFromSearch.mutate(e.target.checked)}
                className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]" />
              <span className="min-w-0 text-xs leading-relaxed">
                <span className="block font-semibold text-[var(--text)]">Hide my profile from search</span>
                <span className="block text-[var(--dim)]">
                  Adds <code className="font-mono">noindex, nofollow</code> to your profile page so search engines won&apos;t index your @username history. Boards and threads stay public.
                </span>
              </span>
            </label>
          </div>
        </section>
      )}

      {/* Appearance & Preferences */}
      <section className="rounded-xl border border-[var(--border)] bg-[var(--surface)] p-4">
        <h2 className="text-xs font-bold uppercase tracking-wider text-[var(--dim)]">Appearance &amp; Preferences</h2>
        <div className="mt-3 divide-y divide-[var(--border)]/70">
          <div className="flex items-center justify-between gap-3 pb-3">
            <div>
              <p className="text-sm font-semibold">OLED Dark mode</p>
              <p className="text-xs text-[var(--dim)]">True-black background with high-contrast forest accents.</p>
            </div>
            <button type="button" role="switch" aria-checked={oled} aria-label="OLED Dark mode"
              onClick={() => setOled(!oled)}
              className="inline-flex shrink-0 items-center gap-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-2.5 py-1.5 text-xs font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface2)]">
              <span className={`inline-flex h-5 w-9 items-center rounded-full p-0.5 transition-colors ${oled ? "bg-[var(--accent)]" : "bg-[var(--border)]"}`}>
                <span className={`h-4 w-4 rounded-full bg-white shadow-xs transition-transform ${oled ? "translate-x-4" : "translate-x-0"}`} />
              </span>
              <span>{oled ? "On" : "Off"}</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 py-3">
            <div>
              <p className="text-sm font-semibold">Feed density</p>
              <p className="text-xs text-[var(--dim)]">Compact hides body previews in the feed for faster scanning.</p>
            </div>
            <div className="inline-flex rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5" role="group" aria-label="Feed density">
              <button type="button" onClick={() => setCompact(false)} aria-pressed={!compact}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${!compact ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
                Comfortable
              </button>
              <button type="button" onClick={() => setCompact(true)} aria-pressed={compact}
                className={`rounded-md px-3 py-1 text-xs font-semibold transition-colors ${compact ? "bg-[var(--accent)] text-[var(--on-accent)]" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
                Compact
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3">
            <div>
              <p className="text-sm font-semibold">Default feed sort</p>
              <p className="text-xs text-[var(--dim)]">How the main feed is ordered when you open Banyan.</p>
            </div>
            <SortBar sort={defaultSort} setSort={setDefaultSort} />
          </div>
        </div>
      </section>
    </div>
  );
}
export default SettingsView;
