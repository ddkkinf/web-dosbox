/* eslint-disable @typescript-eslint/no-explicit-any */

export interface GoogleUserProfile {
  email: string;
  name: string;
  picture?: string;
}

export interface GoogleAuthSession {
  accessToken: string;
  expiresAt: number;
  user: GoogleUserProfile | null;
}

const GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client";
const CLIENT_ID_STORAGE_KEY = "web-dosbox-google-client-id";
const AUTH_SESSION_STORAGE_KEY = "web-dosbox-google-auth-session";
const LOGIN_HINT_STORAGE_KEY = "web-dosbox-google-login-hint";
const DEFAULT_GOOGLE_CLIENT_ID =
  "270936574452-d6f286kfjpvtnk1dl8ab84c7jfi93e75.apps.googleusercontent.com";

// Non-sensitive scopes: no paid CASA audit required for public deployment.
// Each user only accesses files created/opened by this app inside their own Google Drive.
const GOOGLE_DRIVE_SCOPES = [
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
].join(" ");

let gisLoadPromise: Promise<void> | null = null;
let currentSession: GoogleAuthSession | null = restoreSessionFromStorage();

function restoreSessionFromStorage(): GoogleAuthSession | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.sessionStorage.getItem(AUTH_SESSION_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as GoogleAuthSession;
    if (!parsed?.accessToken || !parsed?.expiresAt) return null;
    if (Date.now() >= parsed.expiresAt - 15_000) {
      window.sessionStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function persistSessionToStorage(session: GoogleAuthSession | null): void {
  if (typeof window === "undefined") return;
  try {
    if (!session) {
      window.sessionStorage.removeItem(AUTH_SESSION_STORAGE_KEY);
    } else {
      window.sessionStorage.setItem(
        AUTH_SESSION_STORAGE_KEY,
        JSON.stringify(session),
      );
    }
  } catch {
    // Ignore storage errors
  }
}

export function getBuiltInGoogleClientId(): string {
  return (
    (import.meta.env.VITE_GOOGLE_CLIENT_ID || "").trim() ||
    DEFAULT_GOOGLE_CLIENT_ID
  );
}

export function getConfiguredGoogleClientId(): string {
  if (typeof window !== "undefined") {
    try {
      const override = (
        window.localStorage.getItem(CLIENT_ID_STORAGE_KEY) || ""
      ).trim();
      if (override) return override;
    } catch {
      // Ignore storage errors
    }
  }
  return getBuiltInGoogleClientId();
}

export function setCustomGoogleClientId(clientId: string): void {
  if (typeof window === "undefined") return;
  const trimmed = clientId.trim();
  try {
    if (trimmed) {
      window.localStorage.setItem(CLIENT_ID_STORAGE_KEY, trimmed);
    } else {
      window.localStorage.removeItem(CLIENT_ID_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export function hasCustomGoogleClientId(): boolean {
  if (typeof window === "undefined") return false;
  try {
    return Boolean(window.localStorage.getItem(CLIENT_ID_STORAGE_KEY)?.trim());
  } catch {
    return false;
  }
}

export function getGoogleAuthSession(): GoogleAuthSession | null {
  if (!currentSession) return null;
  if (Date.now() >= currentSession.expiresAt - 15_000) {
    return null;
  }
  return currentSession;
}

export function getGoogleUserProfile(): GoogleUserProfile | null {
  return currentSession?.user ?? null;
}

export function loadGoogleIdentityServices(): Promise<void> {
  if (typeof window === "undefined") {
    return Promise.reject(
      new Error("브라우저 환경에서만 Google 로그인을 사용할 수 있습니다."),
    );
  }
  if ((window as any).google?.accounts?.oauth2) {
    return Promise.resolve();
  }
  if (gisLoadPromise) {
    return gisLoadPromise;
  }

  gisLoadPromise = new Promise<void>((resolve, reject) => {
    const existing = document.querySelector<HTMLScriptElement>(
      `script[src="${GIS_SCRIPT_URL}"]`,
    );
    if (existing) {
      existing.addEventListener("load", () => resolve(), { once: true });
      existing.addEventListener(
        "error",
        () => {
          gisLoadPromise = null;
          reject(new Error("Google 로그인 스크립트를 불러오지 못했습니다."));
        },
        { once: true },
      );
      return;
    }

    const script = document.createElement("script");
    script.src = GIS_SCRIPT_URL;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve();
    script.onerror = () => {
      gisLoadPromise = null;
      reject(new Error("Google 로그인 스크립트를 불러오지 못했습니다."));
    };
    document.head.appendChild(script);
  });

  return gisLoadPromise;
}

async function fetchUserProfile(
  accessToken: string,
): Promise<GoogleUserProfile | null> {
  try {
    const res = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      email?: string;
      name?: string;
      picture?: string;
    };
    if (!data.email) return null;
    return {
      email: data.email,
      name: data.name || data.email,
      picture: data.picture,
    };
  } catch {
    return null;
  }
}

export function getSavedGoogleLoginHint(): string | undefined {
  if (typeof window === "undefined") return undefined;
  try {
    return (
      window.localStorage.getItem(LOGIN_HINT_STORAGE_KEY)?.trim() || undefined
    );
  } catch {
    return undefined;
  }
}

function saveGoogleLoginHint(email: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (email) {
      window.localStorage.setItem(LOGIN_HINT_STORAGE_KEY, email);
    } else {
      window.localStorage.removeItem(LOGIN_HINT_STORAGE_KEY);
    }
  } catch {
    // Ignore storage errors
  }
}

export async function signInWithGoogle(options?: {
  prompt?: "" | "consent" | "select_account";
}): Promise<GoogleAuthSession> {
  const clientId = getConfiguredGoogleClientId();
  if (!clientId) {
    throw new Error(
      "Google OAuth Client ID가 설정되지 않았습니다. 설정에서 Client ID를 입력하거나 VITE_GOOGLE_CLIENT_ID를 구성해 주세요.",
    );
  }

  await loadGoogleIdentityServices();

  const googleOauth2 = (window as any).google?.accounts?.oauth2;
  if (!googleOauth2?.initTokenClient) {
    throw new Error("Google OAuth2 클라이언트를 초기화할 수 없습니다.");
  }

  const loginHint = getSavedGoogleLoginHint();

  const tokenResp = await new Promise<{
    access_token: string;
    expires_in: number;
  }>((resolve, reject) => {
    const tokenClient = googleOauth2.initTokenClient({
      client_id: clientId,
      scope: GOOGLE_DRIVE_SCOPES,
      ...(loginHint ? { hint: loginHint } : {}),
      callback: (resp: any) => {
        if (resp?.error) {
          const desc = resp.error_description || resp.error;
          reject(new Error(`Google 로그인 실패: ${desc}`));
          return;
        }
        if (!resp?.access_token) {
          reject(new Error("Google 액세스 토큰을 받지 못했습니다."));
          return;
        }
        resolve({
          access_token: resp.access_token,
          expires_in: Number(resp.expires_in) || 3600,
        });
      },
      error_callback: (err: any) => {
        if (err?.type === "popup_closed") {
          reject(new Error("Google 로그인 창이 닫혔습니다."));
        } else if (err?.type === "popup_failed_to_open") {
          reject(
            new Error(
              "팝업이 차단되었습니다. 브라우저 팝업 허용 후 다시 시도해 주세요.",
            ),
          );
        } else {
          reject(new Error("Google 로그인 중 오류가 발생했습니다."));
        }
      },
    });

    tokenClient.requestAccessToken({
      prompt:
        options?.prompt ??
        (currentSession || loginHint ? "" : "select_account"),
    });
  });

  const user =
    (await fetchUserProfile(tokenResp.access_token)) ??
    currentSession?.user ??
    null;

  if (user?.email) {
    saveGoogleLoginHint(user.email);
  }

  const session: GoogleAuthSession = {
    accessToken: tokenResp.access_token,
    expiresAt: Date.now() + tokenResp.expires_in * 1000,
    user,
  };
  currentSession = session;
  persistSessionToStorage(session);
  return session;
}

export async function ensureValidAccessToken(): Promise<string> {
  if (currentSession && Date.now() < currentSession.expiresAt - 60_000) {
    return currentSession.accessToken;
  }

  // Try silent refresh first; fall back to interactive consent if needed
  try {
    const refreshed = await signInWithGoogle({ prompt: "" });
    return refreshed.accessToken;
  } catch {
    const interactive = await signInWithGoogle({ prompt: "select_account" });
    return interactive.accessToken;
  }
}

export function clearAccessToken(): void {
  currentSession = null;
  persistSessionToStorage(null);
}

export async function signOutGoogle(): Promise<void> {
  const token = currentSession?.accessToken;
  clearAccessToken();
  saveGoogleLoginHint(null);

  if (token && (window as any).google?.accounts?.oauth2?.revoke) {
    await new Promise<void>((resolve) => {
      try {
        (window as any).google.accounts.oauth2.revoke(token, () => resolve());
      } catch {
        resolve();
      }
    });
  }
}
