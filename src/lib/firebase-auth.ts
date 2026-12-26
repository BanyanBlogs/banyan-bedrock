import { getApps, initializeApp, type FirebaseApp } from "firebase/app";
import { getAuth, GoogleAuthProvider, signInWithPopup, signOut, type Auth } from "firebase/auth";
import firebaseConfig from "../../firebase-applet-config.json";
import { apiMode } from "../api";

const POPUP_FALLBACK_CODES = new Set([
  "auth/popup-blocked",
  "auth/popup-closed-by-user",
  "auth/cancelled-popup-request",
  "auth/unauthorized-domain",
]);

export const isGoogleAuthAvailable =
  apiMode === "http" &&
  Boolean(firebaseConfig?.apiKey && firebaseConfig?.authDomain && firebaseConfig?.projectId);

export function isEmbeddedFrame(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export function getStandaloneAuthUrl(): string {
  if (typeof window === "undefined") return "https://banyan-boards.cloud.run/";
  try {
    const url = new URL(window.location.href);
    if (url.hostname === "127.0.0.1") {
      url.hostname = "localhost";
    }
    return url.toString();
  } catch {
    return window.location.href;
  }
}

export class GooglePopupBlockedError extends Error {
  readonly code: string;
  readonly standaloneUrl: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "GooglePopupBlockedError";
    this.code = code;
    this.standaloneUrl = getStandaloneAuthUrl();
  }
}

let cachedApp: FirebaseApp | null = null;
let cachedAuth: Auth | null = null;

function resolveAuthDomain(): string {
  if (typeof window !== "undefined") {
    const host = window.location.hostname.toLowerCase();
    if (host === "banyan-boards.cloud.run") {
      return host;
    }
  }
  return firebaseConfig.authDomain;
}

function getFirebaseAuth(): Auth {
  if (cachedAuth) return cachedAuth;
  if (!isGoogleAuthAvailable) {
    throw new Error("Google Sign-In is not configured in this environment.");
  }
  const existing = getApps()[0];
  cachedApp = existing ?? initializeApp({
    apiKey: firebaseConfig.apiKey,
    authDomain: resolveAuthDomain(),
    projectId: firebaseConfig.projectId,
    storageBucket: firebaseConfig.storageBucket,
    messagingSenderId: firebaseConfig.messagingSenderId,
    appId: firebaseConfig.appId,
  });
  cachedAuth = getAuth(cachedApp);
  return cachedAuth;
}

export async function signInWithGooglePopup(): Promise<string> {
  if (typeof window !== "undefined" && window.location.hostname === "127.0.0.1") {
    const normalized = getStandaloneAuthUrl();
    if (!isEmbeddedFrame()) {
      window.location.replace(normalized);
      throw new GooglePopupBlockedError(
        "auth/unauthorized-domain",
        "Redirecting to localhost so Google Sign-In can complete…",
      );
    }
    throw new GooglePopupBlockedError(
      "auth/unauthorized-domain",
      "Open Banyan in a standalone browser tab to sign in with Google.",
    );
  }

  const auth = getFirebaseAuth();
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });

  try {
    const credential = await signInWithPopup(auth, provider);
    return await credential.user.getIdToken();
  } catch (err) {
    const code = typeof err === "object" && err !== null && "code" in err
      ? String((err as { code?: unknown }).code || "")
      : "";
    if (POPUP_FALLBACK_CODES.has(code)) {
      const msg =
        code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request"
          ? "The Google sign-in window was closed before finishing. Try again, or open Banyan directly in your browser."
          : code === "auth/unauthorized-domain"
            ? "This preview domain isn't authorized for Google Sign-In. Open Banyan directly in your browser to sign in."
            : "Your browser blocked the Google sign-in popup. Allow popups or open Banyan in a new tab.";
      throw new GooglePopupBlockedError(code, msg);
    }
    throw err;
  }
}

export async function signOutFirebase(): Promise<void> {
  if (!cachedAuth) return;
  try {
    await signOut(cachedAuth);
  } catch {
    // Ignore client-side Firebase sign-out failures; server session cookie is authoritative.
  }
}
