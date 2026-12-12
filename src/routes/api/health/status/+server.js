import { json } from '@sveltejs/kit';
import {
	getGoogleOAuthConfig,
	readTokenCookie
} from '$lib/server/google-health-auth.js';

/** @type {import('@sveltejs/kit').RequestHandler} */
export async function GET({ cookies, platform }) {
	const { clientId, clientSecret } = getGoogleOAuthConfig(platform);
	const configured = Boolean(clientId && clientSecret);
	const tokens = readTokenCookie(cookies);
	const connected = Boolean(
		configured &&
		tokens &&
		(tokens.refresh_token || (tokens.access_token && (tokens.expires_at || 0) > Date.now()))
	);

	return json({ configured, connected });
}
