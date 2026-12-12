import { json } from '@sveltejs/kit';
import { GOOGLE_REVOKE_URL } from '$lib/google-health.js';
import {
	clearTokenCookie,
	readTokenCookie
} from '$lib/server/google-health-auth.js';

/** @type {import('@sveltejs/kit').RequestHandler} */
export async function POST({ cookies }) {
	const tokens = readTokenCookie(cookies);
	const tokenToRevoke = tokens?.refresh_token || tokens?.access_token;

	if (tokenToRevoke) {
		try {
			await fetch(`${GOOGLE_REVOKE_URL}?token=${encodeURIComponent(tokenToRevoke)}`, {
				method: 'POST',
				headers: { 'Content-Type': 'application/x-www-form-urlencoded' }
			});
		} catch {
			/* Ignore revocation network errors; always clear local session cookie */
		}
	}

	clearTokenCookie(cookies);
	return json({ disconnected: true });
}
