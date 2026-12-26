import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation } from "@tanstack/react-query";
import { Camera, Eye, EyeOff, FileText, Link2, Lock, Settings, X } from "lucide-react";
import { api } from "../api";
import {
  getStandaloneAuthUrl,
  GooglePopupBlockedError,
  isEmbeddedFrame,
  isGoogleAuthAvailable,
  signInWithGooglePopup,
} from "../lib/firebase-auth";
import { compressPostImage, formatFileSize } from "../lib/image-compress";
import {
  BANNER_PATTERNS, bannerStyle, COLOR_PRESETS, errMsg, FIELDS, inputCls, labelCls,
  type Ctx, type Profile,
} from "../app/shared";
import { Avatar } from "./ui";

function GoogleLogo() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.2-2.27H12v4.3h6.45a5.52 5.52 0 0 1-2.39 3.62v3h3.87c2.26-2.08 3.56-5.15 3.56-8.65z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.07 7.93-2.91l-3.87-3c-1.07.72-2.44 1.15-4.06 1.15-3.12 0-5.77-2.11-6.71-4.95H1.29v3.1A12 12 0 0 0 12 24z" />
      <path fill="#FBBC05" d="M5.29 14.29A7.2 7.2 0 0 1 4.91 12c0-.79.14-1.56.38-2.29v-3.1H1.29A12 12 0 0 0 0 12c0 1.94.46 3.77 1.29 5.39l4-3.1z" />
      <path fill="#EA4335" d="M12 4.76c1.76 0 3.34.61 4.59 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.61l4 3.1c.94-2.84 3.59-4.95 6.71-4.95z" />
    </svg>
  );
}

export type PhotoChoice =
  | { kind: "keep"; previewUrl: string | null }
  | { kind: "remove"; previewUrl: null }
  | { kind: "new"; previewUrl: string; dataBase64: string; mimeType: string };

// Drag-to-position + zoom square cropper for profile photos.
// Renders the crop to a canvas and hands back JPEG bytes.
export function ImageCropper({ src, aspect, outW, outH, title, onCancel, onDone }: {
  src: string; aspect: number; outW: number; outH: number; title: string;
  onCancel: () => void;
  onDone: (img: { dataBase64: string; mimeType: string; previewUrl: string }) => void;
}) {
  const boxRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 320, h: 320 / aspect });
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const [zoom, setZoom] = useState(1);
  const [off, setOff] = useState({ x: 0, y: 0 });
  const drag = useRef<{ px: number; py: number; ox: number; oy: number } | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setBox({ w, h: w / aspect });
    };
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, [aspect]);

  const baseScale = natural ? Math.max(box.w / natural.w, box.h / natural.h) : 1;
  const scale = baseScale * zoom;
  const dispW = natural ? natural.w * scale : box.w;
  const dispH = natural ? natural.h * scale : box.h;
  const clamp = (x: number, y: number, w = dispW, h = dispH) => ({
    x: Math.min(0, Math.max(box.w - w, x)),
    y: Math.min(0, Math.max(box.h - h, y)),
  });

  const onImgLoad = (img: HTMLImageElement) => {
    const w = img.naturalWidth, h = img.naturalHeight;
    setNatural({ w, h });
    const s = Math.max(box.w / w, box.h / h);
    setOff({ x: (box.w - w * s) / 2, y: (box.h - h * s) / 2 });
  };

  const applyZoom = (z: number) => {
    if (!natural) { setZoom(z); return; }
    const s = baseScale * z;
    const w = natural.w * s, h = natural.h * s;
    // Keep the center of the crop fixed while zooming.
    const cx = (box.w / 2 - off.x) / scale;
    const cy = (box.h / 2 - off.y) / scale;
    setZoom(z);
    setOff(clamp(box.w / 2 - cx * s, box.h / 2 - cy * s, w, h));
  };

  const finish = () => {
    if (!natural) return;
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = outW; canvas.height = outH;
      const g = canvas.getContext("2d");
      if (!g) { setError("Couldn't crop that photo. Try another."); return; }
      g.drawImage(img, -off.x / scale, -off.y / scale, box.w / scale, box.h / scale, 0, 0, outW, outH);
      const dataUrl = canvas.toDataURL("image/jpeg", 0.87);
      onDone({
        dataBase64: dataUrl.replace(/^data:image\/jpeg;base64,/, ""),
        mimeType: "image/jpeg",
        previewUrl: dataUrl,
      });
    };
    img.onerror = () => setError("Couldn't read that photo. Try another.");
    img.src = src;
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-end justify-center bg-black/60 sm:items-center" role="dialog" aria-modal="true" aria-label={title}>
      <div className="w-full max-w-lg rounded-t-2xl border border-[var(--border)] bg-[var(--surface)] p-5 pb-safe shadow-xl sm:rounded-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="font-serif-display text-2xl font-bold">{title}</h2>
          <button type="button" onClick={onCancel} aria-label="Cancel cropping" className="flex h-10 w-10 items-center justify-center rounded-full bg-[var(--surface2)]">
            <X size={19} aria-hidden />
          </button>
        </div>
        <p className="mb-3 text-sm text-[var(--dim)]">Drag to position, use the slider to zoom.</p>
        <div
          ref={boxRef}
          className="relative w-full touch-none select-none overflow-hidden rounded-2xl bg-black"
          style={{ height: box.h }}
          onPointerDown={(e) => {
            (e.target as HTMLElement).setPointerCapture(e.pointerId);
            drag.current = { px: e.clientX, py: e.clientY, ox: off.x, oy: off.y };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d) return;
            setOff(clamp(d.ox + (e.clientX - d.px), d.oy + (e.clientY - d.py)));
          }}
          onPointerUp={() => { drag.current = null; }}
          onPointerCancel={() => { drag.current = null; }}
        >
          <img
            src={src}
            alt=""
            draggable={false}
            onLoad={(e) => onImgLoad(e.currentTarget)}
            onError={() => setError("Couldn't read that photo. Try a JPEG or PNG.")}
            className="absolute max-w-none"
            style={{ width: dispW, height: dispH, left: off.x, top: off.y }}
          />
          <div aria-hidden className={`pointer-events-none absolute inset-0 border-2 border-white/70 ${aspect === 1 ? "rounded-[32%]" : "rounded-2xl"}`} />
        </div>
        <label className="mt-4 flex items-center gap-3 text-sm font-semibold">
          Zoom
          <input
            type="range" min={1} max={3} step={0.01} value={zoom}
            aria-label="Zoom photo"
            onChange={(e) => applyZoom(Number(e.target.value))}
            className="min-h-11 flex-1 accent-[var(--accent)]"
          />
        </label>
        {error && <p className="mt-2 text-sm font-medium text-[var(--danger)]">{error}</p>}
        <div className="mt-3 flex gap-2 pb-4">
          <button type="button" onClick={onCancel} className="rounded-lg border border-[var(--border)] px-4 py-2 text-sm font-semibold hover:bg-[var(--surface2)]">Cancel</button>
          <button type="button" disabled={!natural} onClick={finish} className="flex-1 rounded-lg bg-[var(--accent)] py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
            Use photo
          </button>
        </div>
      </div>
    </div>
  );
}

