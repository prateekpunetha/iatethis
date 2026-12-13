import { json } from '@sveltejs/kit';
import {
	GOOGLE_HEALTH_NUTRITION_URL,
	buildNutritionLogPayload,
	extractCreatedDataPointName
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

	const meals = Array.isArray(body?.meals) ? body.meals : [];
	const utcOffsetSeconds = Number.isFinite(Number(body?.utcOffsetSeconds))
		? Number(body.utcOffsetSeconds)
		: 0;

	if (meals.length === 0) {
		return json({ syncedMealIds: [], syncedMeals: [], syncedItems: 0, failedItems: 0, errors: [] });
	}

	const syncedMealIds = [];
	const syncedMeals = [];
	let syncedItems = 0;
	let failedItems = 0;
	const errors = [];

	for (const meal of meals) {
		const items = Array.isArray(meal?.items) ? meal.items : [];
		if (items.length === 0) continue;

		let mealOk = true;
		/** @type {(string | null)[]} */
		const dataPointNames = [];

		for (const item of items) {
			const payload = buildNutritionLogPayload(item, meal.logged_at, utcOffsetSeconds);
			try {
				const res = await fetch(GOOGLE_HEALTH_NUTRITION_URL, {
					method: 'POST',
					headers: {
						Authorization: `Bearer ${accessToken}`,
						'Content-Type': 'application/json'
					},
					body: JSON.stringify(payload)
				});

				if (res.ok) {
					syncedItems++;
					const created = await res.json().catch(() => ({}));
					dataPointNames.push(extractCreatedDataPointName(created));
				} else {
					mealOk = false;
					failedItems++;
					dataPointNames.push(null);
					const errJson = await res.json().catch(() => ({}));
					errors.push(errJson?.error?.message || `HTTP ${res.status}`);
				}
			} catch (err) {
				mealOk = false;
				failedItems++;
				dataPointNames.push(null);
				errors.push(err instanceof Error ? err.message : 'Network error');
			}
		}

		if (meal?.id !== undefined && meal?.id !== null && dataPointNames.some(Boolean)) {
			syncedMeals.push({ id: meal.id, fullySynced: mealOk, dataPointNames });
		}
		if (mealOk && meal?.id !== undefined && meal?.id !== null) {
			syncedMealIds.push(meal.id);
		}
	}

	return json({
		syncedMealIds,
		syncedMeals,
		syncedItems,
		failedItems,
		errors: errors.slice(0, 5)
	});
}
