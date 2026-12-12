import { json } from '@sveltejs/kit';
import {
	GOOGLE_HEALTH_BATCH_DELETE_URL,
	sanitizeResourceNames
} from '$lib/google-health.js';
import {
	getGoogleOAuthConfig,
	getValidAccessToken
} from '$lib/server/google-health-auth.js';

/** @type {import('@sveltejs/kit').RequestHandler} */
export async function POST({ request, cookies, platform, url }) {
	const config = getGoogleOAuthConfig(platform);
	if (!config.clientId || !config.clientSecret) {
		return json({ error: 'Google Health OAuth is not configured on this server' }, { status: 503 });
	}

	const accessToken = await getValidAccessToken(cookies, config, url);
	if (!accessToken) {
		return json({ error: 'Not connected to Google Health', code: 'NOT_CONNECTED' }, { status: 401 });
	}

	let body;
	try {
		body = await request.json();
	} catch {
		return json({ error: 'Invalid JSON request body' }, { status: 400 });
	}

	const names = sanitizeResourceNames(body?.names);
	if (names.length === 0) {
		return json({ deletedCount: 0 });
	}

	try {
		const res = await fetch(GOOGLE_HEALTH_BATCH_DELETE_URL, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${accessToken}`,
				'Content-Type': 'application/json'
			},
			body: JSON.stringify({ names })
		});

		if (!res.ok) {
			const errJson = await res.json().catch(() => ({}));
			return json(
				{ error: errJson?.error?.message || `HTTP ${res.status}` },
				{ status: res.status >= 400 && res.status < 500 ? res.status : 502 }
			);
		}

		return json({ deletedCount: names.length });
	} catch (err) {
		return json(
			{ error: err instanceof Error ? err.message : 'Network error' },
			{ status: 502 }
		);
	}
}
