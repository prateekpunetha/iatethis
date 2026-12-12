import { env } from '$env/dynamic/private';
import { GOOGLE_TOKEN_URL } from '$lib/google-health.js';

export const TOKEN_COOKIE_NAME = 'iatethis_gh_tokens';
export const STATE_COOKIE_NAME = 'iatethis_gh_state';

const COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 180;

/**
 * Resolve Google OAuth client credentials from Cloudflare bindings or Vite .env.
 * @param {App.Platform | undefined} platform
 * @returns {{ clientId: string, clientSecret: string }}
 */
export function getGoogleOAuthConfig(platform) {
	const clientId = String(platform?.env?.GOOGLE_CLIENT_ID || env.GOOGLE_CLIENT_ID || '').trim();
	const clientSecret = String(platform?.env?.GOOGLE_CLIENT_SECRET || env.GOOGLE_CLIENT_SECRET || '').trim();
	return { clientId, clientSecret };
}

/**
 * Read stored OAuth token payload from the HttpOnly cookie.
 * @param {import('@sveltejs/kit').Cookies} cookies
 * @returns {{ access_token?: string, refresh_token?: string, expires_at?: number } | null}
 */
export function readTokenCookie(cookies) {
	const raw = cookies.get(TOKEN_COOKIE_NAME);
	if (!raw) return null;
	try {
		const parsed = JSON.parse(raw);
		if (parsed && typeof parsed === 'object') return parsed;
	} catch {
		/* Ignore malformed cookie values */
	}
	return null;
}

/**
 * Persist OAuth tokens in an HttpOnly cookie scoped to the app.
 * @param {import('@sveltejs/kit').Cookies} cookies
 * @param {URL} url
 * @param {{ access_token?: string, refresh_token?: string, expires_at?: number }} tokens
 */
export function writeTokenCookie(cookies, url, tokens) {
	cookies.set(TOKEN_COOKIE_NAME, JSON.stringify(tokens), {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: url.protocol === 'https:',
		maxAge: COOKIE_MAX_AGE_SEC
	});
}

/**
 * Remove stored Google Health OAuth tokens.
 * @param {import('@sveltejs/kit').Cookies} cookies
 */
export function clearTokenCookie(cookies) {
	cookies.delete(TOKEN_COOKIE_NAME, { path: '/' });
}

/**
 * Return a non-expired access token, refreshing it automatically when needed.
 * @param {import('@sveltejs/kit').Cookies} cookies
 * @param {{ clientId: string, clientSecret: string }} config
 * @param {URL} url
 * @returns {Promise<string | null>}
 */
export async function getValidAccessToken(cookies, config, url) {
	const tokens = readTokenCookie(cookies);
	if (!tokens) return null;

	const now = Date.now();
	if (tokens.access_token && tokens.expires_at && tokens.expires_at > now + 60_000) {
		return tokens.access_token;
	}

	if (!tokens.refresh_token || !config.clientId || !config.clientSecret) {
		return null;
	}

	try {
		const body = new URLSearchParams({
			client_id: config.clientId,
			client_secret: config.clientSecret,
			refresh_token: tokens.refresh_token,
			grant_type: 'refresh_token'
		});

		const res = await fetch(GOOGLE_TOKEN_URL, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: body.toString()
		});

		if (!res.ok) {
			const errData = await res.json().catch(() => ({}));
			if (errData?.error === 'invalid_grant') {
				clearTokenCookie(cookies);
			}
			return null;
		}

		const data = await res.json();
		if (!data?.access_token) return null;

		const updated = {
			access_token: data.access_token,
			refresh_token: data.refresh_token || tokens.refresh_token,
			expires_at: Date.now() + Number(data.expires_in || 3600) * 1000
		};
		writeTokenCookie(cookies, url, updated);
		return updated.access_token;
	} catch {
		return null;
	}
}