export function ProfileForm({ ctx, hasAccounts, onOpenSettings, onDone }: {
  ctx: Ctx; hasAccounts: boolean; onOpenSettings: () => void; onDone: (handle: string | null) => void;
}) {
  const me = ctx.me;
  const [mode, setMode] = useState<"signin" | "signup">(hasAccounts ? "signin" : "signup");
  const [name, setName] = useState(me?.name ?? "");
  const [handle, setHandle] = useState(me?.handle ?? "");
  const [contact, setContact] = useState(me?.contact ?? "");
  const [password, setPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [bio, setBio] = useState(me?.bio ?? "");
  const [location, setLocation] = useState(me?.location ?? "");
  const [theme, setTheme] = useState(
    COLOR_PRESETS.some((p) => p.id === me?.theme) ? (me?.theme ?? "canopy") : "canopy",
  );
  const accent = COLOR_PRESETS.find((p) => p.id === theme)?.accent ?? "#1e5c3a";
  const [pattern, setPattern] = useState(
    BANNER_PATTERNS.some((b) => b.id === me?.pattern) ? (me?.pattern ?? "roots") : "roots",
  );
  const [avatar, setAvatar] = useState<PhotoChoice>({ kind: "keep", previewUrl: me?.avatarUrl ?? null });
  const [banner, setBanner] = useState<PhotoChoice>({ kind: "keep", previewUrl: me?.bannerUrl ?? null });
  const [cropping, setCropping] = useState<{ kind: "avatar" | "banner"; src: string } | null>(null);
  const [error, setError] = useState("");
  const [standaloneAuthUrl, setStandaloneAuthUrl] = useState<string | null>(null);
  const avatarInput = useRef<HTMLInputElement>(null);
  const bannerInput = useRef<HTMLInputElement>(null);

  const googleMut = useMutation({
    mutationFn: async () => {
      const idToken = await signInWithGooglePopup();
      return api.signInWithGoogle({ idToken, importAvatar: false });
    },
    onSuccess: (r) => {
      setStandaloneAuthUrl(null);
      ctx.notify(r.isNew ? `Welcome, @${r.profile.handle}.` : `Signed in as @${r.profile.handle}.`);
      onDone(r.profile.handle);
    },
    onError: (e) => {
      if (e instanceof GooglePopupBlockedError) {
        setStandaloneAuthUrl(e.standaloneUrl);
        setError(e.message);
      } else {
        setError(errMsg(e));
      }
    },
  });

  const signInMut = useMutation({
    mutationFn: () => api.signIn({ handle: handle.trim().toLowerCase(), password }),
    onSuccess: (r) => { ctx.notify(`Signed in as @${r.profile.handle}.`); onDone(r.profile.handle); },
    onError: (e) => setError(errMsg(e)),
  });

  const save = useMutation({
    mutationFn: () => api.saveProfile({
      handle: handle.trim().toLowerCase(),
      name: name.trim(),
      contact: me ? undefined : contact.trim(),
      bio: me ? bio.trim() : "",
      location: me ? location.trim() : "",
      theme: theme as "canopy" | "bark" | "marigold" | "dusk" | "river" | "clay" | "moss",
      pattern: pattern as "roots" | "canopy" | "rings" | "plain",
      password: me ? undefined : (password || undefined),
      hideFromSearch: me?.hideFromSearch ?? true,
      avatar: avatar.kind === "keep" ? undefined
        : avatar.kind === "remove" ? null
        : { dataBase64: avatar.dataBase64, mimeType: avatar.mimeType },
      banner: banner.kind === "keep" ? undefined
        : banner.kind === "remove" ? null
        : { dataBase64: banner.dataBase64, mimeType: banner.mimeType },
    }),
    onSuccess: (r) => { ctx.notify(me ? "Profile saved." : `Welcome, @${r.profile.handle}.`); onDone(r.profile.handle); },
    onError: (e) => setError(errMsg(e)),
  });

  const pickPhoto = (kind: "avatar" | "banner", file: File | undefined) => {
    if (!file) return;
    if (file.size > 12_000_000) { setError("That photo is over 12 MB. Pick a smaller one."); return; }
    setError("");
    setCropping({ kind, src: URL.createObjectURL(file) });
  };

  // Signed-out: minimal, clean Sign in / Sign up sheet
  if (!me) {
    const submitAuth = (e: FormEvent) => {
      e.preventDefault();
      if (mode === "signin") {
        if (!handle.trim()) { setError("Enter your username, email, or phone."); return; }
        if (!password) { setError("Enter your password."); return; }
        setError("");
        signInMut.mutate();
        return;
      }
      const cleanHandle = handle.trim().toLowerCase();
      if (!name.trim()) { setError("Enter a display name."); return; }
      if (!/^[a-z0-9_]{3,24}$/.test(cleanHandle)) {
        setError("Usernames are 3–24 lowercase letters, numbers, or underscores.");
        return;
      }
      if (!contact.trim()) { setError("Enter an email address or phone number."); return; }
      if (password.length < 8) { setError("Password must be at least 8 characters."); return; }
      setError("");
      save.mutate();
    };

    const busy = signInMut.isPending || save.isPending || googleMut.isPending;
    const embedded = isEmbeddedFrame();
    const fallbackHref = standaloneAuthUrl ?? (embedded ? getStandaloneAuthUrl() : null);

    return (
      <form className="space-y-3.5" onSubmit={submitAuth}>
        {isGoogleAuthAvailable && (
          <div className="space-y-2.5">
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setError("");
                googleMut.mutate();
              }}
              className="flex w-full items-center justify-center gap-2.5 rounded-lg border border-[var(--border)] bg-[var(--bg)] px-4 py-2.5 text-sm font-semibold text-[var(--text)] transition-colors hover:bg-[var(--surface2)] disabled:opacity-60"
            >
              <GoogleLogo />
              <span>{googleMut.isPending ? "Connecting to Google…" : "Continue with Google"}</span>
            </button>

            {fallbackHref && (
              <p className="text-center text-xs text-[var(--dim)]">
                Popup blocked or inside a preview?{" "}
                <a
                  href={fallbackHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-semibold text-[var(--accent)] underline"
                >
                  Open in Browser to Sign In
                </a>
              </p>
            )}

            <div className="flex items-center gap-2.5 text-[11px] font-medium uppercase tracking-wider text-[var(--dim)]">
              <span className="h-px flex-1 bg-[var(--border)]" aria-hidden />
              <span>or</span>
              <span className="h-px flex-1 bg-[var(--border)]" aria-hidden />
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 rounded-lg border border-[var(--border)] bg-[var(--bg)] p-0.5" role="tablist" aria-label="Account mode">
          <button type="button" role="tab" aria-selected={mode === "signin"}
            onClick={() => { setMode("signin"); setError(""); }}
            className={`rounded-md py-1.5 text-sm font-semibold transition-colors ${mode === "signin" ? "bg-[var(--surface)] text-[var(--text)] shadow-xs" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
            Sign in
          </button>
          <button type="button" role="tab" aria-selected={mode === "signup"}
            onClick={() => { setMode("signup"); setError(""); }}
            className={`rounded-md py-1.5 text-sm font-semibold transition-colors ${mode === "signup" ? "bg-[var(--surface)] text-[var(--text)] shadow-xs" : "text-[var(--dim)] hover:text-[var(--text)]"}`}>
            Sign up
          </button>
        </div>

        {mode === "signup" && (
          <div>
            <label htmlFor="pf-name" className={labelCls}>Display name</label>
            <input id="pf-name" value={name} onChange={(e) => setName(e.target.value)} {...FIELDS.saveProfile.name}
              className={inputCls} placeholder="Alex Rivera" autoComplete="name" />
          </div>
        )}

        <div>
          <label htmlFor="pf-handle" className={labelCls}>{mode === "signin" ? "Username, email, or phone" : "Username"}</label>
          {mode === "signup" ? (
            <div className="mt-1 flex items-center rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 focus-within:border-[var(--accent)]">
              <span className="select-none text-sm font-semibold text-[var(--dim)]">@</span>
              <input id="pf-handle" value={handle} onChange={(e) => setHandle(e.target.value.replace(/^@/, ""))} {...FIELDS.saveProfile.handle}
                className="min-w-0 flex-1 bg-transparent py-2 pl-1 text-[16px] sm:text-sm focus:outline-none"
                placeholder="username" autoCapitalize="none" autoComplete="username" autoCorrect="off" spellCheck={false} />
            </div>
          ) : (
            <input id="pf-handle" value={handle} onChange={(e) => setHandle(e.target.value)}
              className={inputCls} placeholder="@username, email, or phone"
              autoCapitalize="none" autoComplete="username" autoCorrect="off" spellCheck={false} />
          )}
        </div>

        {mode === "signup" && (
          <div>
            <label htmlFor="pf-contact" className={labelCls}>Email or phone</label>
            <input id="pf-contact" value={contact} onChange={(e) => setContact(e.target.value)}
              className={inputCls} placeholder="you@example.com or (555) 555-0199" autoComplete="email" />
            <p className="mt-1 text-[11px] text-[var(--dim)]">Kept private — never shown on your public profile.</p>
          </div>
        )}

        <div>
          <label htmlFor="pf-password" className={labelCls}>Password</label>
          <div className="relative mt-1">
            <input id="pf-password" type={showPassword ? "text" : "password"} value={password} onChange={(e) => setPassword(e.target.value)}
              className="w-full rounded-lg border border-[var(--border)] bg-[var(--bg)] py-2 pl-3 pr-10 text-sm focus:border-[var(--accent)] focus:outline-none"
              placeholder={mode === "signin" ? "Your password" : "At least 8 characters"}
              autoComplete={mode === "signin" ? "current-password" : "new-password"} />
            <button type="button" onClick={() => setShowPassword((v) => !v)}
              aria-label={showPassword ? "Hide password" : "Show password"} aria-pressed={showPassword}
              className="absolute inset-y-0 right-1 flex w-8 items-center justify-center rounded-md text-[var(--dim)] hover:text-[var(--text)]">
              {showPassword ? <EyeOff size={16} aria-hidden /> : <Eye size={16} aria-hidden />}
            </button>
          </div>
        </div>

        {error && <p className="rounded-lg bg-[var(--danger)]/10 px-3 py-2 text-xs font-medium text-[var(--danger)]">{error}</p>}

        <button type="submit" disabled={busy}
          className="w-full rounded-lg bg-[var(--accent)] py-2.5 text-sm font-semibold text-[var(--on-accent)] transition-opacity hover:opacity-90">
          {busy ? (mode === "signin" ? "Signing in…" : "Creating account…") : (mode === "signin" ? "Sign in" : "Create account")}
        </button>

        <p className="text-center text-xs text-[var(--dim)]">
          {mode === "signin" ? (
            <>New to Banyan? <button type="button" onClick={() => { setMode("signup"); setError(""); }} className="font-semibold text-[var(--accent)] hover:underline">Create an account</button></>
          ) : (
            <>Already have an account? <button type="button" onClick={() => { setMode("signin"); setError(""); }} className="font-semibold text-[var(--accent)] hover:underline">Sign in</button></>
          )}
        </p>
      </form>
    );
  }

  // Signed-in: clean single-page Edit Profile sheet (public identity only)
  const preview: Profile = {
    id: me.id, handle: handle || me.handle, name: name || me.name, bio, location,
    contact: me.contact,
    theme, accent, pattern, avatarUrl: avatar.previewUrl,
    bannerUrl: banner.previewUrl,
    hideFromSearch: me.hideFromSearch,
    activityVisibility: me.activityVisibility,
    dmPolicy: me.dmPolicy,
    showOnline: me.showOnline,
    followerCount: me.followerCount,
    followingCount: me.followingCount,
    isSpaceOwner: me.isSpaceOwner, createdAt: me.createdAt,
    threadCount: me.threadCount, commentCount: me.commentCount,
  };

  const submitEdit = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) { setError("Enter a display name."); return; }
    if (!/^[a-z0-9_]{3,24}$/.test(handle.trim().toLowerCase())) {
      setError("Usernames are 3–24 lowercase letters, numbers, or underscores.");
      return;
    }
    setError("");
    save.mutate();
  };

  return (
    <form className="space-y-3.5" onSubmit={submitEdit}>
      <div className="overflow-hidden rounded-xl border border-[var(--border)] bg-[var(--bg)]">
        <div className="relative">
          {banner.previewUrl ? (
            <img src={banner.previewUrl} alt="" aria-hidden className="h-20 w-full object-cover" />
          ) : (
            <div className="h-16 w-full" style={bannerStyle(accent, pattern)} aria-hidden />
          )}
          <div className="absolute right-2 top-2 flex items-center gap-1">
            <button type="button" onClick={() => bannerInput.current?.click()}
              className="inline-flex items-center gap-1 rounded-md bg-black/60 px-2 py-1 text-[11px] font-semibold text-white backdrop-blur-xs hover:bg-black/75">
              <Camera size={12} aria-hidden /> {banner.previewUrl ? "Change banner" : "Banner photo"}
            </button>
            {banner.previewUrl && (
              <button type="button" onClick={() => setBanner({ kind: "remove", previewUrl: null })}
                aria-label="Remove banner photo"
                className="flex h-6 w-6 items-center justify-center rounded-md bg-black/60 text-white backdrop-blur-xs hover:bg-black/75">
                <X size={12} aria-hidden />
              </button>
            )}
          </div>
        </div>
        <div className="flex items-center gap-3 px-3 pb-3 pt-2">
          <button type="button" onClick={() => avatarInput.current?.click()}
            aria-label={avatar.previewUrl ? "Change profile photo" : "Add profile photo"}
            className="relative -mt-7 shrink-0 rounded-[32%] ring-3 ring-[var(--bg)]">
            <Avatar profile={preview} size={48} />
            <span aria-hidden className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border-2 border-[var(--bg)] bg-[var(--accent)] text-[var(--on-accent)]">
              <Camera size={11} aria-hidden />
            </span>
          </button>
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-bold">{preview.name}</p>
            <p className="truncate text-xs" style={{ color: accent }}>@{preview.handle}</p>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button type="button" onClick={() => avatarInput.current?.click()}
              className="rounded-lg border border-[var(--border)] bg-[var(--surface)] px-2.5 py-1 text-xs font-semibold hover:bg-[var(--surface2)]">
              {avatar.previewUrl ? "Change" : "Photo"}
            </button>
            {avatar.previewUrl && (
              <button type="button" onClick={() => setAvatar({ kind: "remove", previewUrl: null })}
                className="rounded-lg px-2 py-1 text-xs font-semibold text-[var(--dim)] hover:bg-[var(--surface2)] hover:text-[var(--danger)]">
                Remove
              </button>
            )}
          </div>
        </div>
      </div>
      <input ref={avatarInput} type="file" accept="image/*" className="sr-only" aria-label="Choose a profile photo"
        onChange={(e) => { pickPhoto("avatar", e.target.files?.[0]); e.target.value = ""; }} />
      <input ref={bannerInput} type="file" accept="image/*" className="sr-only" aria-label="Choose a banner photo"
        onChange={(e) => { pickPhoto("banner", e.target.files?.[0]); e.target.value = ""; }} />

      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <label htmlFor="pf-name" className={labelCls}>Display name</label>
          <input id="pf-name" value={name} onChange={(e) => setName(e.target.value)} {...FIELDS.saveProfile.name} className={inputCls} autoComplete="off" />
        </div>
        <div>
          <label htmlFor="pf-handle" className={labelCls}>Username</label>
          <div className="mt-1 flex items-center rounded-lg border border-[var(--border)] bg-[var(--bg)] px-3 focus-within:border-[var(--accent)]">
            <span className="select-none text-sm font-semibold text-[var(--dim)]">@</span>
            <input id="pf-handle" value={handle} onChange={(e) => setHandle(e.target.value.replace(/^@/, ""))} {...FIELDS.saveProfile.handle}
              className="min-w-0 flex-1 bg-transparent py-2 pl-1 text-sm focus:outline-none" autoCapitalize="none" autoComplete="off" autoCorrect="off" spellCheck={false} />
          </div>
        </div>
      </div>

      <div>
        <label htmlFor="pf-bio" className={labelCls}>Bio</label>
        <textarea id="pf-bio" value={bio} onChange={(e) => setBio(e.target.value)} rows={3} {...FIELDS.saveProfile.bio} className={inputCls} placeholder="A line about you (optional)" />
      </div>

      <div>
        <label htmlFor="pf-location" className={labelCls}>Location</label>
        <input id="pf-location" value={location} onChange={(e) => setLocation(e.target.value)} {...FIELDS.saveProfile.location} className={inputCls} placeholder="City, state (optional)" autoComplete="off" />
      </div>

      <fieldset>
        <legend className={labelCls}>Banner pattern <span className="font-normal text-[var(--dim)]">(or upload a banner photo above)</span></legend>
        <div className="mt-1.5 grid grid-cols-4 gap-1.5">
          {BANNER_PATTERNS.map((bp) => {
            const active = !banner.previewUrl && pattern === bp.id;
            return (
              <button key={bp.id} type="button" aria-pressed={active}
                onClick={() => { setPattern(bp.id); if (banner.previewUrl) setBanner({ kind: "remove", previewUrl: null }); }}
                className={`overflow-hidden rounded-lg border text-center transition-colors ${active ? "border-[var(--text)] ring-1 ring-[var(--text)]" : "border-[var(--border)] hover:border-[var(--accent)]/60"}`}>
                <span aria-hidden className="block h-6 w-full" style={bannerStyle(accent, bp.id)} />
                <span className="block py-1 text-[11px] font-semibold">{bp.label}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      <fieldset>
        <legend className={labelCls}>Profile color</legend>
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {COLOR_PRESETS.map((p) => (
            <button key={p.id} type="button" aria-pressed={theme === p.id}
              onClick={() => setTheme(p.id)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-semibold transition-colors ${theme === p.id ? "border-[var(--text)] bg-[var(--surface2)]" : "border-[var(--border)] hover:bg-[var(--surface2)]/60"}`}>
              <span aria-hidden className="h-3 w-3 rounded-full" style={{ background: p.accent }} /> {p.label}
            </button>
          ))}
        </div>
      </fieldset>

      {error && <p className="rounded-lg bg-[var(--danger)]/10 px-3 py-2 text-xs font-medium text-[var(--danger)]">{error}</p>}

      <div className="flex items-center justify-between gap-2 pt-1">
        <button type="button" onClick={onOpenSettings}
          className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--dim)] hover:text-[var(--accent)]">
          <Settings size={13} aria-hidden /> Password &amp; privacy
        </button>
        <button type="submit" disabled={save.isPending}
          className="rounded-lg bg-[var(--accent)] px-5 py-2 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
          {save.isPending ? "Saving…" : "Save changes"}
        </button>
      </div>

      {cropping && (
        <ImageCropper
          src={cropping.src}
          aspect={cropping.kind === "banner" ? 3 : 1}
          outW={cropping.kind === "banner" ? 1200 : 512}
          outH={cropping.kind === "banner" ? 400 : 512}
          title={cropping.kind === "banner" ? "Crop banner photo" : "Crop profile photo"}
          onCancel={() => { URL.revokeObjectURL(cropping.src); setCropping(null); }}
          onDone={(img) => {
            if (cropping.kind === "banner") setBanner({ kind: "new", ...img });
            else setAvatar({ kind: "new", ...img });
            URL.revokeObjectURL(cropping.src);
            setCropping(null);
          }}
        />
      )}
    </form>
  );
}

