import { redirect } from '@sveltejs/kit';
import { GOOGLE_AUTH_URL, GOOGLE_HEALTH_SCOPE } from '$lib/google-health.js';
import {
	STATE_COOKIE_NAME,
	getGoogleOAuthConfig
} from '$lib/server/google-health-auth.js';

/** @type {import('@sveltejs/kit').RequestHandler} */
export async function GET({ cookies, platform, url }) {
	const { clientId, clientSecret } = getGoogleOAuthConfig(platform);
	if (!clientId || !clientSecret) {
		throw redirect(302, '/?health=not_configured');
	}

	const state = crypto.randomUUID();
	cookies.set(STATE_COOKIE_NAME, state, {
		path: '/',
		httpOnly: true,
		sameSite: 'lax',
		secure: url.protocol === 'https:',
		maxAge: 600
	});

	const params = new URLSearchParams({
		client_id: clientId,
		redirect_uri: `${url.origin}/api/health/callback`,
		response_type: 'code',
		scope: GOOGLE_HEALTH_SCOPE,
		access_type: 'offline',
		include_granted_scopes: 'true',
		prompt: 'consent',
		state
	});

	throw redirect(302, `${GOOGLE_AUTH_URL}?${params.toString()}`);
}
