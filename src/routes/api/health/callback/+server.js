import { redirect } from '@sveltejs/kit';
import { GOOGLE_TOKEN_URL } from '$lib/google-health.js';
import {
	STATE_COOKIE_NAME,
	getGoogleOAuthConfig,
	readTokenCookie,
	writeTokenCookie
} from '$lib/server/google-health-auth.js';

/** @type {import('@sveltejs/kit').RequestHandler} */
export async function GET({ cookies, platform, url }) {
	const errorParam = url.searchParams.get('error');
	const code = url.searchParams.get('code');
	const state = url.searchParams.get('state');
	const expectedState = cookies.get(STATE_COOKIE_NAME);
	cookies.delete(STATE_COOKIE_NAME, { path: '/' });

	if (errorParam) {
		throw redirect(302, `/?health=error&reason=${encodeURIComponent(errorParam)}`);
	}

	if (!code || !state || !expectedState || state !== expectedState) {
		throw redirect(302, '/?health=error&reason=invalid_state');
	}

	const { clientId, clientSecret } = getGoogleOAuthConfig(platform);
	if (!clientId || !clientSecret) {
		throw redirect(302, '/?health=not_configured');
	}

	try {
		const body = new URLSearchParams({
			code,
			client_id: clientId,
			client_secret: clientSecret,
			redirect_uri: `${url.origin}/api/health/callback`,
			grant_type: 'authorization_code'
		});

		const res = await fetch(GOOGLE_TOKEN_URL, {
			method: 'POST',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
			body: body.toString()
		});

		if (!res.ok) {
			throw redirect(302, '/?health=error&reason=token_exchange_failed');
		}

		const data = await res.json();
		if (!data?.access_token) {
			throw redirect(302, '/?health=error&reason=missing_token');
		}

		const existing = readTokenCookie(cookies);
		writeTokenCookie(cookies, url, {
			access_token: data.access_token,
			refresh_token: data.refresh_token || existing?.refresh_token,
			expires_at: Date.now() + Number(data.expires_in || 3600) * 1000
		});
	} catch (err) {
		if (err && typeof err === 'object' && 'status' in err && 'location' in err) {
			throw err;
		}
		throw redirect(302, '/?health=error&reason=network_error');
	}

	throw redirect(302, '/?health=connected');
}