export function BranchForm({ ctx, onDone }: { ctx: Ctx; onDone: (slug: string) => void }) {
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [description, setDescription] = useState("");
  const [rules, setRules] = useState("");
  const [accent, setAccent] = useState("#1e5c3a");
  const [error, setError] = useState("");
  const create = useMutation({
    mutationFn: () => api.createBranch({
      slug: slug.trim().toLowerCase(), name: name.trim(),
      description: description.trim(), rules: rules.trim(), accent, nsfw: false,
    }),
    onSuccess: (r) => { ctx.notify(`b/${r.branch.slug} created.`); onDone(r.branch.slug); },
    onError: (e) => setError(errMsg(e)),
  });
  return (
    <form className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      if (name.trim().length < 2) { setError("Give the board a name."); return; }
      if (!/^[a-z0-9]{2,32}$/.test(slug.trim().toLowerCase())) { setError("The address is 2–32 lowercase letters and numbers, no spaces."); return; }
      setError(""); create.mutate();
    }}>
      <div>
        <label htmlFor="bf-name" className={labelCls}>Board name</label>
        <input id="bf-name" value={name} {...FIELDS.createBranch.name} className={inputCls} placeholder="Las Vegas Food"
          onChange={(e) => {
            setName(e.target.value);
            if (!slug) setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 32));
          }} />
      </div>
      <div>
        <label htmlFor="bf-slug" className={labelCls}>Address</label>
        <div className="mt-1 flex items-center gap-1 rounded-2xl border border-[var(--border)] bg-[var(--bg)] px-3.5">
          <span className="font-bold" style={{ color: accent }}>b/</span>
          <input id="bf-slug" value={slug} {...FIELDS.createBranch.slug} autoCapitalize="none" placeholder="lasvegasfood"
            onChange={(e) => setSlug(e.target.value.replace(/^b\//, ""))}
            className="min-w-0 flex-1 bg-transparent py-2.5 outline-none" />
        </div>
      </div>
      <div>
        <label htmlFor="bf-desc" className={labelCls}>What is it about?</label>
        <textarea id="bf-desc" value={description} onChange={(e) => setDescription(e.target.value)} rows={2} {...FIELDS.createBranch.description}
          className={inputCls} placeholder="What people post about here" />
      </div>
      <div>
        <label htmlFor="bf-rules" className={labelCls}>Rules</label>
        <textarea id="bf-rules" value={rules} onChange={(e) => setRules(e.target.value)} rows={3} {...FIELDS.createBranch.rules}
          className={inputCls} placeholder="Rules for this board" />
      </div>
      <div className="flex items-center gap-3">
        <label htmlFor="bf-accent" className={labelCls}>Color</label>
        <input id="bf-accent" type="color" value={accent} onChange={(e) => setAccent(e.target.value)}
          className="h-10 w-14 rounded-lg border border-[var(--border)] bg-transparent" />
      </div>
      {error && <p className="text-sm font-medium text-[var(--danger)]">{error}</p>}
      <button type="submit" disabled={create.isPending} className="w-full rounded-lg bg-[var(--accent)] py-2.5 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90">
        {create.isPending ? "Creating…" : "Create board"}
      </button>
    </form>
  );
}

export function ThreadForm({ ctx, initialBranch, draftId, initialTitle, initialBody, initialLinkUrl, onSaveDraft, onDone }: {
  ctx: Ctx; initialBranch?: string; draftId?: string; initialTitle?: string; initialBody?: string; initialLinkUrl?: string;
  onSaveDraft: (draft: { id: string; branchSlug: string; title: string; body: string; linkUrl: string }) => void;
  onDone: (id: number, branchSlug: string, usedDraftId?: string) => void;
}) {
  const defaultBranch =
    initialBranch ??
    ctx.branches.find((b) => b.joined)?.slug ??
    ctx.branches.find((b) => b.slug === "general")?.slug ??
    ctx.branches[0]?.slug ??
    "";
  const [branchSlug, setBranchSlug] = useState(defaultBranch);
  const [flairId, setFlairId] = useState<string | null>(null);
  const [title, setTitle] = useState(initialTitle ?? "");
  const [body, setBody] = useState(initialBody ?? "");
  const [linkUrl, setLinkUrl] = useState(initialLinkUrl ?? "");
  const [aiLabeled, setAiLabeled] = useState(false);
  const [image, setImage] = useState<{ dataBase64: string; mimeType: string; compressedBytes: number } | null>(null);
  const [preview, setPreview] = useState<string | null>(null);
  const [compressing, setCompressing] = useState(false);
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const selectedBranch = useMemo(
    () => (branchSlug === "@me" ? null : (ctx.branches.find((b) => b.slug === branchSlug) ?? null)),
    [ctx.branches, branchSlug],
  );
  const availableFlairs = selectedBranch?.flairs ?? [];
  const create = useMutation({
    mutationFn: () => api.createThread({
      branchSlug, title: title.trim(), body: body.trim(),
      linkUrl: linkUrl.trim() || undefined,
      nsfw: false,
      aiLabeled,
      flairId: availableFlairs.some((f) => f.id === flairId) ? flairId : null,
      image: image ? { dataBase64: image.dataBase64, mimeType: image.mimeType } : undefined,
    }),
    onSuccess: (r) => { ctx.notify("Posted."); onDone(r.id, branchSlug, draftId); },
    onError: (e) => setError(errMsg(e)),
  });
  const pickImage = async (file: File | undefined) => {
    if (!file) return;
    setError("");
    setCompressing(true);
    try {
      const compressed = await compressPostImage(file);
      setImage({
        dataBase64: compressed.dataBase64,
        mimeType: compressed.mimeType,
        compressedBytes: compressed.compressedBytes,
      });
      setPreview(compressed.previewUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Couldn't read that image.");
    } finally {
      setCompressing(false);
    }
  };
  const joinedFirst = useMemo(
    () => [...ctx.branches].sort((a, b) => Number(b.joined) - Number(a.joined)),
    [ctx.branches],
  );
  return (
    <form className="space-y-4" onSubmit={(e) => {
      e.preventDefault();
      if (compressing) return;
      if (!branchSlug) { setError("Pick a board."); return; }
      if (title.trim().length < 3) { setError("Add a title (at least 3 characters)."); return; }
      setError(""); create.mutate();
    }}>
      <div>
        <label htmlFor="tf-branch" className={labelCls}>Post to</label>
        <select id="tf-branch" value={branchSlug} onChange={(e) => { setBranchSlug(e.target.value); setFlairId(null); }} className={inputCls}>
          {ctx.me && (
            <option value="@me">@{ctx.me.handle} — Your profile</option>
          )}
          {joinedFirst.map((b) => (
            <option key={b.id} value={b.slug}>b/{b.slug} — {b.name}{b.joined ? " (joined)" : ""}</option>
          ))}
        </select>
      </div>
      {availableFlairs.length > 0 && (
        <div>
          <span className={labelCls}>Flair <span className="font-normal text-[var(--dim)]">(optional)</span></span>
          <div className="mt-1.5 flex flex-wrap gap-1.5" role="group" aria-label="Post flair">
            {availableFlairs.map((flair) => {
              const active = flairId === flair.id;
              return (
                <button
                  key={flair.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFlairId(active ? null : flair.id)}
                  className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-semibold transition-colors ${active ? "border-transparent text-white shadow-xs" : "border-[var(--border)] bg-[var(--bg)] text-[var(--text)] hover:border-[var(--accent)]/60"}`}
                  style={active ? { backgroundColor: flair.color } : undefined}
                >
                  {!active && <span aria-hidden className="h-2 w-2 rounded-full" style={{ backgroundColor: flair.color }} />}
                  {flair.label}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <div>
        <label htmlFor="tf-title" className={labelCls}>Title</label>
        <input id="tf-title" value={title} onChange={(e) => setTitle(e.target.value)} {...FIELDS.createThread.title}
          className={inputCls} placeholder="Title" />
        <p className="mt-1 text-right text-xs text-[var(--dim)]">{title.length}/200</p>
      </div>
      <div>
        <label htmlFor="tf-body" className={labelCls}>Body <span className="font-normal text-[var(--dim)]">(optional — Markdown, #hashtags, @mentions supported)</span></label>
        <textarea id="tf-body" value={body} onChange={(e) => setBody(e.target.value)} rows={6} {...FIELDS.createThread.body}
          className={inputCls} placeholder="Write your post — **bold**, *italic*, `code`, > quote, #hashtags, @mentions" />
      </div>
      <div>
        <label htmlFor="tf-link" className={labelCls}>Link or video URL <span className="font-normal text-[var(--dim)]">(optional — YouTube, Vimeo, X, Threads, .mp4/.webm embed inline)</span></label>
        <input id="tf-link" value={linkUrl} onChange={(e) => setLinkUrl(e.target.value)} {...FIELDS.createThread.linkUrl}
          inputMode="url" className={inputCls} placeholder="https://…" />
      </div>
      <div>
        <span className={labelCls}>Image <span className="font-normal text-[var(--dim)]">(optional — auto-resized for fast upload)</span></span>
        <input ref={fileRef} type="file" accept="image/*" className="sr-only"
          aria-label="Attach an image"
          onChange={(e) => { void pickImage(e.target.files?.[0]); e.target.value = ""; }} />
        {preview ? (
          <div className="mt-2">
            <img src={preview} alt="Image you're attaching" className="max-h-56 w-full rounded-2xl object-cover" />
            <div className="mt-2 flex items-center justify-between gap-2">
              <button type="button" onClick={() => { setImage(null); setPreview(null); }}
                className="rounded-lg border border-[var(--border)] px-3 py-1 text-xs font-semibold hover:bg-[var(--surface2)]">Remove image</button>
              {image && (
                <span className="text-xs text-[var(--dim)]">
                  Ready · {formatFileSize(image.compressedBytes)}
                </span>
              )}
            </div>
          </div>
        ) : (
          <button type="button" disabled={compressing} onClick={() => fileRef.current?.click()}
            className="mt-1 w-full rounded-2xl border border-dashed border-[var(--border)] bg-[var(--bg)] py-4 font-semibold text-[var(--dim)] hover:border-[var(--accent)]/60 disabled:opacity-60">
            {compressing ? "Optimizing photo…" : "Attach a photo"}
          </button>
        )}
      </div>
      <div className="flex flex-wrap gap-x-5 gap-y-2">
        <label htmlFor="tf-ai" className="flex cursor-pointer items-center gap-2 text-sm">
          <input id="tf-ai" type="checkbox" checked={aiLabeled} onChange={(e) => setAiLabeled(e.target.checked)}
            className="h-4 w-4 accent-[var(--accent)]" />
          <span className="font-semibold">AI-assisted / AI-generated</span>
        </label>
      </div>
      {error && <p className="text-sm font-medium text-[var(--danger)]">{error}</p>}
      <div className="flex gap-2">
        <button type="button"
          disabled={!title.trim() && !body.trim() && !linkUrl.trim()}
          onClick={() => onSaveDraft({
            id: draftId ?? `draft-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
            branchSlug,
            title,
            body,
            linkUrl,
          })}
          className="rounded-lg border border-[var(--border)] px-4 py-2.5 text-sm font-semibold hover:bg-[var(--surface2)]">
          Save draft
        </button>
        <button type="submit" disabled={create.isPending || compressing} className="flex-1 rounded-lg bg-[var(--accent)] py-2.5 text-sm font-semibold text-[var(--on-accent)] hover:opacity-90 disabled:opacity-60">
          {compressing ? "Optimizing photo…" : create.isPending ? "Posting…" : branchSlug === "@me" ? "Post to your profile" : `Post to b/${branchSlug || "…"}`}
        </button>
      </div>
      <p className="text-center text-sm text-[var(--dim)]">Limit: 5 posts per hour.</p>
    </form>
  );
}
