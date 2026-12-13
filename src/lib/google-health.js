export const GOOGLE_HEALTH_SCOPE = 'https://www.googleapis.com/auth/googlehealth.nutrition.writeonly';
export const GOOGLE_HEALTH_NUTRITION_URL =
	'https://health.googleapis.com/v4/users/me/dataTypes/nutrition-log/dataPoints';
export const GOOGLE_HEALTH_BATCH_DELETE_URL =
	'https://health.googleapis.com/v4/users/me/dataTypes/nutrition-log/dataPoints:batchDelete';
export const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
export const GOOGLE_TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const GOOGLE_REVOKE_URL = 'https://oauth2.googleapis.com/revoke';

const NUTRITION_POINT_REGEX = /^users\/[^/]+\/dataTypes\/nutrition-log\/dataPoints\/([^/]+)$/;

/**
 * Normalize a nutrition-log dataPoint resource name to the `users/me/...` parent form.
 * @param {any} name
 * @returns {string | null}
 */
export function normalizeNutritionPointName(name) {
	if (typeof name !== 'string') return null;
	const match = name.trim().match(NUTRITION_POINT_REGEX);
	if (!match) return null;
	return `users/me/dataTypes/nutrition-log/dataPoints/${match[1]}`;
}

/**
 * Extract the created dataPoint resource name from a Google Health API create response
 * (which wraps the DataPoint inside a long-running Operation `{ done, response }`).
 * @param {any} created
 * @returns {string | null}
 */
export function extractCreatedDataPointName(created) {
	const rawName = created?.response?.name || created?.name;
	return normalizeNutritionPointName(rawName);
}

/**
 * Filter and deduplicate valid Google Health nutrition dataPoint resource names.
 * @param {any} names
 * @returns {string[]}
 */
export function sanitizeResourceNames(names) {
	if (!Array.isArray(names)) return [];
	const seen = new Set();
	for (const entry of names) {
		const normalized = normalizeNutritionPointName(entry);
		if (normalized) {
			seen.add(normalized);
		}
	}
	return Array.from(seen);
}

/**
 * Round nutrition numbers cleanly to 1 decimal place and clamp negatives to 0.
 * @param {any} value
 * @returns {number}
 */
function roundMetric(value) {
	const num = Number(value);
	if (!Number.isFinite(num) || num <= 0) return 0;
	return Math.round(num * 10) / 10;
}

/**
 * Infer Google Health mealType enum from a timestamp and local UTC offset.
 * @param {string | number | Date} loggedAt
 * @param {number} [utcOffsetSeconds]
 * @returns {'BREAKFAST' | 'LUNCH' | 'DINNER' | 'SNACK'}
 */
export function inferMealType(loggedAt, utcOffsetSeconds = 0) {
	const ms = new Date(loggedAt || Date.now()).getTime();
	const safeMs = Number.isFinite(ms) ? ms : Date.now();
	const offsetSec = Number.isFinite(Number(utcOffsetSeconds)) ? Number(utcOffsetSeconds) : 0;
	const localDate = new Date(safeMs + offsetSec * 1000);
	const hour = localDate.getUTCHours();

	if (hour >= 5 && hour < 11) return 'BREAKFAST';
	if (hour >= 11 && hour < 15) return 'LUNCH';
	if (hour >= 18 && hour < 22) return 'DINNER';
	return 'SNACK';
}

/**
 * Format a compact display name including portion quantity when available.
 * @param {any} item
 * @returns {string}
 */
export function formatFoodDisplayName(item) {
	const name = String(item?.name || 'Meal item').trim() || 'Meal item';
	let portion = '';

	if (item?.qty !== undefined && item?.qty !== null) {
		if (item.unit && item.unit !== 'piece' && item.unit !== 'serving') {
			portion = `${item.qty} ${item.unit}`;
		} else if (item.unit === 'serving') {
			portion = `${item.qty} serving${item.qty === 1 ? '' : 's'}`;
		} else {
			portion = `${item.qty}`;
		}
	} else if (item?.qty_g) {
		portion = `${Math.round(item.qty_g)}g`;
	}

	const full = portion ? `${name} (${portion})` : name;
	return full.length > 100 ? `${full.slice(0, 97)}...` : full;
}

/**
 * Build a Google Health API v4 nutrition-log dataPoint payload for one logged food item.
 * @param {any} item
 * @param {string | number | Date} loggedAt
 * @param {number} [utcOffsetSeconds]
 */
export function buildNutritionLogPayload(item, loggedAt, utcOffsetSeconds = 0) {
	const parsedMs = new Date(loggedAt || Date.now()).getTime();
	const startMs = Number.isFinite(parsedMs) ? parsedMs : Date.now();
	const endMs = startMs + 5 * 60 * 1000;
	const offsetSec = Number.isFinite(Number(utcOffsetSeconds)) ? Math.round(Number(utcOffsetSeconds)) : 0;
	const offsetStr = `${offsetSec}s`;

	const nutrients = [
		{
			nutrient: 'PROTEIN',
			quantity: { grams: roundMetric(item?.protein) }
		},
		{
			nutrient: 'DIETARY_FIBER',
			quantity: { grams: roundMetric(item?.fiber) }
		}
	];

	return {
		nutritionLog: {
			interval: {
				startTime: new Date(startMs).toISOString(),
				startUtcOffset: offsetStr,
				endTime: new Date(endMs).toISOString(),
				endUtcOffset: offsetStr
			},
			foodDisplayName: formatFoodDisplayName(item),
			mealType: inferMealType(startMs, offsetSec),
			energy: {
				kcal: roundMetric(item?.cal)
			},
			totalCarbohydrate: {
				grams: roundMetric(item?.carbs)
			},
			totalFat: {
				grams: roundMetric(item?.fat)
			},
			nutrients
		}
	};
}
